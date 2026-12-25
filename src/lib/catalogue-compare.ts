import { observeCall } from "./core-observation";
import type { CoreObservation } from "./core-observation";
import type { TraceweaveWasmInstance } from "./wasm";
import { COMPARE_PROFILES, getComparisonConfigJson } from "./wasm";
import { EXTENSIONS, displayFilename, isSourceName } from "./fingerprint";
import { FILE_LIMIT, INPUT_LIMIT, OUTPUT_LIMIT, READ_CHUNK, SOURCE_LIMIT, CATALOGUE_LIMIT, CONFIG_LIMIT, ENTRY_LIMIT, requireDocument, checkDocument, sourceFrameBytes, checkCombined } from "./core-admission";
export { CATALOGUE_LIMIT, CONFIG_LIMIT, ENTRY_LIMIT, checkDocument } from "./core-admission";
import type { SourceMetadata } from "./fingerprint";
import { summarizeReportBody, rejectionOf } from "./report-summary";
import type { ReportSummary } from "./report-summary";

export interface CompareSelection {
  mode: "catalogues" | "sources";
  reference: SourceMetadata | null;
  candidate: SourceMetadata | null;
  comparisonConfig: SourceMetadata | null;
  extractionConfig: SourceMetadata | null;
  sources: SourceMetadata[];
}
export interface CompareFiles extends Omit<CompareSelection, "reference" | "candidate" | "comparisonConfig" | "extractionConfig" | "sources"> {
  reference: File | null; candidate: File | null; comparisonConfig: File | null; extractionConfig: File | null; sources: File[];
}
export interface CatalogueComparisonResult {
  bytes: Uint8Array; bodySha256: string; preview: string; truncated: boolean;
  status: string; rejection?: string; rejectionSide?: string; pairCount: number;
  /** Display-only reading of the body; numbers copied as the engine gave them. */
  summary?: ReportSummary;
  candidateCatalogue?: Uint8Array;
}
/**
 * Exact text of the comparison configurations Shelf ships, by catalogue profile id (the engine's profile name).
 * Part of the page, so using or downloading one is not a request. tests/catalogue-summary/check.mjs
 * checks that the Go one is byte for byte public/testing-fixtures/config/comparison-config.json.
 */
export const SHIPPED_COMPARISON_CONFIGS: Readonly<Record<string, string>> = {
  "go-tokens": getComparisonConfigJson("go-tokens"),
};
/** A link target that already holds the configuration, for a download link. */
export const configHref = (text: string) => "data:application/json;charset=utf-8," + encodeURIComponent(text);
export type CatalogueProfile =
  | { state: "none" }
  | { state: "unknown" }
  | { state: "known"; id: string; label: string; shippedConfig: string | null };
const PROFILE_TAIL = /"profile":\{"configSha256":"[0-9a-f]{64}","id":"([a-z0-9][a-z0-9.-]{0,63})","version":"[^"\\]{1,64}"\}\}\s*$/;
/**
 * UI hint only: read the catalogue's profile from its canonical tail (keys are sorted,
 * so "profile" is the last member). Anything else is "unknown"; the engine still decides.
 */
export function catalogueProfileFromTail(tail: string): CatalogueProfile {
  const id = PROFILE_TAIL.exec(tail)?.[1];
  if (!id) return { state: "unknown" };
  const spec = Object.values(COMPARE_PROFILES).find(p => p.wasmProfile === id);
  return { state: "known", id, label: spec?.label ?? id, shippedConfig: Object.prototype.hasOwnProperty.call(SHIPPED_COMPARISON_CONFIGS, id) ? SHIPPED_COMPARISON_CONFIGS[id] : null };
}
export const PROFILE_TAIL_BYTES = 512;
export function admitCandidateSourceMetadata(sources: SourceMetadata[]) {
  if (!sources.length || sources.length > FILE_LIMIT) throw new Error(`Select 1–${FILE_LIMIT} candidate source files.`);
  const misnamed = sources.filter(f => !isSourceName(f.name)).map(f => displayFilename(f.name));
  if (misnamed.length) throw new Error(`${misnamed.join(", ")}: candidate source IDs must match the engine rule: 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Rename incompatible files before selecting them; filenames are used unchanged.`);
  const seen = new Set<string>();
  for (const f of sources) {
    if (seen.has(f.name)) throw new Error(`Duplicate candidate source ID: ${f.name}`);
    seen.add(f.name);
    checkDocument(f, SOURCE_LIMIT, f.name);
  }
}
export function admitComparison(selection: CompareSelection) {
  if (selection.mode !== "catalogues" && selection.mode !== "sources") throw new Error("Unsupported comparison path.");
  // Q1 is complete before any Q2 metadata predicate.
  requireDocument(selection.reference, "reference catalogue");
  requireDocument(selection.comparisonConfig, "comparison configuration");
  if (selection.mode === "catalogues") requireDocument(selection.candidate, "candidate catalogue");
  else {
    requireDocument(selection.extractionConfig, "candidate extraction configuration");
    if (!selection.sources.length || selection.sources.length > FILE_LIMIT) throw new Error(`Select 1–${FILE_LIMIT} candidate source files.`);
  }
  checkDocument(selection.reference, CATALOGUE_LIMIT, "reference catalogue");
  checkDocument(selection.comparisonConfig, CONFIG_LIMIT, "comparison configuration");
  let total = selection.reference.size + selection.comparisonConfig.size;
  if (selection.mode === "catalogues") {
    checkDocument(selection.candidate, CATALOGUE_LIMIT, "candidate catalogue");
    total += selection.candidate.size;
  } else {
    checkDocument(selection.extractionConfig, CONFIG_LIMIT, "candidate extraction configuration");
    admitCandidateSourceMetadata(selection.sources);
    total += selection.extractionConfig.size + sourceFrameBytes(selection.sources);
  }
  checkCombined(total);
}
export async function readComparisonFile(file: File, limit: number, observation?: CoreObservation) {
  checkDocument(file, limit, file.name);
  observation?.emit("allocation","start",file.size);
  const out = new Uint8Array(file.size);
  observation?.emit("allocation","end",file.size);
  for (let offset=0;offset<file.size;offset+=READ_CHUNK) {
    const end=Math.min(offset+READ_CHUNK,file.size);
    observation?.emit("read","start",end-offset);
    const bytes=new Uint8Array(await file.slice(offset,end).arrayBuffer());
    observation?.emit("read","end",bytes.length);
    if(bytes.length!==end-offset)throw new Error("Input read length changed; no output available.");
    out.set(bytes,offset);
  }
  return out;
}
/** `label` names the catalogue in a refusal: which side it is, or that Shelf generated it. */
function boundCatalogue(tw: TraceweaveWasmInstance, bytes: Uint8Array, label: string) {
  if (bytes.byteLength > CATALOGUE_LIMIT) throw new Error(`${label} exceeds the 4,194,304 byte limit.`);
  // Untrusted/malformed catalogues remain raw engine inputs, yielding its canonical rejection.
  // Only validated catalogue fields are inspected for the product entry limit.
  if (tw.validate("catalogue", bytes).ok) {
    const catalogue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (catalogue.artifacts.length > ENTRY_LIMIT) throw new Error(`${label} exceeds ${ENTRY_LIMIT.toLocaleString("en-US")} entries.`);
  }
}
export function compareCatalogues(tw: TraceweaveWasmInstance, config: Uint8Array, reference: Uint8Array, candidate: Uint8Array, observation?: CoreObservation): CatalogueComparisonResult {
  if (config.length > CONFIG_LIMIT || config.length + reference.length + candidate.length > INPUT_LIMIT) throw new Error("Comparison configuration or combined inputs exceed the byte limit.");
  let outputStarted=false;
  try {
    boundCatalogue(tw, reference, "Reference catalogue"); boundCatalogue(tw, candidate, "Candidate catalogue");
    const bytes = observeCall(observation,"compare",()=>tw.compare(config, reference, candidate));
    outputStarted=true;
    observation?.emit("output","start",bytes.length);
    if (bytes.length > OUTPUT_LIMIT) throw new Error("Report body exceeds the 8,388,608 byte download limit.");
    if (!tw.validate("body", bytes).ok) throw new Error("Engine returned an invalid report body; no download offered.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const body = JSON.parse(text);
    const rejection = rejectionOf(body);
    const result: CatalogueComparisonResult = { bytes, bodySha256: tw.sha256Hex(bytes), status: body.status, rejection: body.rejection?.code, pairCount: body.pairs?.length ?? 0, preview: text.slice(0, 20000), truncated: text.length > 20000, summary: summarizeReportBody(body) };
    if (rejection?.side) result.rejectionSide = rejection.side;
    return result;
  } finally { if(outputStarted)observation?.emit("output","end"); tw.clearOutput(); }
}
export function candidateFromSources(tw: TraceweaveWasmInstance, config: Uint8Array, sources: Array<{ name: string; bytes: Uint8Array }>, observation?: CoreObservation) {
  if (config.length > CONFIG_LIMIT) throw new Error("Extraction configuration exceeds the byte limit.");
  if (!tw.validate("extraction-config", config).ok) throw new Error("Invalid or unsupported extraction configuration; sources were not extracted.");
  const metadata = sources.map(s => ({name:s.name,size:s.bytes.length}));
  admitCandidateSourceMetadata(metadata);
  checkCombined(config.length + sourceFrameBytes(metadata));
  admitConfiguredSources(tw, config, metadata);
  let outputStarted=false;
  try {
    const bytes = observeCall(observation,"build",()=>tw.buildCatalogueFromSources(config, sources.map(s => ({id:s.name,bytes:s.bytes}))));
    outputStarted=true;
    observation?.emit("output","start",bytes.length);
    boundCatalogue(tw, bytes, "Candidate catalogue built from your source files");
    if (!tw.validate("catalogue", bytes).ok) throw new Error("Engine returned an invalid candidate catalogue.");
    return bytes;
  } finally { if(outputStarted)observation?.emit("output","end"); tw.clearOutput(); }
}
export function effectiveSourceLimit(tw: TraceweaveWasmInstance, config: Uint8Array) {
  if (!tw.validate("extraction-config", config).ok) throw new Error("Invalid or unsupported extraction configuration; source files were not read.");
  return Math.min(SOURCE_LIMIT, JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(config)).maxInputBytes);
}

/** Q4: needs validated config; runs before ANY source content is read. */
export function admitConfiguredSources(tw: TraceweaveWasmInstance, config: Uint8Array, sources: SourceMetadata[]) {
  if (config.length > CONFIG_LIMIT) throw new Error("Extraction configuration exceeds the byte limit.");
  const cap = effectiveSourceLimit(tw, config);
  const cfg = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(config));
  const profile = Object.values(COMPARE_PROFILES).find(p => p.wasmProfile === cfg.profile && p.profileVersion === cfg.profileVersion && p.contract === cfg.contract);
  if (!profile) throw new Error("This source-file path supports only the five existing frozen Shelf profiles.");
  for (const s of sources) {
    if (!s.name.endsWith(EXTENSIONS[profile.id])) throw new Error(`${s.name}: wrong extension for selected configuration; sources were not read.`);
  }
  const oversized = sources.filter(s => s.size > cap).map(s => s.name);
  if (oversized.length) throw new Error(`${oversized.join(", ")}: larger than the selected config's ${cap} byte cap; sources were not read.`);
  return cap;
}

import type { TraceweaveWasmInstance } from "./wasm";
import { COMPARE_PROFILES } from "./wasm";
import { EXTENSIONS, FILE_LIMIT, INPUT_LIMIT, OUTPUT_LIMIT, READ_CHUNK, SOURCE_LIMIT } from "./fingerprint";
import type { SourceMetadata } from "./fingerprint";

export const CATALOGUE_LIMIT = 4_194_304;
export const CONFIG_LIMIT = 65_536;
export const ENTRY_LIMIT = 1000;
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
  status: string; rejection?: string; pairCount: number;
  candidateCatalogue?: Uint8Array;
}
export function checkDocument(file: SourceMetadata | null, limit: number, label: string): asserts file is SourceMetadata {
  if (!file) throw new Error(`Select ${label}.`);
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > limit) throw new Error(`${label}: maximum ${limit.toLocaleString("en-US")} bytes; refused before reading.`);
}
export function admitCandidateSourceMetadata(sources: SourceMetadata[]) {
  if (!sources.length || sources.length > FILE_LIMIT) throw new Error(`Select 1–${FILE_LIMIT} candidate source files.`);
  const seen = new Set<string>();
  for (const f of sources) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(f.name)) throw new Error("Candidate source IDs must match the engine rule: 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Rename incompatible files before selecting them; filenames are used unchanged.");
    if (seen.has(f.name)) throw new Error(`Duplicate candidate source ID: ${f.name}`);
    seen.add(f.name);
    checkDocument(f, SOURCE_LIMIT, f.name);
  }
}
export function admitComparison(selection: CompareSelection) {
  if (selection.mode !== "catalogues" && selection.mode !== "sources") throw new Error("Unsupported comparison path.");
  checkDocument(selection.reference, CATALOGUE_LIMIT, "reference catalogue");
  checkDocument(selection.comparisonConfig, CONFIG_LIMIT, "comparison configuration");
  let total = selection.reference.size + selection.comparisonConfig.size;
  if (selection.mode === "catalogues") {
    checkDocument(selection.candidate, CATALOGUE_LIMIT, "candidate catalogue");
    total += selection.candidate.size;
  } else {
    checkDocument(selection.extractionConfig, CONFIG_LIMIT, "candidate extraction configuration");
    admitCandidateSourceMetadata(selection.sources);
    total += selection.extractionConfig.size + selection.sources.reduce((sum, f) => sum + f.size + new TextEncoder().encode(f.name).length, 0);
  }
  if (total > INPUT_LIMIT) throw new Error(`Combined input bytes exceed ${INPUT_LIMIT.toLocaleString("en-US")} (documents, sources, configurations and source IDs).`);
}
export async function readComparisonFile(file: File, limit: number) {
  checkDocument(file, limit, file.name);
  const out = new Uint8Array(file.size);
  for (let offset = 0; offset < file.size; offset += READ_CHUNK) out.set(new Uint8Array(await file.slice(offset, Math.min(offset + READ_CHUNK, file.size)).arrayBuffer()), offset);
  return out;
}
function boundCatalogue(tw: TraceweaveWasmInstance, bytes: Uint8Array) {
  if (bytes.byteLength > CATALOGUE_LIMIT) throw new Error("Catalogue exceeds the 4,194,304 byte limit.");
  // Untrusted/malformed catalogues remain raw engine inputs, yielding its canonical rejection.
  // Only validated catalogue fields are inspected for the product entry limit.
  if (tw.validate("catalogue", bytes).ok) {
    const catalogue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (catalogue.artifacts.length > ENTRY_LIMIT) throw new Error(`Catalogue exceeds ${ENTRY_LIMIT} entries.`);
  }
}
export function compareCatalogues(tw: TraceweaveWasmInstance, config: Uint8Array, reference: Uint8Array, candidate: Uint8Array): CatalogueComparisonResult {
  if (config.length > CONFIG_LIMIT || config.length + reference.length + candidate.length > INPUT_LIMIT) throw new Error("Comparison configuration or combined inputs exceed the byte limit.");
  try {
    boundCatalogue(tw, reference); boundCatalogue(tw, candidate);
    const bytes = tw.compare(config, reference, candidate);
    if (bytes.length > OUTPUT_LIMIT) throw new Error("Report body exceeds the 8,388,608 byte download limit.");
    if (!tw.validate("body", bytes).ok) throw new Error("Engine returned an invalid report body; no download offered.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const body = JSON.parse(text);
    return { bytes, bodySha256: tw.sha256Hex(bytes), status: body.status, rejection: body.rejection?.code, pairCount: body.pairs?.length ?? 0, preview: text.slice(0, 20000), truncated: text.length > 20000 };
  } finally { tw.clearOutput(); }
}
export function candidateFromSources(tw: TraceweaveWasmInstance, config: Uint8Array, sources: Array<{ name: string; bytes: Uint8Array }>) {
  if (config.length > CONFIG_LIMIT) throw new Error("Extraction configuration exceeds the byte limit.");
  if (!tw.validate("extraction-config", config).ok) throw new Error("Invalid or unsupported extraction configuration; sources were not extracted.");
  const cfg = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(config));
  const profile = Object.values(COMPARE_PROFILES).find(p => p.wasmProfile === cfg.profile && p.profileVersion === cfg.profileVersion && p.contract === cfg.contract);
  if (!profile) throw new Error("This source-file path supports only the five existing frozen Shelf profiles.");
  admitCandidateSourceMetadata(sources.map(s => ({name:s.name,size:s.bytes.length})));
  if (config.length + sources.reduce((n,s)=>n+s.bytes.length+new TextEncoder().encode(s.name).length,0) > INPUT_LIMIT) throw new Error("Candidate source inputs exceed the combined byte limit.");
  for (const s of sources) if (!s.name.endsWith(EXTENSIONS[profile.id]) || s.bytes.length > Math.min(SOURCE_LIMIT, cfg.maxInputBytes)) throw new Error(`${s.name}: wrong extension for selected configuration or above its effective source byte cap.`);
  try {
    const bytes = tw.buildCatalogueFromSources(config, sources.map(s => ({id:s.name,bytes:s.bytes})));
    boundCatalogue(tw, bytes);
    if (!tw.validate("catalogue", bytes).ok) throw new Error("Engine returned an invalid candidate catalogue.");
    return bytes;
  } finally { tw.clearOutput(); }
}
export function effectiveSourceLimit(tw: TraceweaveWasmInstance, config: Uint8Array) {
  if (!tw.validate("extraction-config", config).ok) throw new Error("Invalid or unsupported extraction configuration; source files were not read.");
  return Math.min(SOURCE_LIMIT, JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(config)).maxInputBytes);
}

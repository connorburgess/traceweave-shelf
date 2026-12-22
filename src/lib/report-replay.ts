import { observeCall } from "./core-observation";
import type { CoreObservation } from "./core-observation";
import type { TraceweaveWasmInstance } from "./wasm";
import type { SourceMetadata } from "./fingerprint";
import { INPUT_LIMIT, OUTPUT_LIMIT } from "./fingerprint";
import { CATALOGUE_LIMIT, CONFIG_LIMIT, ENTRY_LIMIT, checkDocument } from "./catalogue-compare";
export type ReplayKind = "body" | "report";
/** "auto": the worker detects the format with the engine's own validators. */
export type ReplaySelectionKind = ReplayKind | "auto";
import { REPORT_LIMIT, requireDocument } from "./core-admission";
export { REPORT_LIMIT } from "./core-admission";
export interface ReplaySelection {
  kind: ReplaySelectionKind;
  loaded: SourceMetadata | null;
  config: SourceMetadata | null;
  reference: SourceMetadata | null;
  candidate: SourceMetadata | null;
  suppression: SourceMetadata | null;
}
export interface ReplayFiles extends Omit<ReplaySelection, "loaded" | "config" | "reference" | "candidate" | "suppression"> {
  loaded: File | null; config: File | null; reference: File | null; candidate: File | null; suppression: File | null;
}
export type ReplayInputRole = "config" | "reference" | "candidate" | "suppression";
export interface ReplayInputCheck {
  role: ReplayInputRole;
  /** SHA-256 the loaded report records for this input ("none" for no suppression). */
  recorded: string;
  /** SHA-256 of the supplied file, or "none" when no file was supplied. */
  supplied: string;
  matches: boolean;
  /** Another recorded input this file matches instead, for example a swapped catalogue. */
  matchesRecordedRole?: ReplayInputRole;
}
export interface ReplayResult {
  kind: ReplayKind; expectedDigest: string; actualDigest: string; reproduced: boolean;
  status: string; rejection?: string; bytes: Uint8Array; preview: string; truncated: boolean;
  inputChecks?: ReplayInputCheck[];
}
const RECORDED_KEY: Record<ReplayInputRole, string> = {
  config: "comparisonConfigSha256",
  reference: "referenceCatalogueSha256",
  candidate: "candidateCatalogueSha256",
  suppression: "suppressionCatalogueSha256",
};
/**
 * Compare each supplied file's SHA-256 with the input digest the loaded report records.
 * `loadedJson` must already have passed the engine validator for `kind`.
 */
export function checkReplayInputs(tw: TraceweaveWasmInstance, kind: ReplayKind, loadedJson: unknown, supplied: Record<ReplayInputRole, Uint8Array | null>): ReplayInputCheck[] | undefined {
  const body = kind === "report" ? (loadedJson as { body?: unknown })?.body : loadedJson;
  const inputs = (body as { inputs?: Record<string, unknown> })?.inputs;
  if (!inputs || typeof inputs !== "object") return undefined;
  const roles = Object.keys(RECORDED_KEY) as ReplayInputRole[];
  const recorded = {} as Record<ReplayInputRole, string>;
  for (const role of roles) {
    const value = inputs[RECORDED_KEY[role]];
    if (typeof value !== "string") return undefined;
    recorded[role] = value;
  }
  return roles.map(role => {
    const bytes = supplied[role];
    const digest = bytes ? tw.sha256Hex(bytes) : "none";
    const check: ReplayInputCheck = { role, recorded: recorded[role], supplied: digest, matches: digest === recorded[role] };
    if (!check.matches && digest !== "none") {
      const other = roles.find(r => r !== role && recorded[r] === digest);
      if (other) check.matchesRecordedRole = other;
    }
    return check;
  });
}
/**
 * Detect body or full report with the pinned engine's validators. The two formats are
 * disjoint (a report has exactly "body" and "provenance"; a body has neither), so at
 * most one validator accepts a file. Fail closed if neither, or somehow both, accept it.
 */
export function detectReplayKind(tw: TraceweaveWasmInstance, loaded: Uint8Array): ReplayKind {
  if (loaded.length > REPORT_LIMIT) throw new Error("Existing report/body exceeds byte limit.");
  const body = tw.validate("body", loaded), report = tw.validate("report", loaded);
  if (body.ok && report.ok) throw new Error("The saved report is valid as both a report body and a full report; replay refused.");
  if (body.ok) return "body";
  if (report.ok) return "report";
  throw new Error(`The saved report is not a Traceweave report or report body. As a report body: ${body.message}. As a full report: ${report.message}.`);
}
export function admitReplay(s: ReplaySelection) {
  if(s.kind!=="body" && s.kind!=="report" && s.kind!=="auto") throw new Error("Unsupported report/body format.");
  requireDocument(s.loaded,"existing report/body");
  requireDocument(s.config,"comparison configuration");
  requireDocument(s.reference,"reference catalogue");
  requireDocument(s.candidate,"candidate catalogue");
  checkDocument(s.loaded,REPORT_LIMIT,"existing report/body");
  checkDocument(s.config,CONFIG_LIMIT,"comparison configuration");
  checkDocument(s.reference,CATALOGUE_LIMIT,"reference catalogue");
  checkDocument(s.candidate,CATALOGUE_LIMIT,"candidate catalogue");
  if(s.suppression) checkDocument(s.suppression,CATALOGUE_LIMIT,"suppression catalogue");
  if(s.config.size+s.reference.size+s.candidate.size+(s.suppression?.size??0)+s.loaded.size>INPUT_LIMIT) throw new Error("Combined replay input exceeds 8,388,608 bytes (including loaded report/body).");
}
// Admission and export are separate dimensions; both require the pinned validator.
export function validatedReplayDigest(tw: TraceweaveWasmInstance, kind: ReplayKind, loaded: Uint8Array, dimension: "loaded" | "generated" = "loaded") {
  if(kind!=="body" && kind!=="report") throw new Error("Unsupported report/body format.");
  if(loaded.length>(dimension === "loaded" ? REPORT_LIMIT : OUTPUT_LIMIT)) throw new Error(dimension === "loaded" ? "Existing report/body exceeds byte limit." : "Recomputed report body exceeds output cap (checked after construction).");
  const verdict=tw.validate(kind,loaded);
  if(!verdict.ok) throw new Error(`Invalid ${kind}: ${verdict.message}`);
  // This is the exact pinned engine's successful validator output, NOT a hash of
  // report-document bytes or a JS canonicalization. Fail closed on API drift.
  const pattern=kind==="body"?/^valid canonical report body: bodySha256 ([a-f0-9]{64})$/:/^valid report document: bodySha256 ([a-f0-9]{64})$/;
  const digest=pattern.exec(verdict.message)?.[1];
  if(!digest) throw new Error("Pinned validator digest response unavailable; replay refused.");
  return digest;
}
export function replayReport(tw: TraceweaveWasmInstance, kind: ReplayKind, loaded: Uint8Array, config: Uint8Array, reference: Uint8Array, candidate: Uint8Array, suppression: Uint8Array | null = null, observation?: CoreObservation): ReplayResult {
  let outputStarted=false;
  try {
    const meta=(bytes:Uint8Array|null)=>bytes===null?null:{name:"input",size:bytes.length};
    admitReplay({kind,loaded:meta(loaded),config:meta(config),reference:meta(reference),candidate:meta(candidate),suppression:meta(suppression)});
    const expectedDigest=observeCall(observation,"validate",()=>validatedReplayDigest(tw,kind,loaded));
    // Invalid dependencies intentionally go raw to the engine for its canonical
    // rejection. Only validated catalogue fields are inspected for product caps.
    for(const [label,bytes] of [["Reference",reference],["Candidate",candidate],["Suppression",suppression]] as const) if(bytes && tw.validate("catalogue",bytes).ok) {
      const cat=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
      if(cat.artifacts.length>ENTRY_LIMIT) throw new Error(`${label} catalogue exceeds 1,000 entries.`);
    }
    const bytes=observeCall(observation,"compare",()=>tw.compare(config,reference,candidate,{suppression}));
    outputStarted=true;
    observation?.emit("output","start",bytes.length);
    if(bytes.length>OUTPUT_LIMIT) throw new Error("Recomputed report body exceeds output cap (checked after construction).");
    const actualDigest=validatedReplayDigest(tw,"body",bytes,"generated");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    const body=JSON.parse(text); // engine-validated generated canonical body only
    const result:ReplayResult={kind,expectedDigest,actualDigest,reproduced:expectedDigest===actualDigest,status:body.status,rejection:body.rejection?.code,bytes,preview:text.slice(0,20000),truncated:text.length>20000};
    // Engine-validated loaded document only; names which supplied file differs.
    const inputChecks=checkReplayInputs(tw,kind,JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(loaded)),{config,reference,candidate,suppression});
    if(inputChecks)result.inputChecks=inputChecks;
    return result;
  } finally {if(outputStarted)observation?.emit("output","end");tw.clearOutput();}
}

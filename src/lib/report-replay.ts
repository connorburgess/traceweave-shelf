import { observeCall } from "./core-observation";
import type { CoreObservation } from "./core-observation";
import type { TraceweaveWasmInstance } from "./wasm";
import type { SourceMetadata } from "./fingerprint";
import { INPUT_LIMIT, OUTPUT_LIMIT } from "./fingerprint";
import { CATALOGUE_LIMIT, CONFIG_LIMIT, ENTRY_LIMIT, checkDocument } from "./catalogue-compare";
export type ReplayKind = "body" | "report";
import { REPORT_LIMIT, requireDocument } from "./core-admission";
export { REPORT_LIMIT } from "./core-admission";
export interface ReplaySelection {
  kind: ReplayKind;
  loaded: SourceMetadata | null;
  config: SourceMetadata | null;
  reference: SourceMetadata | null;
  candidate: SourceMetadata | null;
  suppression: SourceMetadata | null;
}
export interface ReplayFiles extends Omit<ReplaySelection, "loaded" | "config" | "reference" | "candidate" | "suppression"> {
  loaded: File | null; config: File | null; reference: File | null; candidate: File | null; suppression: File | null;
}
export interface ReplayResult {
  kind: ReplayKind; expectedDigest: string; actualDigest: string; reproduced: boolean;
  status: string; rejection?: string; bytes: Uint8Array; preview: string; truncated: boolean;
}
export function admitReplay(s: ReplaySelection) {
  if(s.kind!=="body" && s.kind!=="report") throw new Error("Select an explicit body or report format.");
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
    for(const bytes of [reference,candidate,suppression]) if(bytes && tw.validate("catalogue",bytes).ok) {
      const cat=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
      if(cat.artifacts.length>ENTRY_LIMIT) throw new Error("Catalogue exceeds 1,000 entries.");
    }
    const bytes=observeCall(observation,"compare",()=>tw.compare(config,reference,candidate,{suppression}));
    outputStarted=true;
    observation?.emit("output","start",bytes.length);
    if(bytes.length>OUTPUT_LIMIT) throw new Error("Recomputed report body exceeds output cap (checked after construction).");
    const actualDigest=validatedReplayDigest(tw,"body",bytes,"generated");
    const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    const body=JSON.parse(text); // engine-validated generated canonical body only
    return {kind,expectedDigest,actualDigest,reproduced:expectedDigest===actualDigest,status:body.status,rejection:body.rejection?.code,bytes,preview:text.slice(0,20000),truncated:text.length>20000};
  } finally {if(outputStarted)observation?.emit("output","end");tw.clearOutput();}
}

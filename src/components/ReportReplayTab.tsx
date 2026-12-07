"use client";
import { useRef, useState } from "react";
import { admitReplay, REPORT_LIMIT } from "@/lib/report-replay";
import type { ReplayFiles, ReplayResult } from "@/lib/report-replay";
import { CATALOGUE_LIMIT, CONFIG_LIMIT, checkDocument } from "@/lib/catalogue-compare";
const initial:ReplayFiles={kind:"body",loaded:null,config:null,reference:null,candidate:null,suppression:null};
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { DraftBadge, MatchingNote } from "./MatchingNote";
export function ReportReplayTab({lease}:{lease:CoreJobLease}){
  const [selection,setSelection]=useState<ReplayFiles>(initial);
  const [result,setResultState]=useState<ReplayResult|null>(null);
  const currentResult=useRef<ReplayResult|null>(null);
  function setResult(value:ReplayResult|null){currentResult.current=value;setResultState(value);}
  const {busy,status,setStatus,heartbeat,canDownload,invalidate:stop,run}=useCoreJob(lease,"Select a format, existing report/body and exact replay dependencies.");
  const [error,setError]=useState("");
  function invalidate(){stop();setResult(null);setError("");setStatus("Inputs changed. Run a new replay.");}
  function start(){
    if(busy)return;setResult(null);setError("");
    try{
      admitReplay(selection);setStatus("Starting report replay…");
      run<ReplayResult>(()=>new Worker(new URL("../workers/report-replay.worker.ts",import.meta.url),{type:"module"}),{...selection},value=>{
        setResult(value);setStatus(value.reproduced?"Digest reproduced.":"Digest mismatch.");
      },message=>{setError(message);setStatus("Replay refused or failed; no output available.");});
    }catch(err){setStatus("Replay refused.");setError(err instanceof Error?err.message:"Replay refused.");}
  }
  function cancel(){stop();setResult(null);setError("");setStatus("Cancelled. No replay output available from this job.");}
  function field(key:"loaded"|"config"|"reference"|"candidate"|"suppression",label:string){return <div>
    <label className="field-label" htmlFor={`replay-${key}`}>{label}</label>
    <input key={`${selection.kind}-${key}`} id={`replay-${key}`} type="file" accept=".json,application/json" disabled={busy} onChange={e=>{
      invalidate();const file=e.target.files?.[0]??null;
      try{if(file)checkDocument(file,key==="loaded"?REPORT_LIMIT:key==="config"?CONFIG_LIMIT:CATALOGUE_LIMIT,label);setSelection(s=>({...s,[key]:file}));}
      catch(err){setSelection(s=>({...s,[key]:null}));setError(err instanceof Error?err.message:"Selection refused before reading.");}
    }}/><p>{selection[key]?.name??"No file selected"}</p>
  </div>;}
  function download(){const result=currentResult.current;if(!canDownload() || !result)return;const url=URL.createObjectURL(new Blob([result.bytes as BlobPart],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="replayed.body.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  return <section aria-labelledby="replay-title">
    <div className="section-header"><div><h1 className="section-title" id="replay-title">Replay report<DraftBadge /></h1>
      <p className="section-lead">Check that a saved comparison report can be reproduced: give the same configuration and catalogues, and Shelf re-runs the comparison and tells you whether the result is identical.</p>
    </div></div>
    <div className="panel">
      <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Files you need</h2>
      <ul style={{ fontSize: "0.88rem" }}>
        <li><strong>The saved report</strong>: for example the report body downloaded from Catalogue comparison.</li>
        <li><strong>The comparison configuration</strong> used for that report. For Go-profile code, Shelf ships one:{" "}
          <a href="/testing-fixtures/config/comparison-config.json" download="comparison-config.json">download the comparison configuration (Go)</a>.
          Fingerprint&rsquo;s &ldquo;exact configuration&rdquo; file is the extraction configuration, not this one.</li>
        <li><strong>The reference and candidate catalogues</strong> that were compared, from Fingerprint.</li>
        <li><strong>A suppression catalogue</strong>, only if the original comparison used one.</li>
      </ul>
      <label className="field-label" htmlFor="replay-kind">Existing input format</label>
      <select className="input" id="replay-kind" disabled={busy} value={selection.kind} onChange={e=>{invalidate();setSelection({...initial,kind:e.target.value as ReplayFiles["kind"]});}}>
        <option value="body">Canonical report body (no provenance envelope)</option><option value="report">Full report document (body and provenance)</option>
      </select>
      <p className="field-hint">Pick &ldquo;Canonical report body&rdquo; for a file downloaded from Shelf. Reports and catalogues up to 4 MB each, configuration up to 64 KB.</p>
      {field("loaded","Existing report or canonical body")}{field("config","Comparison configuration (exact bytes)")}
      {field("reference","Reference catalogue (exact bytes)")}{field("candidate","Candidate catalogue (exact bytes)")}
      {field("suppression","Suppression catalogue (optional; required when the original used one)")}
      <p className="field-hint">If any file differs from the original, the result will not reproduce. Replay runs in this browser and stores nothing. It does not check signatures, who made the report, or when; for registrations, use Verify registration.</p>
      <button className="btn btn-primary" type="button" disabled={busy} onClick={start}>Replay comparison</button>{" "}
      {busy&&<button className="btn" type="button" onClick={cancel}>Cancel replay</button>}
      <p role="status" aria-live="polite">{status}</p><p aria-live="off">{heartbeat}</p>{error&&<p role="alert">{error}</p>}
      {result&&<div><h2>{result.reproduced?"Digest reproduced":"Digest mismatch"}</h2>
        <p><strong>{result.reproduced?"These files reproduce the saved report exactly.":"These files do not reproduce the saved report: at least one file differs from the original, or the report was changed."}</strong></p>
        <p>Recomputed engine status: {result.status}. Rejection: {result.rejection??"none"}. Digest equality is separate from comparison status.</p>
        <p>Download exact recomputed body bytes only, with no new provenance envelope. Reports can reveal filenames, digests, spans and fingerprints; inspect before sharing.</p>
        <button className="btn" type="button" onClick={download}>Download recomputed body</button>
        <p className="mono" style={{overflowWrap:"anywhere"}}>Validated loaded bodySha256: {result.expectedDigest}<br/>Recomputed bodySha256: {result.actualDigest}</p>
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"25rem",overflow:"auto"}}>{result.preview}</pre>
        {result.truncated&&<p>Preview truncated to 20,000 characters. Download retains the full exact body bytes.</p>}
      </div>}
    </div>
    <MatchingNote docsHref="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/report-replay-flow.md" docsLabel="Replay report docs on GitHub" bodyBytes />
  </section>;
}

"use client";
import { useEffect, useRef, useState } from "react";
import { admitReplay, REPORT_LIMIT } from "@/lib/report-replay";
import type { ReplayFiles, ReplayResult } from "@/lib/report-replay";
import { CATALOGUE_LIMIT, CONFIG_LIMIT, checkDocument } from "@/lib/catalogue-compare";
const initial:ReplayFiles={kind:"body",loaded:null,config:null,reference:null,candidate:null,suppression:null};
export function ReportReplayTab(){
  const [selection,setSelection]=useState<ReplayFiles>(initial);
  const [result,setResult]=useState<ReplayResult|null>(null);
  const [status,setStatus]=useState("Select a format, existing report/body and exact replay dependencies.");
  const [error,setError]=useState("");const [busy,setBusy]=useState(false);
  const worker=useRef<Worker|null>(null);
  useEffect(()=>()=>{worker.current?.terminate();worker.current=null;},[]);
  function invalidate(){setResult(null);setError("");setStatus("Inputs changed. Run a new replay.");}
  function start(){
    if(worker.current)return;setResult(null);setError("");
    try{
      admitReplay(selection);
      const job=new Worker(new URL("../workers/report-replay.worker.ts",import.meta.url),{type:"module"});
      worker.current=job;setBusy(true);setStatus("Starting report replay…");
      const finish=()=>{job.terminate();worker.current=null;setBusy(false);};
      job.onmessage=({data}:MessageEvent<{phase?:string;error?:string;result?:ReplayResult}>)=>{
        if(worker.current!==job)return;
        if(data.phase)setStatus(data.phase);
        if(data.error){setError(data.error);setStatus("Replay refused or failed; no output available.");finish();}
        if(data.result){setResult(data.result);setStatus(data.result.reproduced?"Digest reproduced.":"Digest mismatch.");finish();}
      };
      job.onerror=()=>{if(worker.current!==job)return;setError("Worker or engine assets failed. Check asset availability before retrying.");setStatus("Replay failed; no output available.");finish();};
      job.postMessage(selection);
    }catch(err){worker.current?.terminate();worker.current=null;setBusy(false);setStatus("Replay refused.");setError(err instanceof Error?err.message:"Replay refused.");}
  }
  function cancel(){worker.current?.terminate();worker.current=null;setBusy(false);setResult(null);setError("");setStatus("Cancelled. No replay output available from this job.");}
  function field(key:"loaded"|"config"|"reference"|"candidate"|"suppression",label:string){return <div>
    <label className="field-label" htmlFor={`replay-${key}`}>{label}</label>
    <input key={`${selection.kind}-${key}`} id={`replay-${key}`} type="file" accept=".json,application/json" disabled={busy} onChange={e=>{
      invalidate();const file=e.target.files?.[0]??null;
      try{if(file)checkDocument(file,key==="loaded"?REPORT_LIMIT:key==="config"?CONFIG_LIMIT:CATALOGUE_LIMIT,label);setSelection(s=>({...s,[key]:file}));}
      catch(err){setSelection(s=>({...s,[key]:null}));setError(err instanceof Error?err.message:"Selection refused before reading.");}
    }}/><p>{selection[key]?.name??"No file selected"}</p>
  </div>;}
  function download(){if(!result)return;const url=URL.createObjectURL(new Blob([result.bytes as BlobPart],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="replayed.body.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  return <section aria-labelledby="replay-title">
    <div className="section-header"><div><h1 className="section-title" id="replay-title">Replay report</h1>
      <p className="section-lead">Experimental draft. Recompute a comparison from explicitly supplied exact catalogue/config bytes and compare its canonical body digest.
        A fingerprint or a match is not proof of ownership, authorship or copying. A catalogue made today says nothing about when the content existed; timestamped, signed records are M4.</p>
    </div></div>
    <div className="panel">
      <label className="field-label" htmlFor="replay-kind">Existing input format</label>
      <select className="input" id="replay-kind" disabled={busy} value={selection.kind} onChange={e=>{invalidate();setSelection({...initial,kind:e.target.value as ReplayFiles["kind"]});}}>
        <option value="body">Canonical report body (no provenance envelope)</option><option value="report">Full report document (body and provenance)</option>
      </select>
      <p>The engine strictly validates the selected format before replay. Full-report validation checks schema, body rules and provenance digest consistency; it does not authenticate the claimed producer or time. Document bytes are not compared. Body-only input must already use the canonical serialization.</p>
      {field("loaded","Existing report or canonical body")}{field("config","Comparison configuration (exact bytes)")}
      {field("reference","Reference catalogue (exact bytes)")}{field("candidate","Candidate catalogue (exact bytes)")}
      {field("suppression","Suppression catalogue (optional; required when the original used one)")}
      <p>To clear suppression, clear its file selection or change format and reselect inputs. A missing or changed dependency cannot reproduce its original input digest; the recomputed engine body may be rejected. A rejected body can itself reproduce.</p>
      <p>Limits: loaded report/body 8,388,608 bytes; each catalogue 4,194,304 bytes and 1,000 entries; config 65,536 bytes; all replay inputs together 8,388,608 bytes. Recomputed body cap 8,388,608 bytes, checked after construction. These are implementation caps, not frozen WEB.6 budgets.</p>
      <p>After engine assets load, replay runs locally in a disposable worker. This flow stores no inputs or outputs. It does not re-extract or verify original source bytes, reproduce the claimed historical build, verify signatures, establish trust or verify timestamps. Use Verify registration for the separate registration-signature flow. A failed or insufficient-evidence comparison is not proof that reuse did not occur.</p>
      <button className="btn btn-primary" type="button" disabled={busy} onClick={start}>Replay comparison</button>{" "}
      <button className="btn" type="button" disabled={!busy} onClick={cancel}>Cancel replay</button>
      <p role="status" aria-live="polite">{status}</p>{error&&<p role="alert">{error}</p>}
      {result&&<div><h2>{result.reproduced?"Digest reproduced":"Digest mismatch"}</h2>
        <p>Recomputed engine status: {result.status}. Rejection: {result.rejection??"none"}. Digest equality is separate from comparison status.</p>
        <p className="mono" style={{overflowWrap:"anywhere"}}>Validated loaded bodySha256: {result.expectedDigest}<br/>Recomputed bodySha256: {result.actualDigest}</p>
        <p>Download exact recomputed body bytes only, with no new provenance envelope. Reports can reveal filenames, digests, spans and fingerprints; inspect before sharing.</p>
        <button className="btn" type="button" onClick={download}>Download recomputed body</button>
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"25rem",overflow:"auto"}}>{result.preview}</pre>
        {result.truncated&&<p>Preview truncated to 20,000 characters. Download retains the full exact body bytes.</p>}
      </div>}
    </div>
  </section>;
}

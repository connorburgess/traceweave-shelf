"use client";
import { useRef, useState } from "react";
import { admitReplay, REPORT_LIMIT } from "@/lib/report-replay";
import type { ReplayFiles, ReplayInputCheck, ReplayInputRole, ReplayResult } from "@/lib/report-replay";
import { CATALOGUE_LIMIT, CONFIG_LIMIT, SHIPPED_COMPARISON_CONFIGS, checkDocument, configHref } from "@/lib/catalogue-compare";
import { displayFilename } from "@/lib/fingerprint";
type FileKey = Exclude<keyof ReplayFiles, "kind">;
/** About a file Shelf did not take. `count` makes a repeated refusal a new alert, so it is announced again. */
type Refusal = {message:string;name:string;count:number};
const initial:ReplayFiles={kind:"auto",loaded:null,config:null,reference:null,candidate:null,suppression:null};
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { engineWorker } from "@/lib/page-load";
import { DraftBadge, MatchingNote } from "./MatchingNote";
export function ReportReplayTab({lease}:{lease:CoreJobLease}){
  const [selection,setSelection]=useState<ReplayFiles>(initial);
  const [result,setResultState]=useState<ReplayResult|null>(null);
  const currentResult=useRef<ReplayResult|null>(null);
  function setResult(value:ReplayResult|null){currentResult.current=value;setResultState(value);}
  const {busy,startButton,cancelButton,statusMessage,status,setStatus,heartbeat,canDownload,invalidate:stop,run}=useCoreJob(lease,"Select the saved report and the files it was made from.");
  const [error,setError]=useState("");
  const [refusals,setRefusals]=useState<Partial<Record<FileKey,Refusal>>>({});
  function invalidate(){stop();setResult(null);setError("");setStatus("Inputs changed. Run a new replay.");}
  function start(){
    if(busy)return;setResult(null);setError("");
    try{
      admitReplay(selection);setStatus("Starting report replay…");
      run<ReplayResult>(()=>engineWorker("report-replay"),{...selection},value=>{
        setResult(value);setStatus(value.reproduced?"Reproduced.":"Not reproduced.");
      },message=>{setError(message);setStatus("Replay refused or failed; no output available.");});
    }catch(err){setStatus("Replay refused.");setError(err instanceof Error?err.message:"Replay refused.");}
  }
  function cancel(){stop();setResult(null);setError("");setStatus("Cancelled. No replay output available from this job.");}
  function field(key:FileKey,label:string){
    const id=`replay-${key}`;
    const refusal=refusals[key], file=selection[key];
    const limit=key==="loaded"?REPORT_LIMIT:key==="config"?CONFIG_LIMIT:CATALOGUE_LIMIT;
    function choose(file:File|null){
      if(busy)return;
      try{
        if(file)checkDocument(file,limit,label);
      }catch(err){
        // The selection did not change, so its result, download and status stay too.
        const message=err instanceof Error&&err.message?err.message:"Refused before reading.";
        setRefusals(previous=>({...previous,[key]:{message,name:file!.name,count:(previous[key]?.count??0)+1}}));
        return;
      }
      setRefusals(previous=>({...previous,[key]:undefined}));
      // Clear with nothing selected only takes the refusal away.
      if(!file&&!selection[key])return;
      invalidate();
      setSelection(s=>({...s,[key]:file}));
    }
    return <div className="replay-file">
      <label id={`${id}-label`} className="field-label" htmlFor={`${id}-choose`}>{label}</label>
      <input key={`${selection.kind}-${key}`} id={id} hidden type="file" aria-label={label}
        accept=".json,application/json" disabled={busy} onChange={e=>{
          const file=e.target.files?.[0];
          e.target.value="";
          if(file)choose(file);
        }}/>
      <div className="replay-file-row">
        <button type="button" className="btn" id={`${id}-choose`} disabled={busy}
          aria-labelledby={`${id}-action ${id}-label`}
          aria-describedby={refusal?file?`${id}-error`:`${id}-selection ${id}-error`:`${id}-selection`}
          onClick={()=>document.getElementById(id)?.click()}><span id={`${id}-action`}>Choose file</span></button>
        <span id={`${id}-selection`} aria-live="polite">
          {file?<>Selected file <bdi>{file.name}</bdi></>:"No file selected"}
        </span>
        {key==="suppression"&&(file||refusal)&&
          <button type="button" className="btn btn-ghost" disabled={busy} aria-label="Clear suppression catalogue"
            onClick={()=>{choose(null);document.getElementById(`${id}-choose`)?.focus();}}>Clear</button>}
      </div>
      {refusal&&<p key={refusal.count} className="field-error" role="alert" id={`${id}-error`}>
        <bdi>{displayFilename(refusal.name)}</bdi> was refused. {refusal.message}
        {/* The refusal names the file still selected, so the button is not described by that file twice. */}
        {file?<> Still selected: <bdi>{displayFilename(file.name)}</bdi>, chosen earlier.</>
          :key==="suppression"&&" Replay will run without this catalogue unless you choose another file."}
      </p>}
    </div>;
  }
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
          <a href={configHref(SHIPPED_COMPARISON_CONFIGS["go-tokens"])} download="comparison-config.json">download the comparison configuration (Go)</a>.
          Fingerprint&rsquo;s &ldquo;exact configuration&rdquo; file is the extraction configuration, not this one.</li>
        <li><strong>The reference and candidate catalogues</strong> that were compared, from Fingerprint.</li>
        <li><strong>A suppression catalogue</strong>, only if the original comparison used one.</li>
      </ul>
      <p className="field-hint">Shelf tells a report body (as downloaded from Shelf) from a full report (body and provenance) by itself. Reports and catalogues up to 4 MB each, configuration up to 64 KB. Choosing a new file replaces the previous one. If Shelf refuses the new file, it keeps the previous one and any result made from it.</p>
      {field("loaded","Saved report (report body or full report)")}{field("config","Comparison configuration (exact bytes)")}
      {field("reference","Reference catalogue (exact bytes)")}{field("candidate","Candidate catalogue (exact bytes)")}
      {field("suppression","Suppression catalogue (optional; required when the original used one)")}
      <p className="field-hint">If any file differs from the original, the result will not reproduce. Replay runs in this browser and stores nothing. It does not check signatures, who made the report, or when; for registrations, use Verify registration.</p>
      <button ref={startButton} className="btn btn-primary" type="button" disabled={busy} onClick={start}>Replay comparison</button>{" "}
      {busy&&<button ref={cancelButton} className="btn" type="button" onClick={cancel}>Cancel replay</button>}
      <p ref={statusMessage} tabIndex={-1} role="status" aria-live="polite">{status}</p><p aria-live="off">{heartbeat}</p>{error&&<p role="alert">{error}</p>}
      {result&&<div>
        <h2>{result.reproduced?"Reproduced: these files give exactly the same report ✓":"Not reproduced: these files give a different report"}</h2>
        {!result.reproduced&&<MismatchExplanation checks={result.inputChecks} names={{config:selection.config?.name,reference:selection.reference?.name,candidate:selection.candidate?.name,suppression:selection.suppression?.name}} />}
        <p>Reproducing a report is separate from what the comparison found. The recomputed comparison status is {result.status}{result.rejection?<> (reason code <code>{result.rejection}</code>)</>:null}.</p>
        <p>Download exact recomputed body bytes only, with no new provenance envelope. Reports can reveal filenames, digests, match counts and matching locations; inspect before sharing.</p>
        <button className="btn" type="button" onClick={download}>Download recomputed body</button>
        <details className="verification-details" style={{ marginTop: "1rem" }}>
          <summary>Technical details</summary>
          <p>Saved report format: {result.kind==="report"?"full report (body and provenance)":"report body"}. Recomputed engine status: {result.status}. Rejection: {result.rejection??"none"}.</p>
          <p className="mono" style={{overflowWrap:"anywhere"}}>Validated loaded bodySha256: {result.expectedDigest}<br/>Recomputed bodySha256: {result.actualDigest}</p>
          {result.inputChecks&&<ul className="mono" style={{overflowWrap:"anywhere",fontSize:"0.8rem"}}>{result.inputChecks.map(c=><li key={c.role}>{ROLE_WORDS[c.role]}: recorded {c.recorded}, supplied {c.supplied}{c.matches?" (same)":" (different)"}</li>)}</ul>}
          <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"25rem",overflow:"auto"}}>{result.preview}</pre>
          {result.truncated&&<p>Preview truncated to 20,000 characters. Download retains the full exact body bytes.</p>}
        </details>
      </div>}
    </div>
    <MatchingNote docsHref="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/report-replay-flow.md" docsLabel="Replay report docs on GitHub" bodyBytes />
  </section>;
}

const ROLE_WORDS:Record<ReplayInputRole,string>={config:"Comparison configuration",reference:"Reference catalogue",candidate:"Candidate catalogue",suppression:"Suppression catalogue"};
/** P1: name each supplied file whose SHA-256 differs from the input digest the saved report records. */
function MismatchExplanation({checks,names}:{checks?:ReplayInputCheck[];names:Partial<Record<ReplayInputRole,string>>}){
  if(!checks)return <p><strong>At least one file differs from the original, or the report was changed.</strong></p>;
  const differing=checks.filter(c=>!c.matches);
  if(!differing.length)return <p><strong>Every file you supplied is the one the report records, so the saved report itself doesn&rsquo;t match what they produce: it may have been edited, or made by a different engine version.</strong></p>;
  return <ul>{differing.map(c=><li key={c.role}><strong>{explain(c,names[c.role])}</strong></li>)}</ul>;
}
function explain(c:ReplayInputCheck,name?:string){
  const label=ROLE_WORDS[c.role],file=name?` (${name})`:"";
  if(c.supplied==="none")return `${label}: the report was made with one, and none was supplied.`;
  if(c.recorded==="none")return `${label}${file}: the report was made without one, but one was supplied.`;
  if(c.matchesRecordedRole)return `${label}${file} isn’t the one the report was made from. It matches the report’s ${ROLE_WORDS[c.matchesRecordedRole].toLowerCase()}: were they swapped?`;
  return `${label}${file} isn’t the one the report was made from.`;
}

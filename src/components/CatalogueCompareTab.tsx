"use client";
import { useEffect, useRef, useState } from "react";
import { admitComparison, admitCandidateSourceMetadata, catalogueProfileFromTail, checkDocument, CONFIG_LIMIT, CATALOGUE_LIMIT, PROFILE_TAIL_BYTES, SHIPPED_COMPARISON_CONFIGS } from "@/lib/catalogue-compare";
import type { CatalogueProfile, CompareFiles, CatalogueComparisonResult } from "@/lib/catalogue-compare";
import { afterRefusedSources, displayFilename } from "@/lib/fingerprint";
import { outcomeWords, rejectionHint } from "@/lib/report-summary";
const empty: CompareFiles = {mode:"catalogues",reference:null,candidate:null,comparisonConfig:null,extractionConfig:null,sources:[]};
type DocumentKey = "reference"|"candidate"|"comparisonConfig"|"extractionConfig";
/** About files Shelf did not take. `count` makes a repeated refusal a new alert, so it is announced again. */
type Refusal = {message:string;names:string[];count:number};
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { DraftBadge, MatchingNote } from "./MatchingNote";
/** The refusal names the file still selected, so the button is not described by that file twice. */
const describedBy = (id:string,refused:boolean,kept:boolean) => refused?kept?`${id}-error`:`${id}-selection ${id}-error`:`${id}-selection`;
const ROW_HEADER = { textTransform: "none", fontFamily: "inherit", fontSize: "inherit", letterSpacing: 0, background: "transparent", color: "inherit", fontWeight: 500 } as const;
const GO_CONFIG = SHIPPED_COMPARISON_CONFIGS["go-tokens"];
export function CatalogueCompareTab({lease}:{lease:CoreJobLease}) {
  const [selection,setSelection] = useState<CompareFiles>(empty);
  const [result,setResultState] = useState<CatalogueComparisonResult|null>(null);
  const currentResult=useRef<CatalogueComparisonResult|null>(null);
  function setResult(value:CatalogueComparisonResult|null){currentResult.current=value;setResultState(value);}
  const {busy,startButton,cancelButton,statusMessage,status,setStatus,heartbeat,canDownload,invalidate:stop,run}=useCoreJob(lease,"Select the catalogues to compare.");
  const [error,setError] = useState("");
  const [refusals,setRefusals]=useState<Partial<Record<DocumentKey|"sources",Refusal>>>({});
  // K1: the reference catalogue's profile picks Shelf's shipped comparison configuration, if there is one.
  const [profile,setProfile]=useState<CatalogueProfile>({state:"none"});
  const [shippedConfig,setShippedConfig]=useState<File|null>(null);
  const [shippedConfigError,setShippedConfigError]=useState(false);
  const profileRequest=useRef(0);
  useEffect(()=>()=>{profileRequest.current++;},[]);
  function resetProfile(){profileRequest.current++;setProfile({state:"none"});setShippedConfig(null);setShippedConfigError(false);}
  async function detectProfile(file:File){
    const request=++profileRequest.current;
    let found:CatalogueProfile={state:"unknown"};
    try{found=catalogueProfileFromTail(await file.slice(Math.max(0,file.size-PROFILE_TAIL_BYTES)).text());}catch{found={state:"unknown"};}
    if(request!==profileRequest.current)return;
    setProfile(found);
    if(found.state!=="known"||!found.shippedConfig)return;
    try{
      const response=await fetch(found.shippedConfig);
      if(!response.ok)throw new Error("unavailable");
      const bytes=await response.arrayBuffer();
      if(request!==profileRequest.current)return;
      setShippedConfig(new File([bytes],"comparison-config.json",{type:"application/json"}));
    }catch{if(request===profileRequest.current)setShippedConfigError(true);}
  }
  function invalidate() {stop();setResult(null);setError("");setStatus("Inputs changed. Run a new comparison.");}
  /** The selection did not change, so its result, downloads and status stay too. */
  function refuse(key:DocumentKey|"sources",err:unknown,files:File[]){
    const message=err instanceof Error&&err.message?err.message:"Refused before reading.";
    setRefusals(previous=>({...previous,[key]:{message,names:files.map(f=>f.name),count:(previous[key]?.count??0)+1}}));
  }
  function selectDocument(key:DocumentKey, label:string, file:File|null) {
    if (busy) return;
    try {if(file) checkDocument(file,key.includes("Config")?CONFIG_LIMIT:CATALOGUE_LIMIT,label);}
    catch(err) {refuse(key,err,[file!]);return;}
    setRefusals(previous=>({...previous,[key]:undefined}));
    // Clear with nothing selected only takes the refusal away.
    if(!file&&!selection[key])return;
    invalidate();
    setSelection(s=>({...s,[key]:file}));
    if(key==="reference"){resetProfile();if(file)void detectProfile(file);}
  }
  function selectSources(files:File[]) {
    if (busy) return;
    try {admitCandidateSourceMetadata(files);}
    catch(err) {refuse("sources",err,files);return;}
    setRefusals(previous=>({...previous,sources:undefined}));
    invalidate();
    setSelection(s=>({...s,sources:files}));
  }
  const ownConfig=selection.comparisonConfig;
  const comparisonConfig=ownConfig??shippedConfig;
  const unavailable=profile.state==="known"&&!profile.shippedConfig&&!ownConfig;
  function start() {
    if(busy)return;setResult(null);setError("");
    if(unavailable){setError(`Comparison for ${profile.label} catalogues isn’t available in Shelf yet. Shelf only has a comparison configuration for Go so far.`);setStatus("Comparison not started.");return;}
    const files={...selection,comparisonConfig,sources:[...selection.sources]};
    try {
      admitComparison(files);setStatus("Starting catalogue comparison…");
      run<CatalogueComparisonResult>(()=>new Worker(new URL("../workers/catalogue-compare.worker.ts",import.meta.url),{type:"module"}),files,value=>{
        setResult(value);setStatus(value.status==="rejected"?"Engine rejected the comparison. The report records that rejection.":"Report ready. Inspect outcomes before using it.");
      },message=>{setError(message);setStatus("Comparison failed; no output available.");});
    }catch(err){setError(err instanceof Error?err.message:"Comparison refused.");setStatus("Comparison refused.");}
  }
  function cancel(){stop();setResult(null);setStatus("Cancelled. No report is available from this job.");}
  function download(value:CatalogueComparisonResult,bytes:Uint8Array,name:string){if(!canDownload() || currentResult.current!==value)return;const url=URL.createObjectURL(new Blob([bytes as BlobPart],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function field(key:DocumentKey,label:string){
    const id=`catalogue-${key}`, file=selection[key], refusal=refusals[key];
    return <div className="catalogue-file">
      <label id={`${id}-label`} className="field-label" htmlFor={`${id}-choose`}>{label}</label>
      <input key={`${selection.mode}-${key}`} id={id} hidden type="file" aria-label={label} accept=".json,application/json" disabled={busy} onChange={e=>{
        const chosen=e.target.files?.[0];
        // Reset so choosing the same file again still fires a change.
        e.target.value="";
        if(chosen)selectDocument(key,label,chosen);
      }} />
      <div className="catalogue-file-row">
        <button type="button" className="btn" id={`${id}-choose`} disabled={busy}
          aria-labelledby={`${id}-action ${id}-label`}
          aria-describedby={describedBy(id,!!refusal,!!file)}
          onClick={()=>document.getElementById(id)?.click()}><span id={`${id}-action`}>Choose file</span></button>
        <span id={`${id}-selection`} aria-live="polite">{file?<>Selected file <bdi>{file.name}</bdi></>:"No file selected"}</span>
        {key==="comparisonConfig"&&(file||refusal)&&<button type="button" className="btn btn-ghost" disabled={busy} aria-label="Clear comparison configuration"
          onClick={()=>{selectDocument(key,label,null);document.getElementById(`${id}-choose`)?.focus();}}>Clear</button>}
      </div>
      {refusal&&<p key={refusal.count} className="field-error" role="alert" id={`${id}-error`}>
        <bdi>{displayFilename(refusal.names[0])}</bdi> was refused. {refusal.message}
        {file?<> Still selected: <bdi>{displayFilename(file.name)}</bdi>, chosen earlier.</>:key==="comparisonConfig"&&` ${configAfterRefusal()}`}
      </p>}
    </div>;
  }
  /** Same design as field(), for several files. The list holds only files Shelf accepted. */
  function sourcesField(){
    const id="catalogue-sources", files=selection.sources, refusal=refusals.sources;
    return <div className="catalogue-file">
      <label id={`${id}-label`} className="field-label" htmlFor={`${id}-choose`}>Candidate source files (one profile; unique filenames)</label>
      <input id={id} hidden type="file" multiple aria-label="Candidate source files" disabled={busy} onChange={e=>{
        const chosen=Array.from(e.target.files??[]);
        // Reset so choosing the same files again still fires a change.
        e.target.value="";
        if(chosen.length)selectSources(chosen);
      }} />
      <div className="catalogue-file-row">
        <button type="button" className="btn" id={`${id}-choose`} disabled={busy}
          aria-labelledby={`${id}-action ${id}-label`}
          aria-describedby={describedBy(id,!!refusal,files.length>0)}
          onClick={()=>document.getElementById(id)?.click()}><span id={`${id}-action`}>Choose files</span></button>
        <span id={`${id}-selection`} aria-live="polite">{files.length?`${files.length} ${files.length===1?"file":"files"} selected`:"No files selected"}</span>
      </div>
      {refusal&&<p key={refusal.count} className="field-error" role="alert" id={`${id}-error`}>
        {refusal.message}{afterRefusedSources(refusal.message,refusal.names,files.map(f=>f.name))}
      </p>}
      {files.length>0&&<ul>{files.map(f=><li key={f.name}>{f.name} — {f.size} bytes</li>)}</ul>}
    </div>;
  }
  /** With no custom configuration, Shelf falls back to the one it ships for the reference profile, if any. */
  function configAfterRefusal(){
    if(profile.state==="none")return "Unless you choose another file, Shelf will use its own configuration if it has one for the reference catalogue\u2019s profile.";
    if(profile.state==="known"&&profile.shippedConfig&&!shippedConfigError)return `Shelf\u2019s comparison configuration for ${profile.label} will be used unless you choose another file.`;
    return "Shelf has no configuration to use instead, so choose another file before comparing.";
  }
  function configNote(){
    if(ownConfig)return <p>Using your comparison configuration: {ownConfig.name}.</p>;
    if(profile.state==="none")return <p className="field-hint">Shelf picks the comparison configuration from the reference catalogue&rsquo;s profile. Today it has one for Go only.</p>;
    if(profile.state==="unknown")return <p>Shelf couldn&rsquo;t read the profile of this reference catalogue, so it can&rsquo;t pick a comparison configuration. Add one under &ldquo;Advanced&rdquo; below.</p>;
    if(!profile.shippedConfig)return <p role="note" className="catalogue-unavailable"><strong>Comparison for {profile.label} catalogues isn&rsquo;t available in Shelf yet.</strong>{" "}Shelf only has a comparison configuration for Go so far. If you have a comparison configuration made for this profile, add it under &ldquo;Advanced&rdquo; below.</p>;
    if(shippedConfigError)return <p>Shelf couldn&rsquo;t load its comparison configuration for {profile.label}. Reload the page, or add one under &ldquo;Advanced&rdquo; below.</p>;
    return <p>Using Shelf&rsquo;s comparison configuration for {profile.label}, picked from the reference catalogue{shippedConfig?"":" (loading…)"}.{" "}
      <a href={profile.shippedConfig} download="comparison-config.json">Download it</a> to keep with the report.</p>;
  }
  const summary=result?.summary;
  return <section aria-labelledby="catalogue-comparison-title">
    <div className="section-header"><div><h1 id="catalogue-comparison-title" className="section-title">Catalogue comparison<DraftBadge /></h1>
      <p className="section-lead">Compare two catalogues from Fingerprint, or a catalogue and a set of source files, without sharing the files themselves.</p>
    </div></div>
    <div className="panel">
      <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Files you need</h2>
      <ul style={{ fontSize: "0.88rem" }}>
        <li><strong>Reference catalogue</strong>: a catalogue from Fingerprint (&ldquo;Download catalogue&rdquo;).</li>
        <li><strong>Candidate</strong>: either a second catalogue from Fingerprint, or the candidate source files plus the extraction configuration they should be fingerprinted with (Fingerprint&rsquo;s &ldquo;Download exact configuration&rdquo;).</li>
        <li><strong>Comparison configuration</strong>: tells the engine how to compare. Shelf picks it for Go catalogues; other profiles aren&rsquo;t available in Shelf yet.</li>
      </ul>
      <label className="field-label" htmlFor="catalogue-path">What are you comparing?</label>
      <select id="catalogue-path" className="input" disabled={busy} value={selection.mode} onChange={e=>{invalidate();resetProfile();setRefusals({});setSelection({...empty,mode:e.target.value as CompareFiles["mode"]});setStatus("Comparison type changed. Select the files again.");}}>
        <option value="catalogues">Two catalogues</option><option value="sources">Catalogue and source files</option>
      </select>
      <p className="field-hint">Catalogues up to 4 MB, configurations up to 64 KB, up to 32 source files of 1 MB each. Choosing a new catalogue, configuration or set of source files replaces the previous one. If Shelf refuses the new one, it keeps the previous one and any result made from it.</p>
      {field("reference","Reference catalogue")}
      {configNote()}
      {selection.mode==="catalogues"?field("candidate","Candidate catalogue"):<>
        {field("extractionConfig","Candidate extraction configuration (exact bytes)")}
        {sourcesField()}
      </>}
      <details className="verification-details" style={{ marginBottom: "1rem" }}>
        <summary>Advanced: use your own comparison configuration</summary>
        <p className="field-hint">Replaces the one Shelf picks. Fingerprint&rsquo;s &ldquo;exact configuration&rdquo; file is the extraction configuration, not a comparison configuration. Shelf&rsquo;s Go one:{" "}
          <a href={GO_CONFIG} download="comparison-config.json">download the comparison configuration (Go)</a>.</p>
        {field("comparisonConfig","Comparison configuration (exact bytes)")}
      </details>
      <p className="field-hint">Files are used exactly as given and compared in this browser; nothing is stored. A configuration that needs a suppression catalogue is rejected here. Downloads may reveal filenames, digests, spans and fingerprints, so check them before sharing.</p>
      <button ref={startButton} type="button" className="btn btn-primary" disabled={busy} onClick={start}>Compare catalogue inputs</button>{" "}
      {busy&&<button ref={cancelButton} type="button" className="btn" onClick={cancel}>Cancel catalogue comparison</button>}
      <p ref={statusMessage} tabIndex={-1} role="status" aria-live="polite">{status}</p><p aria-live="off">{heartbeat}</p>{error&&<p role="alert">{error}</p>}
      {result&&<div>
        {result.status==="rejected"?<>
          <h2>The engine could not compare these files</h2>
          {rejectionHint(result.rejection?{code:result.rejection,side:result.rejectionSide}:undefined)&&<p>{rejectionHint({code:result.rejection!,side:result.rejectionSide})}</p>}
          <p>Reason code from the engine: <code>{result.rejection??"none"}</code>{result.rejectionSide?<> (file: <code>{result.rejectionSide}</code>)</>:null}.</p>
        </>:<>
          <h2>Comparison done: {result.pairCount} {result.pairCount===1?"pair":"pairs"} compared</h2>
          {summary&&summary.rows.length>0&&<p className="field-hint">Each row is one fingerprint channel for one pair. Numbers are copied from the report as the engine gave them.</p>}
          {summary&&summary.rows.length>0&&<div className="table-scroll" role="region" aria-label="Pairs compared" tabIndex={0}>
            <table className="ledger-table">
              <thead><tr><th scope="col">Candidate ↔ reference</th><th scope="col">Channel</th><th scope="col">Engine outcome</th><th scope="col">Candidate fingerprints also in the reference</th><th scope="col">Passages</th></tr></thead>
              <tbody>{summary.rows.flatMap((row,i)=>row.modes.length?row.modes.map((m,j)=><tr key={`${i}-${m.mode}`}>
                {j===0&&<th scope="row" rowSpan={row.modes.length} style={ROW_HEADER}>{row.candidate} ↔ {row.reference}</th>}
                <td>{m.mode}</td><td>{outcomeWords(m.code)||m.code} <span className="field-hint">({m.code})</span></td>
                <td>{m.shared?`${m.shared.numerator} of ${m.shared.denominator}`:"—"}</td><td>{m.passages??"—"}</td>
              </tr>):[<tr key={`${i}-pair`}>
                <th scope="row" style={ROW_HEADER}>{row.candidate} ↔ {row.reference}</th>
                <td>—</td><td>{outcomeWords(row.code??"")||row.code||row.status} <span className="field-hint">({row.code||row.status})</span></td><td>—</td><td>—</td>
              </tr>])}</tbody>
            </table>
          </div>}
          {summary&&summary.rows.length<summary.pairCount&&<p className="field-hint">Showing the first {summary.rows.length} of {summary.pairCount} pairs. The report lists all of them.</p>}
        </>}
        <p>To re-check this report later in Replay report, keep the report, the comparison configuration, the reference catalogue and the candidate catalogue{selection.mode==="sources"?" (Shelf built it from your source files: download it below)":""}.</p>
        <button type="button" className="btn" onClick={()=>download(result,result.bytes,"comparison.body.json")}>Download report</button>{" "}
        {result.candidateCatalogue&&<button type="button" className="btn" style={{whiteSpace:"normal"}} onClick={()=>download(result,result.candidateCatalogue!,"candidate.catalogue.json")}>Download candidate fingerprint file (needed to re-check this report)</button>}
        <details className="verification-details" style={{ marginTop: "1rem" }}>
          <summary>Technical details</summary>
          <p>Status: {result.status}. Rejection: {result.rejection??"none"}. Pairs: {result.pairCount}.</p>
          <p className="mono" style={{overflowWrap:"anywhere"}}>bodySha256: {result.bodySha256}</p>
          <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"25rem",overflow:"auto"}}>{result.preview}</pre>
          {result.truncated&&<p>Preview truncated to 20,000 characters. The download retains the full exact body bytes.</p>}
        </details>
      </div>}
    </div>
    <MatchingNote docsHref="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/catalogue-compare-flow.md" docsLabel="Catalogue comparison docs on GitHub" bodyBytes />
  </section>;
}

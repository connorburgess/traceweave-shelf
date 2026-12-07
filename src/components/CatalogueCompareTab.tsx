"use client";
import { useRef, useState } from "react";
import { admitComparison, admitCandidateSourceMetadata, checkDocument, CONFIG_LIMIT, CATALOGUE_LIMIT } from "@/lib/catalogue-compare";
import type { CompareFiles, CatalogueComparisonResult } from "@/lib/catalogue-compare";
const empty: CompareFiles = {mode:"catalogues",reference:null,candidate:null,comparisonConfig:null,extractionConfig:null,sources:[]};
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { DraftBadge, MatchingNote } from "./MatchingNote";
export function CatalogueCompareTab({lease}:{lease:CoreJobLease}) {
  const [selection,setSelection] = useState<CompareFiles>(empty);
  const [result,setResultState] = useState<CatalogueComparisonResult|null>(null);
  const currentResult=useRef<CatalogueComparisonResult|null>(null);
  function setResult(value:CatalogueComparisonResult|null){currentResult.current=value;setResultState(value);}
  const {busy,status,setStatus,heartbeat,canDownload,invalidate:stop,run}=useCoreJob(lease,"Select comparison configuration and inputs.");
  const [error,setError] = useState("");
  function invalidate() {stop();setResult(null);setError("");setStatus("Inputs changed. Run a new comparison.");}
  function selectDocument(key:"reference"|"candidate"|"comparisonConfig"|"extractionConfig", file:File|null) {
    if (busy) return;
    invalidate();
    try {if(file) checkDocument(file,key.includes("Config")?CONFIG_LIMIT:CATALOGUE_LIMIT,key);setSelection(s=>({...s,[key]:file}));}
    catch(err) {setSelection(s=>({...s,[key]:null}));setError(err instanceof Error?err.message:"File selection refused.");}
  }
  function start() {
    if(busy)return;setResult(null);setError("");
    try {
      admitComparison(selection);setStatus("Starting catalogue comparison…");
      run<CatalogueComparisonResult>(()=>new Worker(new URL("../workers/catalogue-compare.worker.ts",import.meta.url),{type:"module"}),{...selection,sources:[...selection.sources]},value=>{
        setResult(value);setStatus(value.status==="rejected"?"Engine rejected the comparison. The downloadable body records that rejection.":"Report body ready. Inspect outcomes before using it.");
      },message=>{setError(message);setStatus("Comparison failed; no output available.");});
    }catch(err){setError(err instanceof Error?err.message:"Comparison refused.");setStatus("Comparison refused.");}
  }
  function cancel(){stop();setResult(null);setStatus("Cancelled. No report body is available from this job.");}
  function download(value:CatalogueComparisonResult,bytes:Uint8Array,name:string){if(!canDownload() || currentResult.current!==value)return;const url=URL.createObjectURL(new Blob([bytes as BlobPart],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function field(key:"reference"|"candidate"|"comparisonConfig"|"extractionConfig",label:string){return <div>
    <label className="field-label" htmlFor={`catalogue-${key}`}>{label}</label>
    <input key={`${selection.mode}-${key}`} id={`catalogue-${key}`} type="file" accept=".json,application/json" disabled={busy} onChange={e=>selectDocument(key,e.target.files?.[0]??null)} />
    <p>{selection[key]?.name??"No file selected"}</p>
  </div>;}
  return <section aria-labelledby="catalogue-comparison-title">
    <div className="section-header"><div><h1 id="catalogue-comparison-title" className="section-title">Catalogue comparison<DraftBadge /></h1>
      <p className="section-lead">Compare two catalogues from Fingerprint, or a catalogue and a set of source files, without sharing the files themselves.</p>
    </div></div>
    <div className="panel">
      <h2 style={{ marginTop: 0, fontSize: "1rem" }}>Files you need</h2>
      <ul style={{ fontSize: "0.88rem" }}>
        <li><strong>Comparison configuration</strong>: tells the engine how to compare. For Go-profile code, Shelf ships one you can use:{" "}
          <a href="/testing-fixtures/config/comparison-config.json" download="comparison-config.json">download the comparison configuration (Go)</a>.
          Fingerprint&rsquo;s &ldquo;exact configuration&rdquo; file is the extraction configuration, not this one.</li>
        <li><strong>Reference catalogue</strong>: a catalogue from Fingerprint (&ldquo;Download catalogue&rdquo;).</li>
        <li><strong>Candidate</strong>: either a second catalogue from Fingerprint, or the candidate source files plus the extraction configuration they should be fingerprinted with (Fingerprint&rsquo;s &ldquo;Download exact configuration&rdquo;).</li>
      </ul>
      <label className="field-label" htmlFor="catalogue-path">What are you comparing?</label>
      <select id="catalogue-path" className="input" disabled={busy} value={selection.mode} onChange={e=>{invalidate();setSelection({...empty,mode:e.target.value as CompareFiles["mode"]});}}>
        <option value="catalogues">Two catalogues</option><option value="sources">Catalogue and source files</option>
      </select>
      <p className="field-hint">Catalogues up to 4 MB, configurations up to 64 KB, up to 32 source files of 1 MB each.</p>
      {field("comparisonConfig","Comparison configuration (exact bytes)")}
      {field("reference","Reference catalogue")}
      {selection.mode==="catalogues"?field("candidate","Candidate catalogue"):<>
        {field("extractionConfig","Candidate extraction configuration (exact bytes)")}
        <label className="field-label" htmlFor="catalogue-sources">Candidate source files (one profile; unique filenames)</label>
        <input id="catalogue-sources" type="file" multiple disabled={busy} onChange={e=>{
          invalidate();const files=Array.from(e.target.files??[]);
          try {admitCandidateSourceMetadata(files);setSelection(s=>({...s,sources:files}));}
          catch(err){setSelection(s=>({...s,sources:[]}));setError(err instanceof Error?err.message:"Source selection refused before reading.");}
        }}/><ul>{selection.sources.map(f=><li key={f.name}>{f.name} — {f.size} bytes</li>)}</ul>
      </>}
      <p className="field-hint">Files are used exactly as given and compared in this browser; nothing is stored. A configuration that needs a suppression catalogue is rejected here. Downloads may reveal filenames, digests, spans and fingerprints, so check them before sharing.</p>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={start}>Compare catalogue inputs</button>{" "}
      {busy&&<button type="button" className="btn" onClick={cancel}>Cancel catalogue comparison</button>}
      <p role="status" aria-live="polite">{status}</p><p aria-live="off">{heartbeat}</p>{error&&<p role="alert">{error}</p>}
      {result&&<div><h2>{result.status==="rejected"?"The engine could not compare these files":`Comparison done: ${result.pairCount} ${result.pairCount===1?"pair":"pairs"} compared`}</h2>
        <p>{result.status==="rejected"?"The reason code is below. Check that the first file is a comparison configuration, not Fingerprint’s extraction configuration.":"The report body lists, for each pair, which passages were found. Download it to keep it, or to check it later in Replay report."}</p>
        <p>Status: {result.status}. Rejection: {result.rejection??"none"}. Pairs: {result.pairCount}.</p>
        <button type="button" className="btn" onClick={()=>download(result,result.bytes,"comparison.body.json")}>Download canonical report body</button>{" "}
        {result.candidateCatalogue&&<button type="button" className="btn" onClick={()=>download(result,result.candidateCatalogue!,"candidate.catalogue.json")}>Download built candidate catalogue</button>}
        <p className="mono" style={{overflowWrap:"anywhere"}}>bodySha256: {result.bodySha256}</p>
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"25rem",overflow:"auto"}}>{result.preview}</pre>
        {result.truncated&&<p>Preview truncated to 20,000 characters. The download retains the full exact body bytes.</p>}
      </div>}
    </div>
    <MatchingNote docsHref="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/catalogue-compare-flow.md" docsLabel="Catalogue comparison docs on GitHub" bodyBytes />
  </section>;
}

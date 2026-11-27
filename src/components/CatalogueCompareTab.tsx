"use client";
import { useEffect, useRef, useState } from "react";
import { admitComparison, admitCandidateSourceMetadata, checkDocument, CONFIG_LIMIT, CATALOGUE_LIMIT } from "@/lib/catalogue-compare";
import type { CompareFiles, CatalogueComparisonResult } from "@/lib/catalogue-compare";
const empty: CompareFiles = {mode:"catalogues",reference:null,candidate:null,comparisonConfig:null,extractionConfig:null,sources:[]};
export function CatalogueCompareTab() {
  const [selection,setSelection] = useState<CompareFiles>(empty);
  const [result,setResult] = useState<CatalogueComparisonResult|null>(null);
  const [status,setStatus] = useState("Select comparison configuration and inputs.");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const worker = useRef<Worker|null>(null);
  useEffect(()=>()=>{worker.current?.terminate();worker.current=null;},[]);
  function invalidate() {setResult(null);setError("");setStatus("Inputs changed. Run a new comparison.");}
  function selectDocument(key:"reference"|"candidate"|"comparisonConfig"|"extractionConfig", file:File|null) {
    if (busy) return;
    invalidate();
    try {if(file) checkDocument(file,key.includes("Config")?CONFIG_LIMIT:CATALOGUE_LIMIT,key);setSelection(s=>({...s,[key]:file}));}
    catch(err) {setSelection(s=>({...s,[key]:null}));setError(err instanceof Error?err.message:"File selection refused.");}
  }
  function start() {
    if(worker.current) return;
    setResult(null);setError("");
    try {
      admitComparison(selection);
      const job=new Worker(new URL("../workers/catalogue-compare.worker.ts",import.meta.url),{type:"module"});
      worker.current=job;setBusy(true);setStatus("Starting catalogue comparison…");
      const finish=()=>{job.terminate();worker.current=null;setBusy(false);};
      job.onmessage=({data}:MessageEvent<{phase?:string;error?:string;result?:CatalogueComparisonResult}>)=>{
        if(worker.current!==job)return;
        if(data.phase)setStatus(data.phase);
        if(data.error){setError(data.error);setStatus("Comparison failed; no output available.");finish();}
        if(data.result){setResult(data.result);setStatus(data.result.status==="rejected"?"Engine rejected the comparison. The downloadable body records that rejection.":"Report body ready. Inspect outcomes before using it.");finish();}
      };
      job.onerror=()=>{if(worker.current!==job)return;setError("Worker or engine assets failed; no output available. Check asset availability before retrying.");setStatus("Comparison failed.");finish();};
      job.postMessage(selection);
    } catch(err) {worker.current?.terminate();worker.current=null;setBusy(false);setError(err instanceof Error?err.message:"Comparison refused.");setStatus("Comparison refused.");}
  }
  function cancel(){worker.current?.terminate();worker.current=null;setBusy(false);setResult(null);setStatus("Cancelled. No report body is available from this job.");}
  function download(bytes:Uint8Array,name:string){const url=URL.createObjectURL(new Blob([bytes as BlobPart],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  function field(key:"reference"|"candidate"|"comparisonConfig"|"extractionConfig",label:string){return <div>
    <label className="field-label" htmlFor={`catalogue-${key}`}>{label}</label>
    <input key={`${selection.mode}-${key}`} id={`catalogue-${key}`} type="file" accept=".json,application/json" disabled={busy} onChange={e=>selectDocument(key,e.target.files?.[0]??null)} />
    <p>{selection[key]?.name??"No file selected"}</p>
  </div>;}
  return <section aria-labelledby="catalogue-comparison-title">
    <div className="section-header"><div><h1 id="catalogue-comparison-title" className="section-title">Catalogue comparison</h1>
      <p className="section-lead">Experimental draft. Compare two catalogues, or a reference catalogue and candidate source files.
      A fingerprint or a match is not proof of ownership, authorship or copying. A catalogue made today says nothing about when the content existed; timestamped, signed records are M4.</p>
    </div></div>
    <div className="panel">
      <label className="field-label" htmlFor="catalogue-path">Comparison input path</label>
      <select id="catalogue-path" className="input" disabled={busy} value={selection.mode} onChange={e=>{invalidate();setSelection({...empty,mode:e.target.value as CompareFiles["mode"]});}}>
        <option value="catalogues">Two catalogues</option><option value="sources">Catalogue and source files</option>
      </select>
      <p>Limits: 4,194,304 bytes and 1,000 entries per catalogue; 65,536 bytes per configuration;
        1,048,576 bytes per source or the lower selected config cap; 32 source files;
        8,388,608 combined input bytes including configs and source IDs. Output limit: 8,388,608 bytes, checked after construction.
        These are implementation limits, not frozen WEB.6 budgets.</p>
      {field("comparisonConfig","Comparison configuration (exact bytes)")}
      {field("reference","Reference catalogue")}
      {selection.mode==="catalogues"?field("candidate","Candidate catalogue"):<>
        {field("extractionConfig","Candidate extraction configuration (exact bytes)")}
        <label className="field-label" htmlFor="catalogue-sources">Candidate source files (one supported profile, IDs are unique plain filenames)</label>
        <input id="catalogue-sources" type="file" multiple disabled={busy} onChange={e=>{
          invalidate();const files=Array.from(e.target.files??[]);
          try {admitCandidateSourceMetadata(files);setSelection(s=>({...s,sources:files}));}
          catch(err){setSelection(s=>({...s,sources:[]}));setError(err instanceof Error?err.message:"Source selection refused before reading.");}
        }}/><ul>{selection.sources.map(f=><li key={f.name}>{f.name} — {f.size} bytes</li>)}</ul>
      </>}
      <p>Only the five existing frozen source profiles are supported. No config rewriting or profile inference occurs.
        This flow accepts no suppression catalogue; a config requiring one yields the engine’s rejection.
        After assets load, computation is local in a disposable worker. No inputs or outputs are stored by this flow.
        Downloads may reveal filenames, digests, spans and fingerprints. Inspect before sharing.</p>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={start}>Compare catalogue inputs</button>{" "}
      <button type="button" className="btn" disabled={!busy} onClick={cancel}>Cancel catalogue comparison</button>
      <p role="status" aria-live="polite">{status}</p>{error&&<p role="alert">{error}</p>}
      {result&&<div><h2>Canonical report body</h2>
        <p>Status: {result.status}. Rejection: {result.rejection??"none"}. Pairs: {result.pairCount}.</p>
        <p className="mono" style={{overflowWrap:"anywhere"}}>bodySha256: {result.bodySha256}</p>
        <p>Body bytes only, not a signed or timestamped record. The pinned WASM API provides no full report provenance-envelope constructor.
          A failed or insufficient-evidence comparison is not proof that reuse did not occur.</p>
        <button type="button" className="btn" onClick={()=>download(result.bytes,"comparison.body.json")}>Download canonical report body</button>{" "}
        {result.candidateCatalogue&&<button type="button" className="btn" onClick={()=>download(result.candidateCatalogue!,"candidate.catalogue.json")}>Download built candidate catalogue</button>}
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"25rem",overflow:"auto"}}>{result.preview}</pre>
        {result.truncated&&<p>Preview truncated to 20,000 characters. The download retains the full exact body bytes.</p>}
      </div>}
    </div>
  </section>;
}

"use client";
import { useEffect, useRef, useState } from "react";
import recipes from "../../public/testing-fixtures/recipes.json";
import expected from "../../public/testing-fixtures/expected.json";
import { highlightedSegments, TEST_SOURCE_LIMIT } from "@/lib/testing-page";
import type { TestingResult, TestingRegion } from "@/lib/testing-page";
import type { NamedOperation } from "@/lib/testing-operations";
import styles from "./TestingPageTab.module.css";
import { DraftBadge, MatchingNote } from "./MatchingNote";
const modeName=(m:string)=>m==="exact"?"Exact wording":m==="normalized"?"With names ignored":m;
const outcomeWord=(c:string)=>c==="match"?"Caught":c==="abstain"?"Uncertain":c==="no-match"?"Missed":c;
const encoder=new TextEncoder();
const expectation=(id:string)=>expected.cases.find(c=>c.id===id)!;
/** `shown` is false while the tab is hidden: the live comparison waits until it is shown again. */
export function TestingPageTab({shown=true}:{shown?:boolean}={}){
  const [id,setId]=useState("D1"),[sample,setSample]=useState(""),[copy,setCopy]=useState("");
  const [configs,setConfigs]=useState<{extraction:Uint8Array;comparison:Uint8Array}|null>(null);
  const [result,setResult]=useState<TestingResult|null>(null),[error,setError]=useState("");
  const [status,setStatus]=useState("Loading reviewed sample…"),[loading,setLoading]=useState(true);
  const [paused,setPaused]=useState(false),[mode,setMode]=useState("normalized"),[retry,setRetry]=useState(0);
  const [operationSide,setOperationSide]=useState<"sample"|"copy">("sample"),[renameFrom,setRenameFrom]=useState("total"),[renameTo,setRenameTo]=useState("renamedTotal");
  const [fragmentFirst,setFragmentFirst]=useState("1"),[fragmentCount,setFragmentCount]=useState("5"),[fragment,setFragment]=useState<{text:string;side:string}|null>(null);
  const [operationNote,setOperationNote]=useState("");
  const job=useRef<Worker|null>(null),epoch=useRef(0),alive=useRef(true);
  const [pending,setPending]=useState(true);
  const canCancel=useRef(true);
  const cancelButton=useRef<HTMLButtonElement>(null),statusMessage=useRef<HTMLParagraphElement>(null);
  function markPending(next:boolean){
    // Selection and cancellation can happen in one turn, before React renders the button again.
    canCancel.current=next;
    setPending(next);
    if(!next&&cancelButton.current===document.activeElement)statusMessage.current?.focus();
  }
  const recipeRequested=useRef(true);
  // The inputs the shown live result was computed from, so returning to the tab does not recompute it.
  const computedFor=useRef<{sample:string;copy:string;configs:object}|null>(null);
  const recipeLoad=useRef<{generation:number;controller:AbortController|null}>({generation:0,controller:null});
  const recipe=recipes.cases.find(c=>c.id===id)!;
  function invalidate(){computedFor.current=null;recipeRequested.current=false;recipeLoad.current.generation++;recipeLoad.current.controller?.abort();recipeLoad.current.controller=null;epoch.current++;job.current?.terminate();job.current=null;setResult(null);setError("");}
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;job.current?.terminate();job.current=null;};},[]);
  useEffect(()=>{
    if(!recipeRequested.current)return;
    const operation=recipeLoad.current,controller=new AbortController(),generation=++operation.generation;operation.controller=controller;let active=true;
    const current=()=>recipeRequested.current&&active&&alive.current&&!controller.signal.aborted&&operation.generation===generation;
    const read=async(path:string)=>{const r=await fetch(`/testing-fixtures/${path}`,{signal:controller.signal});if(!r.ok)throw new Error("Reviewed fixture assets unavailable. Retry loading the recipe.");const b=new Uint8Array(await r.arrayBuffer());if(b.length>TEST_SOURCE_LIMIT)throw new Error("Fixture asset exceeds testing cap.");return b;};
    Promise.all([read(recipe.sample),read(recipe.transformed),read("config/config-go.json"),read("config/comparison-config.json")]).then(([a,b,extraction,comparison])=>{
      if(!current())return;
      const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});setSample(decoder.decode(a));setCopy(decoder.decode(b));setConfigs({extraction,comparison});setPaused(false);setLoading(false);
    }).catch(err=>{if(!current())return;markPending(false);setError(err instanceof Error?err.message:"Fixture loading failed.");setLoading(false);setStatus("Recipe unavailable.");});
    return()=>{active=false;controller.abort();if(operation.generation===generation){operation.generation++;operation.controller=null;}};
  },[recipe,retry]);
  useEffect(()=>{
    if(!configs||paused||loading||!shown)return;
    const done=computedFor.current;
    if(done&&done.sample===sample&&done.copy===copy&&done.configs===configs)return;
    markPending(true);
    const ticket=++epoch.current;
    const a=encoder.encode(sample),b=encoder.encode(copy);
    let active=true,owned:Worker|null=null;
    const timer=setTimeout(()=>{
      if(!active||epoch.current!==ticket)return;
      if(a.length>TEST_SOURCE_LIMIT||b.length>TEST_SOURCE_LIMIT){markPending(false);setError("Each editor is limited to 65,536 UTF-8 bytes. Shorten the input.");setStatus("Input refused before worker creation.");return;}
      try{
        const worker=new Worker(new URL("../workers/testing-page.worker.ts",import.meta.url),{type:"module"});owned=worker;job.current=worker;setStatus("Computing live browser result…");
        worker.onmessage=({data}:MessageEvent<{result?:TestingResult;error?:string}>)=>{
          if(!active||epoch.current!==ticket||job.current!==worker)return;
          markPending(false);
          if(data.error){setError(data.error);setStatus("Live computation failed; no result available.");}
          if(data.result){computedFor.current={sample,copy,configs};setResult(data.result);setStatus("Live browser result updated.");}
          worker.terminate();job.current=null;
        };
        worker.onerror=()=>{if(!active||epoch.current!==ticket||job.current!==worker)return;markPending(false);setError("Worker or engine assets failed. Retry live comparison.");setStatus("Live result unavailable.");worker.terminate();job.current=null;};
        worker.postMessage({sample:a,transformed:b,...configs});
      }catch(err){owned?.terminate();job.current=null;markPending(false);setError(err instanceof Error?err.message:"Worker unavailable.");setStatus("Live result unavailable.");}
    },350);
    return()=>{active=false;clearTimeout(timer);owned?.terminate();if(job.current===owned)job.current=null;};
  },[sample,copy,configs,paused,loading,retry,shown]);
  function choose(next:string){setFragment(null);setOperationNote("");invalidate();markPending(true);recipeRequested.current=true;setLoading(true);setStatus("Loading reviewed fixture bytes…");setPaused(true);setId(next);if(next===id)setRetry(x=>x+1);}
  function edit(side:"sample"|"copy",value:string){setFragment(null);setOperationNote("");invalidate();markPending(!!configs);setStatus(configs?"Edits pending; comparison updates after a short pause…":"Configuration not loaded. Use Retry / reset recipe before computing.");setPaused(false);if(side==="sample")setSample(value);else setCopy(value);}
  async function file(side:"sample"|"copy",files:File[]){
    setFragment(null);setOperationNote("");invalidate();setPaused(true);const ticket=epoch.current;
    try{
      if(files.length!==1||!files[0].name.endsWith(".go"))throw new Error("Choose one UTF-8 .go file for this editor.");
      if(files[0].size>TEST_SOURCE_LIMIT)throw new Error("File exceeds 65,536 bytes; refused before reading.");
      markPending(true);
      const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await files[0].arrayBuffer());
      if(!alive.current||epoch.current!==ticket)return;
      markPending(!!configs);
      if(text===(side==="sample"?sample:copy))setRetry(x=>x+1);
      setPaused(false);if(side==="sample")setSample(text);else setCopy(text);
    }catch(err){if(!alive.current||epoch.current!==ticket)return;markPending(false);setError(err instanceof Error?err.message:"Cannot read UTF-8 file.");setStatus("File refused; no current result.");}
  }
  // Leaving the tab stops a named operation still running and leaves the editors unchanged; the live
  // comparison stops through its own effect and runs again for the kept text when the tab is shown.
  useEffect(()=>{
    if(shown||!job.current)return;
    invalidate();setPaused(false);setOperationNote("The named operation stopped when you left this tab; editor text is unchanged. Apply it again if you still want it.");
  },[shown]);
  function cancel(){if(!canCancel.current)return;markPending(false);invalidate();setPaused(true);setLoading(false);setStatus(configs?"Cancelled. Existing editor bytes retained; edit or retry to compute a new result.":"Cancelled. Use Retry / reset recipe to load inputs and configuration.");}
  function operate(kind:NamedOperation){
    const captured=fragment;
    setOperationNote("");invalidate();setPaused(true);const ticket=epoch.current;
    try{
      if(!configs||loading)throw new Error("Load configuration before applying a named operation.");
      if(kind==="embed"&&!captured)throw new Error("Copy a fragment first; embedding consumes that visible snapshot.");
      markPending(true);
      const input=kind==="embed"?captured!.text:operationSide==="sample"?sample:copy;
      const worker=new Worker(new URL("../workers/testing-page.worker.ts",import.meta.url),{type:"module"});job.current=worker;setStatus("Applying named operation in worker…");
      const fail=(message:string)=>{markPending(false);worker.terminate();job.current=null;setError(message);setOperationNote("");setStatus("Named operation refused; editor bytes unchanged and old result cleared.");};
      worker.onmessage=({data}:MessageEvent<{operationOutput?:string;error?:string}>)=>{
        if(!alive.current||epoch.current!==ticket||job.current!==worker)return;
        if(data.error){fail(data.error);return;}
        if(data.operationOutput!==undefined){
          const output=data.operationOutput;worker.terminate();job.current=null;edit("copy",output);
          if(kind==="fragment")setFragment({text:output,side:operationSide});
          if(kind==="embed")setFragment(captured);
          setOperationNote(`${kind} applied to ${kind==="embed"?"captured fragment":`current ${operationSide}`} → transformed copy (${encoder.encode(output).length} UTF-8 bytes). Live computation uses these actual bytes; no new retained native expectation.`);
        }
      };
      worker.onerror=()=>{if(epoch.current===ticket&&job.current===worker)fail("Operation worker/assets failed; retry or edit to resume.");};
      worker.postMessage({sample:encoder.encode(sample),transformed:encoder.encode(copy),...configs,operation:{kind,input,options:{from:renameFrom,to:renameTo,first:Number(fragmentFirst),count:Number(fragmentCount)}}});
    }catch(err){markPending(false);job.current?.terminate();job.current=null;setOperationNote("");setError(err instanceof Error?err.message:"Operation refused.");setStatus("Named operation refused; editor bytes unchanged and old result cleared.");}
  }
  function download(){if(!result)return;const url=URL.createObjectURL(new Blob([result.bytes as BlobPart],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="testing.body.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  const pair=result?.body.pairs?.[0],live=pair?.modes?.[mode];
  const fixed=!!result&&result.sampleDigest===recipe.sampleSha256&&result.transformedDigest===recipe.transformedSha256;
  const native=expectation(id);
  const selfCheck=id==="C-identical"?Object.values(pair?.modes??{}).length===2&&Object.values(pair?.modes??{}).every(m=>m.outcome.class==="match"&&Object.values(m.containment).every(c=>c.denominator>0&&c.numerator===c.denominator)):id==="C-unrelated"?Object.values(pair?.modes??{}).length===2&&Object.values(pair?.modes??{}).every(m=>m.outcome.class==="no-match"):null;
  function editor(side:"sample"|"copy",title:string,value:string){
    const spans=(live?.regions??[]).map((r:TestingRegion)=>side==="sample"?r.referenceSpan:r.candidateSpan);
    return <div className={styles.editor} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(!loading)void file(side,Array.from(e.dataTransfer.files));}}>
      <label className="field-label" htmlFor={`testing-${side}`}>{title}</label>
      <textarea id={`testing-${side}`} className={`textarea mono ${styles.source}`} value={value} disabled={loading} spellCheck={false} onChange={e=>edit(side,e.target.value)}/>
      <label className="field-label" htmlFor={`testing-file-${side}`}>Choose or drop a .go file</label>
      <input id={`testing-file-${side}`} type="file" accept=".go" disabled={loading} onChange={e=>{void file(side,Array.from(e.target.files??[]));e.target.value="";}}/>
      <p className="field-hint">{encoder.encode(value).length.toLocaleString("en-US")} bytes of 64 KB</p>
      {result&&<div><h3 className={styles.small}>Highlighted passages ({modeName(mode)})</h3><pre className={styles.regions}>{highlightedSegments(value,spans).map((s,i)=>s.marked?<mark key={i}>{s.text}</mark>:s.text)}</pre></div>}
    </div>;
  }
  const demos=recipes.cases.filter(c=>c.kind==="demonstration");
  return <section aria-labelledby="testing-title" className={styles.testing}>
    <div className="section-header"><div><h1 id="testing-title" className="section-title">How matching works<DraftBadge /></h1>
      <p className="section-lead">Six worked examples on Go code show what matching catches and what it misses. Reformatting is caught. Renaming is caught when names are ignored. Reordering is uncertain. Inserted junk, unrelated code and tiny fragments are missed.</p></div></div>
    <div className={styles.ledger}><table><caption>Six worked examples · stored reference results. Pick one to load it below.</caption><thead><tr><th>Example</th><th>Exact wording</th><th>With names ignored</th></tr></thead><tbody>{demos.map(c=><tr key={c.id} aria-current={id===c.id?"true":undefined}><td><button className="btn" type="button" onClick={()=>choose(c.id)}>{c.id} · {c.name}</button></td>{(["exact","normalized"] as const).map(m=>{const o=expectation(c.id).modes[m].outcome;return <td key={m}>{outcomeWord(o.class)} <span className="mono field-hint">{o.class} / {o.code}</span></td>;})}</tr>)}</tbody></table></div>
    <div className={styles.controls}><h2 className={styles.small}>Engine self-checks</h2>{recipes.cases.filter(c=>c.kind==="control").map(c=><button className="btn" type="button" key={c.id} onClick={()=>choose(c.id)}>{c.name}</button>)}<p className="field-hint">Identical code should match fully both ways; unrelated code should not match.</p></div>
    <h2>{recipe.id} · {recipe.name}</h2><p>{recipe.semantics}</p>
    <div className={styles.editors}>{editor("sample","Sample",sample)}{editor("copy","Transformed copy",copy)}</div>
    <div className={styles.controls}>
      <button className="btn" type="button" onClick={()=>choose(id)}>Retry / reset recipe</button>
      <button ref={cancelButton} className={pending?"btn":undefined} type="button" hidden={!pending} onClick={cancel}>Cancel live comparison</button>
    </div>
    <p ref={statusMessage} tabIndex={-1} role="status" aria-live="polite">{status}</p>{error&&<p role="alert">{error}</p>}
    {result&&<div className={styles.result}><h2>Result in this browser</h2>
      <ul>{Object.entries(pair?.modes??{}).map(([name,m])=><li key={name} data-testid={`live-${name}`}><strong>{modeName(name)}: {outcomeWord(m.outcome.class)}</strong> ({m.outcome.class} / {m.outcome.code})</li>)}</ul>
      <p>{fixed?`Reviewed inputs: ${result.digest===native.bodySha256?"native body digest reproduced":"native body digest MISMATCH"}.`:"Edited/custom inputs: no retained native expectation applies."}</p>
      {selfCheck!==null&&<p>Live self-check: {fixed?(selfCheck?"PASS":"FAIL"):"not applicable to edited inputs"}.</p>}
      <label className="field-label" htmlFor="testing-mode">Highlight passages found by</label><select id="testing-mode" className="input" value={mode} onChange={e=>setMode(e.target.value)}><option value="normalized">With names ignored</option><option value="exact">Exact wording</option></select>
      <p>Highlights in the editors above show every passage the engine listed, including ones too short to count. Unhighlighted text is not a verdict about origin.</p>
      <button className="btn" type="button" onClick={download}>Download live body</button>
      <details className="verification-details" style={{marginTop:"1rem"}}><summary>Technical details</summary>
        <p>Engine status: {result.body.status}. {result.body.rejection?.code??pair?.outcome?.code??""}</p>
        {Object.entries(pair?.modes??{}).map(([name,m])=><p key={name}>{name}: distinct fingerprint containment {m.containment.candidateInReference.numerator}/{m.containment.candidateInReference.denominator} candidate in reference, {m.containment.referenceInCandidate.numerator}/{m.containment.referenceInCandidate.denominator} reference in candidate</p>)}
        <ul>{live?.regions.map((r,i)=><li key={i}>{r.status}{r.ambiguous?" · ambiguous":""}: sample bytes [{r.referenceSpan.join(", ")}), copy bytes [{r.candidateSpan.join(", ")})</li>)}</ul><p>{live?.regions.length??0} listed regions; {live?.truncatedRegions??0} truncated.</p>
        <p className={styles.digest}>Live bodySha256: {result.digest}<br/>Retained native bodySha256 (reviewed inputs only): {native.bodySha256}</p>
      </details>
    </div>}
    <div className="panel-muted">
      <h2>Operations on current input</h2>
      <p>Try your own edits. Each action reads the chosen editor and writes the result into the transformed copy; pick Transformed copy to chain edits. The output may not be valid Go.</p>
      <label className="field-label" htmlFor="operation-side">Current operation input</label><select id="operation-side" className="input" value={operationSide} onChange={e=>setOperationSide(e.target.value as "sample"|"copy")}><option value="sample">Sample</option><option value="copy">Transformed copy</option></select>
      <div className={styles.controls}><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("reformat")}>Reformat current input</button><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("reorder")}>Reorder current declarations</button><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("evasion")}>Insert tokens at evasion interval</button></div>
      <div className={styles.controls}><div><label className="field-label" htmlFor="rename-from">Identifier to rename</label><input id="rename-from" maxLength={64} className="input" value={renameFrom} onChange={e=>setRenameFrom(e.target.value)}/></div><div><label className="field-label" htmlFor="rename-to">Fresh identifier</label><input id="rename-to" maxLength={64} className="input" value={renameTo} onChange={e=>setRenameTo(e.target.value)}/></div><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("rename")}>Rename current identifiers</button></div>
      <div className={styles.controls}><div><label className="field-label" htmlFor="fragment-first">First token (1-based)</label><input id="fragment-first" className="input" type="number" min="1" step="1" value={fragmentFirst} onChange={e=>setFragmentFirst(e.target.value)}/></div><div><label className="field-label" htmlFor="fragment-count">Token count</label><input id="fragment-count" className="input" type="number" min="1" step="1" value={fragmentCount} onChange={e=>setFragmentCount(e.target.value)}/></div><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("fragment")}>Copy current fragment</button><button className="btn" type="button" disabled={loading||!configs||!fragment} onClick={()=>operate("embed")}>Embed captured fragment</button></div>
      {fragment&&<div><label className="field-label" htmlFor="testing-fragment">Captured fragment from {fragment.side} · stage 1, before embedding</label><textarea id="testing-fragment" className="textarea mono" readOnly value={fragment.text}/></div>}
      <p role="note">{operationNote}</p>
      <p className="field-hint">What each edit does exactly, and its limits, is in the <a href="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/testing-page.md" target="_blank" rel="noreferrer">matching examples docs on GitHub</a>.</p>
    </div>
    <p className="field-hint">The examples are synthetic Go files with stored reference results. <a href="/testing-fixtures/provenance.json" download>Download the example file list</a>. Inputs and results are not stored.</p>
    <MatchingNote docsHref="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/testing-page.md" docsLabel="matching examples docs on GitHub" bodyBytes />
  </section>;
}

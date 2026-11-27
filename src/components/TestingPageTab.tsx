"use client";
import { useEffect, useRef, useState } from "react";
import recipes from "../../public/testing-fixtures/recipes.json";
import expected from "../../public/testing-fixtures/expected.json";
import { highlightedSegments, TEST_SOURCE_LIMIT } from "@/lib/testing-page";
import type { TestingResult, TestingRegion } from "@/lib/testing-page";
import type { NamedOperation } from "@/lib/testing-operations";
import styles from "./TestingPageTab.module.css";
const encoder=new TextEncoder();
const expectation=(id:string)=>expected.cases.find(c=>c.id===id)!;
export function TestingPageTab(){
  const [id,setId]=useState("D1"),[sample,setSample]=useState(""),[copy,setCopy]=useState("");
  const [configs,setConfigs]=useState<{extraction:Uint8Array;comparison:Uint8Array}|null>(null);
  const [result,setResult]=useState<TestingResult|null>(null),[error,setError]=useState("");
  const [status,setStatus]=useState("Loading reviewed sample…"),[loading,setLoading]=useState(true);
  const [paused,setPaused]=useState(false),[mode,setMode]=useState("normalized"),[retry,setRetry]=useState(0);
  const [operationSide,setOperationSide]=useState<"sample"|"copy">("sample"),[renameFrom,setRenameFrom]=useState("total"),[renameTo,setRenameTo]=useState("renamedTotal");
  const [fragmentFirst,setFragmentFirst]=useState("1"),[fragmentCount,setFragmentCount]=useState("5"),[fragment,setFragment]=useState<{text:string;side:string}|null>(null);
  const [operationNote,setOperationNote]=useState("");
  const job=useRef<Worker|null>(null),epoch=useRef(0),alive=useRef(true);
  const recipeRequested=useRef(true);
  const recipeLoad=useRef<{generation:number;controller:AbortController|null}>({generation:0,controller:null});
  const recipe=recipes.cases.find(c=>c.id===id)!;
  function invalidate(){recipeRequested.current=false;recipeLoad.current.generation++;recipeLoad.current.controller?.abort();recipeLoad.current.controller=null;epoch.current++;job.current?.terminate();job.current=null;setResult(null);setError("");}
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;job.current?.terminate();job.current=null;};},[]);
  useEffect(()=>{
    if(!recipeRequested.current)return;
    const operation=recipeLoad.current,controller=new AbortController(),generation=++operation.generation;operation.controller=controller;let active=true;
    const current=()=>recipeRequested.current&&active&&alive.current&&!controller.signal.aborted&&operation.generation===generation;
    const read=async(path:string)=>{const r=await fetch(`/testing-fixtures/${path}`,{signal:controller.signal});if(!r.ok)throw new Error("Reviewed fixture assets unavailable. Retry loading the recipe.");const b=new Uint8Array(await r.arrayBuffer());if(b.length>TEST_SOURCE_LIMIT)throw new Error("Fixture asset exceeds testing cap.");return b;};
    Promise.all([read(recipe.sample),read(recipe.transformed),read("config/config-go.json"),read("config/comparison-config.json")]).then(([a,b,extraction,comparison])=>{
      if(!current())return;
      const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});setSample(decoder.decode(a));setCopy(decoder.decode(b));setConfigs({extraction,comparison});setPaused(false);setLoading(false);
    }).catch(err=>{if(!current())return;setError(err instanceof Error?err.message:"Fixture loading failed.");setLoading(false);setStatus("Recipe unavailable.");});
    return()=>{active=false;controller.abort();if(operation.generation===generation){operation.generation++;operation.controller=null;}};
  },[recipe,retry]);
  useEffect(()=>{
    if(!configs||paused||loading)return;
    const ticket=++epoch.current;
    const a=encoder.encode(sample),b=encoder.encode(copy);
    let active=true,owned:Worker|null=null;
    const timer=setTimeout(()=>{
      if(a.length>TEST_SOURCE_LIMIT||b.length>TEST_SOURCE_LIMIT){setError("Each editor is limited to 65,536 UTF-8 bytes. Shorten the input.");setStatus("Input refused before worker creation.");return;}
      try{
        const worker=new Worker(new URL("../workers/testing-page.worker.ts",import.meta.url),{type:"module"});owned=worker;job.current=worker;setStatus("Computing live browser result…");
        worker.onmessage=({data}:MessageEvent<{result?:TestingResult;error?:string}>)=>{
          if(!active||epoch.current!==ticket||job.current!==worker)return;
          if(data.error){setError(data.error);setStatus("Live computation failed; no result available.");}
          if(data.result){setResult(data.result);setStatus("Live browser result updated.");}
          worker.terminate();job.current=null;
        };
        worker.onerror=()=>{if(!active||epoch.current!==ticket||job.current!==worker)return;setError("Worker or engine assets failed. Retry live comparison.");setStatus("Live result unavailable.");worker.terminate();job.current=null;};
        worker.postMessage({sample:a,transformed:b,...configs});
      }catch(err){setError(err instanceof Error?err.message:"Worker unavailable.");setStatus("Live result unavailable.");}
    },350);
    return()=>{active=false;clearTimeout(timer);owned?.terminate();if(job.current===owned)job.current=null;};
  },[sample,copy,configs,paused,loading,retry]);
  function choose(next:string){setFragment(null);setOperationNote("");invalidate();recipeRequested.current=true;setLoading(true);setStatus("Loading reviewed fixture bytes…");setPaused(true);setId(next);if(next===id)setRetry(x=>x+1);}
  function edit(side:"sample"|"copy",value:string){setFragment(null);setOperationNote("");invalidate();setStatus(configs?"Edits pending; comparison updates after a short pause…":"Configuration not loaded. Use Retry / reset recipe before computing.");setPaused(false);if(side==="sample")setSample(value);else setCopy(value);}
  async function file(side:"sample"|"copy",files:File[]){
    setFragment(null);setOperationNote("");invalidate();setPaused(true);const ticket=epoch.current;
    try{
      if(files.length!==1||!files[0].name.endsWith(".go"))throw new Error("Choose one UTF-8 .go file for this editor.");
      if(files[0].size>TEST_SOURCE_LIMIT)throw new Error("File exceeds 65,536 bytes; refused before reading.");
      const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await files[0].arrayBuffer());
      if(!alive.current||epoch.current!==ticket)return;setPaused(false);if(side==="sample")setSample(text);else setCopy(text);
    }catch(err){if(!alive.current||epoch.current!==ticket)return;setError(err instanceof Error?err.message:"Cannot read UTF-8 file.");setStatus("File refused; no current result.");}
  }
  function cancel(){invalidate();setPaused(true);setLoading(false);setStatus(configs?"Cancelled. Existing editor bytes retained; edit or retry to compute a new result.":"Cancelled. Use Retry / reset recipe to load inputs and configuration.");}
  function operate(kind:NamedOperation){
    const captured=fragment;
    setOperationNote("");invalidate();setPaused(true);const ticket=epoch.current;
    try{
      if(!configs||loading)throw new Error("Load configuration before applying a named operation.");
      if(kind==="embed"&&!captured)throw new Error("Copy a fragment first; embedding consumes that visible snapshot.");
      const input=kind==="embed"?captured!.text:operationSide==="sample"?sample:copy;
      const worker=new Worker(new URL("../workers/testing-page.worker.ts",import.meta.url),{type:"module"});job.current=worker;setStatus("Applying named operation in worker…");
      const fail=(message:string)=>{worker.terminate();job.current=null;setError(message);setOperationNote("");setStatus("Named operation refused; editor bytes unchanged and old result cleared.");};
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
    }catch(err){job.current?.terminate();job.current=null;setOperationNote("");setError(err instanceof Error?err.message:"Operation refused.");setStatus("Named operation refused; editor bytes unchanged and old result cleared.");}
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
      <p>{encoder.encode(value).length.toLocaleString("en-US")} / 65,536 UTF-8 bytes · catalogue ID {side==="sample"?"sample.go":"transformed.go"}</p>
      {result&&<div><h3>Listed {mode} regions</h3><pre className={styles.regions}>{highlightedSegments(value,spans).map((s,i)=>s.marked?<mark key={i}>{s.text}</mark>:s.text)}</pre></div>}
    </div>;
  }
  return <section aria-labelledby="testing-title" className={styles.testing}>
    <div className="section-header"><div><h1 id="testing-title" className="section-title">Testing page</h1><p className="section-lead">Explore what matches—and what gets missed. Edit either side or load a reviewed transformation; the pinned Go lexical comparison updates live.</p></div></div>
    <p>Experimental draft. A fingerprint or a match is not proof of ownership, authorship or copying. A catalogue made today says nothing about when the content existed; timestamped, signed records are M4. A failed or insufficient-evidence comparison is not proof that reuse did not occur.</p>
    <div className={styles.ledger}><table><caption>Six reviewed demonstrations · native expectations, not live results. D4–D6 miss in both modes.</caption><thead><tr><th>Load named recipe</th><th>Native exact</th><th>Native normalized</th></tr></thead><tbody>{recipes.cases.filter(c=>c.kind==="demonstration").map(c=><tr key={c.id} aria-current={id===c.id?"true":undefined}><td><button className="btn" type="button" onClick={()=>choose(c.id)}>{c.id} · {c.name}</button></td><td>{expectation(c.id).modes.exact.outcome.class} / {expectation(c.id).modes.exact.outcome.code}</td><td>{expectation(c.id).modes.normalized.outcome.class} / {expectation(c.id).modes.normalized.outcome.code}</td></tr>)}</tbody></table></div>
    <div className={styles.controls}><h2>Separate self-checks</h2>{recipes.cases.filter(c=>c.kind==="control").map(c=><button className="btn" type="button" key={c.id} onClick={()=>choose(c.id)}>{c.name}</button>)}<p>Identity means full distinct-fingerprint containment in both directions, not every byte highlighted. Unrelated control is distinct from D5.</p></div>
    <h2>{recipe.id} · {recipe.name}</h2><p>{recipe.semantics}</p>
    <p>Named recipes reset both editors to exact reviewed bytes; they do not transform arbitrary dropped code. D6 combines a five-token fragment with an unrelated host. D5 is unrelated replacement. D3 is ambiguous, not a miss. D4/D6 can be syntactically incomplete or invalid and do not claim preserved behavior.</p>
    <div className="panel-muted">
      <h2>Operations on current input</h2>
      <p>These actions read the selected current editor, including dropped text, and write the transformed copy. Select Transformed copy to chain operations. They do not load a recipe.</p>
      <label className="field-label" htmlFor="operation-side">Current operation input</label><select id="operation-side" className="input" value={operationSide} onChange={e=>setOperationSide(e.target.value as "sample"|"copy")}><option value="sample">Sample</option><option value="copy">Transformed copy</option></select>
      <div className={styles.controls}><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("reformat")}>Reformat current input</button><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("reorder")}>Reorder current declarations</button><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("evasion")}>Insert tokens at evasion interval</button></div>
      <p>Reformat collapses horizontal whitespace only, preserving line breaks/comments/literals. Reorder reverses 2–32 bare named functions; outer comments, package/imports, methods and complex signatures are refused. Insertion materializes implicit semicolons, removes comments and inserts <code>break ;</code> after every fourth lexical token. It may produce invalid, nonfunctional Go.</p>
      <div className={styles.controls}><div><label className="field-label" htmlFor="rename-from">Identifier to rename</label><input id="rename-from" maxLength={64} className="input" value={renameFrom} onChange={e=>setRenameFrom(e.target.value)}/></div><div><label className="field-label" htmlFor="rename-to">Fresh identifier</label><input id="rename-to" maxLength={64} className="input" value={renameTo} onChange={e=>setRenameTo(e.target.value)}/></div><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("rename")}>Rename current identifiers</button></div>
      <p>Rename changes matching 1–64-character ASCII identifier tokens, including selectors, without touching comments or literals. It does not resolve scopes/types or guarantee preserved behavior; existing targets, reserved names and unsupported lexical forms are refused.</p>
      <div className={styles.controls}><div><label className="field-label" htmlFor="fragment-first">First token (1-based)</label><input id="fragment-first" className="input" type="number" min="1" step="1" value={fragmentFirst} onChange={e=>setFragmentFirst(e.target.value)}/></div><div><label className="field-label" htmlFor="fragment-count">Token count</label><input id="fragment-count" className="input" type="number" min="1" step="1" value={fragmentCount} onChange={e=>setFragmentCount(e.target.value)}/></div><button className="btn" type="button" disabled={loading||!configs} onClick={()=>operate("fragment")}>Copy current fragment</button><button className="btn" type="button" disabled={loading||!configs||!fragment} onClick={()=>operate("embed")}>Embed captured fragment</button></div>
      <p>Copy takes whole token boundaries (including implicit semicolons in the count) and displays a captured snapshot below. Embed prepends a fixed unrelated synthetic type host to that snapshot. Incomplete fragments are allowed; syntactic validity, lack of accidental fingerprints and preserved behavior are not promised.</p>
      {fragment&&<div><label className="field-label" htmlFor="testing-fragment">Captured fragment from {fragment.side} · stage 1, before embedding</label><textarea id="testing-fragment" className="textarea mono" readOnly value={fragment.text}/></div>}
      <p role="note">{operationNote}</p>
      <p>Operation subset: at most 4,096 lexical tokens and 65,536 UTF-8 bytes in/out; Tokenization comes from the pinned WASM Go extractor, including Unicode identifiers and inserted semicolons. Rename accepts ASCII names only; lexical errors and unsupported operation boundaries/signatures refuse. These operations are not a compiler or general AST transform. Actual results below always come from pinned WASM.</p>
    </div>
    <div className={styles.editors}>{editor("sample","Sample",sample)}{editor("copy","Transformed copy",copy)}</div>
    <div className={styles.controls}><button className="btn" type="button" onClick={cancel}>Cancel live comparison</button><button className="btn" type="button" onClick={()=>choose(id)}>Retry / reset recipe</button></div>
    <p role="status" aria-live="polite">{status}</p>{error&&<p role="alert">{error}</p>}
    {result&&<div className={styles.result}><h2>Live browser computation</h2><p>Engine status: {result.body.status}. {result.body.rejection?.code??pair?.outcome?.code??""}</p>
      <p>{fixed?`Reviewed inputs: ${result.digest===native.bodySha256?"native body digest reproduced":"native body digest MISMATCH"}.`:"Edited/custom inputs: no retained native expectation applies."}</p>
      {selfCheck!==null&&<p>Live self-check: {fixed?(selfCheck?"PASS":"FAIL"):"not applicable to edited inputs"}.</p>}
      <label className="field-label" htmlFor="testing-mode">Region channel</label><select id="testing-mode" className="input" value={mode} onChange={e=>setMode(e.target.value)}><option value="normalized">Normalized</option><option value="exact">Exact</option></select>
      {Object.entries(pair?.modes??{}).map(([name,m])=><p key={name} data-testid={`live-${name}`}><strong>{name}: {m.outcome.class} / {m.outcome.code}</strong> · distinct fingerprint containment {m.containment.candidateInReference.numerator}/{m.containment.candidateInReference.denominator} candidate in reference, {m.containment.referenceInCandidate.numerator}/{m.containment.referenceInCandidate.denominator} reference in candidate</p>)}
      <p>Highlighting shows listed engine byte spans for the selected channel, including ambiguous/below-evidence regions. Unhighlighted text is not a verdict about origin.</p>
      <ul>{live?.regions.map((r,i)=><li key={i}>{r.status}{r.ambiguous?" · ambiguous":""}: sample bytes [{r.referenceSpan.join(", ")}), copy bytes [{r.candidateSpan.join(", ")})</li>)}</ul><p>{live?.regions.length??0} listed regions; {live?.truncatedRegions??0} truncated.</p>
      <p className={styles.digest}>Live bodySha256: {result.digest}<br/>Retained native bodySha256 (reviewed inputs only): {native.bodySha256}</p><button className="btn" type="button" onClick={download}>Download live body</button>
    </div>}
    <p>Go tokens draft-1, k=5, window=4, minimum 2 distinct hashes, merge gap 4; no suppression. Config bytes are fixed. Editor files use fixed catalogue IDs, not their filenames. Inputs/results are not stored by this flow. Engine/fixture assets must first load. UTF-8 text only; no normalization of dropped bytes before decoding, but editor changes may alter line endings. Each source is capped at 64 KiB; body cap 8 MiB is checked after construction, not a memory guarantee. These are implementation limits, not WEB.6 budgets.</p>
    <details><summary>Fixture provenance and limitations</summary><p>Reviewed synthetic package cc4fc4d5b3ade41ed754828b418c0f0d027f5e16. Retained Rust/Go expectations share implementation dcaa0d42e9de63d23aa113d9306134de9b28942c and spec 9cf78eec72d89c4a5383dc0ebf0fa98a4693d191. Native expectations are retained evidence, not recalculated native results. Live results use the pinned WASM. Finite synthetic matches/misses do not establish universal robustness or evasion guarantees.</p><a href="/testing-fixtures/provenance.json" download>Download fixture identity manifest</a></details>
  </section>;
}

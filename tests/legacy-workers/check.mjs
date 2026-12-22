// Pasted Compare and Verify on the shared job lease and workers.
// 1. Byte identity: the new worker path against the pre-worker main-thread path
//    (src/lib/wasm.ts at BASELINE_REVISION) on the existing fixtures, both on the
//    pinned WASM. 2. Component lifecycle with mocked React/Worker: Cancel, refused
//    second Start, ignored stale callbacks, tab change and unmount. No browser runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
import {artifact,publicTestKey} from '../register-verify/fixture.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-legacy-workers-')),load=createRequire(import.meta.url);
const BASELINE=process.env.BASELINE_REVISION||'e3315ff';
const counts={compareBytes:0,verifyBytes:0,compareTab:0,verifyTab:0,app:0};
function transpile(source){return ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText.replace(/require\("(\.\.?\/[^".]+)"\)/g,'require("$1.cjs")');}
function compile(file){return transpile(fs.readFileSync(path.join(root,'src',file),'utf8'));}
const json=v=>JSON.stringify(v);
try{
 fs.mkdirSync(path.join(tmp,'lib'));
 for(const name of ['core-observation','core-job','wasm','input-limits','card-display','verify-display','verification-summary','crypto','testing-page'])fs.writeFileSync(path.join(tmp,'lib',name+'.cjs'),compile('lib/'+name+'.ts'));
 const lib=name=>load(path.join(tmp,'lib',name+'.cjs'));
 const {CoreJobLease}=lib('core-job'),wasm=lib('wasm');
 fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs')));
 const engineModule=await WebAssembly.compile(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')));

 // Old path: the unchanged pre-worker source, one cached engine on the "main thread".
 const oldSource=cp.execFileSync('git',['show',BASELINE+':src/lib/wasm.ts'],{cwd:root,encoding:'utf8'});
 const oldContext={exports:{},window:{},TextDecoder,require:p=>{assert.equal(p,'/wasm/tw-wasm.js');return {loadTraceweave:async()=>loadTraceweave(engineModule)};}};
 vm.runInNewContext(transpile(oldSource),oldContext);
 const old=oldContext.exports;
 const settle=async fn=>{try{return {result:await fn()};}catch(e){return {error:e instanceof Error||e?.message!==undefined?e.message:'non-error'};}};

 // New path: the real worker module, a fresh engine per job as in the browser.
 async function viaWorker(file,data){
  const messages=[],context={exports:{},Error,TextDecoder,TextEncoder,Uint8Array,postMessage:m=>messages.push(m),
   require:p=>p==='/wasm/tw-wasm.js'?{loadTraceweave:async()=>loadTraceweave(engineModule)}:load(path.resolve(tmp,'workers',p))};
  vm.runInNewContext(compile('workers/'+file),context);
  await context.onmessage({data:{...data,coreOperationId:1,coreObserve:false}});
  assert.equal(messages.length,1);
  return messages[0];
 }

 // 1a. Compare: every frozen profile's sample pair, both directions, self-compare,
 // default names, and an engine refusal (oversized text) and a JS error.
 const cases=[];
 for(const [id,spec] of Object.entries(wasm.COMPARE_PROFILES)){
  cases.push([id,spec.sampleRefName,spec.sampleRef,spec.sampleCandName,spec.sampleCand]);
  cases.push([id,spec.sampleCandName,spec.sampleCand,spec.sampleRefName,spec.sampleRef]);
  cases.push([id,spec.sampleRefName,spec.sampleRef,spec.sampleRefName,spec.sampleRef]);
  cases.push([id,'','x',' ','y']);
 }
 cases.push(['go-tokens','big.go','a'.repeat(1048577),'small.go','package a\n']);
 cases.push(['no-such-profile','a','a','b','b']);
 for(const [profileId,referenceName,referenceText,candidateName,candidateText] of cases){
  const before=await settle(()=>old.runOfflineCompare(profileId,referenceName,referenceText,candidateName,candidateText));
  const after=await viaWorker('text-compare.worker.ts',{profileId,referenceName,referenceText,candidateName,candidateText});
  assert.equal(json(after),json(before),`compare ${profileId} ${referenceName}/${candidateName}`);
  counts.compareBytes++;
 }
 assert(counts.compareBytes>=20);

 // 1b. Verify: the existing public registration fixture, across trust, file,
 // mismatch, empty file, simulated and malformed-bundle cases.
 const crypt=lib('crypto'),key=publicTestKey(),realRandom=crypto.getRandomValues;
 crypto.getRandomValues=buffer=>{buffer.fill(42);return buffer;};
 let bundle,aiBundle;
 try{
  bundle=(await crypt.createSignedRegistrationBundle({subjectName:'valid.png',artifactBytes:new Uint8Array(artifact),contentKind:'image',key})).bundle;
  aiBundle=(await crypt.createSignedRegistrationBundle({subjectName:'valid.png',artifactBytes:new Uint8Array(artifact),contentKind:'image',key,aiUse:{declared:'generated',tool:'test-tool'}})).bundle;
 }finally{crypto.getRandomValues=realRandom;}
 const policy={quorum:2,timeRoots:[],trustedKeys:[],recoveryKeys:[],revocationData:[],compromiseLookbackSeconds:2592000,verificationTime:'2026-11-28T00:00:00Z'};
 const verifyCases=[];
 for(const b of [bundle,aiBundle])for(const trusted of [false,true])for(const bytes of [null,new Uint8Array(artifact),new Uint8Array(0),Buffer.from('different bytes\n')])for(const allowSimulated of [false,true])
  verifyCases.push({bundleJson:JSON.stringify(b,null,2),policyJson:JSON.stringify({...policy,trustedKeys:trusted?[key.keySha256]:[]}),artifactBytes:bytes&&new Uint8Array(bytes),allowSimulated});
 verifyCases.push({bundleJson:'{',policyJson:JSON.stringify(policy),artifactBytes:null,allowSimulated:false});
 verifyCases.push({bundleJson:JSON.stringify(bundle),policyJson:'{',artifactBytes:null,allowSimulated:false});
 for(const input of verifyCases){
  const before=await settle(()=>old.runOfflineVerify(input));
  const after=await viaWorker('verify.worker.ts',structuredClone(input));
  assert.equal(json(after),json(before));
  counts.verifyBytes++;
 }
 assert(counts.verifyBytes>=34);

 // 2. Components with mocked React, Worker and timers.
 const hookSource=compile('lib/use-core-job.ts');
 function mount(name,props,globals={}){
  const state={slots:[],cursor:0,effects:[],dead:false,workers:[],tree:null};
  const React={
   useState(initial){const i=state.cursor++;state.slots[i]??={value:typeof initial==='function'?initial():initial};return [state.slots[i].value,v=>{assert(!state.dead,'state after unmount');state.slots[i].value=typeof v==='function'?v(state.slots[i].value):v;}];},
   useRef(value){const i=state.cursor++;state.slots[i]??={current:value};return state.slots[i];},
   useMemo(fn){state.cursor++;return fn();},
   useEffect(fn,deps){const i=state.cursor++,prev=state.slots[i];if(!prev||deps.some((v,j)=>v!==prev.deps[j]))state.effects.push(()=>{prev?.cleanup?.();state.slots[i]={deps,cleanup:fn()};});},
  };
  const clock={setTimeout:()=>1,clearTimeout(){},setInterval:()=>2,clearInterval(){}};
  const hook={exports:{},require:()=>React,...clock};vm.runInNewContext(hookSource,hook);
  class FakeWorker{onmessage=null;onerror=null;terminated=0;sent=[];constructor(url){this.url=String(url);state.workers.push(this);}postMessage(v){this.sent.push(v);}terminate(){this.terminated++;}}
  const modules={'react':{...React,default:React},'react/jsx-runtime':{jsx:(tag,p)=>({tag,props:p}),jsxs:(tag,p)=>({tag,props:p})},'@/lib/use-core-job':hook.exports,
   '@/lib/wasm':wasm,'@/lib/input-limits':lib('input-limits'),'@/lib/verification-summary':lib('verification-summary'),'@/lib/verify-display':lib('verify-display'),'./Icons.cjs':{ArrowUpRightIcon:()=>null},'./LimitsBlock.cjs':{LimitsBlock:()=>null},
   '@/lib/testing-page':lib('testing-page'),'./MatchingNote.cjs':{MatchingNote:()=>null,DraftBadge:()=>null}};
  const context={exports:{},require:p=>{assert(Object.hasOwn(modules,p),'unexpected import '+p);return modules[p];},Worker:FakeWorker,URL,TextEncoder,TextDecoder,Promise,...clock,...globals};
  vm.runInNewContext(compile('components/'+name+'.tsx').replaceAll('import.meta.url',JSON.stringify('file:///mock/src/components/'+name+'.tsx')),context);
  const all=n=>Array.isArray(n)?n.flatMap(all):n&&typeof n==='object'?[n,...all(n.props?.children)]:[];
  const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):n??'';
  const api={state,text,
   render(){state.cursor=0;state.tree=context.exports[name](props);const pending=state.effects;state.effects=[];pending.forEach(fn=>fn());return api;},
   find:fn=>all(state.tree).find(fn),
   primary:()=>api.find(n=>n.tag==='button'&&n.props.className==='btn btn-primary'),
   button:label=>api.find(n=>n.tag==='button'&&text(n).trim()===label),
   page:()=>text(state.tree),
   unmount(){for(const slot of state.slots)slot?.cleanup?.();state.dead=true;},
  };
  return api.render();
 }
 const flush=()=>new Promise(resolve=>setImmediate(resolve));

 // CompareTab.
 const report=sha=>({body:{status:'compared',pairs:[]},bodySha256:sha,referenceCatalogueSha256:'r',candidateCatalogueSha256:'c',extractionConfigSha256:'e'});
 {
  const lease=new CoreJobLease(),tab=mount('CompareTab',{lease});const {state}=tab;
  // Opens on Plain text with both boxes empty; the sample loads only on request.
  assert.equal(tab.primary().props.disabled,true);
  tab.button('Try a sample').props.onClick();tab.render();
  assert.equal(tab.button('Cancel comparison').props.disabled,true);
  const staleStart=tab.primary().props.onClick;
  staleStart();tab.render();
  assert(lease.busy);assert.equal(state.workers.length,1);assert.match(state.workers[0].url,/text-compare\.worker\.ts$/);
  const plain=wasm.COMPARE_PROFILES['text-plain'];
  assert.deepEqual({...state.workers[0].sent[0],coreOperationId:0,coreObserve:false},{profileId:'text-plain',referenceName:plain.sampleRefName,referenceText:plain.sampleRef,candidateName:plain.sampleCandName,candidateText:plain.sampleCand,coreOperationId:0,coreObserve:false});
  assert.equal(tab.primary().props.disabled,true);assert.equal(tab.button('Cancel comparison').props.disabled,false);counts.compareTab++;
  // Second Start: the disabled button's handler and a stale handler both start nothing.
  tab.primary().props.onClick();staleStart();tab.render();
  assert.equal(state.workers.length,1);assert(lease.busy);assert.equal(state.workers[0].terminated,0);counts.compareTab++;
  // Result of the current job is shown.
  state.workers[0].onmessage({data:{result:report('first-sha')}});tab.render();
  assert(!lease.busy);assert(tab.page().includes('first-sha'));assert.equal(tab.primary().props.disabled,false);counts.compareTab++;
  // Cancel ends the job; its late result and error are ignored.
  tab.primary().props.onClick();tab.render();const second=state.workers[1],late=second.onmessage,lateError=second.onerror;
  tab.button('Cancel comparison').props.onClick();tab.render();
  assert(!lease.busy);assert.equal(second.terminated,1);assert.equal(tab.button('Cancel comparison').props.disabled,true);assert.equal(tab.primary().props.disabled,false);
  late({data:{result:report('cancelled-sha')}});late({data:{error:'late error'}});lateError({});tab.render();
  assert(!tab.page().includes('cancelled-sha'));assert(!tab.page().includes('late error'));counts.compareTab++;
  // Changing profile during a job cancels it.
  tab.primary().props.onClick();tab.render();const third=state.workers[2];
  tab.button('Python').props.onClick();tab.render();assert(!lease.busy);assert.equal(third.terminated,1);
  third.onmessage({data:{result:report('old-profile-sha')}});tab.render();assert(!tab.page().includes('old-profile-sha'));counts.compareTab++;
  // Engine error reaches the page unchanged.
  tab.primary().props.onClick();tab.render();state.workers[3].onmessage({data:{error:'engine said no'}});tab.render();
  assert(!lease.busy);assert(tab.page().includes('engine said no'));counts.compareTab++;
  // Size limit refusals stay in the tab and start no worker.
  tab.find(n=>n.tag==='textarea'&&n.props.id==='cmp-ref').props.onChange({target:{value:'a'.repeat(1048577)}});tab.render();
  tab.primary().props.onClick();tab.render();assert.equal(state.workers.length,4);assert(!lease.busy);assert(tab.page().includes('Reference input exceeds the 1,048,576-byte limit'));counts.compareTab++;
 }
 {
  // C1: picking a language never changes either text box or name; only "Try a sample"
  // loads a sample, and it asks before replacing the person's own text.
  const lease=new CoreJobLease(),tab=mount('CompareTab',{lease});const {state}=tab;
  const area=id=>tab.find(n=>n.tag==='textarea'&&n.props.id===id);
  const name=id=>tab.find(n=>n.tag==='input'&&n.props.id===id);
  const type=(id,value)=>{tab.find(n=>n.props?.id===id).props.onChange({target:{value}});tab.render();};
  const deq=(a,b,m)=>assert.equal(JSON.stringify(a),JSON.stringify(b),m);
  const pressed=()=>tab.find(n=>n.tag==='button'&&n.props['aria-pressed']===true);
  assert.equal(tab.text(pressed()),'Plain text');
  for(const label of ['Plain text','Go','Rust','TypeScript','Python'])assert(tab.button(label),'language button '+label);
  assert(!/-tokens|text-plain/.test(tab.page()),'no profile ids outside the technical report');
  assert.equal(area('cmp-ref').props.value,'');assert.equal(area('cmp-cand').props.value,'');
  const mine='Our own paragraph about a made-up orchard, pasted by hand.',theirs='A second made-up paragraph to compare with it.';
  type('cmp-ref',mine);type('cmp-cand',theirs);type('cmp-ref-name','orchard.txt');
  for(const label of ['Go','Rust','TypeScript','Python','Plain text']){
   tab.button(label).props.onClick();tab.render();
   assert.equal(tab.text(pressed()),label);
   assert.equal(area('cmp-ref').props.value,mine,label+': reference text kept');
   assert.equal(area('cmp-cand').props.value,theirs,label+': candidate text kept');
   assert.equal(name('cmp-ref-name').props.value,'orchard.txt',label+': name kept');
  }
  // Try a sample with own text asks first; "Keep my text" changes nothing.
  tab.button('Try a sample').props.onClick();tab.render();
  assert(tab.page().includes('This replaces the text in both boxes with the Plain text sample.'));
  assert.equal(area('cmp-ref').props.value,mine);
  tab.button('Keep my text').props.onClick();tab.render();
  assert(!tab.button('Replace with sample'));assert.equal(area('cmp-ref').props.value,mine);
  // Confirming loads the chosen language's sample pair and names.
  tab.button('Python').props.onClick();tab.render();
  tab.button('Try a sample').props.onClick();tab.render();tab.button('Replace with sample').props.onClick();tab.render();
  const py=wasm.COMPARE_PROFILES['py-tokens'];
  assert.equal(area('cmp-ref').props.value,py.sampleRef);assert.equal(area('cmp-cand').props.value,py.sampleCand);
  assert.equal(name('cmp-ref-name').props.value,py.sampleRefName);assert.equal(name('cmp-cand-name').props.value,py.sampleCandName);
  // A loaded sample is not the person's text: another sample replaces it without asking.
  tab.button('Go').props.onClick();tab.render();assert.equal(area('cmp-ref').props.value,py.sampleRef);
  tab.button('Try a sample').props.onClick();tab.render();assert(!tab.button('Replace with sample'));
  assert.equal(area('cmp-ref').props.value,wasm.COMPARE_PROFILES['go-tokens'].sampleRef);
  // C6: names are optional, labelled, default to reference/candidate; validation unchanged.
  for(const [id,fallback]of [['cmp-ref-name','reference'],['cmp-cand-name','candidate']]){
   assert.equal(name(id).props.placeholder,fallback);
   assert.match(name(id).props['aria-label'],/^(Reference|Candidate) name \(optional, shown in the report\)$/);
  }
  assert(tab.page().includes('(optional, shown in the report)'));
  type('cmp-ref-name','');type('cmp-cand-name','');
  tab.primary().props.onClick();tab.render();
  assert.equal(state.workers.length,1);
  deq([state.workers[0].sent[0].referenceName,state.workers[0].sent[0].candidateName],['reference','candidate']);
  state.workers[0].onmessage({data:{result:report('names-sha')}});tab.render();
  type('cmp-ref-name','Bad Name.go');tab.primary().props.onClick();tab.render();
  assert.equal(state.workers.length,1);assert(tab.page().includes('Reference name must be 1–64 lowercase ASCII letters'));
  counts.compareTab++;
 }
 {
  // C5: "Download report" offers the engine's body only once it hashes to bodySha256.
  const subtle=globalThis.crypto.subtle;
  const engine=await loadTraceweave(engineModule);
  const lease=new CoreJobLease(),tab=mount('CompareTab',{lease},{crypto:{subtle}});const {state}=tab;
  tab.button('Try a sample').props.onClick();tab.render();
  const plain=wasm.COMPARE_PROFILES['text-plain'];
  const real=wasm.compareTexts(engine,{profileId:'text-plain',referenceName:plain.sampleRefName,referenceText:plain.sampleRef,candidateName:plain.sampleCandName,candidateText:plain.sampleCand});
  tab.primary().props.onClick();tab.render();
  state.workers[0].onmessage({data:{result:real}});tab.render();
  assert.equal(tab.button('Download report').props.disabled,true,'disabled until the digest is checked');
  await flush();await flush();tab.render();
  assert.equal(tab.button('Download report').props.disabled,false);
  assert(tab.page().includes('comparison.body.json'));
  // A body that does not hash to its bodySha256 is not offered.
  tab.primary().props.onClick();tab.render();
  state.workers[1].onmessage({data:{result:{...real,bodySha256:'0'.repeat(64)}}});tab.render();
  await flush();await flush();tab.render();
  assert.equal(tab.button('Download report').props.disabled,true);
  assert(tab.page().includes('could not confirm the report body'));
  // Unmount while the digest is pending sets no state.
  tab.primary().props.onClick();tab.render();state.workers[2].onmessage({data:{result:real}});tab.unmount();
  await flush();await flush();
  counts.compareTab++;
 }
 {
  // Tab change: ShelfApp calls lease.stopRunning() and keeps the tab mounted but hidden.
  // The running job ends, the tab says why, and Start works again when the user comes back.
  const lease=new CoreJobLease(),tab=mount('CompareTab',{lease});
  tab.button('Try a sample').props.onClick();tab.render();
  tab.primary().props.onClick();tab.render();const w=tab.state.workers[0],late=w.onmessage;
  lease.stopRunning();tab.render();assert(!lease.busy);assert.equal(w.terminated,1);
  assert(tab.page().includes('Stopped because you left this tab'));assert.equal(tab.primary().props.disabled,false);
  late({data:{result:report('after-tab-change')}});tab.render();assert(!tab.page().includes('after-tab-change'));
  // A result that finished before leaving is still there after leaving and coming back.
  tab.primary().props.onClick();tab.render();tab.state.workers[1].onmessage({data:{result:report('kept-sha')}});tab.render();
  lease.stopRunning();tab.render();assert(tab.page().includes('kept-sha'));
  tab.unmount();late({data:{result:report('after-unmount')}});counts.compareTab++;
 }
 {
  // Unmount alone cancels, and late callbacks set no state.
  const lease=new CoreJobLease(),tab=mount('CompareTab',{lease});
  tab.button('Try a sample').props.onClick();tab.render();
  tab.primary().props.onClick();tab.render();const w=tab.state.workers[0];
  tab.unmount();assert(!lease.busy);assert.equal(w.terminated,1);w.onmessage({data:{result:report('x')}});w.onerror({});counts.compareTab++;
 }
 {
  // Another tab's job holds the lease: Compare refuses to start.
  const lease=new CoreJobLease(),other={onmessage:null,onerror:null,terminate(){},postMessage(){}};
  lease.start(()=>other,{},{phase(){},result(){},error(){}});
  const tab=mount('CompareTab',{lease});tab.button('Try a sample').props.onClick();tab.render();tab.primary().props.onClick();tab.render();
  assert.equal(tab.state.workers.length,0);assert(tab.page().includes('Another core job is active'));counts.compareTab++;
 }

 // VerifyTab.
 const verification={resultVersion:'test',simulated:false,outcomes:{envelope:'ok',statement:'ok',signatures:[{index:0,keyid:'x',outcome:'valid'}],signerTrust:[{index:0,outcome:'untrusted'}],subjects:[{index:0,outcome:'not-supplied'}],possession:[{index:0,outcome:'not-supplied'}],catalogue:'not-committed',time:[{signatureIndex:0,outcome:'none-valid'}]}};
 const verified=text=>({twRef:'tw1-test',verification,renderedText:text});
 const testPolicy={trustedKeys:[],quorum:2};
 {
  const lease=new CoreJobLease(),tab=mount('VerifyTab',{cards:[],policy:testPolicy,preloadedCard:null,lease});const {state}=tab;
  await flush();assert.equal(state.workers.length,0);
  tab.find(n=>n.tag==='textarea'&&n.props['aria-label']==='Record JSON (.bundle.json)').props.onChange({target:{value:'{"b":1}'}});tab.render();
  assert.equal(tab.button('Cancel verification').props.disabled,true);
  const staleStart=tab.primary().props.onClick;
  staleStart();tab.render();
  assert(lease.busy);assert.equal(state.workers.length,1);assert.match(state.workers[0].url,/verify\.worker\.ts$/);
  const sent=state.workers[0].sent[0];
  assert.deepEqual([sent.bundleJson,sent.policyJson,sent.artifactBytes,sent.allowSimulated],['{"b":1}',JSON.stringify(testPolicy),null,false]);
  assert.equal(tab.primary().props.disabled,true);assert.equal(tab.button('Cancel verification').props.disabled,false);counts.verifyTab++;
  tab.primary().props.onClick();staleStart();tab.render();assert.equal(state.workers.length,1);assert(lease.busy);assert.equal(state.workers[0].terminated,0);counts.verifyTab++;
  state.workers[0].onmessage({data:{result:verified('first record text')}});tab.render();
  assert(!lease.busy);assert(tab.page().includes('first record text'));counts.verifyTab++;
  tab.primary().props.onClick();tab.render();const second=state.workers[1],late=second.onmessage;
  tab.button('Cancel verification').props.onClick();tab.render();
  assert(!lease.busy);assert.equal(second.terminated,1);
  late({data:{result:verified('cancelled record text')}});late({data:{error:'late error'}});second.onerror({});tab.render();
  assert(!tab.page().includes('cancelled record text'));assert(!tab.page().includes('late error'));counts.verifyTab++;
  tab.primary().props.onClick();tab.render();state.workers[2].onmessage({data:{error:'subject-mismatch'}});tab.render();
  assert(!lease.busy);assert(tab.page().includes('subject-mismatch'));counts.verifyTab++;
  // Bundle size refusal stays in the tab and starts no worker.
  tab.find(n=>n.tag==='textarea'&&n.props['aria-label']==='Record JSON (.bundle.json)').props.onChange({target:{value:'x'.repeat(4194305)}});tab.render();
  tab.primary().props.onClick();tab.render();assert.equal(state.workers.length,3);assert(tab.page().includes('Record file exceeds the 4,194,304-byte limit.'));counts.verifyTab++;
 }
 const card={id:'card-1',twRef:'tw1-card',bundle:{card:1},sampleArtifactText:'sample text',subjectName:'sample.txt'};
 {
  // A preloaded card verifies on mount through the lease; tab change cancels it.
  const lease=new CoreJobLease(),tab=mount('VerifyTab',{cards:[card],policy:testPolicy,preloadedCard:card,lease});const {state}=tab;
  await flush();tab.render();
  assert.equal(state.workers.length,1);assert(lease.busy);
  const sent=state.workers[0].sent[0];assert.equal(sent.bundleJson,JSON.stringify(card.bundle,null,2));assert.deepEqual(Array.from(sent.artifactBytes),Array.from(new TextEncoder().encode('sample text')));
  assert.equal(tab.find(n=>n.tag==='select'&&n.props.id==='verify-shelf-select').props.disabled,true);
  const late=state.workers[0].onmessage;lease.stopRunning();assert(!lease.busy);assert.equal(state.workers[0].terminated,1);
  late({data:{result:verified('preloaded after tab change')}});tab.render();assert(!tab.page().includes('preloaded after tab change'));
  assert(tab.page().includes('Stopped because you left this tab'));
  tab.unmount();counts.verifyTab++;
 }
 {
  // Hidden Verify starts no automatic check; it runs once the tab is shown, and not again on a later return.
  const lease=new CoreJobLease(),props={cards:[card],policy:testPolicy,preloadedCard:card,lease,shown:false},tab=mount('VerifyTab',props);const {state}=tab;
  await flush();tab.render();await flush();assert.equal(state.workers.length,0);assert(!lease.busy);
  props.policy={trustedKeys:['hidden-change'],quorum:2};tab.render();await flush();assert.equal(state.workers.length,0,'policy change while hidden starts nothing');
  props.shown=true;tab.render();await flush();tab.render();assert.equal(state.workers.length,1);assert(lease.busy);
  state.workers[0].onmessage({data:{result:verified('shown record text')}});tab.render();
  props.shown=false;tab.render();await flush();props.shown=true;tab.render();await flush();tab.render();
  assert.equal(state.workers.length,1,'returning does not check again');assert(tab.page().includes('shown record text'));
  tab.unmount();counts.verifyTab++;
 }
 {
  // Preloaded result is shown when it completes.
  const lease=new CoreJobLease(),tab=mount('VerifyTab',{cards:[],policy:testPolicy,preloadedCard:card,lease});
  await flush();tab.render();tab.state.workers[0].onmessage({data:{result:verified('preloaded record text')}});tab.render();
  assert(!lease.busy);assert(tab.page().includes('preloaded record text'));counts.verifyTab++;
 }
 {
  // A trust-policy change during the preloaded check cancels it and checks again under the new policy.
  const lease=new CoreJobLease(),props={cards:[],policy:testPolicy,preloadedCard:card,lease},tab=mount('VerifyTab',props);const {state}=tab;
  await flush();tab.render();assert.equal(state.workers.length,1);assert(lease.busy);
  const first=state.workers[0],late=first.onmessage,nextPolicy={trustedKeys:['k'],quorum:2};
  props.policy=nextPolicy;tab.render();await flush();tab.render();
  assert.equal(first.terminated,1);assert.equal(state.workers.length,2);assert(lease.busy);
  assert.equal(state.workers[1].sent[0].policyJson,JSON.stringify(nextPolicy));
  late({data:{result:verified('old policy record text')}});tab.render();assert(!tab.page().includes('old policy record text'));
  state.workers[1].onmessage({data:{result:verified('new policy record text')}});tab.render();
  assert(!lease.busy);assert(tab.page().includes('new policy record text'));counts.verifyTab++;
 }
 {
  // Unmount before the preloaded job starts: nothing starts. Unmount during it: cancelled.
  const lease=new CoreJobLease(),tab=mount('VerifyTab',{cards:[],policy:testPolicy,preloadedCard:card,lease});
  tab.unmount();await flush();assert.equal(tab.state.workers.length,0);assert(!lease.busy);
  const lease2=new CoreJobLease(),tab2=mount('VerifyTab',{cards:[],policy:testPolicy,preloadedCard:card,lease:lease2});
  await flush();assert(lease2.busy);const w=tab2.state.workers[0];tab2.unmount();assert(!lease2.busy);assert.equal(w.terminated,1);w.onmessage({data:{result:verified('x')}});counts.verifyTab++;
 }

 // ShelfApp passes the shared lease to both tabs and stops its running job on any tab change.
 const app=fs.readFileSync(path.join(root,'src/components/ShelfApp.tsx'),'utf8');
 assert(app.includes('<CompareTab lease={coreLease} />'));assert(/<VerifyTab[^>]*lease=\{coreLease\}/s.test(app));
 assert(app.includes('if(tab!==activeTab){coreLease.stopRunning();'));
 assert(/case "register":[^<]*<RegisterTab(?![^>]*lease)/s.test(app),'Register stays off the lease');counts.app++;

 console.log(JSON.stringify({scope:'pinned-WASM byte identity against the pre-worker path, and mocked component lifecycle; no browser runs',baseline:BASELINE,counts},null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

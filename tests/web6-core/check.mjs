import {checkComponents} from "./components.mjs";
/* Ordinary mocked code correctness. No native/browser/device/baseline execution. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-core-unit-')),load=createRequire(import.meta.url);
const counts={admission:0,lifecycle:0,observation:0,hook:0,worker:0};
function test(group,name,fn){fn();counts[group]++;}
function compile(file){return ts.transpileModule(fs.readFileSync(path.join(root,'src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText.replace(/require\("(\.\.?\/[^".]+)"\)/g,'require("$1.cjs")');}
try {
 fs.mkdirSync(path.join(tmp,'lib'));
 for(const name of ['core-admission','core-observation','core-job','registration-label','fingerprint','report-summary','catalogue-compare','report-replay','wasm'])fs.writeFileSync(path.join(tmp,'lib',name+'.cjs'),compile('lib/'+name+'.ts'));
 const {CoreJobLease}=load(path.join(tmp,'lib/core-job.cjs')),obs=load(path.join(tmp,'lib/core-observation.cjs')),limits=load(path.join(tmp,'lib/core-admission.cjs')),fp=load(path.join(tmp,'lib/fingerprint.cjs')),cc=load(path.join(tmp,'lib/catalogue-compare.cjs')),vr=load(path.join(tmp,'lib/report-replay.cjs')),profiles=load(path.join(tmp,'lib/wasm.cjs'));
 const f=(name,size)=>({name,size}),validC={mode:'catalogues',reference:f('r',1),candidate:f('c',1),comparisonConfig:f('k',1),extractionConfig:null,sources:[]},validV={kind:'body',loaded:f('l',1),config:f('k',1),reference:f('r',1),candidate:f('c',1),suppression:null};
 test('admission','exact frame bytes',()=>assert.equal(limits.sourceFrameBytes([f('a.go',10),f('b.go',20)]),4+16+8+30));
 test('admission','UTF8 ledger not string length',()=>assert.equal(limits.sourceFrameBytes([f('é',0)]),14));
 test('admission','F allmetadata before aggregate',()=>assert.throws(()=>fp.admitSources([...Array.from({length:8},(_,i)=>f(i+'.go',limits.SOURCE_LIMIT)),f('BAD.go',0)],'go-tokens'),/Rename/));
 test('admission','source aggregate wins combined',()=>assert.throws(()=>fp.admitSources(Array.from({length:9},(_,i)=>f(i+'.go',limits.SOURCE_LIMIT)),'go-tokens'),/Source aggregate/));
 const list=Array.from({length:8},(_,i)=>f(i+'.go',limits.SOURCE_LIMIT)),E=Buffer.byteLength(profiles.getExtractionConfigJson('go-tokens'));
 list[7].size-=E+4+8*list.length+list.reduce((n,v)=>n+Buffer.byteLength(v.name),0);
 test('admission','F integratedL',()=>assert.doesNotThrow(()=>fp.admitSources(list,'go-tokens')));
 test('admission','F integratedL+1',()=>assert.throws(()=>fp.admitSources(list.map((v,i)=>i===7?{...v,size:v.size+1}:v),'go-tokens'),/Combined/));
 for(const value of [-1,NaN,Infinity,1.1,limits.SOURCE_LIMIT+1])test('admission','invalidsource',()=>assert.throws(()=>fp.admitSources([f('a.go',value)],'go-tokens')));
 for(const name of ['A.go','a b.go','a'.repeat(62)+'.go','é.go'])test('admission','invalidID',()=>assert.throws(()=>fp.admitSources([f(name,0)],'go-tokens'),/Rename/));
 // A name that needs changing does not hide that the file is also too large.
 test('admission','bad name and too large',()=>{const files=[f('Bad Name.go',limits.SOURCE_LIMIT+1),f('a.go',1)],line='Too large (the limit is 1,048,576 bytes per file): Bad Name.go.';
  assert.deepEqual(fp.repeatedOrTooLarge(files),[line]);assert.throws(()=>fp.admitSources(files,'go-tokens'),e=>e instanceof fp.SourceNameError&&e.others===line);});
 test('admission','twofullcataloguesdominated',()=>assert.throws(()=>cc.admitComparison({...validC,reference:f('r',limits.CATALOGUE_LIMIT),candidate:f('c',limits.CATALOGUE_LIMIT)}),/Combined/));
 for(const field of ['reference','candidate']) {
  test('admission','catalogueL',()=>assert.doesNotThrow(()=>cc.admitComparison({...validC,[field]:f(field,limits.CATALOGUE_LIMIT)})));
  test('admission','catalogueL+1',()=>assert.throws(()=>cc.admitComparison({...validC,[field]:f(field,limits.CATALOGUE_LIMIT+1)}),/refused before reading/));
 }
 for(const kind of ['body','report']) {
  test('admission','VdocumentL',()=>assert.doesNotThrow(()=>vr.admitReplay({...validV,kind,loaded:f('l',limits.REPORT_LIMIT)})));
  test('admission','VdocumentL+1',()=>assert.throws(()=>vr.admitReplay({...validV,kind,loaded:f('l',limits.REPORT_LIMIT+1)}),/refused before reading/));
 }
 test('admission','VcombinedL',()=>assert.doesNotThrow(()=>vr.admitReplay({...validV,loaded:f('l',4194304),reference:f('r',4194302)})));
 test('admission','VcombinedL+1',()=>assert.throws(()=>vr.admitReplay({...validV,loaded:f('l',4194304),reference:f('r',4194303)}),/Combined replay/));
 test('admission','Voptional suppression charged',()=>assert.throws(()=>vr.admitReplay({...validV,loaded:f('l',4194304),reference:f('r',4194302),suppression:f('s',1)}),/Combined replay/));
 test('admission','output separate',()=>{assert.equal(limits.REPORT_LIMIT,4194304);assert.equal(limits.OUTPUT_LIMIT,8388608);});
 test('admission','Fgenerated cap is postconstruction mock',()=>assert.throws(()=>fp.buildFingerprint({buildCatalogueFromSources:()=>({byteLength:4194305}),clearOutput(){}},'go-tokens',[{name:'a.go',bytes:new Uint8Array(1)}]),/Catalogue exceeds/));
 test('admission','Cderivedcap mock',()=>assert.throws(()=>cc.candidateFromSources({validate:()=>({ok:true}),buildCatalogueFromSources:()=>({byteLength:4194305}),clearOutput(){}},Buffer.from(profiles.getExtractionConfigJson('go-tokens')),[{name:'a.go',bytes:new Uint8Array(1)}]),/Candidate catalogue built from your source files exceeds/));
 // Real worker orchestration with mocked engine/import and read spies, no WASM execution.
 const code=compile('workers/catalogue-compare.worker.ts');
 for(const scenario of ['extension','cap','invalid-config','unsupported-profile','valid']) {
  const reads=[],messages=[],cfg=JSON.parse(profiles.getExtractionConfigJson('go-tokens'));
  if(scenario==='cap')cfg.maxInputBytes=1;if(scenario==='unsupported-profile')cfg.profile='not-a-profile';
  const fakeFile=(name,text)=>({name,size:Buffer.byteLength(text),slice(start,end){reads.push(name);return {arrayBuffer:async()=>Uint8Array.from(Buffer.from(text).subarray(start,end)).buffer};}});
  const engine={validate:(kind)=>({ok:!(scenario==='invalid-config'&&kind==='extraction-config')}),buildCatalogueFromSources:()=>Buffer.from('{"artifacts":[]}'),compare:()=>Buffer.from('{"status":"compared","pairs":[]}'),sha256Hex:()=>'',clearOutput(){}};
  const context={exports:{},module:{exports:{}},require:p=>p==='../../public/wasm/tw-wasm.js'?{loadTraceweave:async()=>engine}:load(path.resolve(tmp,'workers',p)),postMessage:m=>messages.push(m),TextEncoder,TextDecoder,Uint8Array,Buffer};
  vm.runInNewContext(code,context);
  await context.onmessage({data:{mode:'sources',reference:fakeFile('reference','{"artifacts":[]}'),comparisonConfig:fakeFile('comparison','{}'),extractionConfig:fakeFile('extraction',JSON.stringify(cfg)),sources:[fakeFile(scenario==='extension'?'x.rs':'x.go','abc')]}});
  if(scenario==='valid'){assert.deepEqual(reads,['extraction','comparison','reference','x.go']);assert(messages.some(v=>v.result));}
  else {assert.deepEqual(reads,['extraction']);assert(messages.some(v=>v.error));}
  counts.worker++;
 }
 let wasRead=false;await assert.rejects(cc.readComparisonFile({name:'large',size:4194305,slice(){wasRead=true;}},4194304));assert.equal(wasRead,false);counts.admission++;
 await assert.rejects(cc.readComparisonFile({name:'short',size:1,slice(){return {arrayBuffer:async()=>new ArrayBuffer(0)};}},1),/read length changed/);counts.admission++;
 const worker=()=>({onmessage:null,onerror:null,terminated:0,sent:[],terminate(){this.terminated++;},postMessage(v){this.sent.push(v);}});
 const lease=new CoreJobLease(),events=[];const callbacks={phase:v=>events.push(['phase',v]),result:v=>events.push(['result',v]),error:v=>events.push(['error',v])};
 let w=worker(),job=lease.start(()=>w,{},callbacks);
 test('lifecycle','acquire',()=>assert(lease.busy));
 test('lifecycle','duplicate refuses',()=>assert.throws(()=>lease.start(worker,{},callbacks),/Another core/));
 const lateMessage=w.onmessage,lateError=w.onerror;
 job.cancel();test('lifecycle','cancel releases',()=>{assert(!lease.busy);assert.equal(w.terminated,1);});
 lateMessage({data:{result:'stale'}});lateMessage({data:{error:'stale'}});lateError({});test('lifecycle','late callbacks ignored',()=>assert.deepEqual(events,[]));
 const w2=worker(),j2=lease.start(()=>w2,{},callbacks);job.cancel();lateError({});test('lifecycle','old cleanup cannot release successor',()=>assert(j2.isCurrent()));
 w2.onmessage({data:{result:'new',error:undefined}});w2.onmessage({data:{result:'duplicate'}});test('lifecycle','terminal once',()=>assert.deepEqual(events,[['result','new']]));
 lease.start(()=>{throw Error('construct');},{},callbacks);test('lifecycle','construction failure releases',()=>{assert(!lease.busy);assert.equal(events.at(-1)[1],'construct');});
 const throwing=worker();throwing.postMessage=()=>{throw Error('post');};lease.start(()=>throwing,{},callbacks);test('lifecycle','postfailure releases',()=>{assert(!lease.busy);assert.equal(throwing.terminated,1);});
 w=worker();lease.start(()=>w,{},callbacks);w.onerror({});test('lifecycle','asset or worker error releases',()=>assert(!lease.busy));
 w=worker();lease.start(()=>w,{},callbacks);lease.cancelActive();test('lifecycle','navigation synchronously invalidates',()=>assert(!lease.busy));
 {
  // Leaving a tab: stopRunning ends the running job and tells its owner once; finished results stay valid,
  // including after another tab starts and finishes its own job on the shared lease.
  const stops=[],cb={phase(){},result(){},error:v=>stops.push('error:'+v),stopped:()=>stops.push('stopped')};
  const done=worker(),finished=lease.start(()=>done,{},cb);done.onmessage({data:{result:'kept'}});
  const other=worker(),otherJob=lease.start(()=>other,{},cb);
  test('lifecycle','another tab starting keeps a finished result valid',()=>assert(finished.isValid()));
  const late=other.onmessage;lease.stopRunning();lease.stopRunning();
  test('lifecycle','stopRunning ends the running job and notifies once',()=>{assert(!lease.busy);assert.equal(other.terminated,1);assert.deepEqual(stops,['stopped']);assert(!otherJob.isValid());});
  late({data:{result:'late'}});test('lifecycle','late result after stop ignored',()=>assert.deepEqual(stops,['stopped']));
  test('lifecycle','stopRunning keeps the finished result valid',()=>assert(finished.isValid()));
  lease.stopRunning();test('lifecycle','stopRunning with nothing running is a no-op',()=>{assert(finished.isValid());assert.deepEqual(stops,['stopped']);});
  finished.cancel();test('lifecycle','own cancel does not report stopped',()=>assert.deepEqual(stops,['stopped']));
 }
 const reentrant=new CoreJobLease(()=>{reentrant.start(worker,{},callbacks);});w=worker();let r=reentrant.start(()=>w,{},callbacks);r.cancel();test('lifecycle','observer reentry isolated',()=>{assert(!reentrant.busy);assert.equal(r.observationCoverage,'incomplete');});
 w=worker();lease.start(()=>{lease.cancelActive();return w;},{},callbacks);test('lifecycle','cancel during construction',()=>{assert(!lease.busy);assert.equal(w.sent.length,0);assert.equal(w.terminated,1);});
 const records=[];const o=obs.createObservation(1,v=>records.push(v),2,()=>({timeOrigin:10,now:20}));o.emit('read','start',1);o.emit('read','end',1);o.emit('compare','start');
 test('observation','bounded overflow incomplete',()=>{assert.equal(records.length,2);assert.equal(o.coverage,'incomplete');});
 const disabled=obs.createObservation(1,null,1,()=>{throw Error('must not clock');});disabled.emit('read','start');test('observation','null default',()=>assert.equal(disabled.coverage,'disabled'));
 const excessive=[];const cappedObservation=obs.createObservation(1,e=>excessive.push(e),Infinity);for(let i=0;i<600;i++)cappedObservation.emit('read','start');
 test('observation','caller cannot unbound trace',()=>{assert.equal(excessive.length,512);assert.equal(cappedObservation.coverage,'incomplete');});
 const invalidOperation=[];const invalidId=obs.createObservation('SECRET',e=>invalidOperation.push(e));invalidId.emit('read','start');test('observation','non-numeric operation rejected',()=>{assert.equal(invalidOperation.length,0);assert.equal(invalidId.coverage,'incomplete');});
 const bad=obs.createObservation(1,()=>{throw Error('sink');});test('observation','throw isolated',()=>{assert.doesNotThrow(()=>bad.emit('read','start'));assert.equal(bad.coverage,'incomplete');});
 let recursive;recursive=obs.createObservation(2,()=>recursive.emit('copy','start'));recursive.emit('read','start');test('observation','recursive sink disabled',()=>assert.equal(recursive.coverage,'incomplete'));
 const sanitized=[];const s=obs.createObservation(3,e=>sanitized.push(e));s.accept({operationId:3,context:'worker',stage:'read',edge:'end',bytes:4,sequence:99,timeOrigin:null,now:null,filename:'SECRET',content:'SECRET'});
 test('observation','whitelist fields only',()=>assert.deepEqual(Object.keys(sanitized[0]).sort(),['operationId','sequence','context','stage','edge','bytes','timeOrigin','now'].sort()));
 s.accept({operationId:4,stage:'read',edge:'end',timeOrigin:0,now:0});test('observation','foreign operation ignored',()=>assert.equal(sanitized.length,1));
 s.emit('filename-secret','end');test('observation','arbitrary stage refused',()=>assert.equal(s.coverage,'incomplete'));
 // A cut-off record is reported at once, even if the job is then cancelled and sends no result.
 {
  const previous=process.env.SHELF_TEST_COLLECTOR;
  try {
   delete process.env.SHELF_TEST_COLLECTOR;
   const silent=[];obs.workerObservation({coreOperationId:1,coreObserve:true},m=>silent.push(m)).emit('read','start');
   test('observation','a normal build worker never records',()=>assert.deepEqual(silent,[]));
   process.env.SHELF_TEST_COLLECTOR='1';
   const posted=[],w=obs.workerObservation({coreOperationId:1,coreObserve:true},m=>posted.push(m));for(let i=0;i<600;i++)w.emit('read','start');
   test('observation','worker overflow posted once',()=>{assert.equal(posted.length,513);assert.deepEqual(posted.at(-1),{observationCoverage:'incomplete'});});
   const some=[],l=obs.workerObservation({coreOperationId:1,coreObserve:true},m=>some.push(m)),fromLoader=obs.loaderObserver(l);for(let i=0;i<256;i++)fromLoader({stage:'copy',edge:'start',bytes:1});
   test('observation','loader limit reached is incomplete',()=>{assert.equal(l.coverage,'incomplete');assert.deepEqual(some.at(-1),{observationCoverage:'incomplete'});});
   const ends=[],seen=[],recorded=new CoreJobLease(e=>seen.push(e),(id,coverage)=>{ends.push([id,coverage]);throw Error('finish');});
   for(const cut of [false,true]){const rw=worker(),rj=recorded.start(()=>rw,{},{phase(){},result(){},error(){}});if(cut)rw.onmessage({data:{observationCoverage:'incomplete'}});rj.cancel();}
   test('observation','each job ends with its coverage',()=>{assert.deepEqual(ends,[[1,'partial'],[2,'incomplete']]);assert.deepEqual(seen.map(e=>e.stage),['cancel','terminate','ready']);assert(!recorded.busy);});
  } finally {if(previous===undefined)delete process.env.SHELF_TEST_COLLECTOR;else process.env.SHELF_TEST_COLLECTOR=previous;}
 }
 // Existing WASM, fixed small Go case: observed/throwing/reentrant callbacks preserve bytes/errors.
 fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs'))),binary=fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')),config=profiles.getExtractionConfigJson('go-tokens'),items=[{id:'x.go',bytes:'package main\nfunc Sum(a,b int)int{return a+b}\n'}];
 const baseline=await loadTraceweave(binary),expected=baseline.buildCatalogueFromSources(config,items);
 for(const mode of ['observe','throw','reenter','clear','allocate-error']) {
  const rows=[];let tw;
  tw=await loadTraceweave(binary,{observer:event=>{rows.push(event);if(mode==='throw')throw Error('sink');if(mode==='reenter')tw.sha256Hex('x');if(mode==='clear')tw.clearOutput();if(mode==='allocate-error')throw new RangeError('allocation mock');}});
  assert.deepEqual(tw.buildCatalogueFromSources(config,items),expected);
  assert.throws(()=>tw.buildCatalogueFromSources('{',items),e=>{try{baseline.buildCatalogueFromSources('{',items);}catch(b){return e.status===b.status&&e.message===b.message;}return false;});
  assert.equal(tw.observationCoverage,mode==='observe'?'partial':'incomplete');assert(rows.length>0);counts.observation++;
 }
 // Mock an allocation exception at the loader boundary: prior buffers are freed,
 // and an observer exception must not replace the product exception. Not a real OOM study.
 const realInstantiate=WebAssembly.instantiate,mod=await WebAssembly.compile(binary),freed=[];
 try {
  let allocations=0;
  WebAssembly.instantiate=async()=>({exports:{memory:{buffer:new ArrayBuffer(64)},tw_alloc(){if(++allocations===2)throw new RangeError('mock allocation failed');return 8;},tw_dealloc(ptr,len){freed.push([ptr,len]);}}});
  const mock=await loadTraceweave(mod,{observer(){throw Error('observer failure');}});
  assert.throws(()=>mock.compare(new Uint8Array(3),new Uint8Array(2),new Uint8Array(1)),/mock allocation failed/);
  assert.deepEqual(freed,[[8,3]]);counts.observation++;
  const bounded=[];
  WebAssembly.instantiate=async()=>({exports:{memory:{buffer:new ArrayBuffer(64)},tw_last_ptr:()=>0,tw_last_len:()=>0,tw_sha256_hex:()=>0}});
  const capped=await loadTraceweave(mod,{observer:e=>bounded.push(e)});
  for(let i=0;i<80;i++)assert.equal(capped.sha256Hex(new Uint8Array(0)),'');
  assert.equal(bounded.length,256);assert.equal(capped.observationCoverage,'incomplete');counts.observation++;
 }finally{WebAssembly.instantiate=realInstantiate;}
 // Hook adapter with mocked React and timers; no DOM/paint/AT/time measurement.
 let slots=[],cursor=0,queued=[],now=0,nextTimer=0,timers=new Map(),unmounted=false;
 const timeout=(fn,delay,repeat=false)=>{const id=++nextTimer;timers.set(id,{fn,due:now+delay,delay,repeat});return id;};
 const advance=ms=>{const end=now+ms;while(true){const pair=[...timers].filter(([,v])=>v.due<=end).sort((a,b)=>a[1].due-b[1].due)[0];if(!pair)break;const [id,t]=pair;now=t.due;if(t.repeat)t.due+=t.delay;else timers.delete(id);t.fn();}now=end;};
 const React={useState(initial){const i=cursor++;slots[i]??={value:typeof initial==='function'?initial():initial};return [slots[i].value,v=>{assert(!unmounted,'state after unmount');slots[i].value=typeof v==='function'?v(slots[i].value):v;}];},useRef(value){const i=cursor++;slots[i]??={current:value};return slots[i];},useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))queued.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()};});}};
 const hookContext={exports:{},require:()=>React,setTimeout:(f,d)=>timeout(f,d),clearTimeout:id=>timers.delete(id),setInterval:(f,d)=>timeout(f,d,true),clearInterval:id=>timers.delete(id)};vm.runInNewContext(compile('lib/use-core-job.ts'),hookContext);const hlease=new CoreJobLease();
 const render=()=>{cursor=0;const value=hookContext.exports.useCoreJob(hlease,'Idle');const effects=queued;queued=[];effects.forEach(fn=>fn());return value;};
 let h=render(),hw=worker(),results=[];h.run(()=>hw,{},v=>results.push(v),v=>{throw Error(v);});h=render();test('hook','busy immediately',()=>assert(h.busy));
 hw.onmessage({data:{phase:'old'}});hw.onmessage({data:{phase:'new'}});advance(250);h=render();test('hook','phase coalesces latest',()=>assert.equal(h.status,'new'));
 advance(1000);h=render();test('hook','heartbeat truthful',()=>assert(h.heartbeat.includes('not engine progress')));
 h.invalidate();h=render();const saved=hw.onmessage;saved({data:{result:'stale'}});advance(1000);h=render();test('hook','cancel clears timers/output',()=>{assert(!h.busy);assert.equal(h.heartbeat,'');assert.deepEqual(results,[]);});
 hw=worker();h.run(()=>hw,{},v=>results.push(v),()=>{});h=render();hw.onmessage({data:{phase:'must not publish'}});hlease.cancelActive();advance(1000);h=render();test('hook','external navigation blocks queued phase',()=>assert.notEqual(h.status,'must not publish'));h.invalidate();h=render();
 {const errors=[];hw=worker();h.run(()=>hw,{},v=>results.push(v),v=>errors.push(v));h=render();hw.onmessage({data:{phase:'running'}});hlease.stopRunning();advance(1000);h=render();
  test('hook','leaving the tab stops the job and says why',()=>{assert(!h.busy);assert(!hlease.busy);assert.equal(h.heartbeat,'');assert.equal(errors.length,1);assert.match(errors[0],/Stopped because you left this tab/);assert.equal(h.status,'Stopped when you left this tab.');});}
 hw=worker();h.run(()=>hw,{},v=>results.push(v),()=>{});h=render();advance(1000);hw.onmessage({data:{result:'complete'}});advance(1000);h=render();test('hook','terminal clears heartbeat before effect cleanup',()=>{assert.equal(h.heartbeat,'');assert.deepEqual(results,['complete']);});results=[];
 hw=worker();h.run(()=>hw,{},v=>results.push(v),()=>{});h=render();const msg=hw.onmessage;for(const slot of slots)slot?.cleanup?.();unmounted=true;msg({data:{result:'unmounted'}});advance(1000);test('hook','unmount blocks callbacks and clears timers',()=>{assert.deepEqual(results,[]);assert(!hlease.busy);});
 counts.components=checkComponents({root,tmp,load,compile,CoreJobLease});
 console.log(JSON.stringify({scope:'ordinary code/mocked correctness, not WEB6 measurements',counts,loaderModes:5,physicalDevices:null,browserRuns:0},null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

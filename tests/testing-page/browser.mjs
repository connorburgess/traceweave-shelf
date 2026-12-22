import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root=process.cwd(),evidence=process.env.TESTING_PAGE_EVIDENCE_DIR;
function retain(name,data){if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,name),JSON.stringify(data,null,2)+'\n');}}
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-testing-browser-')),download=path.join(tmp,'downloads');fs.mkdirSync(download);
const fixture=path.join(root,'public/testing-fixtures'),recipes=JSON.parse(fs.readFileSync(fixture+'/recipes.json')),expected=JSON.parse(fs.readFileSync(fixture+'/expected.json'));
const requests=[];
let failWasm=false,holdRecipe=null;const heldRecipes=[];
let holdWasm=false; const held=[];
let diagnostic=()=>({requests});
const server=http.createServer((req,res)=>{
 const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 const file=path.resolve(root,'out','.'+(pathname==='/'?'/index.html':pathname));
 if(!file.startsWith(path.join(root,'out')+path.sep)){res.writeHead(403).end();return;}
 requests.push(pathname);
 if(holdRecipe&&pathname.startsWith(`/testing-fixtures/inputs/${holdRecipe}/`)){heldRecipes.push({res,pathname});return;}
 if (holdWasm && pathname==='/wasm/tw_wasm.wasm') {held.push(res);return;}
 if (failWasm && pathname==='/wasm/tw_wasm.wasm') {res.writeHead(503).end();return;}
 if(!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.wasm')?'application/wasm':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':file.endsWith('.svg')?'image/svg+xml':file.endsWith('.png')?'image/png':file.endsWith('.jpg')?'image/jpeg':file.endsWith('.woff2')?'font/woff2':'application/octet-stream');res.end(fs.readFileSync(file));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const chrome=cp.spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
 '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-default-apps','--metrics-recording-only','--use-mock-keychain','--password-store=basic','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',`--user-data-dir=${tmp}/profile`,'--remote-debugging-port=0','about:blank'
],{stdio:'ignore'});
let ws;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
try {
 let port;
 for(let i=0;i<100;i++){try{port=fs.readFileSync(tmp+'/profile/DevToolsActivePort','utf8').split('\n');break;}catch{await delay(100);}}
 assert(port,'Chrome CDP readiness');
 ws=new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
 await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
 let next=0;const pending=new Map(),events=[];
 ws.onmessage=({data})=>{const m=JSON.parse(data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);if(m.error) p.reject(Error(JSON.stringify(m.error))); else p.resolve(m.result);}else events.push(m);};
 const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}));});
 const {targetId}=await send('Target.createTarget',{url:'about:blank'});
 const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
 const call=(m,p)=>send(m,p,sessionId);
 diagnostic=()=>({requests,events:events.filter(e=>["Runtime.exceptionThrown","Network.loadingFailed","Runtime.consoleAPICalled"].includes(e.method))});
 const evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const wait=async expression=>{for(let i=0;i<150;i++){if(await evaluate(expression))return;await delay(100);}throw Error('Timed out: '+expression+' text='+await evaluate('document.body.innerText'));};
 const waitDownload=async name=>{
  for(let i=0;i<100;i++){
   const begun=events.find(e=>e.method==='Browser.downloadWillBegin'&&e.params.suggestedFilename===name);
   if(begun&&events.some(e=>e.method==='Browser.downloadProgress'&&e.params.guid===begun.params.guid&&e.params.state==='completed')&&fs.existsSync(path.join(download,name)))return;
   await delay(100);
  }
  throw Error('Download did not complete: '+name);
 };
 const key=async(key,code=key)=>{await call('Input.dispatchKeyEvent',{type:'keyDown',key,code,text:key==='Enter'?'\r':undefined,windowsVirtualKeyCode:key==='Enter'?13:key==='Tab'?9:0});await call('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode:key==='Enter'?13:key==='Tab'?9:0});};
 await call('Page.enable');await call('Runtime.enable');await call('Page.bringToFront');
 await call('Network.enable');
 await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:download,eventsEnabled:true});
 await call('Page.navigate',{url:origin});
 await wait(`document.readyState==='complete'`);await delay(1000);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='How matching works').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('native body digest reproduced')`);
 const button=async text=>evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(text)}).focus()`);
 const choose=async id=>{const c=recipes.cases.find(x=>x.id===id);await button(c.kind==='control'?c.name:`${c.id} · ${c.name}`);await key('Enter');await wait(`document.body.innerText.includes('native body digest reproduced')`);};
 const cancelButton=`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel live comparison')`
 const assertCancel=async busy=>{
  const state=await evaluate(`(()=>{
   const b=${cancelButton}
   if(!b)return 'missing'
   const rect=b.getBoundingClientRect()
   if(!b.checkVisibility({visibilityProperty:true,opacityProperty:true})||!rect.width||!rect.height)return 'hidden'
   return b.matches(':disabled')?'disabled':'available'
  })()`)
  assert.equal(state,busy?'available':'hidden','Cancel live comparison')
 }
 const snapshots=[];
 for(const c of recipes.cases){
  await choose(c.id);
  await assertCancel(false)
  if(c.id==='D1'){
   // Exercise the idle handler before the outcome and byte-for-byte download checks below.
   await evaluate(`${cancelButton}.click()`)
   await assertCancel(false)
   assert((await evaluate('document.body.innerText')).includes('native body digest reproduced'))
   assert.equal(await evaluate(`document.querySelector('[role="status"]').textContent`),'Live browser result updated.')
  }
  const e=expected.cases.find(x=>x.id===c.id);
  for(const mode of ['exact','normalized'])assert((await evaluate(`document.querySelector('[data-testid="live-${mode}"]').innerText`)).includes(`${e.modes[mode].outcome.class} / ${e.modes[mode].outcome.code}`));
  if(c.kind==='control')assert((await evaluate('document.body.innerText')).includes('Live self-check: PASS'));
  events.splice(0,events.length);const dest=download+'/testing.body.json';if(fs.existsSync(dest))fs.unlinkSync(dest);
  await button('Download live body');await key('Enter');await waitDownload('testing.body.json');assert.deepEqual(fs.readFileSync(dest),fs.readFileSync(`${fixture}/evidence/${c.id}/rust/body.json`));
  snapshots.push({id:c.id,bodySha256:createHash('sha256').update(fs.readFileSync(dest)).digest('hex')});
 }
 // Capture actual desktop and narrow layouts in both inherited themes.
 await choose('D3');await evaluate(`document.documentElement.setAttribute('data-theme','light');document.querySelector('#testing-sample').scrollIntoView({block:'center'})`);await call('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
 await delay(300);if(evidence){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,'desktop-d3.png'),Buffer.from(shot.data,'base64'));}
 await choose('D4');await call('Emulation.setDeviceMetricsOverride',{width:390,height:1000,deviceScaleFactor:1,mobile:true});await evaluate(`document.documentElement.setAttribute('data-theme','dark');document.querySelector('[aria-current=\"true\"]').scrollIntoView({block:'center'})`);
 assert.equal(await evaluate('document.documentElement.scrollWidth>window.innerWidth'),false);
 await delay(300);if(evidence){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,'mobile-d4-dark.png'),Buffer.from(shot.data,'base64'));}
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
 // React textarea edit triggers live update; expectation no longer applies.
 holdWasm=true
 await evaluate(`(()=>{const t=document.querySelector('#testing-copy');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify('type Other struct { Flag bool }\n')});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 // Settle with keyboard focus on Cancel, then press Enter just too late.
 for(let i=0;i<150&&!held.length;i++)await delay(100)
 assert(held.length)
 await assertCancel(true)
 await button('Cancel live comparison')
 const customCopy=await evaluate("document.querySelector('#testing-copy').value")
 holdWasm=false
 for(const response of held.splice(0)){
  if(!response.destroyed)response.setHeader('Content-Type','application/wasm').end(fs.readFileSync(root+'/out/wasm/tw_wasm.wasm'))
 }
 await wait(`document.body.innerText.includes('Edited/custom inputs: no retained native expectation applies.')`);
 await assertCancel(false)
 assert(await evaluate("document.activeElement.matches('[role=status]')"))
 await key('Enter')
 assert.equal(await evaluate("document.querySelector('#testing-copy').value"),customCopy)
 assert(await evaluate("Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download live body')"))
 assert.equal(await evaluate(`document.querySelectorAll('pre img,pre script').length`),0);
 // Instrument and retain real worker callbacks for stale-message injection.
 await evaluate(`(()=>{const W=window.Worker;window.__jobs=[];window.Worker=class extends W{constructor(...args){super(...args);window.__jobs.push(this)}};window.__reads=0;const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=function(...args){window.__reads++;return read.apply(this,args)}})()`);
 holdWasm=true;await choosePending('D1');
 async function choosePending(id){const c=recipes.cases.find(x=>x.id===id);await button(c.kind==='control'?c.name:`${c.id} · ${c.name}`);await key('Enter');}
 for(let i=0;i<100&&!held.length;i++)await delay(50);assert(held.length);
 await evaluate(`window.__saved=window.__jobs.at(-1).onmessage`);
 await assertCancel(true)
 await button('Cancel live comparison');await key('Enter');await wait(`document.body.innerText.includes('Cancelled.')`);
 await assertCancel(false)
 assert(await evaluate("document.activeElement.matches('[role=status]')"))
 await evaluate(`window.__saved({data:{error:'STALE ERROR'}})`);
 holdWasm=false;for(const r of held)if(!r.destroyed)r.end(fs.readFileSync(root+'/out/wasm/tw_wasm.wasm'));
 await delay(300);assert.equal(await evaluate(`document.body.innerText.includes('STALE ERROR')`),false);assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download live body')`),false);
 await assertCancel(false)
 // Select/drop refusal before reading; a valid dropped source updates live.
 const select=async(selector,files)=>{const doc=await call('DOM.getDocument');const node=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector});await call('DOM.setFileInputFiles',{nodeId:node.nodeId,files});};
 const large=tmp+'/large.go';fs.writeFileSync(large,Buffer.alloc(65537));await select('#testing-file-copy',[large]);await wait(`document.body.innerText.includes('refused before reading')`);assert.equal(await evaluate('window.__reads'),0);
 await assertCancel(false)
 const invalid=tmp+'/invalid.go';fs.writeFileSync(invalid,Buffer.from([255]));await select('#testing-file-copy',[invalid]);await wait(`!!document.querySelector('[role="alert"]')`);
 await assertCancel(false)
 await choose('D1');
 const dropped=fs.readFileSync(fixture+'/inputs/D5/transformed.go','utf8');
 await evaluate(`(()=>{const dt=new DataTransfer();dt.items.add(new File([${JSON.stringify(dropped)}],'dropped.go'));document.querySelector('#testing-copy').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));})()`);
 await wait(`document.body.innerText.includes('Edited/custom inputs: no retained native expectation applies.')`);
 failWasm=true;await choosePending('D2');await wait(`!!document.querySelector('[role="alert"]')`);failWasm=false;await choose('D2');
 // WEB4-P1: real late fixture responses must never undo cancellation.
 const awaitRecipe=async()=>{for(let i=0;i<100&&heldRecipes.length<2;i++)await delay(30);assert.equal(heldRecipes.length,2);};
 const releaseRecipe=(failure=false)=>{holdRecipe=null;for(const {res,pathname}of heldRecipes.splice(0)){if(!res.destroyed){if(failure)res.writeHead(503).end();else res.end(fs.readFileSync(path.resolve(root,'out','.'+pathname)));}}};
 const hasDownload=()=>evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download live body')`);
 const cancelRecipe=async()=>{
  await assertCancel(true)
  await button('Cancel live comparison');await key('Enter');await wait(`document.querySelector('[role="status"]').textContent.includes('Cancelled.')`);assert.equal(await hasDownload(),false);
  await assertCancel(false)
 };
 const stayedCancelled=async(count)=>{
  await delay(1500);assert((await evaluate(`document.querySelector('[role="status"]').textContent`)).includes('Cancelled.'));assert.equal(await hasDownload(),false);assert.equal(await evaluate('window.__jobs.length'),count);assert.equal(await evaluate(`document.querySelector('#testing-copy').disabled`),false);assert.equal(await evaluate(`!!document.querySelector('[role="alert"]')`),false);
  await assertCancel(false)
 };
 let beforeJobs=await evaluate('window.__jobs.length');holdRecipe='D2';await choosePending('D2');await awaitRecipe();await cancelRecipe();releaseRecipe();await stayedCancelled(beforeJobs);await choose('D2');
 // Ignore AbortSignal only at this fixture-fetch test seam. Actual HTTP responses
 // still arrive late. A no-op abort seam also leaves signal.aborted false,
 // so cancellation safety must come from operation generation/active guards.
 await evaluate(`(()=>{const A=window.AbortController;window.AbortController=class extends A{abort(){}};const native=window.fetch.bind(window);window.fetch=(input,init)=>String(input).startsWith('/testing-fixtures/')?native(input,{...init,signal:undefined}):native(input,init);})()`);
 const savedCopy=await evaluate(`document.querySelector('#testing-copy').value`);
 beforeJobs=await evaluate('window.__jobs.length');holdRecipe='D3';await choosePending('D3');await awaitRecipe();await cancelRecipe();releaseRecipe();await stayedCancelled(beforeJobs);assert.equal(await evaluate(`document.querySelector('#testing-copy').value`),savedCopy);
 // An explicit edit can resume using the already loaded fixed configuration.
 await evaluate(`(()=>{const t=document.querySelector('#testing-copy');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,${JSON.stringify('type Edited struct { Flag bool }\n')});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);await wait(`document.body.innerText.includes('Edited/custom inputs: no retained native expectation applies.')`);
 beforeJobs=await evaluate('window.__jobs.length');holdRecipe='D4';await choosePending('D4');await awaitRecipe();await cancelRecipe();releaseRecipe(true);await stayedCancelled(beforeJobs);
 // A newer selection supersedes old success/failure completions without changing
 // its editors, status, result, download or worker count.
 for(const failure of [false,true]){
  holdRecipe='D2';await choosePending('D2');await awaitRecipe();await choose('D5');const count=await evaluate('window.__jobs.length'),copyBefore=await evaluate(`document.querySelector('#testing-copy').value`);releaseRecipe(failure);await delay(900);assert.equal(await evaluate('window.__jobs.length'),count);assert.equal(await evaluate(`document.querySelector('#testing-copy').value`),copyBefore);assert(await hasDownload());assert.equal(await evaluate(`document.querySelector('[role="status"]').textContent`),'Live browser result updated.');assert.equal(await evaluate(`!!document.querySelector('[role="alert"]')`),false);assert((await evaluate('document.body.innerText')).includes('native body digest reproduced'));assert((await evaluate('document.body.innerText')).includes('D5 · Unrelated replacement'));
 }
 // Unmount/remount while the initial recipe is pending, then cancel the new load
 // before any config is available. Neither old load may resurrect the component.
 // Leaving the tab keeps it mounted but hidden: a recipe still loading finishes while hidden, and no
 // live comparison starts until the tab is shown again, when it runs once for the loaded recipe.
 holdRecipe='D2';await choosePending('D2');await awaitRecipe();await button('Replay report');await key('Enter');releaseRecipe();await delay(300);
 const hiddenJobs=await evaluate('window.__jobs.length');await delay(1000);assert.equal(await evaluate('window.__jobs.length'),hiddenJobs,'no live job while the tab is hidden');
 await button('How matching works');await key('Enter');await wait(`document.body.innerText.includes('native body digest reproduced')`);assert.equal(await evaluate('window.__jobs.length'),hiddenJobs+1,'one live job once shown');
 holdRecipe='D1';await choosePending('D1');await awaitRecipe();beforeJobs=await evaluate('window.__jobs.length');await cancelRecipe();releaseRecipe();await stayedCancelled(beforeJobs);assert((await evaluate(`document.querySelector('[role="status"]').textContent`)).includes('Existing editor bytes retained'));await choose('D1');
 // Same-turn selection/cancel also covers cancellation before an effect starts.
 beforeJobs=await evaluate('window.__jobs.length');await evaluate(`(()=>{const buttons=Array.from(document.querySelectorAll('button'));buttons.find(b=>b.textContent==='D2 · Rename identifiers').click();buttons.find(b=>b.textContent==='Cancel live comparison').click();})()`);await stayedCancelled(beforeJobs);await choose('D1');
 retain('recipe-load-regressions.json',{sameTurnSelectCancel:true,realFetchCancelLateSuccess:true,nonAbortableCancelLateSuccess:true,nonAbortableCancelLateFailure:true,explicitEditResumesLoadedConfig:true,newSelectionSupersedesLateSuccessAndFailure:true,unmountAndInitialLoadCancel:true,explicitRetryRecovers:true});
 // WEB4-G1: a new synthetic dropped source, then real current-input operations.
 const currentSource='func alpha(a int) int {\n\t// alpha comment\n\treturn a + 1\n}\nfunc beta() string { return "alpha" }\n';
 const setValue=async(selector,value)=>evaluate(`(()=>{const t=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(t.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(t,${JSON.stringify(value)});t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await evaluate(`(()=>{const dt=new DataTransfer();dt.items.add(new File([${JSON.stringify(currentSource)}],'operations.go'));document.querySelector('#testing-sample').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:dt}));})()`);await wait(`document.querySelector('#testing-sample').value===${JSON.stringify(currentSource)}&&document.body.innerText.includes('Edited/custom inputs: no retained native expectation applies.')`);
 const operationRows=[];
 const operation=async(label,kind)=>{await button(label);await key('Enter');await wait(`document.querySelector('[role="note"]').textContent.startsWith(${JSON.stringify(kind+' applied')})&&document.querySelector('[role="status"]').textContent==='Live browser result updated.'`);};
 const bindDownload=async kind=>{events.splice(0,events.length);const dest=download+'/testing.body.json';if(fs.existsSync(dest))fs.unlinkSync(dest);await button('Download live body');await key('Enter');await waitDownload('testing.body.json');const b=fs.readFileSync(dest),body=JSON.parse(b),source=await evaluate(`document.querySelector('#testing-sample').value`),copy=await evaluate(`document.querySelector('#testing-copy').value`);assert.equal(body.pairs[0].reference.sha256,createHash('sha256').update(source).digest('hex'));assert.equal(body.pairs[0].candidate.sha256,createHash('sha256').update(copy).digest('hex'));operationRows.push({kind,sampleSha256:body.pairs[0].reference.sha256,copySha256:body.pairs[0].candidate.sha256,bodySha256:createHash('sha256').update(b).digest('hex')});return copy;};
 await operation('Reformat current input','reformat');assert.equal(await bindDownload('reformat'),currentSource.replaceAll('\t',' '));
 await setValue('#rename-from','alpha');await setValue('#rename-to','fresh');await operation('Rename current identifiers','rename');const renamedSource=currentSource.replace('func alpha','func fresh');assert.equal(await bindDownload('rename'),renamedSource);
 await evaluate(`(()=>{const s=document.querySelector('#operation-side');s.value='copy';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);await operation('Reformat current input','reformat');assert.equal(await bindDownload('chain-copy-reformat'),renamedSource.replaceAll('\t',' '));
 await evaluate(`(()=>{const s=document.querySelector('#operation-side');s.value='sample';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);await operation('Reorder current declarations','reorder');assert.equal(await bindDownload('reorder'),'func beta() string { return "alpha" }\n'+currentSource.slice(0,currentSource.indexOf('func beta')));
 await operation('Copy current fragment','fragment');const captured='func alpha(a int';assert.equal(await bindDownload('fragment'),captured);assert.equal(await evaluate(`document.querySelector('#testing-fragment').value`),captured);
 await operation('Embed captured fragment','embed');assert.equal(await bindDownload('embed'),'type Web4Host struct {\n\tTag string\n\tPayload []byte\n}\n'+captured+'\n');assert.equal(await evaluate(`document.querySelector('#testing-fragment').value`),captured);
 // Inspect the actual added operation surface in inherited desktop/narrow themes.
 await evaluate(`document.documentElement.setAttribute('data-theme','light');Array.from(document.querySelectorAll('h2')).find(h=>h.textContent==='Operations on current input').scrollIntoView();window.scrollBy(0,-160)`);await delay(300);if(evidence){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,'operations-desktop.png'),Buffer.from(shot.data,'base64'));}
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:1000,deviceScaleFactor:1,mobile:true});await evaluate(`document.documentElement.setAttribute('data-theme','dark');Array.from(document.querySelectorAll('h2')).find(h=>h.textContent==='Operations on current input').scrollIntoView();window.scrollBy(0,-160)`);await delay(300);assert.equal(await evaluate('document.documentElement.scrollWidth>window.innerWidth'),false);if(evidence){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,'operations-mobile.png'),Buffer.from(shot.data,'base64'));}
 await call('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});
 await operation('Insert tokens at evasion interval','evasion');assert((await bindDownload('evasion')).includes('break ;'));assert((await evaluate('document.body.innerText')).includes('Edited/custom inputs: no retained native expectation applies.'));
 const beforeRefusal=await evaluate(`document.querySelector('#testing-copy').value`);await setValue('#rename-from','absent');await button('Rename current identifiers');await key('Enter');await wait(`document.body.innerText.includes('Identifier not found')`);assert.equal(await evaluate(`document.querySelector('#testing-copy').value`),beforeRefusal);assert.equal(await hasDownload(),false);
 // Named-operation workers obey the same cancellation and late-result guards.
 await choose('D1');holdWasm=true;const heldCount=held.length;await button('Reformat current input');await key('Enter');for(let i=0;i<100&&held.length===heldCount;i++)await delay(30);assert(held.length>heldCount);await evaluate(`window.__operationSaved=window.__jobs.at(-1).onmessage`);await cancelRecipe();holdWasm=false;for(const r of held)if(!r.destroyed)r.end(fs.readFileSync(root+'/out/wasm/tw_wasm.wasm'));await evaluate(`window.__operationSaved({data:{operationOutput:'STALE OPERATION'}})`);await delay(600);assert.equal(await hasDownload(),false);assert.notEqual(await evaluate(`document.querySelector('#testing-copy').value`),'STALE OPERATION');
 await choose('D2');const currentCopy=await evaluate(`document.querySelector('#testing-copy').value`);await evaluate(`window.__operationSaved({data:{operationOutput:'STALE AFTER REPLACEMENT'}})`);assert.equal(await evaluate(`document.querySelector('#testing-copy').value`),currentCopy);
 holdWasm=true;const oldHeld=held.length;await button('Reformat current input');await key('Enter');for(let i=0;i<100&&held.length===oldHeld;i++)await delay(30);assert(held.length>oldHeld);await evaluate(`window.__unmountedOperation=window.__jobs.at(-1).onmessage`);await button('Replay report');await key('Enter');holdWasm=false;for(const r of held)if(!r.destroyed)r.end(fs.readFileSync(root+'/out/wasm/tw_wasm.wasm'));await button('How matching works');await key('Enter');await wait(`document.body.innerText.includes('native body digest reproduced')`);const remountedCopy=await evaluate(`document.querySelector('#testing-copy').value`);await evaluate(`window.__unmountedOperation({data:{operationOutput:'STALE AFTER UNMOUNT'}})`);assert.equal(await evaluate(`document.querySelector('#testing-copy').value`),remountedCopy);
 retain('named-operation-results.json',{droppedInputOperations:true,deterministicOutputs:true,observableFragmentAndEmbedding:true,copyEditorChaining:true,refusalPreservesBytes:true,operationCancelAndLateOutputIgnored:true,operationReplacementAndUnmountGuarded:true,rows:operationRows});
 const report={kind:'isolated headless browser synthetic correctness; no native CLI calls',chrome:await send('Browser.getVersion'),downloadByteEqual:snapshots,namedCurrentInputOperations:true,recipeLoadCancellationAndSupersession:true,manualEditLive:true,dropLive:true,oversizeBeforeRead:true,invalidUtf8Refused:true,staleOutputRemoved:true,cancelAssetLoadAndLateCallbackIgnored:true,assetFailureRetry:true,mobileNoDocumentOverflow:true,keyboard:['Enter navigation','Enter recipe/control selection','Enter live download','Enter Cancel'],requests,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown'),limitations:['CDP replaces file chooser','No full AT/keyboard/physical-device acceptance','Asset-phase cancellation only','No OS network denial/privacy/baseline certification']};
 assert.equal(report.exceptions.length,0);retain('browser-results.json',report);console.log(JSON.stringify(report,null,2));
} catch(error){retain('browser-failure.json',diagnostic());throw error;} finally {if(ws)ws.close();chrome.kill('SIGTERM');server.close();await delay(1000);fs.rmSync(tmp,{recursive:true,force:true});}

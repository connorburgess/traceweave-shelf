import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {engineOracle} from '../support/engine-oracle.mjs';
const root=process.cwd(), evidence=process.env.FINGERPRINT_EVIDENCE_DIR;
function retain(name, data) { if (evidence) { fs.mkdirSync(evidence, {recursive:true}); fs.writeFileSync(path.join(evidence,name),JSON.stringify(data,null,2)+'\n'); } }
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-fingerprint-browser-'));
const download=path.join(tmp,'downloads');fs.mkdirSync(download);
const source=path.join(tmp,'case.go');fs.writeFileSync(source,'package main\nfunc Sum(a,b int) int { return a+b }\n');
const validGo=fs.readFileSync(source,'utf8');
const oracle=await engineOracle(root,tmp);
const requests=[];
let failWasm=false;
let holdWasm=false; const held=[];
let diagnostic=()=>({requests});
const server=http.createServer((req,res)=>{
 const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 const file=path.resolve(root,'out','.'+(pathname==='/'?'/index.html':pathname));
 if(!file.startsWith(path.join(root,'out')+path.sep)){res.writeHead(403).end();return;}
 requests.push(pathname);
 if (holdWasm && pathname==='/wasm/tw_wasm.wasm') {held.push(res);return;}
 if (failWasm && pathname==='/wasm/tw_wasm.wasm') {res.writeHead(503).end();return;}
 if(!fs.existsSync(file)){res.writeHead(404).end();return;}
 res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.wasm')?'application/wasm':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream');res.end(fs.readFileSync(file));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const chrome=cp.spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[
 '--headless=new','--password-store=basic','--use-mock-keychain','--disable-crash-reporter','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-default-apps','--metrics-recording-only','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',`--user-data-dir=${tmp}/profile`,'--remote-debugging-port=0','about:blank'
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
 await wait(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Fingerprint')`);
 await wait(`document.readyState === 'complete'`); await delay(1000);
 // Native keyboard activation after asset loading/hydration; no readiness timing claim.
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint').focus()`);await key('Enter');
 await wait(`!!document.querySelector('#fingerprint-files')`);
 assert.equal(await evaluate(`document.querySelector('#fingerprint-files').getAttribute('type')`),'file');
 const pickerTarget='#fingerprint-choose'
 assert(await evaluate(`(()=>{
  const input=document.querySelector('#fingerprint-files')
  const target=document.querySelector('${pickerTarget}')
  return input.multiple && input.hidden && !input.checkVisibility() &&
   input.getAttribute('aria-label')==='Choose source files' &&
   target.innerText==='Choose source files' && target.checkVisibility()
 })()`),'One visible action for the resetting multiple file input')
 await evaluate(`document.querySelector('#fingerprint-profile').focus()`);await key('Tab');
 assert.equal(await evaluate('document.activeElement.id'),'fingerprint-choose')
 assert(await evaluate(`document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).boxShadow!=='none'`))
 await call('Page.setInterceptFileChooserDialog',{enabled:true})
 await key('Enter')
 const dialogs=()=>events.filter(e=>e.method==='Page.fileChooserOpened')
 for(let i=0;i<100&&!dialogs().length;i++)await delay(50)
 assert.deepEqual(dialogs().map(e=>e.params.mode),['selectMultiple'])
 await call('Page.setInterceptFileChooserDialog',{enabled:false})
 const doc=await call('DOM.getDocument');const node=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#fingerprint-files'});
 const chooseNode=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector:pickerTarget})
 const chooserDescription=async()=>{
  const {nodes}=await call('Accessibility.getPartialAXTree',chooseNode)
  return nodes[0].description.value
 }
 const fileControl=await call('DOM.describeNode',{nodeId:node.nodeId})
 assert.equal(dialogs()[0].params.backendNodeId,fileControl.node.backendNodeId)
 // CDP substitutes only for OS file chooser; native chooser usability is not asserted.
 await call('DOM.setFileInputFiles',{nodeId:node.nodeId,files:[source]});
 await wait(`document.body.innerText.includes('1 file selected')`);
 assert(await evaluate(`(()=>{
  const input=document.querySelector('#fingerprint-files')
  const row=input.closest('.panel').querySelector('li')
  return input.value==='' && input.files.length===0 &&
   document.querySelector('${pickerTarget}').getAttribute('aria-describedby').split(' ').includes('fingerprint-selection') &&
   document.querySelector('#fingerprint-selection').innerText.includes('1 file.') &&
   row?.innerText.startsWith('case.go —') &&
   row.checkVisibility({opacityProperty:true,visibilityProperty:true})
 })()`),'Accepted file stays listed after the native picker resets')
 assert.equal(await evaluate('document.activeElement.id'),'fingerprint-choose')
 await key('Tab')
 assert.equal(await evaluate('document.activeElement.textContent'),'Fingerprint files');
 await key('Enter');
 await wait(`document.body.innerText.includes('Catalogue ready. Review every entry')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Download catalogue').focus()`);await key('Enter');
 await waitDownload('case.go.go-tokens.catalogue.json');
 const bytes=fs.readFileSync(download+'/case.go.go-tokens.catalogue.json');
 await key('Tab');assert.equal(await evaluate('document.activeElement.textContent'),'Download exact configuration');await key('Enter');
 await waitDownload('case.go.go-tokens.config.json');
 const nativeOut=path.join(tmp,'native.catalogue.json');
 oracle.buildCatalogue(download+'/case.go.go-tokens.config.json',[['case.go',source]],nativeOut);const native=fs.readFileSync(nativeOut);assert.deepEqual(bytes,native);
 // FP-1: refusal must precede reads and worker creation. The earlier file, its catalogue and its status stay.
 const settled=await evaluate(`document.querySelector('[role="status"]').textContent`)
 await evaluate(`(()=>{window.__fpProbe={workers:0,reads:0};const W=window.Worker;window.Worker=class extends W{constructor(...args){super(...args);window.__fpProbe.workers++;}};const slice=File.prototype.slice;File.prototype.slice=function(...args){window.__fpProbe.reads++;return slice.apply(this,args);};})()`);
 const idRefusals=['Foo.go','two words.go','é.go','--flag.go','a'.repeat(62)+'.go'];
 const alertSelector='section[aria-labelledby="fingerprint-title"] [role="alert"]'
 const mixed=['Audit Test Note.go','Second Example.go']
 const validSibling='valid.go'
 for(const rejected of [...idRefusals.map(name=>[name]),mixed]){
  const names=rejected===mixed ? [validSibling,...mixed] : rejected
  const before=await evaluate(`({...window.__fpProbe})`);
  await evaluate(`(()=>{
   const d=new DataTransfer()
   for(const name of ${JSON.stringify(names)}) d.items.add(new File(['package main'],name))
   document.querySelector('#fingerprint-files').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}))
  })()`)
  // A previous refusal can have the same status and introductory text.
  await wait(`(()=>{
   const alerts=document.querySelectorAll('${alertSelector}')
   if(alerts.length!==1) return false
   const originals=Array.from(alerts[0].querySelectorAll('bdi'),el=>el.textContent)
   return JSON.stringify(originals)===JSON.stringify(${JSON.stringify(rejected)})
  })()`)
  if(rejected===mixed){
   const feedback=await evaluate(`(()=>{
    const alert=document.querySelector('${alertSelector}')
    return {text:alert.textContent,suggestions:Array.from(alert.querySelectorAll('code'),el=>el.textContent)}
   })()`)
   assert.deepEqual(feedback.suggestions,['audit-test-note.go','second-example.go'])
   assert.equal(feedback.text.includes(validSibling),false)
  }
  if(rejected===mixed)assert((await chooserDescription()).includes('audit-test-note.go'))
  assert(await evaluate(`document.querySelector('${pickerTarget}').getAttribute('aria-describedby').split(' ').includes('fingerprint-names')`))
  assert(await evaluate(`document.querySelector('${alertSelector}').textContent.includes('Still selected: case.go, chosen earlier.')`))
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint files').disabled`),false);
  assert.equal(await evaluate(`document.querySelector('[role="status"]').textContent`),settled);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).filter(b=>b.textContent==='Download catalogue'||b.textContent==='Download exact configuration').length`),2);
  assert.deepEqual(await evaluate(`({...window.__fpProbe})`),before);
 }
 const exact64='a'.repeat(61)+'.go';
 // A valid 64-character ID must fit the available row both before and after the job.
 await call('Emulation.setDeviceMetricsOverride',{width:320,height:800,deviceScaleFactor:1,mobile:false});
 const checkNameWidth=async expected=>assert.deepEqual(await evaluate(`Array.from(
  document.querySelectorAll('section[aria-labelledby="fingerprint-title"] .panel li')
 ).filter(el=>el.textContent.includes(${JSON.stringify(exact64)})).map(el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth)`),expected);
 await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File([${JSON.stringify(validGo)}],${JSON.stringify(exact64)}));document.querySelector('#fingerprint-files').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));})()`);
 await wait(`document.body.innerText.includes('1 file selected. Ready to fingerprint.')`);
 assert(await evaluate(`(()=>{
  const target=document.querySelector('${pickerTarget}')
  const box=target.getBoundingClientRect()
  const zone=document.querySelector('#fingerprint-files').parentElement.getBoundingClientRect()
  return innerWidth===320 && box.left>=Math.max(0,zone.left) && box.right<=Math.min(320,zone.right) &&
   target.clientWidth>0 && target.scrollWidth<=target.clientWidth &&
   target.clientHeight>0 && target.scrollHeight<=target.clientHeight
 })()`),'Picker action and text fit the drop zone at 320px')
 assert(!(await chooserDescription()).includes('audit-test-note.go'))
 assert.equal(await evaluate("document.getElementById('fingerprint-names')===null"),true)
 assert.equal(await evaluate(`document.querySelector('${pickerTarget}').getAttribute('aria-describedby').includes('fingerprint-names')`),false)
 await checkNameWidth([true]);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint files').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Catalogue ready. Review every entry')`);
 assert((await evaluate(`document.body.innerText`)).includes(exact64+': ok'));
 await checkNameWidth([true,true]);
 await call('Emulation.clearDeviceMetricsOverride');
 // Drop path uses the same File objects, with no input text decoding by the UI.
 await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File([${JSON.stringify(validGo)}],'drop.go'));document.querySelector('#fingerprint-files').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));})()`);
 await wait(`document.body.innerText.includes('drop.go —')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint files').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Catalogue ready. Review every entry')`);
 // Over-limit selection is refused before worker start, with a clear error, and the finished catalogue of the earlier file stays.
 await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File([new Uint8Array(1048577)],'large.go'));document.querySelector('#fingerprint-files').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));})()`);
 await wait(`document.body.innerText.includes('maximum source size')`);
 assert(await evaluate(`document.body.innerText.includes('Still selected: drop.go, chosen earlier.')`));
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download catalogue')`),true);
 // Cancel during a deliberately delayed local asset response, not a core phase/timing budget probe.
 holdWasm=true;
 await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File([${JSON.stringify(validGo)}],'retry.go'));document.querySelector('#fingerprint-files').parentElement.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));})()`);
 await wait(`document.body.innerText.includes('retry.go —')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint files').click()`);
 for(let i=0;i<100&&!held.length;i++)await delay(50);
 assert(held.length,'asset request reached controlled delay');
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel fingerprinting').click()`);
 await wait(`document.body.innerText.includes('Cancelled. No catalogue')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download catalogue')`),false);
 holdWasm=false; for(const res of held) {if(!res.destroyed) res.end(fs.readFileSync(path.join(root,'out/wasm/tw_wasm.wasm')));}
 // A real asset refusal must not publish a catalogue; a subsequent job can recover.
 failWasm=true;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint files').click()`);
 await wait(`!!document.querySelector('[role="alert"]')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download catalogue')`),false);
 failWasm=false;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Fingerprint files').click()`);
 await wait(`document.body.innerText.includes('Catalogue ready. Review every entry')`);
 const report={chrome:(await send('Browser.getVersion')),scope:'Disposable local headless Chrome; synthetic files only; no shared browser. CDP file injection substitutes for native chooser, not an OS chooser accessibility test.',keyboard:['Enter activates Fingerprint navigation','Tab moves profile -> Choose source files -> Start','Enter requests the matching multi-file chooser','Enter starts actual worker job','Enter downloads exact catalogue','Tab then Enter downloads config'],cliByteEqualDownload:oracle.native,oracleByteEqualDownload:true,sha256:createHash('sha256').update(bytes).digest('hex'),dropJobComplete:true,overLimitRefusal:true,invalidIdEarlyRefusals:idRefusals.length,exact64ReadyAndBuilt:true,assetLoadJobCancelled:true,assetFailureRefused:true,retryRecovered:true,requests,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown')};
 assert.equal(report.exceptions.length,0);
 retain('browser-results.json',report);console.log(JSON.stringify(report,null,2));
} catch(error){retain('browser-failure.json',diagnostic());throw error;} finally {if(ws)ws.close();chrome.kill('SIGTERM');server.close();await delay(1000);fs.rmSync(tmp,{recursive:true,force:true});}

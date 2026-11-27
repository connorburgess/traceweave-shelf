import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import ts from 'typescript';
const load=createRequire(import.meta.url);
const root=process.cwd(), evidence=process.env.CATALOGUE_COMPARE_EVIDENCE_DIR;
function retain(name, data) { if (evidence) { fs.mkdirSync(evidence, {recursive:true}); fs.writeFileSync(path.join(evidence,name),JSON.stringify(data,null,2)+'\n'); } }
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-catalogue-browser-'));
const download=path.join(tmp,'downloads');fs.mkdirSync(download);
const source=path.join(tmp,'case.go');fs.writeFileSync(source,'package main\nfunc Sum(a,b int) int { return a+b }\n');
const privateDir=path.join(tmp,'private');fs.mkdirSync(privateDir);
const cli=process.env.TRACEWEAVE_CLI;assert(cli,'Set TRACEWEAVE_CLI');
const cliEnv={...process.env,TRACEWEAVE_PRIVATE_DIR:privateDir};
const stamp=JSON.parse(cp.execFileSync(cli,['--version-json'],{env:cliEnv}));fs.writeFileSync(path.join(tmp,'version.json'),JSON.stringify(stamp));
assert.equal(stamp.stamp,'stamped');assert.equal(stamp.implementation.commit,'dcaa0d42e9de63d23aa113d9306134de9b28942c');
fs.writeFileSync(path.join(tmp,'wasm.cjs'),ts.transpileModule(fs.readFileSync(path.join(root,'src/lib/wasm.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
const configs=load(path.join(tmp,'wasm.cjs'));
const extraction=path.join(tmp,'extract.json'),comparison=path.join(tmp,'compare.json'),reference=path.join(tmp,'reference.json'),candidate=path.join(tmp,'candidate.json');
fs.writeFileSync(extraction,configs.getExtractionConfigJson('go-tokens'));fs.writeFileSync(comparison,configs.getComparisonConfigJson('go-tokens'));
cp.execFileSync(cli,['build-catalogue','--config',extraction,'--source',`case.go=${source}`,'--out',reference],{env:cliEnv});
cp.execFileSync(cli,['build-catalogue','--config',extraction,'--source',`case.go=${source}`,'--out',candidate],{env:cliEnv});
const expected=path.join(tmp,'expected.body.json');cp.execFileSync(cli,['compare','--config',comparison,'--reference',reference,'--candidate',candidate,'--body-only','--out',expected],{env:cliEnv});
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
 '--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-default-apps','--metrics-recording-only','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',`--user-data-dir=${tmp}/profile`,'--remote-debugging-port=0','about:blank'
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
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Catalogue comparison').focus()`);await key('Enter');
 await wait(`!!document.querySelector('#catalogue-reference')`);
 const select=async(selector,files)=>{const doc=await call('DOM.getDocument');const node=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector});await call('DOM.setFileInputFiles',{nodeId:node.nodeId,files});};
 await select('#catalogue-comparisonConfig',[comparison]);await select('#catalogue-reference',[reference]);await select('#catalogue-candidate',[candidate]);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Report body ready.')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Download canonical report body').focus()`);await key('Enter');
 await waitDownload('comparison.body.json');assert.deepEqual(fs.readFileSync(download+'/comparison.body.json'),fs.readFileSync(expected));
 const cataloguePathSha=createHash('sha256').update(fs.readFileSync(expected)).digest('hex');
 // Change path explicitly. Selection injection stands in for native OS choosers, not keyboard acceptance.
 await evaluate(`(()=>{const s=document.querySelector('#catalogue-path');s.value='sources';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(`!!document.querySelector('#catalogue-sources')`);
 await select('#catalogue-comparisonConfig',[comparison]);await select('#catalogue-reference',[reference]);await select('#catalogue-extractionConfig',[extraction]);await select('#catalogue-sources',[source]);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Report body ready.')`);
 assert((await evaluate(`document.querySelector('pre').textContent`)).includes(cataloguePathSha)===false); // digest is outside canonical body
 // Download completion must correspond to this new click, not an earlier completed download event.
 events.splice(0,events.length);fs.unlinkSync(download+'/comparison.body.json');
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Download canonical report body').focus()`);await key('Enter');await waitDownload('comparison.body.json');
 assert.deepEqual(fs.readFileSync(download+'/comparison.body.json'),fs.readFileSync(expected));
 await key('Tab');assert.equal(await evaluate('document.activeElement.textContent'),'Download built candidate catalogue');await key('Enter');await waitDownload('candidate.catalogue.json');
 assert.deepEqual(fs.readFileSync(download+'/candidate.catalogue.json'),fs.readFileSync(candidate));
 // Apply FP-1 discipline to this separate candidate-source selector before any new worker.
 await evaluate(`(()=>{window.__compareProbe={workers:0,reads:0};const W=window.Worker;window.Worker=class extends W{constructor(...args){super(...args);window.__compareProbe.workers++;}};const slice=File.prototype.slice;File.prototype.slice=function(...args){window.__compareProbe.reads++;return slice.apply(this,args);};})()`);
 const invalidIds=['Foo.go','two words.go','é.go','--flag.go','a'.repeat(62)+'.go'];
 for(const name of invalidIds){
  const file=path.join(tmp,name);fs.writeFileSync(file,fs.readFileSync(source));
  await select('#catalogue-sources',[file]);await wait(`document.body.innerText.includes('Rename incompatible files')`);
  assert.deepEqual(await evaluate(`({...window.__compareProbe})`),{workers:0,reads:0});
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download canonical report body')`),false);
 }
 await select('#catalogue-sources',[source]);await wait(`!document.querySelector('[role="alert"]')`);
 const bad=path.join(tmp,'bad.json');fs.writeFileSync(bad,'{"__proto__":{"x":"<img src=x onerror=alert(1)>"}}');
 await select('#catalogue-reference',[bad]);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download canonical report body')`),false);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 await wait(`document.body.innerText.includes('Engine rejected the comparison.')`);
 assert.equal(await evaluate(`document.querySelector('pre').querySelectorAll('img,script').length`),0);
 // Valid bounded output still records engine rejection; no HTML execution or fabricated match.
 await select('#catalogue-reference',[reference]);
 holdWasm=true;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 for(let i=0;i<100&&!held.length;i++)await delay(50);assert(held.length);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel catalogue comparison').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Cancelled. No report body')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download canonical report body')`),false);
 holdWasm=false;for(const res of held)if(!res.destroyed)res.end(fs.readFileSync(path.join(root,'out/wasm/tw_wasm.wasm')));
 failWasm=true;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);await wait(`!!document.querySelector('[role="alert"]')`);
 failWasm=false;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);await wait(`document.body.innerText.includes('Report body ready.')`);
 const large=path.join(tmp,'large.json');fs.writeFileSync(large,Buffer.alloc(4194305));await select('#catalogue-reference',[large]);
 await wait(`document.body.innerText.includes('refused before reading')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download canonical report body')`),false);
 const report={chrome:await send('Browser.getVersion'),cliStamp:stamp,bothPathsDownloadByteEqual:true,candidateDownloadByteEqual:true,bodySha256:cataloguePathSha,untrustedInputRejected:true,invalidSourceIdsEarlyRefused:invalidIds.length,noHtmlElementsInPreview:true,staleDownloadInvalidated:true,oversizeRefused:true,assetLoadCancelled:true,assetFailureAndRetry:true,keyboard:['Enter navigation','Enter Start both paths','Enter body download both paths','Tab+Enter candidate download','Enter Cancel'],limitations:['CDP selection substitutes for OS chooser','No physical device/AT/full keyboard acceptance','Controlled asset delay, not core-phase/timing evidence','Loopback correctness, not network-denial proof'],requests,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown')};
 assert.equal(report.exceptions.length,0);retain('browser-results.json',report);console.log(JSON.stringify(report,null,2));
} catch(error){retain('browser-failure.json',diagnostic());throw error;} finally {if(ws)ws.close();chrome.kill('SIGTERM');server.close();await delay(1000);fs.rmSync(tmp,{recursive:true,force:true});}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {engineOracle} from '../support/engine-oracle.mjs';
const load=createRequire(import.meta.url);
const root=process.cwd(), evidence=process.env.REPORT_REPLAY_EVIDENCE_DIR;
function retain(name, data) { if (evidence) { fs.mkdirSync(evidence, {recursive:true}); fs.writeFileSync(path.join(evidence,name),JSON.stringify(data,null,2)+'\n'); } }
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-replay-browser-'));
const download=path.join(tmp,'downloads');fs.mkdirSync(download);
const source=path.join(tmp,'case.go');fs.writeFileSync(source,'package main\nfunc Sum(a,b int) int { return a+b }\n');
const oracle=await engineOracle(root,tmp),stamp=oracle.stamp;
fs.writeFileSync(path.join(tmp,'wasm.cjs'),ts.transpileModule(fs.readFileSync(path.join(root,'src/lib/wasm.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
const configs=load(path.join(tmp,'wasm.cjs'));
const extraction=path.join(tmp,'extract.json'),comparison=path.join(tmp,'compare.json'),reference=path.join(tmp,'reference.json'),candidate=path.join(tmp,'candidate.json');
fs.writeFileSync(extraction,configs.getExtractionConfigJson('go-tokens'));fs.writeFileSync(comparison,configs.getComparisonConfigJson('go-tokens'));
oracle.buildCatalogue(extraction,[['case.go',source]],reference);
oracle.buildCatalogue(extraction,[['case.go',source]],candidate);
const expected=path.join(tmp,'expected.body.json');oracle.compareBody(comparison,reference,candidate,expected);
const fullReport=path.join(tmp,'expected.report.json');if(oracle.native)oracle.compareReport(comparison,reference,candidate,fullReport);
// P1: a different candidate gives a report whose two catalogues can be swapped by mistake.
const otherSource=path.join(tmp,'other.go');fs.writeFileSync(otherSource,'package other\nfunc Scale(v int) int { return v*3+1 }\nfunc Shift(v int) int { return v-7 }\n');
const other=path.join(tmp,'other.json');oracle.buildCatalogue(extraction,[['other.go',otherSource]],other);
const otherBody=path.join(tmp,'other.body.json');oracle.compareBody(comparison,reference,other,otherBody);
const alteredConfig=path.join(tmp,'changed-config.json');const changed=JSON.parse(fs.readFileSync(comparison));changed.mergeGap++;fs.writeFileSync(alteredConfig,JSON.stringify(changed)+'\n');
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
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Replay report').focus()`);await key('Enter');
 await wait(`!!document.querySelector('#replay-loaded')`);
 const select=async(selector,files)=>{const doc=await call('DOM.getDocument');const node=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector});await call('DOM.setFileInputFiles',{nodeId:node.nodeId,files});};
 const focus=async text=>evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(text)}).focus()`);
 const run=async()=>{await focus('Replay comparison');await key('Enter');};
 // Required dependencies refused before worker creation or reads.
 await evaluate(`(()=>{window.__replayProbe={workers:0,reads:0};const W=window.Worker;window.Worker=class extends W{constructor(...args){super(...args);window.__replayProbe.workers++;}};const slice=File.prototype.slice;File.prototype.slice=function(...args){window.__replayProbe.reads++;return slice.apply(this,args);};})()`);
 await run();await wait(`document.body.innerText.includes('Select existing report/body')`);
 assert.deepEqual(await evaluate(`({...window.__replayProbe})`),{workers:0,reads:0});
 const deps=async()=>{await select('#replay-config',[comparison]);await select('#replay-reference',[reference]);await select('#replay-candidate',[candidate]);};
 assert.equal(await evaluate(`!!document.querySelector('#replay-kind')`),false);
 await deps();await select('#replay-loaded',[expected]);await run();await wait(`document.querySelector('[role="status"]').textContent==='Reproduced.'`);
 // P3: one headline; digests sit under Technical details.
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('h2')).filter(h=>/reproduced/i.test(h.textContent)).map(h=>h.textContent).join('|')`),'Reproduced: these files give exactly the same report ✓');
 assert.equal(await evaluate(`document.body.innerText.split('Reproduced').length-1`),2);
 assert.equal(await evaluate(`document.body.innerText.includes('Recomputed bodySha256')`),false);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('details')).some(d=>d.textContent.includes('Recomputed bodySha256'))`),true);
 assert(await evaluate(`document.body.innerText.includes('Reproducing a report is separate from what the comparison found. The recomputed comparison status is compared.')`));
 await focus('Download recomputed body');await key('Enter');await waitDownload('replayed.body.json');assert.deepEqual(fs.readFileSync(download+'/replayed.body.json'),fs.readFileSync(expected));
 // Path format is explicit and clears prior inputs/output. Full reports come only from the native CLI.
 if(oracle.native){
 await select('#replay-loaded',[fullReport]);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download recomputed body')`),false);
 await run();await wait(`document.querySelector('[role="status"]').textContent==='Reproduced.'`);
 assert(await evaluate(`document.body.innerText.includes('Saved report format: full report')||Array.from(document.querySelectorAll('details')).some(d=>d.textContent.includes('Saved report format: full report'))`));
 events.splice(0,events.length);fs.unlinkSync(download+'/replayed.body.json');await focus('Download recomputed body');await key('Enter');await waitDownload('replayed.body.json');assert.deepEqual(fs.readFileSync(download+'/replayed.body.json'),fs.readFileSync(expected));
 }
 await select('#replay-config',[alteredConfig]);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download recomputed body')`),false);
 await run();await wait(`document.querySelector('[role="status"]').textContent==='Not reproduced.'`);
 // P1: the changed file is named, and only that one.
 assert(await evaluate(`document.body.innerText.includes('Comparison configuration (changed-config.json) isn’t the one the report was made from.')`));
 assert.equal(await evaluate(`(t=>t.includes('Reference catalogue (')||t.includes('Candidate catalogue ('))(document.body.innerText.slice(document.body.innerText.indexOf('Not reproduced:')))`),false);
 // P1: swapped catalogues are named as a likely swap.
 await select('#replay-config',[comparison]);await select('#replay-loaded',[otherBody]);await select('#replay-reference',[other]);await select('#replay-candidate',[reference]);
 await run();await wait(`document.querySelector('[role="status"]').textContent==='Not reproduced.'`);
 assert(await evaluate(`document.body.innerText.includes('Reference catalogue (other.json) isn’t the one the report was made from. It matches the report’s candidate catalogue: were they swapped?')`));
 assert(await evaluate(`document.body.innerText.includes('Candidate catalogue (reference.json) isn’t the one the report was made from. It matches the report’s reference catalogue: were they swapped?')`));
 await select('#replay-loaded',[expected]);await select('#replay-reference',[reference]);await select('#replay-candidate',[candidate]);
 // Malformed dependency is honestly rendered as rejected, distinct from equality.
 const bad=path.join(tmp,'bad.json');fs.writeFileSync(bad,'{"__proto__":{"x":"<img src=x onerror=alert(1)>"}}');
 await select('#replay-config',[comparison]);await select('#replay-candidate',[bad]);await run();await wait(`document.body.innerText.includes('The recomputed comparison status is rejected (reason code malformed-catalogue)')`);
 assert.equal(await evaluate(`document.querySelector('pre').querySelectorAll('img,script').length`),0);
 await select('#replay-candidate',[candidate]);await select('#replay-loaded',[bad]);await run();await wait(`document.body.innerText.includes('is not a Traceweave report or report body')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download recomputed body')`),false);
 await select('#replay-loaded',[oracle.native?fullReport:expected]);holdWasm=true;await run();
 for(let i=0;i<100&&!held.length;i++)await delay(50);assert(held.length);
 await focus('Cancel replay');await key('Enter');await wait(`document.body.innerText.includes('Cancelled. No replay output')`);
 holdWasm=false;for(const res of held)if(!res.destroyed)res.end(fs.readFileSync(path.join(root,'out/wasm/tw_wasm.wasm')));
 await delay(300);assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download recomputed body')`),false);
 failWasm=true;await run();await wait(`!!document.querySelector('[role="alert"]')`);failWasm=false;await run();await wait(`document.querySelector('[role="status"]').textContent==='Reproduced.'`);
 const large=path.join(tmp,'large.json');fs.writeFileSync(large,Buffer.alloc(8388609));await select('#replay-loaded',[large]);await wait(`document.body.innerText.includes('refused before reading')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download recomputed body')`),false);
 const report={chrome:await send('Browser.getVersion'),cliStamp:stamp,nativeParity:oracle.native,bodyAndFullReportReplay:oracle.native,exactDownloadByteEquality:true,bodySha256:createHash('sha256').update(fs.readFileSync(expected)).digest('hex'),changedConfigMismatch:true,changedFileNamed:true,swappedCataloguesNamed:true,formatDetectedWithoutSelect:true,singleHeadline:true,malformedDependencyRejected:true,malformedLoadedReportRefused:true,missingDependencyBeforeWorker:true,oversizeEarlyRefusal:true,staleOutputInvalidated:true,assetCancellation:true,assetFailureRetry:true,noHtmlElementsInPreview:true,keyboard:['Enter navigation','Enter replay both formats','Enter download both formats','Enter Cancel'],limitations:['CDP file injection substitutes for chooser','No full keyboard-only/AT/visual acceptance','Controlled asset-load cancellation only','Loopback correctness, not OS network denial'],requests,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown')};
 assert.equal(report.exceptions.length,0);retain('browser-results.json',report);console.log(JSON.stringify(report,null,2));
} catch(error){retain('browser-failure.json',diagnostic());throw error;} finally {if(ws)ws.close();chrome.kill('SIGTERM');server.close();await delay(1000);fs.rmSync(tmp,{recursive:true,force:true});}

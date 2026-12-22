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
const root=process.cwd(), evidence=process.env.CATALOGUE_COMPARE_EVIDENCE_DIR;
function retain(name, data) { if (evidence) { fs.mkdirSync(evidence, {recursive:true}); fs.writeFileSync(path.join(evidence,name),JSON.stringify(data,null,2)+'\n'); } }
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-catalogue-browser-'));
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
// Made-up text for the K1 "not available yet" path and the K2 mode-mismatch hint.
const textSource=path.join(tmp,'note-a.txt');fs.writeFileSync(textSource,'The made-up lighthouse keeper logged every passing ship in a careful pencil hand each evening.\n');
const textExtraction=path.join(tmp,'text-extract.json'),textCatalogue=path.join(tmp,'text.catalogue.json');fs.writeFileSync(textExtraction,configs.getExtractionConfigJson('text-plain'));
oracle.buildCatalogue(textExtraction,[['note-a.txt',textSource]],textCatalogue);
const textOracle=path.join(tmp,'text-mode-mismatch.body.json');oracle.compareBody(comparison,textCatalogue,textCatalogue,textOracle);
assert.equal(JSON.parse(fs.readFileSync(textOracle)).rejection.code,'mode-mismatch');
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
 // K1: no comparison configuration is uploaded; the Go reference catalogue selects Shelf's shipped one.
 assert.equal(await evaluate(`document.querySelector('#catalogue-comparisonConfig').closest('details').open`),false);
 // Pickers: a refused file is explained in its own field and leaves the earlier file selected; with none, the configuration used instead is named.
 await evaluate(`(()=>{window.__pickerProbe={workers:0,reads:0};const W=window.Worker;window.Worker=class extends W{constructor(...args){super(...args);window.__pickerProbe.workers++;}};for(const m of ['slice','text','arrayBuffer','stream']){const read=File.prototype[m];File.prototype[m]=function(...args){window.__pickerProbe.reads++;return read.apply(this,args);};}})()`);
 const probe=()=>evaluate(`({...window.__pickerProbe})`);
 const compareNow=()=>evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 const hasReport=()=>evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download report')`);
 const LABELS={reference:'Reference catalogue',candidate:'Candidate catalogue',comparisonConfig:'Comparison configuration (exact bytes)',extractionConfig:'Candidate extraction configuration (exact bytes)'};
 const field=async name=>{
  const id='catalogue-'+name;
  const dom=await evaluate(`(()=>{const i=document.querySelector('#${id}'),e=document.querySelector('#${id}-error');return{shown:document.querySelector('#${id}-selection').textContent,hidden:i.getClientRects().length===0,left:i.files.length,refusal:e?.textContent??null,role:e?.getAttribute('role')??null};})()`);
  const doc=await call('DOM.getDocument'),node=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#'+id+'-choose'});
  const {nodes}=await call('Accessibility.getPartialAXTree',{nodeId:node.nodeId,fetchRelatives:false});
  const ax=nodes.find(n=>n.role?.value==='button');
  assert.equal(ax.name.value,'Choose file '+LABELS[name]);
  assert.equal(ax.description.value,!dom.refusal?dom.shown:dom.shown==='No file selected'&&!dom.refusal.includes('Still selected')?dom.shown+' '+dom.refusal:dom.refusal);
  assert(dom.hidden);assert.equal(dom.left,0,'the input is reset so the same file can be chosen again');
  assert.equal(dom.role,dom.refusal?'alert':null);
  return {shown:dom.shown,refusal:dom.refusal};
 };
 const accepted=file=>({shown:'Selected file '+path.basename(file),refusal:null}),none={shown:'No file selected',refusal:null};
 const settle=async(name,file,refused=false)=>{
  await select('#catalogue-'+name,[file]);
  await wait(refused?`!!document.querySelector('#catalogue-${name}-error')`:`document.querySelector('#catalogue-${name}-selection').textContent===${JSON.stringify(accepted(file).shown)}`);
  return field(name);
 };
 const bigConfig=path.join(tmp,'oversize-config.json'),bigCatalogue=path.join(tmp,'oversize-catalogue.json'),edge=path.join(tmp,'edge.json'),ambiguous=path.join(tmp,'No file selected');
 fs.writeFileSync(bigConfig,Buffer.alloc(65_537));fs.writeFileSync(bigCatalogue,Buffer.alloc(4_194_305));fs.writeFileSync(edge,Buffer.alloc(65_536));fs.writeFileSync(ambiguous,'{}');
 const kept=(file,refused,label,limit)=>({shown:'Selected file '+path.basename(file),refusal:path.basename(refused)+' was refused. '+LABELS[label]+': maximum '+limit+' bytes; refused before reading. Still selected: '+path.basename(file)+', chosen earlier.'});
 const refusedConfig='oversize-config.json was refused. '+LABELS.comparisonConfig+': maximum 65,536 bytes; refused before reading. ';
 const pickByProfile=refusedConfig+'Unless you choose another file, Shelf will use its own configuration if it has one for the reference catalogue’s profile.';
 const goInstead=refusedConfig+'Shelf’s comparison configuration for Go (go-tokens) will be used unless you choose another file.';
 const nothingInstead=refusedConfig+'Shelf has no configuration to use instead, so choose another file before comparing.';
 const clear=async()=>{await evaluate(`document.querySelector('button[aria-label="Clear comparison configuration"]').focus()`);await key('Enter');await wait(`!document.querySelector('button[aria-label="Clear comparison configuration"]')`);assert.equal(await evaluate('document.activeElement.id'),'catalogue-comparisonConfig-choose');assert.deepEqual(await field('comparisonConfig'),none);};
 await evaluate(`document.querySelector('#catalogue-comparisonConfig').closest('details').open=true`);
 await select('#catalogue-comparisonConfig',[comparison]);await wait(`document.body.innerText.includes('Using your comparison configuration: compare.json.')`);
 await select('#catalogue-comparisonConfig',[bigConfig]);await wait(`document.body.innerText.includes('refused before reading')`);
 assert.equal(await evaluate(`document.querySelector('#catalogue-comparisonConfig').files.length`),0,'a refused file must not stay visible in the picker');
 assert.deepEqual(await field('comparisonConfig'),kept(comparison,bigConfig,'comparisonConfig','65,536'));
 for(const file of [edge,ambiguous,comparison,comparison])assert.deepEqual(await settle('comparisonConfig',file),accepted(file));
 assert.deepEqual(await settle('comparisonConfig',bigConfig,true),kept(comparison,bigConfig,'comparisonConfig','65,536'));
 await clear();
 assert.deepEqual(await settle('comparisonConfig',bigConfig,true),{shown:'No file selected',refusal:pickByProfile});
 assert.deepEqual(await probe(),{workers:0,reads:0});
 // Other fields leave the refusal alone; the named fallback follows the reference catalogue.
 assert.deepEqual(await settle('candidate',bigCatalogue,true),{shown:'No file selected',refusal:'oversize-catalogue.json was refused. Candidate catalogue: maximum 4,194,304 bytes; refused before reading.'});
 assert.deepEqual(await probe(),{workers:0,reads:0});
 assert.deepEqual(await settle('reference',textCatalogue),accepted(textCatalogue));
 await wait(`document.querySelector('#catalogue-comparisonConfig-error')?.textContent===${JSON.stringify(nothingInstead)}`);
 assert.deepEqual(await settle('reference',reference),accepted(reference));
 await wait(`document.querySelector('#catalogue-comparisonConfig-error')?.textContent===${JSON.stringify(goInstead)}`);
 await wait(`document.body.innerText.includes('Using Shelf’s comparison configuration for Go (go-tokens), picked from the reference catalogue.')`);
 assert.equal((await field('candidate')).shown,'No file selected');assert((await field('candidate')).refusal);
 assert.deepEqual(await settle('candidate',candidate),accepted(candidate));
 assert.deepEqual(await field('comparisonConfig'),{shown:'No file selected',refusal:goInstead});
 for(const [width,height]of[[320,740],[390,844],[1366,900]]){
  await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<500});
  await evaluate(`document.querySelector('#catalogue-comparisonConfig-choose').scrollIntoView({block:'center'})`);await delay(150);
  assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`),'no sideways scroll at '+width);
  assert(await evaluate(`Array.from(document.querySelectorAll('.catalogue-file button,.catalogue-file p,.catalogue-file span')).every(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth;})`),'pickers fit at '+width);
  if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,`refused-${width}.png`),Buffer.from((await call('Page.captureScreenshot',{format:'png'})).data,'base64'));}
 }
 await call('Emulation.clearDeviceMetricsOverride');
 // The named configuration is the one used, and refusing another file keeps the finished report.
 await compareNow();await wait(`document.body.innerText.includes('Report ready.')`);
 assert.deepEqual(JSON.parse(await evaluate(`document.querySelector('pre').textContent`)),JSON.parse(fs.readFileSync(expected)));
 assert.deepEqual(await field('comparisonConfig'),{shown:'No file selected',refusal:goInstead});
 assert(await hasReport());
 assert.deepEqual(await settle('comparisonConfig',bigConfig,true),{shown:'No file selected',refusal:goInstead});
 assert(await hasReport());
 // Clear removes a refusal or an accepted file and keeps keyboard focus in the field.
 await clear();assert(await hasReport(),'clearing only a refusal changes no input');
 assert.deepEqual(await settle('comparisonConfig',comparison),accepted(comparison));
 await compareNow();await wait(`document.body.innerText.includes('Report ready.')`);
 await clear();assert.equal(await hasReport(),false);
 // The visible button opens this field's chooser from the keyboard; the dialog itself is intercepted.
 await call('Page.setInterceptFileChooserDialog',{enabled:true});await key('Enter');
 const chooser=()=>events.find(e=>e.method==='Page.fileChooserOpened');
 for(let i=0;i<100&&!chooser();i++)await delay(50);
 await call('Page.setInterceptFileChooserDialog',{enabled:false});
 const chooserDoc=await call('DOM.getDocument'),configInput=await call('DOM.querySelector',{nodeId:chooserDoc.root.nodeId,selector:'#catalogue-comparisonConfig'});
 assert.equal(chooser()?.params.backendNodeId,(await call('DOM.describeNode',{nodeId:configInput.nodeId})).node.backendNodeId);
 // Changing what is compared starts every picker again, including one only used with source files.
 const mode=value=>evaluate(`(()=>{const s=document.querySelector('#catalogue-path');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await settle('comparisonConfig',bigConfig,true);
 await mode('sources');await wait(`!!document.querySelector('#catalogue-extractionConfig')`);
 for(const name of ['reference','extractionConfig','comparisonConfig'])assert.deepEqual(await field(name),none);
 assert.deepEqual(await settle('extractionConfig',bigConfig,true),{shown:'No file selected',refusal:'oversize-config.json was refused. '+LABELS.extractionConfig+': maximum 65,536 bytes; refused before reading.'});
 assert.deepEqual(await settle('extractionConfig',extraction),accepted(extraction));
 await mode('catalogues');await wait(`!!document.querySelector('#catalogue-candidate')`);
 for(const name of ['reference','candidate','comparisonConfig'])assert.deepEqual(await field(name),none);
 await evaluate(`document.querySelector('#catalogue-comparisonConfig').closest('details').open=false`);
 await select('#catalogue-reference',[reference]);await select('#catalogue-candidate',[candidate]);
 await wait(`document.body.innerText.includes('Using Shelf’s comparison configuration for Go (go-tokens), picked from the reference catalogue.')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Report ready.')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Download report').focus()`);await key('Enter');
 await waitDownload('comparison.body.json');assert.deepEqual(fs.readFileSync(download+'/comparison.body.json'),fs.readFileSync(expected));
 // K3: the per-pair table shows the engine's own numbers; the JSON stays under Technical details.
 const shownRows=await evaluate(`Array.from(document.querySelectorAll('table.ledger-table tbody tr')).map(r=>Array.from(r.children).map(c=>c.textContent))`);
 const engineBody=JSON.parse(fs.readFileSync(expected)),wantRows=[];
 for(const pair of engineBody.pairs)Object.entries(pair.modes).forEach(([mode,m],j)=>wantRows.push([...(j===0?[`${pair.candidate.id} ↔ ${pair.reference.id}`]:[]),mode,m.outcome.code,`${m.containment.candidateInReference.numerator} of ${m.containment.candidateInReference.denominator}`,String(m.regionCounts.reportable)]));
 assert.equal(shownRows.length,wantRows.length);
 shownRows.forEach((row,i)=>{const want=wantRows[i];assert.equal(row.length,want.length);for(let c=0;c<want.length;c++){if(c===want.length-3)assert(row[c].endsWith(`(${want[c]})`),row[c]);else assert.equal(row[c],want[c]);}});
 assert.equal(await evaluate(`document.querySelector('pre').closest('details').open`),false);
 assert.deepEqual(JSON.parse(await evaluate(`document.querySelector('pre').textContent`)),engineBody);
 assert(await evaluate(`document.body.innerText.includes('To re-check this report later in Replay report, keep the report, the comparison configuration, the reference catalogue and the candidate catalogue.')`));
 // K1: a profile without a shipped configuration is explained before any run; no worker starts.
 await evaluate(`(()=>{window.__k1Probe={workers:0};const W=window.Worker;window.Worker=class extends W{constructor(...args){super(...args);window.__k1Probe.workers++;}};})()`);
 await select('#catalogue-reference',[textCatalogue]);await select('#catalogue-candidate',[textCatalogue]);
 await wait(`document.body.innerText.includes('Comparison for Plain Text (text-plain) catalogues isn’t available in Shelf yet.')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 await wait(`document.querySelector('[role="alert"]')?.textContent.includes('isn’t available in Shelf yet')`);
 assert.equal(await evaluate(`window.__k1Probe.workers`),0);
 // K2: with the Go configuration forced under Advanced, the engine says mode-mismatch, and the hint is the one for that code.
 await select('#catalogue-comparisonConfig',[comparison]);
 await wait(`document.body.innerText.includes('Using your comparison configuration: compare.json.')`);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 await wait(`document.body.innerText.includes('Engine rejected the comparison.')`);
 const rejectedText=await evaluate(`document.querySelector('h2 + p').parentElement.innerText`);
 assert.match(rejectedText,/modes do not match the fingerprint channels/);assert.match(rejectedText,/Reason code from the engine: mode-mismatch/);
 assert.doesNotMatch(rejectedText,/exact configuration/);
 const cataloguePathSha=createHash('sha256').update(fs.readFileSync(expected)).digest('hex');
 // Change path explicitly. Selection injection stands in for native OS choosers, not keyboard acceptance.
 await evaluate(`(()=>{const s=document.querySelector('#catalogue-path');s.value='sources';s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(`!!document.querySelector('#catalogue-sources')`);
 await select('#catalogue-comparisonConfig',[comparison]);await select('#catalogue-reference',[reference]);await select('#catalogue-extractionConfig',[extraction]);await select('#catalogue-sources',[source]);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Report ready.')`);
 assert((await evaluate(`document.querySelector('pre').textContent`)).includes(cataloguePathSha)===false); // digest is outside canonical body
 // Download completion must correspond to this new click, not an earlier completed download event.
 events.splice(0,events.length);fs.unlinkSync(download+'/comparison.body.json');
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Download report').focus()`);await key('Enter');await waitDownload('comparison.body.json');
 assert.deepEqual(fs.readFileSync(download+'/comparison.body.json'),fs.readFileSync(expected));
 await key('Tab');assert.equal(await evaluate('document.activeElement.textContent'),'Download candidate fingerprint file (needed to re-check this report)');await key('Enter');await waitDownload('candidate.catalogue.json');
 assert.deepEqual(fs.readFileSync(download+'/candidate.catalogue.json'),fs.readFileSync(candidate));
 // Apply FP-1 discipline to this separate candidate-source selector before any new worker.
 await evaluate(`(()=>{window.__compareProbe={workers:0,reads:0};const W=window.Worker;window.Worker=class extends W{constructor(...args){super(...args);window.__compareProbe.workers++;}};const slice=File.prototype.slice;File.prototype.slice=function(...args){window.__compareProbe.reads++;return slice.apply(this,args);};})()`);
 const invalidIds=['Foo.go','two words.go','é.go','--flag.go','a'.repeat(62)+'.go'];
 for(const name of invalidIds){
  const file=path.join(tmp,name);fs.writeFileSync(file,fs.readFileSync(source));
  await select('#catalogue-sources',[file]);await wait(`document.body.innerText.includes('Rename incompatible files')`);
  assert.deepEqual(await evaluate(`({...window.__compareProbe})`),{workers:0,reads:0});
  assert(await evaluate(`document.querySelector('#catalogue-sources-error').textContent.startsWith(${JSON.stringify(name)}+':')&&document.querySelector('#catalogue-sources-error').textContent.endsWith(${JSON.stringify(` Still selected: ${path.basename(source)}, chosen earlier.`)})`));
  assert.equal(await hasReport(),true,'the finished report belongs to the files still selected');
 }
 await select('#catalogue-sources',[source]);await wait(`!document.querySelector('[role="alert"]')`);
 const bad=path.join(tmp,'bad.json');fs.writeFileSync(bad,'{"__proto__":{"x":"<img src=x onerror=alert(1)>"}}');
 await select('#catalogue-reference',[bad]);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download report')`),false);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 await wait(`document.body.innerText.includes('Engine rejected the comparison.')`);
 assert.equal(await evaluate(`document.querySelector('pre').querySelectorAll('img,script').length`),0);
 // Valid bounded output still records engine rejection; no HTML execution or fabricated match.
 await select('#catalogue-reference',[reference]);
 holdWasm=true;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);
 for(let i=0;i<100&&!held.length;i++)await delay(50);assert(held.length);
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel catalogue comparison').focus()`);await key('Enter');
 await wait(`document.body.innerText.includes('Cancelled. No report is available')`);
 assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Download report')`),false);
 holdWasm=false;for(const res of held)if(!res.destroyed)res.end(fs.readFileSync(path.join(root,'out/wasm/tw_wasm.wasm')));
 failWasm=true;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);await wait(`!!document.querySelector('[role="alert"]')`);
 failWasm=false;
 await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Compare catalogue inputs').click()`);await wait(`document.body.innerText.includes('Report ready.')`);
 const large=path.join(tmp,'large.json');fs.writeFileSync(large,Buffer.alloc(4194305));await select('#catalogue-reference',[large]);
 await wait(`document.body.innerText.includes('refused before reading')`);
 assert.equal(await hasReport(),true);
 const report={chrome:await send('Browser.getVersion'),cliStamp:stamp,nativeParity:oracle.native,bothPathsDownloadByteEqual:true,shippedGoConfigAutoSelected:true,textPlainUnavailableBeforeRun:true,modeMismatchHint:true,summaryEqualsEngineJson:true,candidateDownloadByteEqual:true,bodySha256:cataloguePathSha,untrustedInputRejected:true,invalidSourceIdsEarlyRefused:invalidIds.length,noHtmlElementsInPreview:true,staleDownloadInvalidated:true,oversizeRefused:true,assetLoadCancelled:true,assetFailureAndRetry:true,keyboard:['Enter navigation','Enter Start both paths','Enter body download both paths','Tab+Enter candidate download','Enter Cancel'],limitations:['CDP selection substitutes for OS chooser','No physical device/AT/full keyboard acceptance','Controlled asset delay, not core-phase/timing evidence','Loopback correctness, not network-denial proof'],requests,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown')};
 assert.equal(report.exceptions.length,0);retain('browser-results.json',report);console.log(JSON.stringify(report,null,2));
} catch(error){retain('browser-failure.json',diagnostic());throw error;} finally {if(ws)ws.close();chrome.kill('SIGTERM');server.close();await delay(1000);fs.rmSync(tmp,{recursive:true,force:true});}

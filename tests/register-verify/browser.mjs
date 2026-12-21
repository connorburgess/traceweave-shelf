/** Disposable loopback rendering/correctness, not a device/AT/network baseline. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {artifact,publicTestKey,screenshotName} from './fixture.mjs';
const root=process.cwd(),out=process.env.SHELF_RENDER_ROOT||path.join(root,'out'),baseline=process.env.SHELF_BASELINE==='1',evidence=process.env.SHELF_UX_EVIDENCE_DIR;assert(evidence,'Set SHELF_UX_EVIDENCE_DIR');fs.mkdirSync(evidence,{recursive:true});
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-clarify-browser-')),requests=[],events=[],load=createRequire(import.meta.url),keyFixture=publicTestKey();
fs.writeFileSync(tmp+'/crypto.cjs',ts.transpileModule(fs.readFileSync(root+'/src/lib/crypto.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
const crypt=load(tmp+'/crypto.cjs'),bundle=(await crypt.createSignedRegistrationBundle({subjectName:'valid.png',artifactBytes:new Uint8Array(artifact),contentKind:'image',key:keyFixture})).bundle;
fs.writeFileSync(tmp+'/'+screenshotName,artifact);fs.writeFileSync(tmp+'/bundle.json',JSON.stringify(bundle));fs.writeFileSync(tmp+'/different.png','Different synthetic bytes.');for(const name of ['A'.repeat(100)+'.png','中文 图.png'])fs.writeFileSync(tmp+'/'+name,artifact);
const download=tmp+'/downloads';fs.mkdirSync(download);
const server=http.createServer((req,res)=>{const route=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const file=path.resolve(out,'.'+(route==='/'?'/index.html':route));requests.push(route);if(!file.startsWith(out+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.wasm')?'application/wasm':file.endsWith('.html')?'text/html':file.endsWith('.svg')?'image/svg+xml':file.endsWith('.jpg')?'image/jpeg':file.endsWith('.png')?'image/png':file.endsWith('.woff2')?'font/woff2':'application/octet-stream');res.end(fs.readFileSync(file));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const chrome=cp.spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-extensions','--disable-default-apps','--metrics-recording-only','--use-mock-keychain','--password-store=basic','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',`--user-data-dir=${tmp}/profile`,'--remote-debugging-port=0','about:blank'],{stdio:'ignore'});
const delay=ms=>new Promise(r=>setTimeout(r,ms));let ws,call,evaluate,body;
try{
 let port;for(let i=0;i<100;i++){try{port=fs.readFileSync(tmp+'/profile/DevToolsActivePort','utf8').split('\n');break;}catch{await delay(100);}}assert(port,'Chrome readiness');
 ws=new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let next=0;const pending=new Map();ws.onmessage=({data})=>{const m=JSON.parse(data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result);}else events.push(m);};
 const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,sessionId}));});const{targetId}=await send('Target.createTarget',{url:'about:blank'});const{sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});call=(m,p={})=>send(m,p,sessionId);
 evaluate=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
 const wait=async expression=>{for(let i=0;i<120;i++){if(await evaluate(expression))return;await delay(100);}throw Error('Timeout '+expression+'\n'+await evaluate('document.body.innerText'));};body=()=>evaluate('document.body.innerText');
 // Each registration limit sentence is visible exactly once (collapsed <details> are not visible text).
 const limitsOnce=async where=>{const seen=await body();for(const sentence of ['It does not show who created the content, that it is original, that the registrant was first to create it, who owns it, or that its use is permitted.','First to register is not first to create.','Comparing the times of two registrations does not show which was made first.'])assert.equal(seen.split(sentence).length-1,1,where+': '+sentence);};
 const key=async(key,code=key)=>{for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:key==='Enter'?13:key==='Tab'?9:0,text:type==='keyDown'&&key==='Enter'?'\r':undefined});};
 const press=async label=>{await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}).focus()`);await key('Enter');};
 const input=async(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});const setter=Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set;setter.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 const choose=async(selector,file)=>{const doc=await call('DOM.getDocument');const n=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector});await call('DOM.setFileInputFiles',{nodeId:n.nodeId,files:[file]});};
 const shot=async name=>{await delay(180);const r=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,name+'.png'),Buffer.from(r.data,'base64'));};
 const viewport=async(width,mobile=false)=>call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile});
 await call('Page.enable');await call('Runtime.enable');await call('Network.enable');await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:download,eventsEnabled:true});await viewport(1280);
 // Public fixture key only. Fail if the UI tries to generate any new signing key.
 await call('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.origin===${JSON.stringify(origin)}){crypto.subtle.generateKey=()=>{throw Error('TEST: new key generation forbidden')};localStorage.setItem('tw_shelf_keys_v1',${JSON.stringify(JSON.stringify([keyFixture]))});}`});
 await call('Page.navigate',{url:origin});await wait(`document.readyState==='complete'`);await delay(500);await evaluate(`document.documentElement.setAttribute('data-theme','light')`);await press('Register');await wait(`!!document.querySelector('#reg-subject')`);await choose('input[type=file]',tmp+'/'+screenshotName);await wait(`document.querySelector('#reg-subject').value!==''`);
 const selected=await evaluate(`({title:document.querySelector('#reg-title').value,label:document.querySelector('#reg-subject').value,body:document.body.innerText})`);
 if(!baseline){assert.equal(selected.label,'screenshot-2026-11-27-at-1.07.53-pm.png');assert(selected.body.includes(screenshotName));assert.equal(selected.title,screenshotName.slice(0,-4));}
 await shot('register-desktop');await viewport(390,true);await evaluate(`document.querySelector('#reg-subject').scrollIntoView({block:'center'})`);await shot('register-mobile');
 if(baseline){await press('Sign & save to Shelf');await wait(`document.body.innerText.includes('subject-name')`);assert.equal(await evaluate(`JSON.parse(localStorage.getItem('tw_shelf_cards_v1')||'[]').length`),0);await shot('register-baseline-failure');}
 if(!baseline){
  for(const [name,label]of [['A'.repeat(100)+'.png','a'.repeat(60)+'.png'],['中文 图.png','artifact.png']]){
   await choose('input[type=file]',tmp+'/'+name);await wait(`document.querySelector('#reg-subject').value===${JSON.stringify(label)}`);assert((await body()).includes(name));assert.equal(await evaluate('document.documentElement.scrollWidth>window.innerWidth'),false);
  }
  await choose('input[type=file]',tmp+'/'+screenshotName);await wait(`document.querySelector('#reg-subject').value==='screenshot-2026-11-27-at-1.07.53-pm.png'`);
  for(const invalid of ['','A.png','a b.png','中文.png','a'.repeat(65)]){
   await input('#reg-subject',invalid);await press('Sign & save to Shelf');await wait(`document.querySelector('#reg-subject').getAttribute('aria-invalid')==='true'`);assert(await evaluate(`!!document.querySelector('#reg-subject-error')`));assert.equal(await evaluate(`document.activeElement.id`),'reg-subject');assert.equal(await evaluate(`JSON.parse(localStorage.getItem('tw_shelf_cards_v1')||'[]').length`),0);
  }
  await shot('register-error-mobile');await press('Dismiss error');await wait(`!Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Dismiss error')`);await input('#reg-subject','valid.png');await wait(`document.querySelector('#reg-subject').getAttribute('aria-invalid')==='false'`);assert(!await evaluate(`!!document.querySelector('#reg-subject-error')`));
  await press('Sign & save to Shelf');await wait(`document.body.textContent.includes('Saved to your Shelf')`);const card=await evaluate(`JSON.parse(localStorage.getItem('tw_shelf_cards_v1'))[0]`);const payload=JSON.parse(Buffer.from(card.bundle.envelope.payload,'base64'));assert.equal(payload.subject[0].name,'valid.png');assert.equal(payload.subject[0].digest.sha256,createHash('sha256').update(artifact).digest('hex'));assert.equal(card.title,screenshotName.slice(0,-4));
  await press('Download record');for(let i=0;i<100&&!fs.existsSync(download+'/'+card.subjectName+'.'+card.twRef.slice(0,12)+'.bundle.json');i++)await delay(100);assert.equal(fs.readFileSync(download+'/'+card.subjectName+'.'+card.twRef.slice(0,12)+'.bundle.json','utf8'),JSON.stringify(card.bundle,null,2));await limitsOnce('register-after-sign');
  // The success area's back-up prompt replaces the one-time key notice; its button opens Keys & Backup.
  assert(!await evaluate(`!!document.querySelector('.key-notice')`),'key notice hidden while the back-up prompt shows');
  await press('Back up your key');await wait(`!!document.querySelector('[role="dialog"]')`);
  const warning = 'Exported JSON backups include your signing private keys without encryption. ' +
    'Pasted and sample artifact text retained on cards is also included.';
  const visibleWarning = await evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('[role="dialog"] button'))
      .find(b => b.textContent.trim() === 'Export JSON backup');
    const note = button.parentElement.previousElementSibling;
    if (!note?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
    return note.innerText;
  })()`);
  assert.equal(visibleWarning, warning, 'Show the disclosure immediately above the backup actions');
  const { nodes } = await call('Accessibility.getFullAXTree');
  const exportButton = nodes.find(n => n.role?.value === 'button' && n.name?.value === 'Export JSON backup');
  assert.equal(exportButton?.description?.value, warning, 'Describe the export button with the visible disclosure');
  await evaluate(`document.querySelector('[aria-label="Close drawer"]').click()`);await wait(`!document.querySelector('[role="dialog"]')`);
  // View on Shelf switches tabs; the notice returns there because no backup exists yet.
  await press('View on Shelf');await wait(`document.querySelector('#tab-shelf').getAttribute('aria-selected')==='true'`);assert(await evaluate(`!!document.querySelector('.key-notice')`),'key notice back on the Shelf tab');
  await press('Verify');await wait(`document.body.innerText.includes('Signature valid; original file not checked')`);
 }
 await viewport(1280);await press('Verify registration');await wait(`!!document.querySelector('textarea[aria-label="Registration bundle JSON"]')`);await choose('[role="tabpanel"]:not([hidden]) input[type=file]',tmp+'/bundle.json');await wait(`document.querySelector('textarea[aria-label="Registration bundle JSON"]').value===${JSON.stringify(JSON.stringify(bundle))}`);await press('Verify registration bundle');await wait(baseline?`document.body.innerText.includes('Structured verification outcomes')`:`document.body.innerText.includes('Signature valid; original file not checked')`);
 if(!baseline){assert((await body()).includes('Trusted by local policy'));assert((await body()).includes('No validated external time evidence'));assert((await body()).includes('Not supplied (optional)'));assert.equal(await evaluate(`document.querySelector('.verification-raw').open`),false);assert.equal(await evaluate(`document.querySelector('.verification-record').open`),false);await limitsOnce('verify-result');}
 await shot('verify-desktop');await viewport(390,true);await evaluate(baseline?`Array.from(document.querySelectorAll('.field-label')).find(x=>x.textContent==='Structured verification outcomes').scrollIntoView({block:'center'})`:`document.querySelector('[role="tabpanel"]:not([hidden]) [role="status"] .verification-heading').scrollIntoView({block:'start'});window.scrollBy(0,-180)`);await shot('verify-mobile');
 if(!baseline){
  assert.equal(await evaluate('document.documentElement.scrollWidth>window.innerWidth'),false);
  await evaluate(`document.documentElement.setAttribute('data-theme','dark')`);await shot('verify-mobile-dark');
  await evaluate(`document.querySelector('.verification-raw summary').focus()`);await key('Enter');await wait(`document.querySelector('.verification-raw').open`);assert((await body()).includes('signerTrust'));assert((await body()).includes('First to register is not first to create.'));
  const raw=await evaluate(`document.querySelector('.verification-raw pre').textContent`);assert.equal(JSON.parse(raw).outcomes.signatures[0].outcome,'valid');
  // A selected original file invalidates the previous explanation until rechecked.
  const files=await call('DOM.getDocument');const inputs=await call('DOM.querySelectorAll',{nodeId:files.root.nodeId,selector:'[role="tabpanel"]:not([hidden]) input[type=file]'});await call('DOM.setFileInputFiles',{nodeId:inputs.nodeIds[1],files:[tmp+'/'+screenshotName]});await delay(200);assert(!await evaluate(`!!document.querySelector('[role="tabpanel"]:not([hidden]) [role="status"] .verification-heading')`));await press('Verify registration bundle');await wait(`document.body.innerText.includes('Exact bytes match')`);
  await call('DOM.setFileInputFiles',{nodeId:inputs.nodeIds[1],files:[tmp+'/different.png']});await delay(150);assert(!await evaluate(`!!document.querySelector('[role="tabpanel"]:not([hidden]) [role="status"] .verification-heading')`));await press('Verify registration bundle');await wait(`document.body.innerText.includes('The supplied file does not match this registration.')`);assert(!await evaluate(`!!document.querySelector('[role="tabpanel"]:not([hidden]) [role="status"] .verification-heading')`));await shot('verify-mismatch-mobile');await press('Clear original file');await press('Verify registration bundle');await wait(`document.body.innerText.includes('Signature valid; original file not checked')`);
  // One altered signature character is a failed result, not an input error.
  const tampered=structuredClone(bundle),sig=tampered.envelope.signatures[0].sig,mid=Math.floor(sig.length/2);tampered.envelope.signatures[0].sig=sig.slice(0,mid)+(sig[mid]==='A'?'B':'A')+sig.slice(mid+1);
  await input('textarea[aria-label="Registration bundle JSON"]',JSON.stringify(tampered));await press('Verify registration bundle');await wait(`document.body.innerText.includes('The signature does not match')`);
  assert(await evaluate(`!!document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"] .verification-heading')`));assert(!await evaluate(`Array.from(document.querySelectorAll('[role="tabpanel"]:not([hidden]) [role="alert"]')).some(a=>a.textContent.includes('Use a complete'))`));
  assert(await evaluate(`Array.from(document.querySelectorAll('[role="tabpanel"]:not([hidden]) [role="alert"] details pre')).some(p=>p.textContent.length>0)`));await limitsOnce('verify-tampered');await shot('verify-tampered-desktop');
  // Empty local key store: same valid signature is NOT local trust.
  await evaluate(`localStorage.removeItem('tw_shelf_keys_v1')`);
  // Use current UI's Keys policy only through a fresh target without bootstrap script.
  const other=await send('Target.createTarget',{url:'about:blank'});const attach=await send('Target.attachToTarget',{targetId:other.targetId,flatten:true});
  const previousCall=call;call=(m,p={})=>send(m,p,attach.sessionId);await call('Page.enable');await call('Runtime.enable');await call('Page.navigate',{url:origin});await wait(`document.readyState==='complete'`);await delay(400);await press('Verify registration');await wait(`!!document.querySelector('textarea')`);await choose('input[type=file]',tmp+'/bundle.json');await wait(`document.querySelector('textarea').value===${JSON.stringify(JSON.stringify(bundle))}`);await press('Verify registration bundle');await wait(`document.body.innerText.includes('Not trusted by local policy')`);assert((await body()).includes('Valid signature'));await viewport(1280);await shot('verify-untrusted-desktop');
  await call('Emulation.setDeviceMetricsOverride',{width:640,height:500,deviceScaleFactor:2,mobile:false});await evaluate(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="status"] .verification-heading').scrollIntoView({block:'start'});window.scrollBy(0,-180)`);await delay(200);const overflow=await evaluate(`({width:innerWidth,scroll:document.documentElement.scrollWidth,elements:Array.from(document.querySelectorAll('body *')).filter(e=>e.getBoundingClientRect().right>innerWidth+1).map(e=>({tag:e.tagName,cls:e.className,right:e.getBoundingClientRect().right})).slice(0,15)})`);fs.writeFileSync(path.join(evidence,'reflow-layout.json'),JSON.stringify(overflow,null,2));await shot('verify-200percent-equivalent-reflow');assert.equal(overflow.scroll>overflow.width,false);call=previousCall;
 }
 const report={scope:'disposable loopback browser correctness/rendering, not baseline or certification',baseline,chrome:await send('Browser.getVersion'),selected,sourceRoot:out,screenshots:fs.readdirSync(evidence).filter(n=>n.endsWith('.png')),publicFixtureKeyOnly:true,newKeyGenerationForbidden:true,signedDownloadBytesPreserved:!baseline,originalFilePreserved:!baseline,inlineGrammarErrorsAndRecovery:!baseline,validSignatureVsLocalTrust:!baseline,optionalOriginalAndMismatch:!baseline,externalTimeNotEstablished:true,technicalDetailsKeyboard:!baseline,requests,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown'),limits:['CDP file injection replaces native chooser','No full AT/keyboard/physical-device acceptance','640 CSS-px reflow at2x output models200% zoom; actual browser zoom shortcut/AT unperformed','No timing/memory/network/device baseline','Public fixture key only; temporary profile removed']};
 assert.equal(report.exceptions.length,0);fs.writeFileSync(path.join(evidence,'browser-results.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({...report,selected:undefined,requests:undefined},null,2));
}catch(error){fs.writeFileSync(path.join(evidence,'browser-failure.json'),JSON.stringify({error:error.stack,text:evaluate?await body().catch(()=>null):null,requests,events:events.filter(e=>e.method==='Runtime.exceptionThrown')},null,2));throw error;}finally{ws?.close();chrome.kill('SIGTERM');server.close();await delay(500);fs.rmSync(tmp,{recursive:true,force:true});}

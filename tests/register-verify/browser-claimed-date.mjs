/** "When you made it" picker in real Chrome: stored claim, empty, clear, half-typed refusal, themes. Disposable loopback; not a device/AT baseline. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {artifact,publicTestKey,screenshotName} from './fixture.mjs';
const root=process.cwd(),out=process.env.SHELF_RENDER_ROOT||path.join(root,'out'),evidence=process.env.SHELF_UX_EVIDENCE_DIR;assert(evidence,'Set SHELF_UX_EVIDENCE_DIR');fs.mkdirSync(evidence,{recursive:true});
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-claimed-date-browser-')),requests=[],events=[],keyFixture=publicTestKey();
// Signing itself runs in Chrome using only this existing public fixture key.
fs.writeFileSync(tmp+'/'+screenshotName,artifact);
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
 const key=async(key,code=key)=>{for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:key==='Enter'?13:key==='Tab'?9:0,text:type==='keyDown'&&key==='Enter'?'\r':undefined});};
 const press=async label=>{await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}).focus()`);await key('Enter');};
 const input=async(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});const setter=Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set;setter.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 const choose=async(selector,file)=>{const doc=await call('DOM.getDocument');const n=await call('DOM.querySelector',{nodeId:doc.root.nodeId,selector});await call('DOM.setFileInputFiles',{nodeId:n.nodeId,files:[file]});};
 const shot=async name=>{await delay(180);const r=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(evidence,name+'.png'),Buffer.from(r.data,'base64'));};
 const viewport=async(width,mobile=false)=>call('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile});
 await call('Page.enable');await call('Runtime.enable');await viewport(1280);
 await call('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.origin===${JSON.stringify(origin)}){crypto.subtle.generateKey=()=>{throw Error('TEST: new key generation forbidden')};localStorage.setItem('tw_shelf_keys_v1',${JSON.stringify(JSON.stringify([keyFixture]))});}`});
 await call('Page.navigate',{url:origin+'/#register'});await wait(`!!document.querySelector('#reg-created')`);await evaluate(`document.documentElement.setAttribute('data-theme','light')`);
 const cards=()=>evaluate(`JSON.parse(localStorage.getItem('tw_shelf_cards_v1')||'[]')`);
 const claimOf=card=>JSON.parse(Buffer.from(card.bundle.envelope.payload,'base64')).predicate.claims?.createdAt;
 const confirmDup=async()=>{const box=await evaluate(`!!document.querySelector('#reg-confirm-duplicate')`);if(box)await evaluate(`document.querySelector('#reg-confirm-duplicate').click()`);};
 const sign=async n=>{await confirmDup();await press('Sign & save to Shelf');await wait(`JSON.parse(localStorage.getItem('tw_shelf_cards_v1')||'[]').length===${n}`);return (await cards())[0];};
 const field=()=>evaluate(`(()=>{const d=document.querySelector('#reg-created');return{type:d.type,value:d.value,invalid:d.getAttribute('aria-invalid'),time:!!document.querySelector('#reg-created-time'),clear:!!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Clear date'),error:document.querySelector('#reg-created-error')?.textContent??null,stored:document.querySelector('#reg-created-stored')?.textContent??'',scheme:getComputedStyle(d).colorScheme}})()`);
 await choose('input[type=file]',tmp+'/'+screenshotName);await wait(`document.querySelector('#reg-subject').value!==''`);
 // Empty by default: nothing filled in, no claim signed.
 const empty=await field();assert.equal(empty.type,'date');assert.equal(empty.value,'');assert.equal(empty.time,false);assert.equal(empty.clear,false);assert.match(empty.stored,/Leave it empty/);
 const first=await sign(1);assert.equal(first.claimedCreatedAt,undefined);assert.equal(claimOf(first),undefined);
 // Picking a date stores the same string the old field stored for it.
 await input('#reg-created','2026-11-25');await wait(`!!document.querySelector('#reg-created-time')`);const picked=await field();assert.match(picked.stored,/25 November 2026, 00:00 UTC/);
 const second=await sign(2);assert.equal(second.claimedCreatedAt,'2026-11-25T00:00:00Z');assert.equal(claimOf(second),'2026-11-25T00:00:00Z');
 await shot('claimed-date-picked-light');
 // With a local time: the browser's own local-to-UTC conversion, as the old field did.
 await input('#reg-created-time','09:30');const expectedWithTime=await evaluate(`new Date('2026-11-25T09:30').toISOString().slice(0,19)+'Z'`);
 const third=await sign(3);assert.equal(third.claimedCreatedAt,expectedWithTime);assert.equal(claimOf(third),expectedWithTime);
 // Clear date removes both, and the next record makes no claim.
 await press('Clear date');const cleared=await field();assert.equal(cleared.value,'');assert.equal(cleared.time,false);assert.equal(cleared.clear,false);assert.equal(await evaluate(`document.activeElement.id`),'reg-created');
 const fourth=await sign(4);assert.equal(fourth.claimedCreatedAt,undefined);assert.equal(claimOf(fourth),undefined);
 // A half-typed date is refused at the field, not silently dropped.
 await evaluate(`document.querySelector('#reg-created').focus()`);await call('Input.dispatchKeyEvent',{type:'keyDown',key:'1',code:'Digit1',text:'1'});await call('Input.dispatchKeyEvent',{type:'keyUp',key:'1',code:'Digit1'});
 assert.equal(await evaluate(`document.querySelector('#reg-created').validity.badInput`),true);
 await confirmDup();await press('Sign & save to Shelf');await wait(`!!document.querySelector('#reg-created-error')`);const partial=await field();assert.equal(partial.invalid,'true');assert.equal(await evaluate(`document.activeElement.id`),'reg-created');assert.equal((await cards()).length,4);
 await shot('claimed-date-half-typed-light');
 await press('Clear date');const recovered=await field();assert.equal(recovered.error,null);assert.equal(await evaluate(`document.querySelector('#reg-created').validity.badInput`),false);
 // Native picker follows the theme.
 assert.equal(recovered.scheme,'light');await evaluate(`document.documentElement.setAttribute('data-theme','dark')`);assert.equal((await field()).scheme,'dark');
 await viewport(375,true);await input('#reg-created','2026-11-25');await delay(200);await shot('claimed-date-phone-dark');
 const overflow=await evaluate(`document.documentElement.scrollWidth>document.documentElement.clientWidth`);assert.equal(overflow,false,'no sideways scroll at 375px');
 const report={scope:'claimed-date picker in disposable loopback Chrome; public fixture key only',chrome:await send('Browser.getVersion'),stored:{empty:first.claimedCreatedAt??null,date:second.claimedCreatedAt,dateAndTime:third.claimedCreatedAt,afterClear:fourth.claimedCreatedAt??null},halfTypedRefused:true,exceptions:events.filter(e=>e.method==='Runtime.exceptionThrown')};
 assert.equal(report.exceptions.length,0);fs.writeFileSync(path.join(evidence,'claimed-date-results.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}catch(error){fs.writeFileSync(path.join(evidence,'claimed-date-failure.json'),JSON.stringify({error:error.stack,text:evaluate?await body().catch(()=>null):null,requests,events:events.filter(e=>e.method==='Runtime.exceptionThrown')},null,2));throw error;}finally{ws?.close();chrome.kill('SIGTERM');server.close();await delay(500);fs.rmSync(tmp,{recursive:true,force:true});}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {artifact,publicTestKey,screenshotName} from './fixture.mjs';
const root=process.cwd(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-clarify-unit-')),load=createRequire(import.meta.url),counts={labels:0,summary:0,component:0,bytes:0};
function compile(file){const source=file==='components/RegisterTab.tsx'&&process.env.REGISTER_BASELINE_REVISION?cp.execFileSync('git',['show',process.env.REGISTER_BASELINE_REVISION+':src/'+file],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,'src',file),'utf8');return ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;}
try{
 for(const n of ['registration-label','verification-summary','crypto'])fs.writeFileSync(path.join(tmp,n+'.cjs'),compile('lib/'+n+'.ts'));
 const labels=load(tmp+'/registration-label.cjs'),{summarizeVerification,explainVerificationError}=load(tmp+'/verification-summary.cjs'),crypt=load(tmp+'/crypto.cjs');
 for(const name of [screenshotName,'UPPER.PNG','a b.txt','café.txt','中文.png','😀','', 'a'.repeat(100)+'.png','/private/path.jpg','-x','.hidden','é'.repeat(90)]){
  const suggestion=labels.suggestSubjectLabel(name);assert.match(suggestion,/^[a-z0-9][a-z0-9._-]{0,63}$/);assert.equal(labels.subjectLabelError(suggestion),null);assert.equal(name,name.slice());counts.labels++;
 }
 assert.equal(labels.suggestSubjectLabel(screenshotName),'screenshot-2026-11-27-at-1.07.53-pm.png');assert.equal(labels.suggestSubjectLabel('中文.png'),'artifact.png');
 for(const name of ['a','0','a..b','a'.repeat(64),'a_b-c.d']){assert.equal(labels.subjectLabelError(name),null);assert.equal(labels.suggestSubjectLabel(name),name);counts.labels++;}
 for(const name of ['','A','a b','a/b','a\\b',' a','a ','é','a'.repeat(65),'.a','-a','_a']){assert(labels.subjectLabelError(name));counts.labels++;}
 const base={resultVersion:'test',simulated:false,outcomes:{envelope:'ok',statement:'ok',signatures:[{index:0,keyid:'x',outcome:'valid'}],signerTrust:[{index:0,outcome:'untrusted'}],subjects:[{index:0,outcome:'not-supplied'}],possession:[{index:0,outcome:'not-supplied'}],catalogue:'not-committed',time:[{signatureIndex:0,outcome:'none-valid'}]}};
 for(const [mutate,expected]of [
  [()=>{},'Signature valid; original file not checked'],
  [v=>v.outcomes.signatures[0].outcome='invalid','Signature validity not established'],
  [v=>v.outcomes.subjects[0].outcome='mismatch','Signature valid; file checks need attention'],
  [v=>v.outcomes.possession[0].outcome='mismatch','Signature valid; file checks need attention'],
  [v=>v.simulated=true,'Simulated verification — not external proof'],
  [v=>v.outcomes.signatures[0].outcome='future-outcome','Signature validity not established'],
 ]){const v=structuredClone(base);mutate(v);assert.equal(summarizeVerification(v).headline,expected);counts.summary++;}
 const rows=summarizeVerification(base).rows;assert(rows.some(r=>r.outcome==='Valid signature'));assert(rows.some(r=>r.outcome==='Not trusted by local policy'));assert(rows.some(r=>r.outcome==='Not supplied (optional)'));assert(rows.some(r=>r.outcome==='No validated external time evidence'));counts.summary++;
 for(const [outcome,simulated,expected]of [['quorum-met',false,'Meets local time policy'],['quorum-met',true,'Simulated result — not time proof'],['below-quorum',false,'Below local policy threshold'],['other',false,'Time bound not established']]){
  const v=structuredClone(base);v.outcomes.time[0].outcome=outcome;v.simulated=simulated;assert(summarizeVerification(v).rows.some(r=>r.outcome===expected));counts.summary++;
 }
 for(const code of ['subject-mismatch','possession-mismatch','unknown-error']){assert(!explainVerificationError(code).startsWith(code));assert(explainVerificationError(code).includes(code==='unknown-error'?'draft-5':'exact original file'));counts.summary++;}
 for(const code of ['constructor','__proto__','future-trust']){const v=structuredClone(base);v.outcomes.signerTrust[0].outcome=code;assert(summarizeVerification(v).rows.some(r=>r.outcome==='Key trust not established'));counts.summary++;}
 const reordered=structuredClone(base);reordered.outcomes.signatures=[{index:8,keyid:'b',outcome:'valid'},{index:2,keyid:'a',outcome:'valid'}];reordered.outcomes.signerTrust=[{index:2,outcome:'trusted'},{index:8,outcome:'untrusted'}];const rr=summarizeVerification(reordered).rows;assert.equal(rr.find(r=>r.label==='Key trust 9').outcome,'Not trusted by local policy');assert.equal(rr.find(r=>r.label==='Key trust 3').outcome,'Trusted by local policy');counts.summary++;
 // Actual component callbacks, mocked React/engine/signing: no key generation.
 let slots=[],cursor=0,effects=[],tree,ensureCalls=0,fail=false,created=[],pendingKey=null;
 const React={useState(v){const i=cursor++;slots[i]??={value:typeof v==='function'?v():v};return[slots[i].value,n=>{slots[i].value=typeof n==='function'?n(slots[i].value):n;}];},useRef(v){const i=cursor++;slots[i]??={current:v};return slots[i];},useMemo(fn){cursor++;return fn();},useEffect(fn,deps){const i=cursor++;if(!slots[i]||deps.some((x,j)=>x!==slots[i].deps[j])){slots[i]={deps};effects.push(fn);}}};
 const react={...React,default:React};
 const context={exports:{},Error,TextEncoder,Uint8Array,Date,require:p=>p==='react'?react:p==='react/jsx-runtime'?{jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})}:p==='@/lib/registration-label'?labels:p==='@/lib/crypto'?{sha256Hex:async()=> '0'.repeat(64),createSignedRegistrationBundle:async params=>{assert.equal(params.subjectName,'valid.png');assert.deepEqual(params.artifactBytes,Uint8Array.from(artifact));return {bundle:{},artifactSha256:'0'.repeat(64)};}}:p==='@/lib/storage'?{inferMediaCategory:()=> 'image',mediaCategoryToContentKind:()=> 'still-image'}:p==='@/lib/wasm'?{runOfflineVerify:async()=>({twRef:'tw1-test',renderedText:'unchanged'})}:{} };
 vm.runInNewContext(compile('components/RegisterTab.tsx'),context);
 const render=()=>{cursor=0;tree=context.exports.RegisterTab({activeKey:publicTestKey(),policy:{trustedKeys:[]},onEnsureKey:async()=>{ensureCalls++;if(fail)throw Error('Synthetic signer failure');if(pendingKey)return pendingKey;return publicTestKey();},onCardCreated:c=>created.push(c),onVerifyCard(){}});const q=effects;effects=[];q.forEach(fn=>fn());};
 function all(n){return Array.isArray(n)?n.flatMap(all):n&&typeof n==='object'?[n,...all(n.props?.children)]:[];}
 const find=fn=>all(tree).find(fn),byId=id=>find(n=>n.props?.id===id),txt=n=>Array.isArray(n)?n.map(txt).join(''):n&&typeof n==='object'?txt(n.props?.children):n??'';
 render();await find(n=>n.tag==='input'&&n.props.type==='file').props.onChange({target:{files:[{name:screenshotName,type:'image/png',arrayBuffer:async()=>Uint8Array.from(artifact).buffer}]}});await new Promise(r=>setImmediate(r));render();
 assert.equal(byId('reg-subject').props.value,labels.suggestSubjectLabel(screenshotName));assert.equal(byId('reg-title').props.value,screenshotName.slice(0,-4));assert(txt(tree).includes(screenshotName));counts.component++;
 for(const invalid of ['','A.png','a b.png','中文.png','a'.repeat(65)]){
  byId('reg-subject').props.onChange({target:{value:invalid}});render();await find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});render();assert.equal(ensureCalls,0);assert.equal(byId('reg-subject').props['aria-invalid'],true);assert(find(n=>n.tag==='button'&&txt(n)==='Dismiss error'));counts.component++;
 }
 find(n=>n.tag==='button'&&txt(n)==='Dismiss error').props.onClick();render();assert(!find(n=>n.tag==='button'&&txt(n)==='Dismiss error'));counts.component++;
 byId('reg-subject').props.onChange({target:{value:'valid.png'}});find(n=>n.tag==='form').props.onChange();render();assert.equal(byId('reg-subject').props['aria-invalid'],false);assert(!byId('reg-subject-error'));counts.component++;
 fail=true;await find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});render();assert(txt(tree).includes('Synthetic signer failure'));fail=false;await find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});render();assert.equal(ensureCalls,2);assert.equal(created.length,1);assert.equal(created[0].subjectName,'valid.png');assert.equal(created[0].title,screenshotName.slice(0,-4));assert(!txt(tree).includes('Synthetic signer failure'));counts.component++;
 let release;pendingKey=new Promise(resolve=>{release=resolve;});const submit=find(n=>n.tag==='form').props.onSubmit,callsBefore=ensureCalls;
 const first=submit({preventDefault(){}});const duplicate=submit({preventDefault(){}});render();assert.equal(ensureCalls,callsBefore+1);assert.equal(find(n=>n.tag==='fieldset').props.disabled,true);release(publicTestKey());await first;await duplicate;pendingKey=null;render();assert.equal(created.length,2);assert.equal(find(n=>n.tag==='fieldset').props.disabled,false);counts.component++;
 // Existing signing implementation vs exact published source, same fixed public
 // test key + deterministic test-only nonce: canonical signed bundle byte equality.
 const oldCrypto=cp.execFileSync('git',['show','5a9d168:src/lib/crypto.ts'],{cwd:root,encoding:'utf8'});
 fs.writeFileSync(tmp+'/old-crypto.cjs',ts.transpileModule(oldCrypto,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
 const previous=load(tmp+'/old-crypto.cjs'),key=publicTestKey(),original=crypto.getRandomValues;
 crypto.getRandomValues=buffer=>{buffer.fill(42);return buffer;};
 let bundle;
 try{const params={subjectName:'valid.png',artifactBytes:new Uint8Array(artifact),contentKind:'image',key};bundle=(await crypt.createSignedRegistrationBundle(params)).bundle;assert.deepEqual(await crypt.createSignedRegistrationBundle(params),await previous.createSignedRegistrationBundle(params));counts.bytes++;}finally{crypto.getRandomValues=original;}
 fs.copyFileSync(root+'/public/wasm/tw-wasm.js',tmp+'/loader.mjs');const {loadTraceweave}=await import(pathToFileURL(tmp+'/loader.mjs'));const tw=await loadTraceweave(fs.readFileSync(root+'/public/wasm/tw_wasm.wasm'));
 const policy={quorum:2,timeRoots:[],trustedKeys:[],recoveryKeys:[],revocationData:[],compromiseLookbackSeconds:2592000,verificationTime:'2026-11-28T00:00:00Z'};
 for(const trusted of [false,true])for(const supplied of [false,true]){
  const req={bundleJson:JSON.stringify(bundle),policyJson:JSON.stringify({...policy,trustedKeys:trusted?[key.keySha256]:[]}),...(supplied?{artifacts:[{index:0,data:new Uint8Array(artifact)}]}:{})};const verification=JSON.parse(new TextDecoder().decode(tw.verifyRegistration(req)));const snapshot=JSON.stringify(verification),required=tw.renderRegistration(req);assert.equal(verification.outcomes.signatures[0].outcome,'valid');assert.equal(verification.outcomes.signerTrust[0].outcome,trusted?'trusted':'untrusted');assert.equal(verification.outcomes.subjects[0].outcome,supplied?'match':'not-supplied');assert.equal(verification.outcomes.time[0].outcome,'none-valid');assert(summarizeVerification(verification).rows.some(r=>r.outcome=== (supplied?'Exact bytes match':'Not supplied (optional)')));assert.equal(JSON.stringify(verification),snapshot);assert.equal(tw.renderRegistration(req),required);counts.bytes++;
 }
 const aiBundle=(await crypt.createSignedRegistrationBundle({subjectName:'valid.png',artifactBytes:new Uint8Array(artifact),contentKind:'image',key,aiUse:{declared:'generated',tool:'test-tool'}})).bundle;
 const aiRequest={bundleJson:JSON.stringify(aiBundle),policyJson:JSON.stringify(policy)};const aiText=tw.renderRegistration(aiRequest);assert(aiText.includes('The registrant declared that this content was generated with an AI system'));assert(aiText.includes('Traceweave did not check this declaration.'));assert(aiText.includes('First to register is not first to create.'));counts.bytes++;
 console.log(JSON.stringify({scope:'synthetic unit/component and finite pinned-WASM checks; no native/browser baseline',counts,keySource:'existing public fixture recipe; no generated/production key',signedBytesEqualPublished:true},null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

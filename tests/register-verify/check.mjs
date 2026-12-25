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
const root=process.cwd(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-clarify-unit-')),load=createRequire(import.meta.url),counts={labels:0,summary:0,component:0,limits:0,bytes:0};
function compile(file){const source=file==='components/RegisterTab.tsx'&&process.env.REGISTER_BASELINE_REVISION?cp.execFileSync('git',['show',process.env.REGISTER_BASELINE_REVISION+':src/'+file],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,'src',file),'utf8');return ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;}
try{
 for(const n of ['registration-label','claimed-date','verification-summary','crypto'])fs.writeFileSync(path.join(tmp,n+'.cjs'),compile('lib/'+n+'.ts'));
 const labels=load(tmp+'/registration-label.cjs'),claimedDate=load(tmp+'/claimed-date.cjs'),{summarizeVerification,explainVerificationError,describeVerificationError}=load(tmp+'/verification-summary.cjs'),crypt=load(tmp+'/crypto.cjs');
 for(const name of [screenshotName,'UPPER.PNG','a b.txt','café.txt','中文.png','😀','', 'a'.repeat(100)+'.png','/private/path.jpg','-x','.hidden','é'.repeat(90)]){
  const suggestion=labels.suggestSubjectLabel(name);assert.match(suggestion,/^[a-z0-9][a-z0-9._-]{0,63}$/);assert.equal(labels.subjectLabelError(suggestion),null);assert.equal(name,name.slice());counts.labels++;
 }
 assert.equal(labels.suggestSubjectLabel(screenshotName),'screenshot-2026-11-27-at-1.07.53-pm.png');assert.equal(labels.suggestSubjectLabel('My File.TXT'),'my-file.txt');assert.equal(labels.suggestSubjectLabel('中文.png'),'artifact.png');
 for(const name of ['a','0','a..b','a'.repeat(64),'a_b-c.d']){assert.equal(labels.subjectLabelError(name),null);assert.equal(labels.suggestSubjectLabel(name),name);counts.labels++;}
 for(const name of ['','A','a b','a/b','a\\b',' a','a ','é','a'.repeat(65),'.a','-a','_a']){assert(labels.subjectLabelError(name));counts.labels++;}
 const base={resultVersion:'test',simulated:false,outcomes:{envelope:'ok',statement:'ok',signatures:[{index:0,keyid:'x',outcome:'valid'}],signerTrust:[{index:0,outcome:'untrusted'}],subjects:[{index:0,outcome:'not-supplied'}],possession:[{index:0,outcome:'not-supplied'}],catalogue:'not-committed',time:[{signatureIndex:0,outcome:'none-valid'}]}};
 // Headline table. Only every-check-passes reads as the all-clear; every other case stays non-valid.
 const ALL_PASS='Signature valid and file matches';
 const matched=v=>{v.outcomes.subjects[0].outcome='match';v.outcomes.possession[0].outcome='match';};
 for(const [mutate,expected]of [
  [()=>{},'Signature valid; original file not checked'],
  [matched,ALL_PASS],
  [v=>{matched(v);v.outcomes.signerTrust[0].outcome='trusted';},ALL_PASS],
  [v=>v.outcomes.signatures[0].outcome='invalid','The signature does not match'],
  [v=>{matched(v);v.outcomes.signatures[0].outcome='invalid';},'The signature does not match'],
  [v=>v.outcomes.subjects[0].outcome='mismatch','Signature valid; file checks need attention'],
  [v=>v.outcomes.possession[0].outcome='mismatch','Signature valid; file checks need attention'],
  [v=>{matched(v);v.outcomes.possession[0].outcome='mismatch';},'Signature valid; file checks need attention'],
  [v=>v.outcomes.subjects[0].outcome='future-outcome','Signature valid; review the file checks'],
  [v=>v.simulated=true,'Simulated verification — not external proof'],
  [v=>{matched(v);v.simulated=true;},'Simulated verification — not external proof'],
  [v=>{v.simulated=true;v.outcomes.signatures[0].outcome='invalid';},'The signature does not match'],
  [v=>{v.simulated=true;v.outcomes.subjects[0].outcome='mismatch';},'Signature valid; file checks need attention'],
  [v=>{v.simulated=true;v.outcomes.signatures[0].outcome='future-outcome';},'Signature validity not established'],
  [v=>v.outcomes.signatures[0].outcome='future-outcome','Signature validity not established'],
  [v=>{matched(v);v.outcomes.signatures[0].outcome='future-outcome';},'Signature validity not established'],
  [v=>{matched(v);v.outcomes.envelope='future-outcome';},'Signature validity not established'],
  [v=>{matched(v);v.outcomes.signatures=[];},'Signature validity not established'],
 ]){const v=structuredClone(base);mutate(v);const s=summarizeVerification(v);assert.equal(s.headline,expected);assert.equal(typeof s.lead,'string');assert(s.lead.length>0);if(expected!==ALL_PASS)assert.notEqual(s.headline,ALL_PASS);counts.summary++;}
 {const v=structuredClone(base);matched(v);v.outcomes.signerTrust[0].outcome='trusted';assert(summarizeVerification(v).lead.includes('your browser trusts that key'));v.outcomes.signerTrust[0].outcome='untrusted';assert(summarizeVerification(v).lead.includes('does not trust'));counts.summary++;}
 const rows=summarizeVerification(base).rows;assert(rows.some(r=>r.outcome==='Valid signature'));assert(rows.some(r=>r.outcome==='Not trusted by local policy'));assert(rows.some(r=>r.outcome==='Not supplied (optional)'));assert(rows.some(r=>r.outcome==='No validated external time evidence'));counts.summary++;
 for(const [outcome,simulated,expected]of [['quorum-met',false,'Meets local time policy'],['quorum-met',true,'Simulated result — not time proof'],['below-quorum',false,'Below local policy threshold'],['other',false,'Time bound not established']]){
  const v=structuredClone(base);v.outcomes.time[0].outcome=outcome;v.simulated=simulated;assert(summarizeVerification(v).rows.some(r=>r.outcome===expected));counts.summary++;
 }
 // A verifier failure is a plain result; the raw message is kept for Technical details.
 for(const [code,headline,phrase]of [
  ['signature-invalid','The signature does not match','changed after it was signed'],
  ['Error: signature-invalid','The signature does not match','changed after it was signed'],
  ['subject-mismatch','The file does not match this record','exact original file'],
  ['possession-mismatch','The file does not match this record','exact original file'],
  ['tsa-signature-invalid','This record could not be checked','Do not rely on it'],
  ['unknown-error','This record could not be checked','Do not rely on it'],
  ['Worker or engine assets failed; no output available. Check asset availability before retrying.','The check could not run','has not been checked'],
  ['Core job failed to start.','The check could not run','has not been checked'],
  ['Another core job is active. Cancel it before starting a new one.','The check did not start','has not been checked'],
 ]){const d=describeVerificationError(code);assert.equal(d.headline,headline);assert(d.detail.includes(phrase));assert.equal(d.code,code);assert.equal(explainVerificationError(code),d.detail);assert(!d.detail.startsWith(code));counts.summary++;}
 for(const code of ['constructor','__proto__','future-trust']){const v=structuredClone(base);v.outcomes.signerTrust[0].outcome=code;assert(summarizeVerification(v).rows.some(r=>r.outcome==='Key trust not established'));counts.summary++;}
 const reordered=structuredClone(base);reordered.outcomes.signatures=[{index:8,keyid:'b',outcome:'valid'},{index:2,keyid:'a',outcome:'valid'}];reordered.outcomes.signerTrust=[{index:2,outcome:'trusted'},{index:8,outcome:'untrusted'}];const rr=summarizeVerification(reordered).rows;assert.equal(rr.find(r=>r.label==='Key trust 9').outcome,'Not trusted by local policy');assert.equal(rr.find(r=>r.label==='Key trust 3').outcome,'Trusted by local policy');counts.summary++;
 // Actual component callbacks, mocked React/engine/signing: no key generation.
 let slots=[],cursor=0,effects=[],tree,ensureCalls=0,fail=false,created=[],pendingKey=null,lastBackupAt=null;
 const React={useState(v){const i=cursor++;slots[i]??={value:typeof v==='function'?v():v};return[slots[i].value,n=>{slots[i].value=typeof n==='function'?n(slots[i].value):n;}];},useRef(v){const i=cursor++;slots[i]??={current:v};return slots[i];},useMemo(fn){cursor++;return fn();},useEffect(fn,deps){const i=cursor++;if(!slots[i]||deps.some((x,j)=>x!==slots[i].deps[j])){slots[i]={deps};effects.push(fn);}}};
 const react={...React,default:React},jsxRuntime={jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})};
 const limitsModule={exports:{},require:p=>p==='react'?react:p==='react/jsx-runtime'?jsxRuntime:{}};vm.runInNewContext(compile('components/LimitsBlock.tsx'),limitsModule);
 const {LimitsBlock,REGISTRATION_LIMIT_SENTENCES}=limitsModule.exports;assert.equal(REGISTRATION_LIMIT_SENTENCES.length,3);
 // Stand-in for the engine's record text, which repeats every limit sentence word for word.
 const recordText='Registration record\n'+REGISTRATION_LIMIT_SENTENCES.join('\n');
 const context={exports:{},Error,TextEncoder,Uint8Array,Date,require:p=>p==='react'?react:p==='react/jsx-runtime'?jsxRuntime:p==='./LimitsBlock'?limitsModule.exports:p==='@/lib/registration-label'?labels:p==='@/lib/claimed-date'?claimedDate:p==='@/lib/crypto'?{sha256Hex:async()=> '0'.repeat(64),createSignedRegistrationBundle:async params=>{assert.deepEqual(Object.keys(params).sort(),['aiUse','artifactBytes','claimedCreatedAt','contentKind','key','subjectName']);assert.equal(params.subjectName,'valid.png');assert.deepEqual(params.artifactBytes,Uint8Array.from(artifact));assert.equal(params.contentKind,'still-image');assert.equal(params.key.keySha256,publicTestKey().keySha256);assert.equal(params.claimedCreatedAt,undefined);assert.equal(params.aiUse,undefined);return {bundle:{},artifactSha256:'0'.repeat(64)};}}:p==='@/lib/storage'?{inferMediaCategory:()=> 'image',mediaCategoryToContentKind:()=> 'still-image',loadLastBackupAt:()=>lastBackupAt}:p==='@/lib/page-load'?{runOfflineVerify:async()=>({twRef:'tw1-test',renderedText:recordText})}:{} };
 vm.runInNewContext(compile('components/RegisterTab.tsx'),context);
 const render=()=>{cursor=0;tree=context.exports.RegisterTab({activeKey:publicTestKey(),policy:{trustedKeys:[]},onEnsureKey:async()=>{ensureCalls++;if(fail)throw Error('Synthetic signer failure');if(pendingKey)return pendingKey;return publicTestKey();},onCardCreated:c=>created.push(c),onVerifyCard(){}});const q=effects;effects=[];q.forEach(fn=>fn());};
 function all(n){return Array.isArray(n)?n.flatMap(all):n&&typeof n==='object'?[n,...all(n.props?.children)]:[];}
 const find=fn=>all(tree).find(fn),byId=id=>find(n=>n.props?.id===id),txt=n=>Array.isArray(n)?n.map(txt).join(''):n&&typeof n==='object'?txt(n.props?.children):n??'';
 // What a reader sees: LimitsBlock rendered, and closed <details> showing only their summary.
 const visible=n=>Array.isArray(n)?n.map(visible).join(' '):n&&typeof n==='object'?(n.tag===LimitsBlock?visible(LimitsBlock(n.props??{})):n.tag==='details'&&!n.props.open?visible([n.props.children].flat().filter(c=>c?.tag==='summary')):visible(n.props?.children)):typeof n==='string'||typeof n==='number'?String(n):'';
 const occurrences=(text,sentence)=>text.split(sentence).length-1;
 const limitsOnce=where=>{const seen=visible(tree);for(const sentence of REGISTRATION_LIMIT_SENTENCES)assert.equal(occurrences(seen,sentence),1,where+': '+sentence);counts.limits++;};
 render();await find(n=>n.tag==='input'&&n.props.type==='file').props.onChange({target:{files:[{name:screenshotName,type:'image/png',arrayBuffer:async()=>Uint8Array.from(artifact).buffer}]}});await new Promise(r=>setImmediate(r));render();
 assert.equal(byId('reg-subject').props.value,labels.suggestSubjectLabel(screenshotName));assert.equal(byId('reg-title').props.value,screenshotName.slice(0,-4));assert(txt(tree).includes(screenshotName));counts.component++;
 for(const invalid of ['','A.png','a b.png','中文.png','a'.repeat(65)]){
  byId('reg-subject').props.onChange({target:{value:invalid}});render();await find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});render();assert.equal(ensureCalls,0);assert.equal(byId('reg-subject').props['aria-invalid'],true);assert(find(n=>n.tag==='button'&&txt(n)==='Dismiss error'));counts.component++;
 }
 find(n=>n.tag==='button'&&txt(n)==='Dismiss error').props.onClick();render();assert(!find(n=>n.tag==='button'&&txt(n)==='Dismiss error'));counts.component++;
 byId('reg-subject').props.onChange({target:{value:'valid.png'}});find(n=>n.tag==='form').props.onChange();render();assert.equal(byId('reg-subject').props['aria-invalid'],false);assert(!byId('reg-subject-error'));counts.component++;
 fail=true;await find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});render();assert(txt(tree).includes('Synthetic signer failure'));fail=false;await find(n=>n.tag==='form').props.onSubmit({preventDefault(){}});render();assert.equal(ensureCalls,2);assert.equal(created.length,1);assert.equal(created[0].subjectName,'valid.png');assert.equal(created[0].title,screenshotName.slice(0,-4));assert(!txt(tree).includes('Synthetic signer failure'));counts.component++;
 // After signing: saved notice, back-up prompt, one limits block, record text kept but collapsed.
 assert(txt(tree).includes('Saved to your Shelf'));assert.equal(find(n=>n.props?.card&&'unsigned' in n.props).props.unsigned,false);assert(find(n=>n.tag==='button'&&txt(n).trim()==='View on Shelf'));assert(txt(tree).includes('Back up your key.'));
 assert(!find(n=>n.tag==='button'&&/bundle\.json|HTML embed|Open in Verify/.test(txt(n))),'success area repeats no card action');
 const recordDetails=find(n=>n.tag==='details'&&txt(n).includes('What the record says (plain text)'));assert(recordDetails);assert(!recordDetails.props.open);assert(txt(recordDetails).includes(recordText));
 limitsOnce('Register after signing');lastBackupAt='2026-12-01T00:00:00Z';render();assert(!txt(tree).includes('Back up your key.'));lastBackupAt=null;counts.component++;
 // Edit title so input is changed after signing, then verify concurrent submit guard.
 byId('reg-title').props.onChange({target:{value:'Updated Title'}});render();
 let release;pendingKey=new Promise(resolve=>{release=resolve;});const submit=find(n=>n.tag==='form').props.onSubmit,callsBefore=ensureCalls;
 const first=submit({preventDefault(){}});const duplicate=submit({preventDefault(){}});render();assert.equal(ensureCalls,callsBefore+1);assert.equal(find(n=>n.tag==='fieldset').props.disabled,true);release(publicTestKey());await first;await duplicate;pendingKey=null;render();assert.equal(created.length,2);assert.equal(find(n=>n.tag==='fieldset').props.disabled,false);counts.component++;
 // The file name in the record is pre-filled from the picked file and stays editable.
 await find(n=>n.tag==='input'&&n.props.type==='file').props.onChange({target:{files:[{name:'My File.TXT',type:'text/plain',arrayBuffer:async()=>Uint8Array.from(artifact).buffer}]}});await new Promise(r=>setImmediate(r));render();
 assert.equal(byId('reg-subject').props.value,'my-file.txt');byId('reg-subject').props.onChange({target:{value:'mine.txt'}});render();assert.equal(byId('reg-subject').props.value,'mine.txt');limitsOnce('Register before signing');counts.component++;
 // Pasted text has no file name: the label follows the title until it is edited.
 await find(n=>n.tag==='input'&&n.props.type==='file').props.onChange({target:{files:[{name:'My File.TXT',type:'text/plain',arrayBuffer:async()=>Uint8Array.from(artifact).buffer}]}});await new Promise(r=>setImmediate(r));render();
 find(n=>n.tag==='button'&&txt(n)==='Paste text').props.onClick();render();byId('reg-title').props.onChange({target:{value:'Rain Poem'}});render();assert.equal(byId('reg-subject').props.value,'rain-poem.txt');
 byId('reg-subject').props.onChange({target:{value:'my-poem.txt'}});render();byId('reg-title').props.onChange({target:{value:'Rain Poem 2'}});render();assert.equal(byId('reg-subject').props.value,'my-poem.txt');counts.component++;
 // Insert sample text keeps the user's own title-based name, and a name they typed; the card stays an unsigned preview.
 const previewCard=()=>find(n=>n.props?.card&&'unsigned' in n.props);
 find(n=>n.tag==='button'&&txt(n)==='Drop or pick file').props.onClick();render();
 await find(n=>n.tag==='input'&&n.props.type==='file').props.onChange({target:{files:[{name:'My File.TXT',type:'text/plain',arrayBuffer:async()=>Uint8Array.from(artifact).buffer}]}});await new Promise(r=>setImmediate(r));render();
 find(n=>n.tag==='button'&&txt(n)==='Paste text').props.onClick();render();byId('reg-title').props.onChange({target:{value:'Rain Poem'}});render();assert.equal(byId('reg-subject').props.value,'rain-poem.txt');
 find(n=>n.tag==='button'&&txt(n)==='Insert sample text').props.onClick();render();assert.equal(byId('reg-title').props.value,'Rain Poem');assert.equal(byId('reg-subject').props.value,'rain-poem.txt');
 assert.equal(previewCard().props.unsigned,true);
 find(n=>n.tag==='textarea').props.onChange({target:{value:''}});render();byId('reg-subject').props.onChange({target:{value:'mine.txt'}});render();
 find(n=>n.tag==='button'&&txt(n)==='Insert sample text').props.onClick();render();assert.equal(byId('reg-subject').props.value,'mine.txt');counts.component++;
 // The card names no signing key until something has been signed.
 {const cardModule={exports:{},require:p=>p==='react'?{useState:v=>[v,()=>{}],useMemo:fn=>fn()}:p==='react/jsx-runtime'?jsxRuntime:p==='@/lib/crypto'?{buildReferenceMatrix:()=>[],concreteFormworkFromRef:()=>({jointX:0,tieLeftX:0,tieRightX:0,ticks:[]})}:p==='@/lib/embed'?{buildStaticHtmlEmbed:()=>'',cardFixedRecordLine:()=>'fixed line',cardAiUseLine:()=>null}:p==='@/lib/storage'?{mediaCategoryLabel:()=>'Writing',specimenImageForCategory:()=>'/x.png',loadStoredKeys:()=>[]}:p==='@/lib/card-display'?(fs.writeFileSync(tmp+'/card-display.cjs',compile('lib/card-display.ts')),load(tmp+'/card-display.cjs')):p==='./CardActionsMenu'?{CardActionsMenu:()=>null}:{}};
  vm.runInNewContext(compile('components/ConcreteCard.tsx'),cardModule);
  const card={...previewCard().props.card,keyid:'local-key-pending'};
  const unsignedText=txt(cardModule.exports.ConcreteCard({card,unsigned:true,showActions:false}));assert(!unsignedText.includes('Signed by key'));assert(!unsignedText.includes('local-key-pending'));assert(unsignedText.includes('Not signed yet'));
  assert(txt(cardModule.exports.ConcreteCard({card:{...card,keyid:'abc'},showActions:false})).includes('Signed by key abc'));counts.component++;}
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
 // One altered character in the signature: Verify must answer "does not match", not an input error.
 {const tampered=structuredClone(bundle),sig=tampered.envelope.signatures[0].sig,i=Math.floor(sig.length/2);tampered.envelope.signatures[0].sig=sig.slice(0,i)+(sig[i]==='A'?'B':'A')+sig.slice(i+1);
  const req={bundleJson:JSON.stringify(tampered),policyJson:JSON.stringify({...policy,trustedKeys:[key.keySha256]})};let outcome;
  try{tw.twRef({bundleJson:req.bundleJson});const v=JSON.parse(new TextDecoder().decode(tw.verifyRegistration(req)));outcome={path:'result',headline:summarizeVerification(v).headline};}
  catch(e){const message=e instanceof Error?e.message:String(e);outcome={path:'error',message,...describeVerificationError(message)};}
  assert.equal(outcome.headline,'The signature does not match',JSON.stringify(outcome));counts.tamperedPath=outcome.path;counts.bytes++;}
 const aiBundle=(await crypt.createSignedRegistrationBundle({subjectName:'valid.png',artifactBytes:new Uint8Array(artifact),contentKind:'image',key,aiUse:{declared:'generated',tool:'test-tool'}})).bundle;
 const aiRequest={bundleJson:JSON.stringify(aiBundle),policyJson:JSON.stringify(policy)};const aiText=tw.renderRegistration(aiRequest);assert(aiText.includes('The registrant declared that this content was generated with an AI system'));assert(aiText.includes('Traceweave did not check this declaration.'));assert(aiText.includes('First to register is not first to create.'));counts.bytes++;
 console.log(JSON.stringify({scope:'synthetic unit/component and finite pinned-WASM checks; no native/browser baseline',counts,keySource:'existing public fixture recipe; no generated/production key',signedBytesEqualPublished:true},null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

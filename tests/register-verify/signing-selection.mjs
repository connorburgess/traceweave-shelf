/** SC-1: actual Register callbacks with controlled async boundaries, no keys generated. */
import fs from 'node:fs';
import vm from 'node:vm';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import ts from 'typescript';
import {artifact,publicTestKey,screenshotName} from './fixture.mjs';
const revision=process.env.REGISTER_BASELINE_REVISION;
const source=revision?cp.execFileSync('git',['show',revision+':src/components/RegisterTab.tsx'],{encoding:'utf8'}):fs.readFileSync('src/components/RegisterTab.tsx','utf8');
const transpile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const labels={exports:{}};vm.runInNewContext(transpile(fs.readFileSync('src/lib/registration-label.ts','utf8')),labels);
const claimedDate={exports:{}};vm.runInNewContext(transpile(fs.readFileSync('src/lib/claimed-date.ts','utf8')),claimedDate);
const tick=()=>new Promise(r=>setImmediate(r)),event={preventDefault(){}},change=value=>({target:{value}});
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};};
const file=(name,bytes=artifact)=>({name,type:'image/png',arrayBuffer:async()=>Uint8Array.from(bytes).buffer});
const original=file(screenshotName),replacement=file('different.png',[99,98]);
function harness(){
 let slots=[],cursor=0,effects=[],tree,writes=0,keyGate=null,signGate=null,ensureCalls=0;
 const cards=[],signed=[],cleanups=[];
 const React={useState(v){const i=cursor++;slots[i]??={value:typeof v==='function'?v():v};return[slots[i].value,n=>{writes++;slots[i].value=typeof n==='function'?n(slots[i].value):n;}];},useRef(v){const i=cursor++;slots[i]??={current:v};return slots[i];},useMemo(fn){cursor++;return fn();},useEffect(fn,deps){const i=cursor++;if(!slots[i]||deps.some((v,j)=>v!==slots[i].deps[j])){slots[i]={deps};effects.push(fn);}}};
 const context={exports:{},Error,TextEncoder,Uint8Array,Date,require:p=>p==='react'?{...React,default:React}:p==='react/jsx-runtime'?{jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})}:p==='@/lib/registration-label'?labels.exports:p==='@/lib/claimed-date'?claimedDate.exports:p==='@/lib/crypto'?{sha256Hex:async()=> '0'.repeat(64),createSignedRegistrationBundle:async params=>{signed.push(params);if(signGate)await signGate.promise;return{bundle:{},artifactSha256:'0'.repeat(64)};}}:p==='@/lib/storage'?{loadLastBackupAt:()=>null,inferMediaCategory:()=> 'image',mediaCategoryToContentKind:v=>v}:p==='@/lib/page-load'?{runOfflineVerify:async()=>({twRef:'tw1-test',renderedText:'unchanged'})}:{} };
 vm.runInNewContext(transpile(source),context);
 function render(){cursor=0;tree=context.exports.RegisterTab({activeKey:publicTestKey(),policy:{trustedKeys:[]},onEnsureKey:async()=>{ensureCalls++;return keyGate?keyGate.promise:publicTestKey();},onCardCreated:c=>cards.push(c),onVerifyCard(){}});const q=effects;effects=[];q.forEach(fn=>{const cleanup=fn();if(cleanup)cleanups.push(cleanup);});}
 function all(n){return Array.isArray(n)?n.flatMap(all):n&&typeof n==='object'?[n,...all(n.props?.children)]:[];}
 const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):n??'';
 const find=fn=>all(tree).find(fn),id=value=>find(n=>n.props?.id===value),button=label=>find(n=>n.tag==='button'&&text(n)===label);
 const drop=()=>find(n=>n.props?.onDrop),input=()=>find(n=>n.tag==='input'&&n.props.type==='file'),submit=()=>find(n=>n.tag==='form').props.onSubmit;
 const select=async f=>{await drop().props.onDrop({...event,dataTransfer:{files:[f]}});await tick();render();};
 const snapshot=()=>JSON.stringify(slots.filter(s=>s&&Object.hasOwn(s,'value')).map(s=>s.value));
 render();return{render,id,button,drop,input,submit,select,snapshot,cards,signed,text:()=>text(tree),find,cleanups,get writes(){return writes;},get ensureCalls(){return ensureCalls;},set keyGate(v){keyGate=v;},set signGate(v){signGate=v;}};
}
const results=[];
async function test(name,run){try{await run();results.push({name,pass:true});}catch(e){results.push({name,pass:false,error:e.message});}}
for(const phase of ['key','sign'])for(const outcome of ['success','failure'])await test(`${phase} pending: selection refused; ${outcome} releases ownership`,async()=>{
 const h=harness();h.button('Paste text').props.onClick();h.render();
 const paste=h.button('Paste text').props.onClick,sample=h.button('Insert sample text').props.onClick,text=h.id('reg-text').props.onChange;
 h.button('Drop or pick file').props.onClick();h.render();await h.select(original);h.id('reg-subject').props.onChange(change('valid.png'));h.render();
 // Retain pre-disabled callbacks: the ref lock must work before the next render.
 const drop=h.drop().props.onDrop,pick=h.input().props.onChange,fields=['reg-title','reg-subject','reg-medium','reg-ai','reg-created'].map(id=>h.id(id).props.onChange);
 const gate=deferred();if(phase==='key')h.keyGate=gate;else h.signGate=gate;
 const submit=h.submit(),pending=submit(event);await tick();h.render();
 const before=h.snapshot();assert.equal(h.find(n=>n.tag==='fieldset').props.disabled,true);
 const observations=[];
 for(const [name,mutate]of [['drop',()=>drop({...event,dataTransfer:{files:[replacement]}})],['picker callback',()=>{const target={files:[replacement],value:'different.png'};pick({target});assert.equal(target.value,'');}],['paste mode',paste],['sample',sample],['text',()=>text(change('replacement text'))],...fields.map((fn,i)=>['field '+i,()=>fn(change('replacement'))])]){
  let error;try{await mutate();}catch(e){error=e.message;}await tick();h.render();observations.push({name,stable:h.snapshot()===before,...(error?{error}:{})});
 }
 // Always release even on the old revision, retaining full mismatch observations.
 if(outcome==='success')gate.resolve(publicTestKey());else gate.reject(Error('Synthetic signer failure'));
 await pending;h.keyGate=null;h.signGate=null;h.render();
 const saved=h.cards.at(-1);if(outcome==='success'){assert.equal(saved.subjectName,'valid.png');assert.equal(saved.artifactBytes,artifact.length);assert.deepEqual(h.signed.at(-1).artifactBytes,Uint8Array.from(artifact));}else assert.equal(h.cards.length,0);
 const failed=observations.filter(v=>!v.stable||v.error);assert.deepEqual(failed,[],JSON.stringify({visibleLabel:h.id('reg-subject')?.props.value,signedLabel:saved?.subjectName,observations}));
 assert.equal(h.find(n=>n.tag==='fieldset').props.disabled,false);const prior=h.cards.length;await h.select(replacement);assert.equal(h.id('reg-subject').props.value,'different.png');
 assert.equal(h.cards.length,prior);await h.submit()(event);h.render();assert.equal(h.cards.length,prior+1);assert.equal(h.cards.at(-1).subjectName,'different.png');assert.equal(h.cards.at(-1).artifactBytes,2);assert.equal(h.ensureCalls,2);
});
await test('read started before render blocks retained submit; success recovers',async()=>{
 const h=harness();await h.select(original);const submit=h.submit();const read=deferred();h.input().props.onChange({target:{files:[{...replacement,arrayBuffer:()=>read.promise}]}});
 await submit(event);const calls=h.ensureCalls;read.resolve(new Uint8Array([99,98]).buffer);await tick();h.render();assert.equal(calls,0);assert.equal(h.id('reg-subject').props.value,'different.png');await h.submit()(event);assert.equal(h.cards.at(-1).subjectName,'different.png');
});
await test('failed read releases pending-read refusal and permits replacement',async()=>{
 const h=harness();await h.select(original);const read=deferred();h.input().props.onChange({target:{files:[{...replacement,arrayBuffer:()=>read.promise}]}});h.render();await h.submit()(event);assert.equal(h.ensureCalls,0);read.reject(Error('Synthetic read failure'));await tick();h.render();assert(h.text().includes('Could not read this file'));await h.select(replacement);await h.submit()(event);assert.equal(h.cards.length,1);
});
for(const outcome of ['success','failure'])await test(`superseded read ${outcome} cannot alter pasted selection during signing`,async()=>{
 const h=harness(),read=deferred();h.input().props.onChange({target:{files:[{...replacement,arrayBuffer:()=>read.promise}]}});h.button('Paste text').props.onClick();h.render();h.id('reg-text').props.onChange(change('current text'));h.render();const gate=deferred();h.keyGate=gate;const pending=h.submit()(event);await tick();h.render();const before=h.snapshot();if(outcome==='success')read.resolve(new Uint8Array([99,98]).buffer);else read.reject(Error('late read failure'));await tick();h.render();assert.equal(h.snapshot(),before);gate.resolve(publicTestKey());await pending;h.render();assert.equal(h.cards.at(-1).subjectName,'statement.txt');assert.equal(h.cards.at(-1).artifactBytes,12);
});
await test('superseded file read cannot replace newer file',async()=>{
 const h=harness(),read=deferred();h.input().props.onChange({target:{files:[{...original,arrayBuffer:()=>read.promise}]}});await h.select(replacement);const before=h.snapshot();read.resolve(Uint8Array.from(artifact).buffer);await tick();h.render();assert.equal(h.snapshot(),before);
});
await test('unmounted pending read cannot mutate state',async()=>{
 const h=harness(),read=deferred();h.input().props.onChange({target:{files:[{...original,arrayBuffer:()=>read.promise}]}});h.cleanups.forEach(fn=>fn());const before=h.writes;read.resolve(Uint8Array.from(artifact).buffer);await tick();assert.equal(h.writes,before);
});
console.log(JSON.stringify({scope:'SC-1 controlled actual-component callbacks; mocked signing/engine, no new key generation',revision:revision||'working source',cases:results.length,passed:results.filter(v=>v.pass).length,results},null,2));
if(results.some(v=>!v.pass))process.exitCode=1;

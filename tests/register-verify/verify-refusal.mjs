import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
/* Mocked React and worker: a refused second Verify start keeps the shown result. No browser evidence. */
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-verify-refusal-')),load=createRequire(import.meta.url);
function compile(file){return ts.transpileModule(fs.readFileSync(path.join(root,'src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText.replace(/require\("(\.\.?\/[^".]+)"\)/g,'require("$1.cjs")');}
let assertions=0;
try{
 fs.mkdirSync(path.join(tmp,'lib'));
 for(const name of ['core-observation','core-job','card-display','verify-display','verification-summary','input-limits'])fs.writeFileSync(path.join(tmp,'lib',name+'.cjs'),compile('lib/'+name+'.ts'));
 const {CoreJobLease}=load(path.join(tmp,'lib/core-job.cjs'));
 let slots=[],cursor=0,effects=[];const workers=[];
 const React={useState(initial){const i=cursor++;slots[i]??={value:typeof initial==='function'?initial():initial};return[slots[i].value,v=>{slots[i].value=typeof v==='function'?v(slots[i].value):v;}];},useRef(value){const i=cursor++;slots[i]??={current:value};return slots[i];},useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||!deps||deps.some((v,j)=>v!==old.deps[j]))effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()};});}};
 const react={...React,default:React},jsx={jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})},Fragment=Symbol('Fragment');
 const clock={setTimeout:()=>1,clearTimeout(){},setInterval:()=>2,clearInterval(){}};
 const hook={exports:{},require:()=>react,...clock};vm.runInNewContext(compile('lib/use-core-job.ts'),hook);
 class FakeWorker{onmessage=null;onerror=null;constructor(){workers.push(this);}postMessage(){}terminate(){}}
 const context={exports:{},TextEncoder,Uint8Array,Promise,...clock,URL,require:p=>p==='react'?react:p==='react/jsx-runtime'?{...jsx,Fragment}:p==='@/lib/use-core-job'?hook.exports:p==='@/lib/page-load'?{engineWorker:()=>new FakeWorker()}:p==='./Icons'?{ArrowUpRightIcon:()=>null}:p==='./LimitsBlock'?{LimitsBlock:()=>null}:p.startsWith('@/lib/')?load(path.join(tmp,'lib',p.replace('@/lib/','')+'.cjs')):{}};
 vm.runInNewContext(compile('components/VerifyTab.tsx').replaceAll('import.meta.url',JSON.stringify('file:///mock-component.tsx')),context);
 const lease=new CoreJobLease(),policy={trustedKeys:[]};let tree;
 const render=()=>{cursor=0;tree=context.exports.VerifyTab({cards:[],policy,preloadedCard:null,lease});const pending=effects;effects=[];pending.forEach(fn=>fn());};
 const all=n=>Array.isArray(n)?n.flatMap(all):n&&typeof n==='object'?[n,...all(n.props?.children)]:[];
 const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):typeof n==='string'||typeof n==='number'?String(n):'';
 const find=fn=>all(tree).find(fn),verifyButton=()=>find(n=>n.tag==='button'&&text(n)==='Verify record');
 const verification={resultVersion:'test',simulated:false,outcomes:{envelope:'ok',statement:'ok',signatures:[{index:0,keyid:'x',outcome:'valid'}],signerTrust:[{index:0,outcome:'untrusted'}],subjects:[{index:0,outcome:'not-supplied'}],possession:[{index:0,outcome:'not-supplied'}],catalogue:'not-committed',time:[{signatureIndex:0,outcome:'none-valid'}]}};
 const HEADLINE='Signature valid; original file not checked';
 render();
 find(n=>n.tag==='textarea').props.onChange({target:{value:'{"bundle":1}'}});render();
 // A first check finishes and its result is shown.
 verifyButton().props.onClick();render();assert.equal(workers.length,1);assert(lease.busy);
 workers[0].onmessage({data:{result:{twRef:'tw1-test',verification,renderedText:'Record text'}}});render();
 assert(!lease.busy);assert(text(tree).includes(HEADLINE));assertions++;
 const record=find(n=>n.tag==='details'&&[].concat(n.props.children).some(child=>
  child?.tag==='summary'&&text(child)==='What the record says (plain text)'));
 assert(record&&!record.props.open,'record disclosure starts closed');
 assert.equal(all(record).find(n=>n.tag==='pre')?.props.children,'Record text');assertions++;
 // Another job holds the engine: the second start is refused and changes nothing but a small alert.
 const other=lease.start(()=>new FakeWorker(),{},{phase(){},result(){},error(){}});assert(lease.busy);
 verifyButton().props.onClick();render();
 assert.equal(workers.length,2,'no verify worker created for a refused start');
 assert(text(tree).includes(HEADLINE),'refused start keeps the current result');
 assert(!text(tree).includes('The check did not start'),'refusal is not shown as the result');
 const alerts=all(tree).filter(n=>n.props?.role==='alert');assert.equal(alerts.length,1);const alertText=text(alerts[0].props.children[0]);assert(alertText.includes('Another check is already running. Cancel it first, or wait for it to finish.'));assert(!alertText.includes('core job'),'engine wording only under technical details');
 const details=all(alerts[0]).find(n=>n.tag==='details');assert(details&&!details.props.open);assert(text(details).includes('Another core job is active'));assertions++;
 // That alert's Dismiss button goes to Verify record, which an empty record box disables. The two never meet: emptying the box removes the alert.
 const area=value=>{find(n=>n.tag==='textarea').props.onChange({target:{value}});render();},dismiss=()=>find(n=>n.tag==='button'&&text(n)==='Dismiss error');
 assert(dismiss());assert.equal(verifyButton().props.disabled,false);area('');assert(!dismiss());assert.equal(verifyButton().props.disabled,true);area('{"bundle":1}');assert(dismiss());assertions++;
 // Once the engine is free, a new start clears the old result while it runs.
 other.cancel();assert(!lease.busy);
 verifyButton().props.onClick();render();assert.equal(workers.length,3);
 assert(!text(tree).includes(HEADLINE),'a started check clears the previous result');
 assert(!all(tree).some(n=>n.props?.role==='alert'),'a started check clears the alert');assertions++;
 // Hook contract: run reports refusal and skips `started`.
 {let started=0,refused='';slots=[];cursor=0;const job=hook.exports.useCoreJob(lease,'');
  assert.equal(job.run(()=>new FakeWorker(),{},()=>{},m=>{refused=m;},()=>started++),false);assert.equal(started,0);assert.match(refused,/Another core job is active/);assertions++;}
 console.log(JSON.stringify({scope:'mocked VerifyTab refusal; no browser',assertions}));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

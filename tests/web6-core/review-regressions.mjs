// Guard isolation with modeled engine responses and React adapters, not canonical
// large-output reachability, browser behavior or WEB.6 measurements.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {checkComponents} from './components.mjs';
const root=process.env.CORE_REGRESSION_SOURCE || process.cwd(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-review-regression-')),load=createRequire(import.meta.url);
function compile(file){return ts.transpileModule(fs.readFileSync(path.join(root,'src',file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText.replace(/require\("(\.\.?\/[^".]+)"\)/g,'require("$1.cjs")');}
const results=[];
function test(finding,name,fn){try{fn();results.push({finding,name,passed:true});}catch(e){results.push({finding,name,passed:false,error:e.message});}}
try{
 fs.mkdirSync(path.join(tmp,'lib'));
 for(const name of ['core-admission','core-observation','core-job','registration-label','fingerprint','report-summary','catalogue-compare','report-replay','wasm'])fs.writeFileSync(path.join(tmp,'lib',name+'.cjs'),compile('lib/'+name+'.ts'));
 const vr=load(tmp+'/lib/report-replay.cjs'),cc=load(tmp+'/lib/catalogue-compare.cjs'),{CoreJobLease}=load(tmp+'/lib/core-job.cjs');
 const digest='a'.repeat(64),small=Buffer.from('{}');
 for(const size of [4194304,4194305,8388608,8388609])test('BA-A1','generated boundary '+size,()=>{
  const output=Buffer.from('{"status":"compared"}'+ ' '.repeat(size-21));assert.equal(output.length,size);
  let validated=0,cleared=0;
  const tw={validate(kind){if(kind==='catalogue')return {ok:false};validated++;return {ok:true,message:'valid canonical report body: bodySha256 '+digest};},compare:()=>output,clearOutput(){cleared++;}};
  if(size<=8388608){const result=vr.replayReport(tw,'body',small,small,small,small);assert.equal(result.bytes.length,size);assert.equal(result.actualDigest,digest);assert.equal(validated,2);}
  else {assert.throws(()=>vr.replayReport(tw,'body',small,small,small,small),/output cap/);assert.equal(validated,1);}
  assert.equal(cleared,1);
 });
 test('BA-A1','loaded cap stays 4MiB',()=>assert.throws(()=>vr.validatedReplayDigest({validate(){throw Error('must not validate');}},'body',new Uint8Array(4194305)),/Existing report\/body exceeds/));
 test('BA-A1','generated validator fails closed',()=>{
  for(const verdict of [{ok:false,message:'invalid'},{ok:true,message:'unexpected digest'}]){
   let calls=0;
   assert.throws(()=>vr.replayReport({validate:k=>k==='catalogue'?{ok:false}:++calls===1?{ok:true,message:'valid canonical report body: bodySha256 '+digest}:verdict,compare:()=>Buffer.from('{"status":"compared"}'),clearOutput(){}},'body',small,small,small,small),/Invalid body|Pinned validator/);
  }
 });
 test('BA-A1','generated still requires strict pinned validator' ,()=>assert.throws(()=>vr.replayReport({validate:k=>k==='catalogue'?{ok:false}:{ok:true,message:'unexpected digest'},clearOutput(){}},'body',small,small,small,small),/Pinned validator/));
 for(const only of ['FingerprintTab','CatalogueCompareTab','ReportReplayTab'])for(const lifetime of ['navigation','unmount'])test('BA-A2',only+' '+lifetime,()=>assert.equal(checkComponents({root,tmp,load,compile,CoreJobLease,lifetime,only}),4));
 test('BA-A2','old completed cleanup cannot revoke successor',()=>{
  const lease=new CoreJobLease(),factory=()=>({terminate(){},postMessage(){},onmessage:null,onerror:null}),cb={phase(){},result(){},error(){}};
  let w=factory();const old=lease.start(()=>w,{},cb);w.onmessage({data:{result:1}});assert(old.isValid());
  w=factory();const next=lease.start(()=>w,{},cb);old.cancel();assert(next.isCurrent());assert(next.isValid());assert(!old.isValid());
 });
 const f=(size=1)=>({name:'x',size}),c={mode:'catalogues',reference:f(4194305),comparisonConfig:f(),candidate:f(),extractionConfig:null,sources:[]},v={kind:'body',loaded:f(4194305),config:f(),reference:f(),candidate:f(),suppression:null};
 for(const [field,label]of [['comparisonConfig','comparison configuration'],['candidate','candidate catalogue']])test('BA-A3','C missing '+field,()=>assert.throws(()=>cc.admitComparison({...c,[field]:null}),e=>e.message==='Select '+label+'.'));
 test('BA-A3','C-files missing config before metadata',()=>assert.throws(()=>cc.admitComparison({...c,mode:'sources',extractionConfig:null,sources:[{name:'x.go',size:1}]}),/^Error: Select candidate extraction configuration\.$/));
 for(const sources of [[],Array.from({length:33},()=>({name:'x.go',size:1}))])test('BA-A3','C-files count before metadata '+sources.length,()=>assert.throws(()=>cc.admitComparison({...c,mode:'sources',extractionConfig:f(),sources}),/Select 1–32 candidate source files/));
 for(const [field,label]of [['config','comparison configuration'],['reference','reference catalogue'],['candidate','candidate catalogue']])test('BA-A3','V missing '+field,()=>assert.throws(()=>vr.admitReplay({...v,[field]:null}),e=>e.message==='Select '+label+'.'));
 test('BA-A3','Q2 order retained once Q1 complete',()=>{assert.throws(()=>cc.admitComparison(c),/reference catalogue: maximum/);assert.throws(()=>vr.admitReplay(v),/existing report\/body: maximum/);});
 console.log(JSON.stringify({scope:'modeled code regressions only',source:root,results},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

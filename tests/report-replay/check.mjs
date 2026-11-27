import { auditNative } from "../web6-core/native-audit.mjs";
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import cp from 'node:child_process';
auditNative(cp,"report-replay");
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-replay-check-'));
fs.mkdirSync(path.join(tmp,'private'));
const env={...process.env,TRACEWEAVE_PRIVATE_DIR:path.join(tmp,'private')};
const cli=process.env.TRACEWEAVE_CLI, load=createRequire(import.meta.url),sha=b=>createHash('sha256').update(b).digest('hex'), enc=s=>new TextEncoder().encode(s);
let serial=0;const rows=[];
try{
 assert(cli,'Set TRACEWEAVE_CLI to provisioned stamped CLI');
 for(const name of ['core-admission', 'core-observation', 'wasm', 'fingerprint', 'catalogue-compare', 'report-replay']){
  const text=ts.transpileModule(fs.readFileSync(path.join(root,`src/lib/${name}.ts`),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText.replace(/require\("\.\/([^"]+)"\)/g,'require("./$1.cjs")');
  fs.writeFileSync(path.join(tmp,`${name}.cjs`),text);
 }
 const api=load(path.join(tmp,'report-replay.cjs')),configs=load(path.join(tmp,'wasm.cjs'));
 fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs')));
 const tw=await loadTraceweave(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')));
 const versionPath=path.join(tmp,'version-stdout.json'),versionFd=fs.openSync(versionPath,'w');
 try{cp.execFileSync(cli,['--version-json'],{env,stdio:['ignore',versionFd,'pipe']});}finally{fs.closeSync(versionFd);}
 const stamp=JSON.parse(fs.readFileSync(versionPath));fs.writeFileSync(path.join(tmp,'version.json'),JSON.stringify(stamp));
 const pins=JSON.parse(fs.readFileSync(path.join(root,'tests/catalogue-compare/expected.json')));
 assert.deepEqual(stamp,pins.cliStamp);assert.equal(sha(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm'))),pins.wasmSha256);
 const put=(name,b)=>{const f=path.join(tmp,`${serial++}-${name}`);fs.writeFileSync(f,b);return f;};
 function catalogue(config,text,name){const cfg=put('extract.json',config),src=put('source',text),out=path.join(tmp,`${serial++}.cat.json`);cp.execFileSync(cli,['build-catalogue','--config',cfg,'--source',`${name}=${src}`,'--out',out],{env});return new Uint8Array(fs.readFileSync(out));}
 function native(config,reference,candidate,suppression=null){
  const args=['compare','--config',put('config.json',config),'--reference',put('ref.json',reference),'--candidate',put('cand.json',candidate)];if(suppression)args.push('--suppression',put('supp.json',suppression));
  const out=path.join(tmp,`${serial++}.report.json`),bodyOut=path.join(tmp,`${serial++}.body.json`);
  for(const [tail,dest] of [[[],out],[['--body-only'],bodyOut]]){const r=cp.spawnSync(cli,[...args,...tail,'--out',dest],{env,encoding:'utf8'});assert([0,1].includes(r.status),r.stderr);}
  return {report:new Uint8Array(fs.readFileSync(out)),body:new Uint8Array(fs.readFileSync(bodyOut))};
 }
 function check(label,kind,loaded,config,reference,candidate,suppression=null,want=true){
  const expected=native(config,reference,candidate,suppression).body;
  const result=api.replayReport(tw,kind,loaded,config,reference,candidate,suppression);
  assert.deepEqual(Buffer.from(result.bytes),Buffer.from(expected));assert.equal(result.actualDigest,sha(expected));assert.equal(result.reproduced,want);
  assert.deepEqual(api.replayReport(tw,kind,loaded,config,reference,candidate,suppression),result);
  rows.push({label,kind,loadedSha256:sha(loaded),configSha256:sha(config),referenceSha256:sha(reference),candidateSha256:sha(candidate),suppressionSha256:suppression?sha(suppression):'none',expectedDigest:result.expectedDigest,actualDigest:result.actualDigest,reproduced:result.reproduced,status:result.status,rejection:result.rejection??null});return result;
 }
 const fixtures={
 'go-tokens':['x.go','package main\nfunc Sum(a,b int)int{return a+b}\n'],
 'rs-tokens':['x.rs','fn sum(a:i32,b:i32)->i32{a+b}\n'],
 'ts-tokens':['x.ts','export function sum(a:number,b:number):number{return a+b;}\n'],
 'py-tokens':['x.py','def sum_values(a,b):\n    return a+b\n'],
 'text-plain':['x.txt','The archivist carefully retained every paper record alongside its exact dated description.\n']};
 let go;
 for(const [profile,[name,text]] of Object.entries(fixtures)){
  const extract=enc(configs.getExtractionConfigJson(profile)),config=enc(configs.getComparisonConfigJson(profile));const ref=catalogue(extract,text,name),cand=catalogue(extract,text,'candidate'+path.extname(name)),n=native(config,ref,cand);
  check(profile+':body','body',n.body,config,ref,cand);check(profile+':report','report',n.report,config,ref,cand);
  if(profile==='go-tokens')go={extract,config,ref,cand,...n};
 }
 // Report whitespace/key order is nonnormative; canonical body input remains exact.
 const pretty=enc(JSON.stringify(JSON.parse(new TextDecoder().decode(go.report)),null,2)+'\n');check('report-pretty','report',pretty,go.config,go.ref,go.cand);
 const cfgChanged=JSON.parse(new TextDecoder().decode(go.config));cfgChanged.mergeGap++;
 check('changed-valid-config','body',go.body,enc(JSON.stringify(cfgChanged)+'\n'),go.ref,go.cand,null,false);
 check('changed-config-whitespace','body',go.body,enc(new TextDecoder().decode(go.config)+' '),go.ref,go.cand,null,false);
 const changedCand=catalogue(go.extract,'package other\nconst x = "different"\n','different.go');check('changed-valid-candidate','report',go.report,go.config,go.ref,changedCand,null,false);
 check('malformed-dependency','body',go.body,go.config,go.ref,enc('{'),null,false);
 check('malformed-config-rejection','body',go.body,enc('{'),go.ref,go.cand,null,false);
 const suppCfg=JSON.parse(new TextDecoder().decode(go.config));suppCfg.suppressionCatalogueSha256=sha(go.ref);const suppConfig=enc(JSON.stringify(suppCfg)+'\n'),suppNative=native(suppConfig,go.ref,go.cand,go.ref);
 check('suppression-supplied','report',suppNative.report,suppConfig,go.ref,go.cand,go.ref);
 check('suppression-missing','body',suppNative.body,suppConfig,go.ref,go.cand,null,false);
 const rejected=native(suppConfig,go.ref,go.cand);check('rejected-body-reproduced','body',rejected.body,suppConfig,go.ref,go.cand);
 // Tamper result while keeping schema/rules valid: swap two valid full bodies and
 // update claimed digest. Validation cannot authenticate it; recomputation detects it.
 const alternate=native(go.config,go.ref,changedCand),tamper=JSON.parse(new TextDecoder().decode(go.report));tamper.body=JSON.parse(new TextDecoder().decode(alternate.body));tamper.provenance.bodySha256=sha(alternate.body);
 check('tampered-valid-result','report',enc(JSON.stringify(tamper)),go.config,go.ref,go.cand,null,false);
 const invalid=[];
 function refused(label,kind,b){assert.throws(()=>api.replayReport(tw,kind,b,go.config,go.ref,go.cand));invalid.push({label,sha256:sha(b)});}
 refused('malformed-json','report',enc('{'));refused('duplicate-key','body',enc('{"status":"rejected","status":"compared"}'));refused('schema-missing','report',enc('{}'));refused('invalid-utf8','body',new Uint8Array([255]));refused('noncanonical-body','body',enc(new TextDecoder().decode(go.body)+'\n'));refused('body-as-report','report',go.body);refused('report-as-body','body',go.report);
 const broken=JSON.parse(new TextDecoder().decode(go.report));broken.provenance.bodySha256='0'.repeat(64);refused('tampered-envelope-digest','report',enc(JSON.stringify(broken)));
 const badRule=JSON.parse(new TextDecoder().decode(go.report));badRule.body.status='unknown';refused('body-rule-error','report',enc(JSON.stringify(badRule)));
 const realValidate=tw.validate.bind(tw);tw.validate=()=>({ok:true,status:0,message:'unexpected output'});assert.throws(()=>api.validatedReplayDigest(tw,'report',go.report),/digest response unavailable/);tw.validate=realValidate;
 const f=size=>({name:'input',size}),valid={kind:'body',loaded:f(1),config:f(1),reference:f(1),candidate:f(1),suppression:null};
 for(const key of ['loaded','config','reference','candidate'])assert.throws(()=>api.admitReplay({...valid,[key]:null}));
 assert.throws(()=>api.admitReplay({...valid,loaded:f(api.REPORT_LIMIT+1)}));assert.doesNotThrow(()=>api.admitReplay({...valid,loaded:f(api.REPORT_LIMIT)})); //4MiB loaded plus small dependencies fits8MiBassert.throws(()=>api.admitReplay({...valid,suppression:f(4194305)}));
 const evidence={scope:'ordinary synthetic correctness, not baseline/conformance',cliStamp:stamp,cliBinarySha256:sha(fs.readFileSync(cli)),wasmSha256:pins.wasmSha256,cases:rows,invalidLoadedInputs:invalid};
 if(process.env.UPDATE_REPLAY_EXPECTED==='1')fs.writeFileSync(path.join(root,'tests/report-replay/expected.json'),JSON.stringify(evidence,null,2)+'\n');
 else {const expected=JSON.parse(fs.readFileSync(path.join(root,'tests/report-replay/expected.json')));assert.deepEqual(rows,expected.cases);assert.deepEqual(invalid,expected.invalidLoadedInputs);}
 console.log(JSON.stringify(evidence,null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

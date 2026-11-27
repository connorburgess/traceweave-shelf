import { auditNative } from "../web6-core/native-audit.mjs";
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import cp from 'node:child_process';
auditNative(cp,"catalogue-compare");
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-catalogue-check-'));
const privateDir=path.join(tmp,'private');fs.mkdirSync(privateDir);
const env={...process.env,TRACEWEAVE_PRIVATE_DIR:privateDir};
const cli=process.env.TRACEWEAVE_CLI;
const sha=b=>createHash('sha256').update(b).digest('hex');
const load=createRequire(import.meta.url);
try {
 assert(cli,'Set TRACEWEAVE_CLI to the provisioned stamped CLI');
 for(const name of ['core-admission', 'core-observation', 'wasm', 'fingerprint', 'catalogue-compare']) {
  const text=ts.transpileModule(fs.readFileSync(path.join(root,`src/lib/${name}.ts`),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText.replace(/require\("\.\/([^"]+)"\)/g,'require("./$1.cjs")');
  fs.writeFileSync(path.join(tmp,`${name}.cjs`),text);
 }
 const api=load(path.join(tmp,'catalogue-compare.cjs'));
 const profileApi=load(path.join(tmp,'wasm.cjs'));
 fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs')));
 const tw=await loadTraceweave(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')));
 const versionPath=path.join(tmp,'version-stdout.json'),versionFd=fs.openSync(versionPath,'w');
 try{cp.execFileSync(cli,['--version-json'],{env,stdio:['ignore',versionFd,'pipe']});}finally{fs.closeSync(versionFd);}
 const stamp=JSON.parse(fs.readFileSync(versionPath));
 fs.writeFileSync(path.join(tmp,'cli-version.json'),JSON.stringify(stamp));
 const expected=JSON.parse(fs.readFileSync(path.join(root,'tests/catalogue-compare/expected.json'),'utf8'));
 assert.deepEqual(stamp,expected.cliStamp);
 assert.equal(sha(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm'))),expected.wasmSha256);
 const inputs={
  'go-tokens':['x.go','package main\nfunc Sum(a,b int)int{return a+b}\n'],
  'rs-tokens':['x.rs','fn sum(a:i32,b:i32)->i32{a+b}\n'],
  'ts-tokens':['x.ts','export function sum(a:number,b:number):number{return a+b;}\n'],
  'py-tokens':['x.py','def sum_values(a,b):\n    return a+b\n'],
  'text-plain':['x.txt','The archivist carefully retained every paper record alongside its exact dated description.\n'],
 };
 const bytes=s=>new TextEncoder().encode(s), rows=[];
 let serial=0;
 function nativeCatalogue(config,sources) {
  const cfg=path.join(tmp,`${serial++}.extract.json`);fs.writeFileSync(cfg,config);
  const out=path.join(tmp,`${serial++}.catalogue.json`),args=['build-catalogue','--config',cfg,'--out',out];
  for(const s of sources){const f=path.join(tmp,`${serial++}.src`);fs.writeFileSync(f,s.bytes);args.push('--source',`${s.name}=${f}`);}
  cp.execFileSync(cli,args,{env});return new Uint8Array(fs.readFileSync(out));
 }
 function check(label,config,ref,cand) {
  const out=api.compareCatalogues(tw,config,ref,cand);
  const cfg=path.join(tmp,`${serial++}.cmp.json`),r=path.join(tmp,`${serial++}.ref.json`),c=path.join(tmp,`${serial++}.cand.json`),dest=path.join(tmp,`${serial++}.body.json`);
  fs.writeFileSync(cfg,config);fs.writeFileSync(r,ref);fs.writeFileSync(c,cand);
  const result=cp.spawnSync(cli,['compare','--config',cfg,'--reference',r,'--candidate',c,'--body-only','--out',dest],{env,encoding:'utf8'});
  assert([0,1].includes(result.status),result.stderr);
  const native=fs.readFileSync(dest);assert.deepEqual(Buffer.from(out.bytes),native);assert.equal(out.bodySha256,sha(native));
  assert.deepEqual(api.compareCatalogues(tw,config,ref,cand).bytes,out.bytes);
  rows.push({label,comparisonConfigSha256:sha(config),referenceSha256:sha(ref),candidateSha256:sha(cand),bodySha256:out.bodySha256,status:out.status,rejection:out.rejection??null,cliExit:result.status});
  return out;
 }
 let go, rust;
 for(const [profile,[name,text]] of Object.entries(inputs)) {
  const config=bytes(profileApi.getExtractionConfigJson(profile)),cmp=bytes(profileApi.getComparisonConfigJson(profile));
  const sources=[{name,bytes:bytes(text)}],reference=nativeCatalogue(config,sources);
  const candidate=api.candidateFromSources(tw,config,sources);assert.deepEqual(candidate,reference);
  check(`${profile}:catalogues-identical`,cmp,reference,candidate);
  const changedSources=[{name:'candidate'+path.extname(name),bytes:bytes(text)}];
  const builtCandidate=api.candidateFromSources(tw,config,changedSources);
  assert.deepEqual(builtCandidate,nativeCatalogue(config,changedSources));
  check(`${profile}:catalogue-sources`,cmp,reference,builtCandidate);
  if(profile==='go-tokens')go={config,cmp,reference,sources};
  if(profile==='rs-tokens')rust=reference;
 }
 const unrelatedSources=[{name:'unrelated.go',bytes:bytes('package other\nconst greeting = "archive record"\nvar flags = []bool{true,false,true}\n')}];
 check('go-unrelated',go.cmp,go.reference,nativeCatalogue(go.config,unrelatedSources));
 const suppression=JSON.parse(new TextDecoder().decode(go.cmp));suppression.suppressionCatalogueSha256='0'.repeat(64);
 check('missing-suppression',bytes(JSON.stringify(suppression)+'\n'),go.reference,go.reference);
 check('profile-mismatch' ,go.cmp,go.reference,rust);
 check('malformed-config',bytes('{'),go.reference,go.reference);
 check('malformed-reference',go.cmp,bytes('{"artifacts":[]'),go.reference);
 check('invalid-utf8-candidate',go.cmp,go.reference,new Uint8Array([255]));
 check('untrusted-html-id',go.cmp,bytes(new TextDecoder().decode(go.reference).replace('\"id\":\"x.go\"','\"id\":\"<img src=x onerror=alert(1)>\"')),go.reference);
 const tooMany=tw.buildCatalogueFromSources(go.config,Array.from({length:1001},(_,i)=>({id:`item${i}.go`,bytes:bytes(`// distinct item ${i}\n`)})));
 assert.throws(()=>api.compareCatalogues(tw,go.cmp,tooMany,go.reference));
 const lower=JSON.parse(new TextDecoder().decode(go.config));lower.maxInputBytes=16;const lowerBytes=bytes(JSON.stringify(lower)+'\n');
 assert.equal(api.effectiveSourceLimit(tw,lowerBytes),16);
 assert.throws(()=>api.candidateFromSources(tw,lowerBytes,go.sources));
 assert.throws(()=>api.candidateFromSources(tw,bytes('{'),go.sources));
 const f=(name,size)=>({name,size});
 const invalidIds=['Foo.go','two words.go','é.go','--flag.go','a'.repeat(62)+'.go'];
 for(const id of invalidIds)assert.throws(()=>api.admitCandidateSourceMetadata([f(id,1)]),/Rename incompatible files/);
 assert.doesNotThrow(()=>api.admitCandidateSourceMetadata([f('a'.repeat(61)+'.go',1)]));
 const valid={mode:'catalogues',reference:f('r.json',1),candidate:f('c.json',1),comparisonConfig:f('cmp.json',1),extractionConfig:null,sources:[]};
 const refusals=[{...valid,reference:null},{...valid,comparisonConfig:f('cmp',api.CONFIG_LIMIT+1)},{...valid,candidate:f('c',api.CATALOGUE_LIMIT+1)},{...valid,reference:f('r',api.CATALOGUE_LIMIT),candidate:f('c',api.CATALOGUE_LIMIT)},{...valid,mode:'sources',extractionConfig:f('e',1),sources:[f('../x.go',1)]},{...valid,mode:'sources',extractionConfig:f('e',1),sources:[f('x.go',1),f('x.go',1)]}];
 for(const r of refusals)assert.throws(()=>api.admitComparison(r));
 assert.doesNotThrow(()=>api.admitComparison({...valid,reference:f('r',api.CATALOGUE_LIMIT)}));
 assert.doesNotThrow(()=>api.admitComparison({...valid,comparisonConfig:f('cmp',api.CONFIG_LIMIT)}));
 let read=false;await assert.rejects(api.readComparisonFile({name:'large',size:api.CATALOGUE_LIMIT+1,slice(){read=true;}},api.CATALOGUE_LIMIT));assert.equal(read,false);
 const report={scope:'ordinary synthetic implementation correctness, not WEB.6 baseline/conformance',cliStamp:stamp,cliBinarySha256:sha(fs.readFileSync(cli)),wasmSha256:sha(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm'))),equalBodies:rows.length,deterministicRepeats:rows.length,metadataRefusals:refusals.length,cases:rows};
 assert.deepEqual(rows,expected.cases);
 console.log(JSON.stringify(report,null,2));
} finally {fs.rmSync(tmp,{recursive:true,force:true});}

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
const root=process.cwd(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-testing-check-')),p=path.join(root,'public/testing-fixtures');
const sha=b=>createHash('sha256').update(b).digest('hex'),read=s=>new Uint8Array(fs.readFileSync(path.join(p,s))),load=createRequire(import.meta.url);
try{
 const manifest=JSON.parse(fs.readFileSync(path.join(p,'provenance.json')));
 for(const [name,m]of Object.entries(manifest.files))assert.equal(sha(read(name)),m.sha256,name);
 assert.equal(sha(read(manifest.licence.retained)),manifest.licence.sha256);
 assert.equal(sha(fs.readFileSync('public/wasm/tw_wasm.wasm')),manifest.wasmSha256);
 fs.writeFileSync(path.join(tmp,'testing.cjs'),ts.transpileModule(fs.readFileSync('src/lib/testing-page.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText);
 const api=load(path.join(tmp,'testing.cjs'));
 fs.copyFileSync('public/wasm/tw-wasm.js',path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs')));
 const tw=await loadTraceweave(fs.readFileSync('public/wasm/tw_wasm.wasm'));
 const recipes=JSON.parse(fs.readFileSync(path.join(p,'recipes.json'))),expected=JSON.parse(fs.readFileSync(path.join(p,'expected.json'))),rows=[];
 const configs={extraction:read('config/config-go.json'),comparison:read('config/comparison-config.json')};
 // The page carries these files itself, so opening an example is not a request.
 const carried=JSON.parse(fs.readFileSync('src/lib/testing-inputs.json','utf8')),used=[...new Set(recipes.cases.flatMap(c=>[c.sample,c.transformed]))];
 assert.deepEqual(Object.keys(carried).sort(),used.sort());for(const name of used)assert.deepEqual(new TextEncoder().encode(carried[name]),read(name),name);
 // The page writes the file list out from its parsed content; this is the same expression.
 assert.equal(JSON.stringify(manifest,null,2)+'\n',fs.readFileSync(path.join(p,'provenance.json'),'utf8'));
 assert.equal(sha(configs.extraction),expected.extractionConfigSha256);assert.equal(sha(configs.comparison),expected.comparisonConfigSha256);
 for(const c of recipes.cases){
  const r={...configs,sample:read(c.sample),transformed:read(c.transformed)},e=expected.cases.find(x=>x.id===c.id),result=api.computeTesting(tw,r);
  assert.deepEqual(result.bytes,read(`evidence/${c.id}/rust/body.json`));assert.equal(result.digest,e.bodySha256);assert.equal(result.sampleDigest,c.sampleSha256);assert.equal(result.transformedDigest,c.transformedSha256);
  assert.deepEqual(api.computeTesting(tw,r),result);
  for(const [id,bytes]of [['sample',r.sample],['transformed',r.transformed]])assert.deepEqual(tw.buildCatalogueFromSources(configs.extraction,[{id:id+'.go',bytes}]),read(`evidence/${c.id}/rust/${id}.catalogue.json`));
  const modes=result.body.pairs[0].modes;
  for(const name of ['exact','normalized']){
   assert.deepEqual(modes[name].outcome,e.modes[name].outcome);
   const text=new TextDecoder().decode(r.sample),segments=api.highlightedSegments(text,modes[name].regions.map(x=>x.referenceSpan));assert.equal(segments.map(s=>s.text).join(''),text);
  }
  if(c.id==='C-identical')for(const m of Object.values(modes)){assert.equal(m.outcome.class,'match');for(const n of Object.values(m.containment)){assert(n.denominator>0);assert.equal(n.denominator,n.numerator);}}
  if(c.id==='C-unrelated')for(const m of Object.values(modes))assert.equal(m.outcome.class,'no-match');
  rows.push({id:c.id,bodySha256:result.digest,exact:modes.exact.outcome,normalized:modes.normalized.outcome});
 }
 assert.equal(rows.filter(r=>/^D/.test(r.id)&&r.exact.class==='no-match'&&r.normalized.class==='no-match').length,3);
 assert.equal(rows.find(r=>r.id==='D3').normalized.code,'ambiguous');
 const valid={...configs,sample:read('inputs/D1/sample.go'),transformed:read('inputs/D1/transformed.go')};
 assert.throws(()=>api.computeTesting(tw,{...valid,sample:new Uint8Array(65537)}));
 assert.doesNotThrow(()=>api.admitTestingInput({...valid,sample:new Uint8Array(65536)}));
 assert.throws(()=>api.computeTesting(tw,{...valid,sample:new Uint8Array([255])}));
 assert.throws(()=>api.computeTesting(tw,{...valid,comparison:new TextEncoder().encode('{')}));
 const unicode='aé中🙂z';assert.deepEqual(api.highlightedSegments(unicode,[[1,6]]),[{text:'a',marked:false},{text:'é中',marked:true},{text:'🙂z',marked:false}]);
 const edited=api.computeTesting(tw,{...valid,transformed:new TextEncoder().encode('type Other struct { Flag bool }\n')});assert.notEqual(edited.digest,rows[0].bodySha256);
 console.log(JSON.stringify({kind:'WASM correctness against retained native outputs; no native CLI invoked',sourceCommit:manifest.sourceCommit,retainedFilesVerified:Object.keys(manifest.files).length,bodyByteEqual:rows.length,catalogueByteEqual:rows.length*2,deterministicRepeats:rows.length,rows},null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

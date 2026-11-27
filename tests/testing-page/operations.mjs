import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'web4-operations-')),load=createRequire(import.meta.url),enc=s=>new TextEncoder().encode(s),sha=b=>createHash('sha256').update(b).digest('hex');
try{
 for(const name of ['testing-page','testing-operations'])fs.writeFileSync(path.join(tmp,name+'.cjs'),ts.transpileModule(fs.readFileSync('src/lib/'+name+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText.replace('require("./testing-page")','require("./testing-page.cjs")'));
 const api=load(path.join(tmp,'testing-operations.cjs')),core=load(path.join(tmp,'testing-page.cjs'));
 fs.copyFileSync('public/wasm/tw-wasm.js',path.join(tmp,'loader.mjs'));const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs'))),tw=await loadTraceweave(fs.readFileSync('public/wasm/tw_wasm.wasm'));
 const config=new Uint8Array(fs.readFileSync('public/testing-fixtures/config/config-go.json')),cmp=new Uint8Array(fs.readFileSync('public/testing-fixtures/config/comparison-config.json'));
 const op=(kind,s,opts)=>api.applyOperation(tw,config,kind,s,opts),tokens=s=>api.scanOperation(tw,config,s),textTokens=s=>tokens(s).map(t=>t.text);
 const sample='func alpha(a int) int {\n\t// alpha stays in comment é中🙂\n\tif a > 0 { return a }\n\treturn 0\n}\nfunc beta() string { return "alpha \\\" }" }\n';
 const formatted=op('reformat',sample);assert.equal(formatted,sample.replaceAll('\t',' '));assert.deepEqual(textTokens(formatted),textTokens(sample));
 const literal='func alpha() {\n\tx := "alpha"; y := `alpha\n{ }`; r := \'é\'; /* alpha\n comment */ alpha(x,y,r)\n}\n';
 const renamed=op('rename',literal,{from:'alpha',to:'fresh'});assert.equal(renamed,literal.replace('func alpha','func fresh').replace('*/ alpha(', '*/ fresh('));
 assert(renamed.includes('"alpha"'));assert(renamed.includes('`alpha\n{ }`'));assert(renamed.includes('/* alpha\n comment */'));
 const reordered=op('reorder',sample);assert.equal(reordered,'func beta() string { return "alpha \\\" }" }\n'+sample.slice(0,sample.indexOf('func beta')));
 const nested='func a() { x := struct { N int }{N:1}; if x.N > 0 { println("}") } }\nfunc b() { /* { } */ return }\n';
 assert.equal(op('reorder',nested),'func b() { /* { } */ return }\nfunc a() { x := struct { N int }{N:1}; if x.N > 0 { println("}") } }\n');
 const fragment=op('fragment',sample,{first:1,count:5});assert.equal(fragment,'func alpha(a int');assert.equal(op('embed',fragment),api.UNRELATED_HOST+fragment+'\n');
 const d4=fs.readFileSync('public/testing-fixtures/inputs/D4/sample.go','utf8');assert.equal(op('evasion',d4),fs.readFileSync('public/testing-fixtures/inputs/D4/transformed.go','utf8'));
 // Normative extractor boundaries include implicit semicolons after identifiers,
 // CRLF and multiline comments; strings/comments are never renamed as identifiers.
 assert.deepEqual(textTokens('x\r\n/* hi\n */y//tail\nz'),['x',';','y',';','z',';']);
 assert.deepEqual(textTokens('x\ry'),['x','y',';']);
 assert.equal(op('rename','var α = "x"\nvar x = α\n',{from:'x',to:'fresh'}),'var α = "x"\nvar fresh = α\n');
 assert.equal(op('reformat','x\t/* keep\t tab */\t:=\t`raw\tstring`\n'),'x /* keep\t tab */ := `raw\tstring`\n');
 const refused=[];function no(label,kind,s,opts){assert.throws(()=>op(kind,s,opts),label);refused.push(label);}
 for(const s of ['/* open','"unterminated','\'ab\'','"\\q"','var x = 0xZZ'])no('lexical:'+s,'reformat',s);
 for(const [label,from,to]of [['reserved','alpha','for'],['builtin','alpha','int'],['type alias','alpha','any'],['constraint type','alpha','comparable'],['collision','alpha','beta'],['absent','missing','fresh'],['blank','alpha','_'],['Unicode rename','α','fresh']])no(label,'rename',sample,{from,to});
 for(const s of ['func a() {}','package main\nfunc a(){}\nfunc b(){}','// doc\nfunc a(){}\nfunc b(){}','func a(){ if true { }\nfunc b(){}','func (r R) a(){}\nfunc b(){}','func a[T any](){}\nfunc b(){}','func a() (int,error){return 1,nil}\nfunc b(){}'])no('unsupported reorder:'+s,'reorder',s);
 for(const opts of [{first:0,count:1},{first:1.5,count:1},{first:1,count:9999},{first:1,count:0}])no('bad boundary:'+JSON.stringify(opts),'fragment',sample,opts);
 const inserted=tokens('x\n').findIndex(t=>t.inserted)+1;no('implicit semicolon start','fragment','x\n',{first:inserted,count:1});
 no('rename name cap','rename',sample,{from:'alpha',to:'a'.repeat(65)});no('rename expanded output cap','rename','func x(){'+ 'x;'.repeat(1500)+'}',{from:'x',to:'a'.repeat(64)});
 no('source L+1','reformat',' '.repeat(65537));no('token cap','reformat','x;'.repeat(2049));no('expanded output cap','embed','//'+ 'a'.repeat(65500)+'\nx');
 assert.doesNotThrow(()=>op('reformat','//'+ 'a'.repeat(65532)+'\nx'));
 const outputs={reformat:formatted,rename:renamed,reorder:reordered,fragment,embed:op('embed',fragment),evasion:op('evasion',d4)},rows=[];
 for(const [kind,output]of Object.entries(outputs)){
  const reference=kind==='evasion'?d4:kind==='rename'?literal:sample;
  assert.equal(op(kind,kind==='embed'?fragment:reference,{from:'alpha',to:'fresh',first:1,count:5}),output);
  const r={sample:enc(reference),transformed:enc(output),extraction:config,comparison:cmp},result=core.computeTesting(tw,r);assert.deepEqual(core.computeTesting(tw,r),result);
  rows.push({kind,inputSha256:sha(enc(reference)),outputSha256:sha(enc(output)),bodySha256:result.digest,status:result.body.status,modes:result.body.pairs?.[0]?.modes?Object.fromEntries(Object.entries(result.body.pairs[0].modes).map(([k,v])=>[k,v.outcome])):null});
 }
 console.log(JSON.stringify({kind:'deterministic named-operation output assertions and actual pinned WASM recomputation; no native calls',deterministicOperationRepeats:6,refusals:refused.length,refused,rows},null,2));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

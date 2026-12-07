// Plain-language Compare summary and the matching pages' shared limits note.
// 1. summarizeCompare counts on fixed report bodies (the retained fixture
//    bodies) and on live pinned-WASM reports for every built-in sample pair.
// 2. regionSegments keeps the text intact and marks reportable spans.
// 3. Source checks: one limits note and one roadmap link per matching page,
//    limit sentences kept word for word, no roadmap or milestone wording.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-plain-summary-')),load=createRequire(import.meta.url);
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const compile=file=>ts.transpileModule(read('src/'+file),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText.replace(/require\("(\.\.?\/[^".]+)"\)/g,'require("$1.cjs")');
const deq=(a,b,m)=>assert.equal(JSON.stringify(a),JSON.stringify(b),m);
const counts={fixedBodies:0,liveBodies:0,segments:0,pages:0};
const reportableCount=body=>Object.values(body.pairs?.[0]?.modes??{}).reduce((n,m)=>n+(m.regions??[]).filter(r=>r.status==='reportable').length,0);
try{
 fs.mkdirSync(path.join(tmp,'lib'));
 for(const name of ['wasm','testing-page','input-limits'])fs.writeFileSync(path.join(tmp,'lib',name+'.cjs'),compile('lib/'+name+'.ts'));
 const lib=name=>load(path.join(tmp,'lib',name+'.cjs'));
 const wasm=lib('wasm');
 const React={useState:v=>[v,()=>{}],useMemo:f=>f(),useRef:v=>({current:v}),useEffect(){}};
 const modules={'react':{...React,default:React},'react/jsx-runtime':{jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})},
  '@/lib/input-limits':lib('input-limits'),'@/lib/wasm':wasm,'@/lib/testing-page':lib('testing-page'),'@/lib/use-core-job':{useCoreJob:()=>({})},
  './Icons.cjs':{ArrowUpRightIcon:()=>null},'./MatchingNote.cjs':{MatchingNote:()=>null,DraftBadge:()=>null}};
 const context={exports:{},TextEncoder,TextDecoder,URL,require:p=>{assert(Object.hasOwn(modules,p),'unexpected import '+p);return modules[p];}};
 vm.runInNewContext(compile('components/CompareTab.tsx').replaceAll('import.meta.url','"file:///mock/CompareTab.tsx"'),context);
 const {summarizeCompare,regionSegments}=context.exports;

 // 1a. Fixed report bodies: the retained fixture bodies, same body format as Compare.
 const evidence=path.join(root,'public/testing-fixtures/evidence');
 for(const id of fs.readdirSync(evidence).sort()){
  const body=JSON.parse(fs.readFileSync(path.join(evidence,id,'rust/body.json'),'utf8'));
  const s=summarizeCompare(body);
  assert.equal(s.reportable,reportableCount(body),id+': reportable count');
  for(const m of s.modes){
   const regions=body.pairs[0].modes[m.mode].regions;
   assert.equal(m.reportable,regions.filter(r=>r.status==='reportable').length);
   assert.equal(m.belowMinimum,regions.filter(r=>r.status==='below-minimum-evidence').length);
   assert.equal(m.outcome,body.pairs[0].modes[m.mode].outcome.code);
   assert(m.sentence.startsWith(m.label+': '+m.reportable+' passage'));
  }
  if(s.reportable>0)assert.match(s.headline,/strong enough to report/);
  else assert.doesNotMatch(s.headline,/strong enough to report/);
  counts.fixedBodies++;
 }
 assert(counts.fixedBodies>=8);
 const d3=summarizeCompare(JSON.parse(fs.readFileSync(path.join(evidence,'D3/rust/body.json'),'utf8')));
 assert.equal(d3.reportable,10);deq(d3.modes.map(m=>[m.mode,m.reportable,m.belowMinimum]),[['exact',5,1],['normalized',5,6]]);
 assert.equal(d3.modes[0].sentence,'Exact wording: 5 passages strong enough to report, 1 more too short to count.');
 const none=summarizeCompare(JSON.parse(fs.readFileSync(path.join(evidence,'D5/rust/body.json'),'utf8')));
 assert.equal(none.reportable,0);assert.equal(none.headline,'No shared passages were found.');
 assert.match(summarizeCompare({status:'rejected',rejection:{code:'unsupported-comparison-config'}}).headline,/could not be compared/);
 assert.equal(summarizeCompare({status:'compared',pairs:[]}).modes.length,0);
 const unknown=summarizeCompare({status:'compared',pairs:[{outcome:{code:'x'},modes:{exact:{outcome:{code:'future-code'},regions:[{status:'future-status',referenceSpan:[0,1],candidateSpan:[0,1]}]}}}]},['exact']);
 assert.equal(unknown.reportable,0);assert.equal(unknown.modes[0].sentence,'Exact wording: 0 passages strong enough to report, 1 other listed.');
 counts.fixedBodies+=4;

 // 1b. Live reports from the pinned WASM on every built-in sample pair, including the Go sample.
 fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs')));
 const tw=await loadTraceweave(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')));
 for(const [id,spec]of Object.entries(wasm.COMPARE_PROFILES)){
  const out=wasm.compareTexts(tw,{profileId:id,referenceName:spec.sampleRefName,referenceText:spec.sampleRef,candidateName:spec.sampleCandName,candidateText:spec.sampleCand});
  const s=summarizeCompare(out.body,spec.channels);
  assert.equal(s.reportable,reportableCount(out.body),id+': summary count equals reportable regions');
  if(id==='go-tokens')assert(s.reportable>0,'Go sample shares reportable passages');
  // Every listed span is reachable as highlighted text on both sides.
  for(const m of s.modes){
   const regions=out.body.pairs[0].modes[m.mode].regions??[];
   for(const [side,text]of [['reference',spec.sampleRef],['candidate',spec.sampleCand]]){
    const segs=regionSegments(text,regions,side);
    assert.equal(segs.map(x=>x.text).join(''),text);
    assert.equal(segs.some(x=>x.kind==='reportable'),m.reportable>0);
   }
  }
  counts.liveBodies++;
 }

 // 2. Segments use UTF-8 byte offsets; reportable wins over short.
 const regions=[{status:'below-minimum-evidence',referenceSpan:[0,10],candidateSpan:[0,0]},{status:'reportable',referenceSpan:[1,6],candidateSpan:[0,0]}];
 deq(regionSegments('aé中🙂z',regions,'reference'),[{text:'a',kind:'short'},{text:'é中',kind:'reportable'},{text:'🙂',kind:'short'},{text:'z',kind:null}]);
 deq(regionSegments('abc',[],'candidate'),[{text:'abc',kind:null}]);
 counts.segments+=2;

 // 3. Matching pages: one shared note each, sentences kept word for word, no roadmap wording.
 const note=read('src/components/MatchingNote.tsx');
 const keep=['A fingerprint or a match is not proof of ownership, authorship or copying.','A failed or insufficient-evidence comparison is not proof that reuse did not occur.','A catalogue made today says nothing about when the content existed.','Body bytes only, not a signed or timestamped record.'];
 for(const k of keep)assert.equal(note.split(k).length-1,1,'note keeps: '+k);
 assert.equal(note.split('https://traceweave.org/roadmap').length-1,1);
 const pages={CompareTab:true,FingerprintTab:false,CatalogueCompareTab:true,ReportReplayTab:true,TestingPageTab:true};
 for(const [page,body]of Object.entries(pages)){
  const src=read(`src/components/${page}.tsx`);
  assert.equal(src.match(/<MatchingNote\b[^>]*>/g)?.length,1,page+': one MatchingNote');
  assert.equal(/<MatchingNote\b[^>]*\bbodyBytes\b/.test(src),body,page+': body sentence');
  for(const k of keep)assert(!src.includes(k),page+': limit sentence only in the shared note');
  assert(!src.includes('traceweave.org/roadmap'),page+': roadmap link only in the shared note');
  assert(!src.includes('Experimental draft.'),page+': draft badge, not a sentence');
  counts.pages++;
 }
 for(const page of ['CompareTab','TestingPageTab'])assert.equal(read(`src/components/${page}.tsx`).split('Unhighlighted text is not a verdict about origin.').length-1,1);
 for(const file of [...Object.keys(pages).map(p=>p+'.tsx'),'MatchingNote.tsx']){
  assert.doesNotMatch(read('src/components/'+file),/\bM4\b|WEB\.6|parity|provenance-envelope|frozen/,file+': roadmap or internal status wording');
 }
 console.log(JSON.stringify(counts));
}finally{fs.rmSync(tmp,{recursive:true,force:true});}

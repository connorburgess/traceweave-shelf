// Plain-language Compare summary and the matching pages' shared limits note.
// 1. summarizeCompare counts on fixed report bodies (the retained fixture
//    bodies) and on live pinned-WASM reports for every built-in sample pair.
//    Counts are visible passages: regions joined when they overlap, touch or are
//    separated only by white space (display only; the body is not changed).
// 2. regionSegments keeps the text intact, shows one mark per counted passage
//    and marks reportable parts, including on the audit's prose sample.
// 2b. Channel names: one plain name and meaning per channel, for every profile.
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
const counts={fixedBodies:0,liveBodies:0,segments:0,channels:0,pages:0};
// Independent oracle for visible passages on one side: sweep sorted spans, join on overlap,
// touch or a white-space-only gap (gap check only when the text is given).
function oraclePassages(regions,side,text){
 const bytes=text===undefined?null:Buffer.from(text,'utf8');
 const spans=regions.filter(r=>r.status==='reportable'||r.status==='below-minimum-evidence').map(r=>({s:side==='reference'?r.referenceSpan:r.candidateSpan,strong:r.status==='reportable'})).filter(x=>x.s[1]>x.s[0]).sort((a,b)=>a.s[0]-b.s[0]||a.s[1]-b.s[1]);
 const out=[];
 for(const x of spans){const last=out.at(-1);
  if(last&&(x.s[0]<=last.end||(bytes&&/^[ \t\n\r\f]*$/.test(bytes.subarray(last.end,x.s[0]).toString('latin1'))))){last.end=Math.max(last.end,x.s[1]);last.strong||=x.strong;}
  else out.push({end:x.s[1],strong:x.strong});}
 return {reportable:out.filter(p=>p.strong).length,short:out.filter(p=>!p.strong).length};
}
const anyReportable=body=>Object.values(body.pairs?.[0]?.modes??{}).some(m=>(m.regions??[]).some(r=>r.status==='reportable'));
const marks=segs=>segs.filter(x=>x.kind).map(x=>x.kind);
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
 const {summarizeCompare,regionSegments,CHANNELS,PROFILE_NAMES,modeLabel}=context.exports;

 // 1a. Fixed report bodies: the retained fixture bodies, same body format as Compare.
 const evidence=path.join(root,'public/testing-fixtures/evidence');
 for(const id of fs.readdirSync(evidence).sort()){
  const body=JSON.parse(fs.readFileSync(path.join(evidence,id,'rust/body.json'),'utf8'));
  const s=summarizeCompare(body);
  for(const m of s.modes){
   const regions=body.pairs[0].modes[m.mode].regions;
   const ref=oraclePassages(regions,'reference'),cand=oraclePassages(regions,'candidate');
   assert.equal(m.reportable,ref.reportable,id+' '+m.mode+': reportable passages');
   assert.equal(m.belowMinimum,ref.short,id+' '+m.mode+': short passages');
   assert.equal(m.total,regions.length);
   assert.equal(m.outcome,body.pairs[0].modes[m.mode].outcome.code);
   assert(m.sentence.startsWith(m.label+': '+(ref.reportable===cand.reportable&&ref.short===cand.short?'':'in the reference, ')+m.reportable+' passage'),m.sentence);
  }
  assert.equal(s.reportable>0,anyReportable(body),id+': a reportable region always shows as a reportable passage');
  if(s.reportable>0)assert.match(s.headline,/strong enough to report/);
  else assert.doesNotMatch(s.headline,/strong enough to report/);
  counts.fixedBodies++;
 }
 assert(counts.fixedBodies>=8);
 const d3=summarizeCompare(JSON.parse(fs.readFileSync(path.join(evidence,'D3/rust/body.json'),'utf8')));
 // D3 (reordered code): the engine lists 6 exact and 11 normalized regions; they overlap
 // into 1 visible passage in the reference, and 2 exact passages in the candidate.
 deq(d3.modes.map(m=>[m.mode,m.reportable,m.belowMinimum,m.total]),[['exact',1,0,6],['normalized',1,0,11]]);
 assert.equal(d3.modes[0].sentence,'Exact wording: in the reference, 1 passage strong enough to report; in the candidate, 2 passages strong enough to report. Some parts match in a different order or more than once.');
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
  const s=summarizeCompare(out.body,spec.channels,{reference:spec.sampleRef,candidate:spec.sampleCand});
  assert.equal(s.reportable>0,anyReportable(out.body),id+': reportable regions show as reportable passages');
  if(id==='go-tokens')assert(s.reportable>0,'Go sample shares reportable passages');
  // The marks shown on each side are the passages counted for that side.
  for(const m of s.modes){
   const regions=out.body.pairs[0].modes[m.mode].regions??[];
   for(const [side,text]of [['reference',spec.sampleRef],['candidate',spec.sampleCand]]){
    const segs=regionSegments(text,regions,side),shown=marks(segs),want=oraclePassages(regions,side,text);
    assert.equal(segs.map(x=>x.text).join(''),text);
    for(const x of segs)if(x.kind)assert.equal(x.parts.map(p=>p.text).join(''),x.text);
    assert.equal(shown.filter(k=>k==='reportable').length,want.reportable,id+' '+m.mode+' '+side+': reportable marks');
    assert.equal(shown.filter(k=>k==='short').length,want.short,id+' '+m.mode+' '+side+': short marks');
    if(side==='reference')deq([m.reportable,m.belowMinimum],[want.reportable,want.short],id+' '+m.mode+': summary counts what the reference shows');
   }
  }
  counts.liveBodies++;
 }

 // 2. Segments use UTF-8 byte offsets; overlapping regions are one passage whose
 // reportable part is marked strong.
 const regions=[{status:'below-minimum-evidence',referenceSpan:[0,10],candidateSpan:[0,0]},{status:'reportable',referenceSpan:[1,6],candidateSpan:[0,0]}];
 deq(regionSegments('aé中🙂z',regions,'reference'),[{text:'aé中🙂',kind:'reportable',parts:[{text:'a',strong:false},{text:'é中',strong:true},{text:'🙂',strong:false}]},{text:'z',kind:null}]);
 deq(regionSegments('abc',[],'candidate'),[{text:'abc',kind:null}]);
 // Touching regions join; a space joins; a comma does not; unknown statuses are not marked.
 const r=(a,b,status='reportable')=>({status,referenceSpan:[a,b],candidateSpan:[a,b]});
 deq(marks(regionSegments('aa bb',[r(0,2),r(2,5)],'reference')),['reportable']);
 deq(marks(regionSegments('aa bb',[r(0,2),r(3,5,'below-minimum-evidence')],'reference')),['reportable']);
 deq(marks(regionSegments('aa, bb',[r(0,2),r(4,6)],'reference')),['reportable','reportable']);
 deq(marks(regionSegments('aa bb',[r(0,2,'future-status')],'reference')),[]);
 // Out-of-range or reversed spans are skipped, as before.
 deq(marks(regionSegments('ab',[r(0,9),r(2,1)],'reference')),[]);
 counts.segments+=7;

 // 2a. The audit's prose sample (made-up text). Before, Exact wording said
 // "2 passages" over one visible run; now each count is the marks shown.
 {
  const ref='The lighthouse keeper counted gulls every morning before the fog rolled in over the grey harbour wall. He wrote each number in a green ledger, and on Sundays he added the columns twice to be sure. Nobody asked him to do it, but the habit kept the long winters orderly and gave the days a shape.';
  const cand='Every morning the keeper of the lighthouse counted gulls before the fog rolled in over the grey harbour wall. He wrote each number in a green ledger, and on Sundays he added the columns twice to be sure. The tide charts on the wall had faded to the colour of weak tea.';
  const out=wasm.compareTexts(tw,{profileId:'text-plain',referenceName:'reference',referenceText:ref,candidateName:'candidate',candidateText:cand});
  const pm=out.body.pairs[0].modes;
  // The engine's own report is unchanged: two overlapping reportable regions on exact.
  deq(pm.exact.regions.map(x=>[x.status,x.referenceSpan]),[['reportable',[80,141]],['reportable',[135,187]]]);
  const s=summarizeCompare(out.body,['exact','folded','skeleton'],{reference:ref,candidate:cand});
  deq(s.modes.map(m=>m.sentence),[
   'Exact wording: 1 passage strong enough to report.',
   'Ignoring capitals: 1 passage strong enough to report.',
   'Lookalike letters merged: 0 passages strong enough to report, 1 more too short to count.',
  ]);
  for(const m of s.modes)for(const [side,text]of [['reference',ref],['candidate',cand]]){
   const shown=marks(regionSegments(text,pm[m.mode].regions,side));
   deq([shown.filter(k=>k==='reportable').length,shown.filter(k=>k==='short').length],[m.reportable,m.belowMinimum],m.mode+' '+side+': count equals visible passages');
  }
  const exactRef=regionSegments(ref,pm.exact.regions,'reference').find(x=>x.kind);
  assert.equal(exactRef.text,'the grey harbour wall. He wrote each number in a green ledger, and on Sundays he added the columns twice to');
  deq(exactRef.parts.map(p=>p.strong),[true]);
  counts.segments++;
 }

 // 2b. Channel names: every channel of every profile has one plain name and meaning,
 // used for the summary, the highlight menu and the glossary; How matching works
 // uses the same names for the code channels. Language buttons are plain names.
 for(const spec of Object.values(wasm.COMPARE_PROFILES))for(const ch of spec.channels){
  assert(CHANNELS[ch]?.name&&CHANNELS[ch]?.meaning,'channel '+ch+' has a name and meaning');
  assert.equal(modeLabel(ch),CHANNELS[ch].name);
  assert.doesNotMatch(CHANNELS[ch].name,/channel/i);
  counts.channels++;
 }
 assert.equal(new Set(Object.values(CHANNELS).map(c=>c.name)).size,Object.keys(CHANNELS).length,'channel names are distinct');
 const testingPage=read('src/components/TestingPageTab.tsx');
 for(const ch of ['exact','normalized'])assert(testingPage.includes('"'+CHANNELS[ch].name+'"'),'How matching works uses '+CHANNELS[ch].name);
 deq(Object.values(PROFILE_NAMES),['Plain text','Go','Rust','TypeScript','Python']);
 assert.deepEqual(Object.keys(PROFILE_NAMES).sort(),Object.keys(wasm.COMPARE_PROFILES).sort());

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

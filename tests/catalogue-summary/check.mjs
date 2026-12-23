/* Catalogue comparison and Replay report readings (B7). Pinned WASM under Node; no native CLI, no browser.
   Made-up inputs only. Every number on screen must be the engine's own; nothing here computes a score. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'shelf-catalogue-summary-'));
const load=createRequire(import.meta.url),sha=b=>createHash('sha256').update(b).digest('hex'),enc=s=>new TextEncoder().encode(s),dec=b=>new TextDecoder().decode(b);
const counts={profiles:0,hints:0,summaries:0,inputChecks:0,formats:0};
try {
 for(const name of ['core-admission','core-observation','wasm','fingerprint','report-summary','catalogue-compare','report-replay']){
  const text=ts.transpileModule(fs.readFileSync(path.join(root,`src/lib/${name}.ts`),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText.replace(/require\("\.\/([^"]+)"\)/g,'require("./$1.cjs")');
  fs.writeFileSync(path.join(tmp,`${name}.cjs`),text);
 }
 const cc=load(path.join(tmp,'catalogue-compare.cjs')),rr=load(path.join(tmp,'report-replay.cjs')),rs=load(path.join(tmp,'report-summary.cjs')),wasm=load(path.join(tmp,'wasm.cjs'));
 fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),path.join(tmp,'loader.mjs'));
 const {loadTraceweave}=await import(pathToFileURL(path.join(tmp,'loader.mjs')));
 const tw=await loadTraceweave(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')));
 const take=b=>{const c=new Uint8Array(b);tw.clearOutput();return c;};
 const catalogue=(profile,items)=>take(tw.buildCatalogueFromSources(wasm.getExtractionConfigJson(profile),items.map(([id,text])=>({id,bytes:enc(text)}))));
 const shipped=new Uint8Array(fs.readFileSync(path.join(root,'public/testing-fixtures/config/comparison-config.json')));
 const tail=b=>dec(b.slice(Math.max(0,b.length-cc.PROFILE_TAIL_BYTES)));

 // K1: the profile is read from the catalogue's tail; only Go has a shipped comparison configuration.
 const samples={'go-tokens':['ledger.go','package ledger\nfunc Total(a,b int)int{return a+b}\n'],'rs-tokens':['ledger.rs','fn total(a:i32,b:i32)->i32{a+b}\n'],'ts-tokens':['ledger.ts','export function total(a:number,b:number):number{return a+b;}\n'],'py-tokens':['ledger.py','def total(a,b):\n    return a+b\n'],'text-plain':['note-a.txt','The made-up lighthouse keeper logged every passing ship in a careful pencil hand each evening.\n']};
 for(const [id,[name,text]] of Object.entries(samples)){
  const cat=catalogue(id,[[name,text]]),wasmProfile=wasm.COMPARE_PROFILES[id].wasmProfile,found=cc.catalogueProfileFromTail(tail(cat));
  assert.equal(found.state,'known');assert.equal(found.id,JSON.parse(dec(cat)).profile.id);assert.equal(found.id,wasmProfile);
  assert.equal(found.label,wasm.COMPARE_PROFILES[id].label);
  assert.equal(found.shippedConfig,id==='go-tokens'?dec(shipped):null,id);
  counts.profiles++;
 }
 assert.deepEqual(Object.keys(cc.SHIPPED_COMPARISON_CONFIGS),['go-tokens']);
 // The shipped Go file is the comparison configuration Shelf already used for Go; K1 adds no new configuration.
 assert.deepEqual(shipped,enc(wasm.getComparisonConfigJson('go-tokens')));
 // The download link carries exactly those bytes.
 assert.deepEqual(new Uint8Array(await (await fetch(cc.configHref(cc.SHIPPED_COMPARISON_CONFIGS['go-tokens']))).arrayBuffer()),shipped);
 for(const junk of ['','{"artifacts":[]','{"profile":{"id":"go-tokens"}}','x'.repeat(600)])assert.equal(cc.catalogueProfileFromTail(junk).state,'unknown');
 const goRef=catalogue('go-tokens',[['ledger.go',samples['go-tokens'][1]],['vault.go','package vault\nfunc Seal(k,v []byte)[]byte{out:=append(k,v...);return out}\n']]);
 assert.equal(cc.catalogueProfileFromTail(tail(goRef)).state,'known');
 counts.profiles++;

 // K2: exactly one hint per rejection code in the report schema, none for anything else.
 const codes=['unsupported-comparison-config','malformed-catalogue','unsupported-catalogue','unsupported-profile','profile-mismatch','config-mismatch','suppression-catalogue-mismatch','mode-mismatch'];
 assert.deepEqual(Object.keys(rs.REJECTION_HINTS).sort(),[...codes].sort());
 for(const code of codes){assert(rs.rejectionHint({code,side:'candidate'}).length>20,code);counts.hints++;}
 assert.equal(rs.rejectionHint({code:'made-up-code'}),'');assert.equal(rs.rejectionHint(undefined),'');assert.equal(rs.rejectionHint({code:'__proto__'}),'');
 // The extraction-configuration hint belongs to unsupported-comparison-config only (the audit's K2 bug).
 for(const code of codes)assert.equal(/exact configuration/.test(rs.rejectionHint({code})),code==='unsupported-comparison-config',code);
 assert.match(rs.rejectionHint({code:'malformed-catalogue',side:'reference'}),/reference catalogue/);
 assert.match(rs.rejectionHint({code:'profile-mismatch',side:'candidate'}),/candidate catalogue/);

 // Real engine rejections carry the code the hint is keyed by.
 const textRef=catalogue('text-plain',[['note-a.txt',samples['text-plain'][1]]]),rustCat=catalogue('rs-tokens',[['ledger.rs',samples['rs-tokens'][1]]]);
 const rejections={
  'mode-mismatch':cc.compareCatalogues(tw,shipped,textRef,textRef),
  'profile-mismatch':cc.compareCatalogues(tw,shipped,goRef,rustCat),
  'unsupported-comparison-config':cc.compareCatalogues(tw,enc(wasm.getExtractionConfigJson('go-tokens')),goRef,goRef),
  'malformed-catalogue':cc.compareCatalogues(tw,shipped,enc('{"artifacts":[]'),goRef),
 };
 for(const [code,out] of Object.entries(rejections)){
  const body=JSON.parse(dec(out.bytes));
  assert.equal(out.status,'rejected');assert.equal(out.rejection,code);assert.equal(out.rejectionSide,body.rejection.side);
  assert.equal(out.summary.pairCount,0);assert.deepEqual(out.summary.rows,[]);
  counts.hints++;
 }

 // K3: every summary number equals the engine JSON, pair by pair and channel by channel.
 const goCand=catalogue('go-tokens',[['audit.go','package audit\nfunc Total(x,y int)int{return x+y}\n'],['tiny.go','package t\n']]);
 const checkSummary=(out)=>{
  const body=JSON.parse(dec(out.bytes));
  assert.equal(out.summary.pairCount,body.pairs.length);assert.equal(out.summary.rows.length,Math.min(body.pairs.length,rs.SUMMARY_PAIR_LIMIT));
  out.summary.rows.forEach((row,i)=>{
   const pair=body.pairs[i];
   assert.equal(row.reference,pair.reference.id);assert.equal(row.candidate,pair.candidate.id);assert.equal(row.status,pair.status);
   if(pair.status!=='compared')assert.equal(row.code,pair.outcome.code);
   assert.deepEqual(row.modes.map(m=>m.mode),Object.keys(pair.modes??{}));
   for(const m of row.modes){
    const e=pair.modes[m.mode];
    assert.equal(m.code,e.outcome.code);
    assert.deepEqual(m.shared,{numerator:e.containment.candidateInReference.numerator,denominator:e.containment.candidateInReference.denominator});
    assert.equal(m.passages,e.regionCounts.reportable);
    assert(rs.outcomeWords(m.code),'words for '+m.code);
   }
   counts.summaries++;
  });
  return body;
 };
 const goOut=cc.compareCatalogues(tw,shipped,goRef,goCand);assert.equal(goOut.status,'compared');
 const goBody=checkSummary(goOut);
 assert(goBody.pairs.some(p=>p.status==='compared'&&Object.values(p.modes).some(m=>m.containment.candidateInReference.numerator>0)),'fixture has shared fingerprints');
 checkSummary(cc.compareCatalogues(tw,shipped,goRef,goRef));
 // Large reports: the on-screen table stops at the limit; the count stays the engine's.
 const many=catalogue('go-tokens',Array.from({length:15},(_,i)=>[`part${i}.go`,`package p${i}\nfunc F${i}(a int)int{return a*${i+2}+${i}}\n`]));
 const big=cc.compareCatalogues(tw,shipped,many,many);assert.equal(big.summary.pairCount,225);assert.equal(big.summary.rows.length,rs.SUMMARY_PAIR_LIMIT);checkSummary(big);
 for(const code of ['match','no-shared-fingerprints','below-minimum-evidence','common-only','ambiguous','seed-limit-exceeded','reference-extraction-error','candidate-extraction-error','insufficient-tokens'])assert(rs.outcomeWords(code),code);
 assert.equal(rs.outcomeWords('made-up'),'');assert.equal(rs.outcomeWords('constructor'),'');

 // P1: a digest mismatch names the supplied file that differs from the report's recorded input digest.
 const report=goOut.bytes;
 const roleOf=(out)=>out.inputChecks.filter(c=>!c.matches).map(c=>[c.role,c.matchesRecordedRole??null]);
 const same=rr.replayReport(tw,'body',report,shipped,goRef,goCand);
 assert.equal(same.reproduced,true);assert(same.inputChecks.every(c=>c.matches));
 assert.deepEqual(same.inputChecks.map(c=>[c.role,c.recorded]),[['config',sha(shipped)],['reference',sha(goRef)],['candidate',sha(goCand)],['suppression','none']]);
 const swapped=rr.replayReport(tw,'body',report,shipped,goCand,goRef);
 assert.equal(swapped.reproduced,false);assert.deepEqual(roleOf(swapped),[['reference','candidate'],['candidate','reference']]);counts.inputChecks++;
 const otherCand=catalogue('go-tokens',[['audit.go','package audit\nfunc Other(){}\n']]);
 const changed=rr.replayReport(tw,'body',report,shipped,goRef,otherCand);
 assert.equal(changed.reproduced,false);assert.deepEqual(roleOf(changed),[['candidate',null]]);counts.inputChecks++;
 const cfg=JSON.parse(dec(shipped));cfg.mergeGap++;
 const changedCfg=rr.replayReport(tw,'body',report,enc(JSON.stringify(cfg)+'\n'),goRef,goCand);
 assert.equal(changedCfg.reproduced,false);assert.deepEqual(roleOf(changedCfg),[['config',null]]);counts.inputChecks++;
 const extraSupp=rr.replayReport(tw,'body',report,shipped,goRef,goCand,goRef);
 assert.deepEqual(extraSupp.inputChecks.find(c=>c.role==='suppression'),{role:'suppression',recorded:'none',supplied:sha(goRef),matches:false,matchesRecordedRole:'reference'});counts.inputChecks++;
 // Inputs all match, yet the saved body differs: the report itself was changed.
 const edited=JSON.parse(dec(report));edited.pairs[0].reference.sha256='0'.repeat(64);
 const editedBytes=enc(JSON.stringify(edited));
 if(tw.validate('body',editedBytes).ok){const e=rr.replayReport(tw,'body',editedBytes,shipped,goRef,goCand);assert.equal(e.reproduced,false);assert(e.inputChecks.every(c=>c.matches));counts.inputChecks++;}

 // P2: the format is detected by the engine's validators, which never both accept one file.
 const doc={body:JSON.parse(dec(report)),provenance:{bodySha256:sha(report),comparisonConfigSha256:sha(shipped),implementation:{commit:'a'.repeat(40),name:'made-up-producer',version:'0.0.0'},specCommit:'b'.repeat(40)}};
 const docBytes=enc(JSON.stringify(doc)),prettyDoc=enc(JSON.stringify(doc,null,2)+'\n');
 assert.equal(rr.detectReplayKind(tw,report),'body');counts.formats++;
 assert.equal(rr.detectReplayKind(tw,docBytes),'report');counts.formats++;
 assert.equal(rr.detectReplayKind(tw,prettyDoc),'report');counts.formats++;
 assert.equal(rr.detectReplayKind(tw,rejections['mode-mismatch'].bytes),'body');counts.formats++;
 for(const bytes of [report,docBytes,prettyDoc])assert.equal(tw.validate('body',bytes).ok&&tw.validate('report',bytes).ok,false);
 const viaDoc=rr.replayReport(tw,rr.detectReplayKind(tw,docBytes),docBytes,shipped,goCand,goRef);
 assert.equal(viaDoc.kind,'report');assert.deepEqual(roleOf(viaDoc),[['reference','candidate'],['candidate','reference']]);
 for(const bad of [enc('{'),enc('{}'),enc(dec(report)+'\n'),new Uint8Array([255]),goRef])assert.throws(()=>rr.detectReplayKind(tw,bad),/not a Traceweave report or report body/);
 counts.formats++;
 assert.doesNotThrow(()=>rr.admitReplay({kind:'auto',loaded:{name:'l',size:1},config:{name:'k',size:1},reference:{name:'r',size:1},candidate:{name:'c',size:1},suppression:null}));
 assert.throws(()=>rr.admitReplay({kind:'guess',loaded:{name:'l',size:1},config:{name:'k',size:1},reference:{name:'r',size:1},candidate:{name:'c',size:1},suppression:null}));
 console.log(JSON.stringify({scope:'B7 display readings over the pinned WASM; not native parity',...counts},null,2));
} finally {fs.rmSync(tmp,{recursive:true,force:true});}

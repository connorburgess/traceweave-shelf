import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
/** Mock React/worker/download adapter test; no browser, keyboard or presentation evidence. */
export function checkComponents({root,tmp,load,compile,CoreJobLease,lifetime=null,only=null}) {
 let assertions=0;
 for(const [name,selectors,startLabel,downloadLabel]of[
  ['FingerprintTab',['fingerprint-files'],'Fingerprint files','Download catalogue'],
  ['CatalogueCompareTab',['catalogue-reference','catalogue-comparisonConfig','catalogue-candidate'],'Compare catalogue inputs','Download report'],
  ['ReportReplayTab',['replay-loaded','replay-config','replay-reference','replay-candidate'],'Replay comparison','Download recomputed body'],
 ]){
  if(only && name!==only)continue;
  let slots=[],cursor=0,effects=[],dead=false,downloads=0;const saved=[];let lastBlob=null;const workers=[];
  const React={useState(initial){const i=cursor++;slots[i]??={value:typeof initial==='function'?initial():initial};return[slots[i].value,v=>{assert(!dead,'state after unmount');slots[i].value=typeof v==='function'?v(slots[i].value):v;}];},useRef(value){const i=cursor++;slots[i]??={current:value};return slots[i];},useEffect(fn,deps){const i=cursor++,old=slots[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))effects.push(()=>{old?.cleanup?.();slots[i]={deps,cleanup:fn()};});}};
  const clock={setTimeout:()=>1,clearTimeout(){},setInterval:()=>2,clearInterval(){}};
  const hook={exports:{},require:()=>React,...clock};vm.runInNewContext(compile('lib/use-core-job.ts'),hook);
  class FakeWorker{onmessage=null;onerror=null;terminated=0;constructor(){workers.push(this);}postMessage(){}terminate(){this.terminated++;}}
  class FakeURL extends URL{static createObjectURL(blob){lastBlob=blob;return 'blob:unit';}static revokeObjectURL(){}}
  class FakeBlob{constructor(parts){this.bytes=parts[0];}}
  const context={Error,exports:{},require:p=>p==='react'?React:p==='react/jsx-runtime'?{jsx:(tag,props)=>({tag,props}),jsxs:(tag,props)=>({tag,props})}:p==='@/lib/use-core-job'?hook.exports:p==='@/lib/page-load'?{engineWorker:()=>new FakeWorker()}:p==='./MatchingNote.cjs'?{MatchingNote:()=>null,DraftBadge:()=>null}:load(path.join(tmp,'lib',p.replace('@/lib/','')+'.cjs')),URL:FakeURL,Blob:FakeBlob,TextEncoder,document:{createElement:()=>({click(){downloads++;saved.push({name:this.download,blob:lastBlob});}})},...clock};
  vm.runInNewContext(compile('components/'+name+'.tsx'),context);
  const lease=new CoreJobLease();let tree;
  const render=()=>{cursor=0;tree=context.exports[name]({lease});const pending=effects;effects=[];pending.forEach(fn=>fn());};
  function flatten(n){return Array.isArray(n)?n.flatMap(flatten):n&&typeof n==='object'?[n,...flatten(n.props?.children)]:[];}
  function text(n){return Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):n??'';}
  const find=predicate=>flatten(tree).find(predicate),button=label=>find(n=>n.tag==='button'&&text(n)===label);
  const select=id=>find(n=>n.props?.id===id).props.onChange({target:{files:[{name:id==='fingerprint-files'?'x.go':'x.json',size:1}],value:'x'}});
  const value={bytes:new Uint8Array([1]),config:'{}',catalogueSha256:'x',configSha256:'x',outcomes:[],status:'compared',bodySha256:'x',pairCount:0,preview:'{}',truncated:false,kind:'body',expectedDigest:'x',actualDigest:'x',reproduced:true};
  render();for(const id of selectors){select(id);render();}
  if (name === 'FingerprintTab' && !lifetime) {
   const picker = () => find(n => n.props?.id === 'fingerprint-files');
   const choose = names => {
    picker().props.onChange({target:{files:names.map(name => ({name,size:1})),value:'selection'}});
    render();
   };
   const alert = () => find(n => n.props?.role === 'alert');
   const suggestions = () => flatten(alert()).filter(n => n.tag === 'code').map(text);
   const long = 'a'.repeat(61);
   choose(['Note.go','note.go','Note.go',long+'a.go',long+'.go','Wrong File.py','other.py']);
   assert.deepEqual(suggestions(), ['note-2.go','note-3.go','a'.repeat(59)+'-2.go']);
   assert.match(text(alert()), /Wrong File\.py/);
   assert.match(text(alert()), /other\.py/);
   assert.equal(flatten(alert()).filter(n => n.tag === 'bdi').length,5);
   assert.equal(picker().props['aria-invalid'],true);
   assert.equal(button(startLabel).props.disabled,false);
   assert.match(text(alert()), /Still selected: x\.go, chosen earlier\./);
   assert.equal(workers.length,0);
   choose(['line\n\u202ename.go']);
   assert.match(text(alert()), /line\\u000a\\u202ename\.go/);
   choose(['other.py','Bad Name.go']);
   assert.match(text(alert()), /File 1 · other\.pyChoose a \.go file or change the profile\./);
   assert.deepEqual(suggestions(),['bad-name.go']);
   choose(['same.go','same.go','Bad.go']);
   assert.match(text(alert()), /Same name more than once: same\.go\./);
   assert.deepEqual(suggestions(),['bad.go']);
   select('fingerprint-files');render();
   assert(!alert());
   assert.equal(picker().props['aria-invalid'],false);
   assert.equal(button(startLabel).props.disabled,false);
   assertions++;
  }
  button(startLabel).props.onClick();render();assert(lease.busy);assert.equal(workers.length,1);assert.equal(button(startLabel).props.disabled,true);assertions++;
  if(name==='FingerprintTab'){
   assert.equal(button('Choose source files').props.disabled,true);
   assert.equal(find(n=>n.props?.id==='fingerprint-files').props.disabled,true);
  }
  workers[0].onmessage({data:{result:value}});render();const staleDownload=button(downloadLabel).props.onClick;staleDownload();assert.equal(downloads,1);assertions++;
  // Downloaded bytes are the engine bytes, unchanged; F2 names Fingerprint downloads after the files.
  assert.deepEqual(saved[0].blob.bytes,value.bytes);
  if(name==='FingerprintTab'){
   assert.equal(saved[0].name,'x.go.go-tokens.catalogue.json');
   button('Download exact configuration').props.onClick();assert.equal(saved[1].name,'x.go.go-tokens.config.json');
   assert.deepEqual(saved[1].blob.bytes,new TextEncoder().encode(value.config));
   assert.equal(context.exports.fingerprintDownloadBase(['note-a.txt'],'text-plain'),'note-a.txt.text-plain');
   assert.equal(context.exports.fingerprintDownloadBase(['note-a.txt','note-b.txt','note-c.txt'],'text-plain'),'note-a.txt-and-2-more.text-plain');
   downloads=1;saved.length=1;
  }
  if(lifetime){
   staleDownload();assert.equal(downloads,2,'current completed download remains usable');assertions++;
   // Leaving the tab (the panel stays mounted, hidden) keeps a completed download; unmount revokes it.
   if(lifetime==='navigation'){lease.stopRunning();render();staleDownload();assert.equal(downloads,3,name+': completed download kept after leaving the tab');}
   else {for(const slot of slots)slot?.cleanup?.();dead=true;staleDownload();assert.equal(downloads,2,name+': completed callback revoked after unmount');}
   assertions++;
   continue;
  }
  select(selectors[0]);staleDownload();assert.equal(downloads,1);render();assert(!button(downloadLabel));assertions++;
  button(startLabel).props.onClick();render();const late=workers[1].onmessage,lateError=workers[1].onerror;
  find(n=>n.tag==='button'&&text(n).startsWith('Cancel')).props.onClick();late({data:{result:value}});lateError({});render();assert(!lease.busy);assert(!button(downloadLabel));assertions++;
  // Leaving the tab while a job runs stops it: worker ended, lease free, the tab says why and can start again.
  button(startLabel).props.onClick();render();const leftBehind=workers[2],lateLeft=leftBehind.onmessage;
  lease.stopRunning();render();assert(!lease.busy);assert.equal(leftBehind.terminated,1);assert.equal(button(startLabel).props.disabled,false);
  assert(text(tree).includes('Stopped because you left this tab'),name+': stopped message shown');
  lateLeft({data:{result:value}});render();assert(!button(downloadLabel));assertions++;
  button(startLabel).props.onClick();render();const afterUnmount=workers[3].onmessage;for(const slot of slots)slot?.cleanup?.();dead=true;afterUnmount({data:{result:value}});assert(!lease.busy);assertions++;
 }
 // Production defaults are null; display heartbeat is outside the polite speech region.
 for(const file of ['FingerprintTab','CatalogueCompareTab','ReportReplayTab'])assert(fs.readFileSync(path.join(root,'src/components/'+file+'.tsx'),'utf8').includes('aria-live="off"'));
 return assertions;
}

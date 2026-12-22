// Checks the test-build collector on made-up files: what it records, that the record stays whole on the
// largest allowed job, and that the normal build has no collector and no way to turn one on.
// Correctness only: this is not a WEB.6 baseline, and no time or memory figure here is a result.
//
// Needs both builds:
//   npm run build                          -> out/
//   SHELF_TEST_COLLECTOR=1 npm run build   -> out-test-collector/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { engineOracle } from '../support/engine-oracle.mjs';

const root = process.cwd();
const NORMAL = path.join(root, 'out'), TEST = path.resolve(root, process.env.CORE_COLLECTOR_BUILD_DIR || 'out-test-collector');
for (const dir of [NORMAL, TEST]) assert(fs.existsSync(path.join(dir, 'index.html')), 'Missing build: ' + dir);
const GLOBAL = '__shelfTestCollector';
const INPUT_LIMIT = 8_388_608, CATALOGUE_LIMIT = 4_194_304, READ_CHUNK = 262_144;
const EVENT_LIMIT = 512, OLD_LIMIT = 256, LOADER_LIMIT = 256;
const LOADER_STAGES = ['allocation', 'copy', 'linear-memory', 'framing'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-core-collector-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- What the two builds contain ----
const scripts = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => /\.(js|html)$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
assert(scripts(TEST).some((s) => s.includes(GLOBAL)), 'the test build carries the collector');
for (const text of scripts(NORMAL)) {
  assert(!text.includes(GLOBAL), 'the normal build must not carry the collector');
  assert(!text.includes('SHELF_TEST_COLLECTOR'), 'the normal build must not keep a switch to read');
}

// ---- Made-up inputs ----
fs.writeFileSync(path.join(tmp, 'wasm.cjs'), ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/wasm.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
const oracle = await engineOracle(root, tmp);
const extraction = path.join(tmp, 'extract.json');
fs.writeFileSync(extraction, createRequire(import.meta.url)(path.join(tmp, 'wasm.cjs')).getExtractionConfigJson('go-tokens'));
const comparisonBytes = fs.statSync(path.join(root, 'public/testing-fixtures/config/comparison-config.json')).size;
const functions = (from, count) => Array.from({ length: count }, (_, i) => `func made${from + i}(a, b int) int { return a*${from + i} + b }\n`).join('');
function catalogue(name, text) {
  const source = path.join(tmp, name + '.go'), out = path.join(tmp, name + '.catalogue.json');
  fs.writeFileSync(source, text); oracle.buildCatalogue(extraction, [[name + '.go', source]], out);
  return out;
}
const smallReference = catalogue('small-reference', 'package main\n' + functions(0, 3));
// The largest reference takes all 16 reads that a 4 MiB catalogue can need.
const SIXTEENTH_READ = CATALOGUE_LIMIT - READ_CHUNK;
let largeReference = null;
for (let count = 1000, tries = 0; tries < 12; tries++) {
  const file = catalogue('large-reference', 'package main\n' + functions(0, count)), size = fs.statSync(file).size;
  if (size > SIXTEENTH_READ && size <= CATALOGUE_LIMIT) { largeReference = file; break; }
  count = Math.floor((count * (CATALOGUE_LIMIT - READ_CHUNK / 2)) / size);
}
assert(largeReference, 'could not make a reference catalogue just under 4 MiB');
const goFile = (dir, i, size) => {
  const file = path.join(tmp, dir, `made-up-${String(i).padStart(2, '0')}.go`), code = `package main\ntype made${i} struct { left, right string }\nvar made${i}s = map[string]made${i}{"a": {"b", "c"}}\n// `;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // A long comment makes a large file that is cheap to fingerprint. The code is unlike the reference's
  // repeated functions, which would otherwise match thousands of times and overfill the report.
  fs.writeFileSync(file, size === undefined ? code + '\n' : code + 'x'.repeat(size - code.length - 1) + '\n');
  return file;
};
const smallSources = Array.from({ length: 32 }, (_, i) => goFile('small', i));
const names = smallSources.map((f) => path.basename(f));
// Fill the combined 8 MiB limit exactly: 27 small files and five that share the rest.
const frame = 4 + names.reduce((n, name) => n + 8 + name.length, 0);
let room = INPUT_LIMIT - fs.statSync(largeReference).size - comparisonBytes - fs.statSync(extraction).size - frame - 27 * 200;
const largestSources = names.map((_, i) => {
  if (i < 27) return goFile('largest', i, 200);
  const size = Math.floor(room / (32 - i)); room -= size;
  return goFile('largest', i, size);
});
const sizes = (files) => files.map((f) => fs.statSync(f).size);
const combined = (reference, sources) => [...sizes([reference, extraction, ...sources]), comparisonBytes, frame].reduce((a, b) => a + b, 0);
assert.equal(combined(largeReference, largestSources), INPUT_LIMIT, 'the largest job fills the combined limit');

// ---- Server and browser ----
let holdWasm = false; const held = [], requests = [];
async function serve(dir) {
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = path.resolve(dir, '.' + (pathname === '/' ? '/index.html' : pathname));
    requests.push(req.method + ' ' + pathname);
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
    const type = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.html': 'text/html' }[path.extname(file)] ?? 'application/octet-stream';
    res.setHeader('Content-Type', type);
    if (holdWasm && pathname === '/wasm/tw_wasm.wasm') { held.push(() => res.end(fs.readFileSync(file))); return; }
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
const testSite = await serve(TEST), normalSite = await serve(NORMAL);
const chrome = cp.spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-default-apps', '--metrics-recording-only', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${tmp}/profile`, '--remote-debugging-port=0', 'about:blank',
], { stdio: 'ignore' });
let ws;
try {
  let port;
  for (let i = 0; i < 150 && !port; i++) { try { port = fs.readFileSync(tmp + '/profile/DevToolsActivePort', 'utf8').split('\n'); } catch { await delay(100); } }
  assert(port, 'Chrome CDP readiness');
  ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let next = 0; const pending = new Map(), sent = [], exceptions = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.reject(Error(JSON.stringify(m.error))); else p.resolve(m.result); }
    else if (m.method === 'Network.requestWillBeSent') sent.push(m.params.request);
    else if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

  async function open(url, before) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const call = (m, p) => send(m, p, sessionId);
    for (const domain of ['Page', 'Runtime', 'Network']) await call(domain + '.enable');
    await call('Page.bringToFront');
    if (before) await call('Page.addScriptToEvaluateOnNewDocument', { source: before });
    const evaluate = async (expression) => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const wait = async (expression) => { for (let i = 0; i < 600; i++) { if (await evaluate(expression)) return; if (await evaluate(`!!document.querySelector('[role="alert"]')`)) break; await delay(50); } throw Error('Not reached: ' + expression + '\n' + await evaluate('document.body.innerText')); };
    const button = (text) => `Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(text)})`;
    const press = async (text) => {
      await evaluate(`${button(text)}.focus()`);
      for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    };
    const select = async (selector, files) => { const doc = await call('DOM.getDocument'), node = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector }); await call('DOM.setFileInputFiles', { nodeId: node.nodeId, files }); };
    await call('Page.navigate', { url });
    await wait(`document.readyState==='complete'&&!!${button('Catalogue comparison')}`); await delay(1000);
    await press('Catalogue comparison'); await wait(`!!document.querySelector('#catalogue-path')`);
    await evaluate(`(()=>{const s=document.querySelector('#catalogue-path');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'sources');s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await wait(`!!document.querySelector('#catalogue-sources')`);
    const choose = async (reference, sources) => {
      await select('#catalogue-reference', [reference]); await select('#catalogue-extractionConfig', [extraction]); await select('#catalogue-sources', sources);
      await wait(`document.body.innerText.includes(${JSON.stringify(path.basename(reference))})&&document.body.innerText.includes('made-up-31.go')&&!!document.querySelector('p a[download="comparison-config.json"]')&&document.body.innerText.includes('picked from the reference catalogue.')`);
    };
    const START = 'Compare catalogue inputs', CANCEL = 'Cancel catalogue comparison', done = `!!${button('Download report')}`;
    const digest = () => evaluate(`Array.from(document.querySelectorAll('p.mono')).map(p=>p.textContent).find(t=>t.startsWith('bodySha256'))`);
    return { evaluate, wait, press, choose, digest, button, START, CANCEL, done };
  }

  // ---- The test build ----
  const page = await open(testSite.origin);
  const { evaluate, wait, press, choose, button, START, CANCEL, done } = page;
  const stored = () => evaluate(`(async()=>JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage),document.cookie,(await indexedDB.databases()).map(d=>d.name)]))()`);
  const storedBefore = await stored();
  let job = 0;
  /** The records of the job that just ended, after checks that hold for every job. */
  async function record() {
    job++;
    await wait(`window.${GLOBAL}.jobs.length===${job}`);
    const log = await evaluate(`window.${GLOBAL}`), events = log.events.filter((e) => e.operationId === job);
    for (const e of log.events) {
      assert.deepEqual(Object.keys(e).filter((k) => k !== 'bytes').sort(), ['context', 'edge', 'now', 'operationId', 'sequence', 'stage', 'timeOrigin']);
      for (const k of ['operationId', 'sequence', 'now', 'timeOrigin']) assert.equal(typeof e[k], 'number');
      if ('bytes' in e) assert(Number.isSafeInteger(e.bytes));
      assert(['main', 'worker'].includes(e.context) && ['start', 'end', 'sample'].includes(e.edge) && /^[a-z-]{1,13}$/.test(e.stage), 'only fixed words: ' + JSON.stringify(e));
    }
    assert.deepEqual(log.jobs.at(-1), { operationId: job, coverage: 'partial' }, 'the record of a job within the limits is not cut off');
    assert.deepEqual(events.map((e) => e.sequence), events.map((_, i) => i + 1));
    assert(events.length < EVENT_LIMIT);
    return events;
  }
  const label = (e) => `${e.context} ${e.stage} ${e.edge}`;
  const phases = (events) => events.filter((e) => !LOADER_STAGES.includes(e.stage) && e.stage !== 'read').map(label);
  const ENDED = ['main terminate end', 'main ready end'], CANCELLED = ['main cancel start', ...ENDED];
  const BUILT = ['worker assets start', 'worker assets end', 'worker config start', 'worker config end', 'worker build start', 'worker build end', 'worker output start', 'worker output end'];
  const COMPARED = ['worker compare start', 'worker compare end', 'worker output start', 'worker output end', 'worker publication start'];
  const reads = (reference, sources) => [...sizes([reference, extraction, ...sources]), comparisonBytes].reduce((n, size) => n + Math.ceil(size / READ_CHUNK), 0);
  function checkMemory(events) {
    const samples = events.filter((e) => e.stage === 'linear-memory');
    assert(samples.length > 0 && samples.every((e) => e.bytes > 0 && e.bytes % 65_536 === 0), 'engine memory samples are whole WebAssembly pages');
  }
  /** Cancels as soon as the page has seen `stage` start, before it can see that stage end. */
  const cancelAt = (stage) => evaluate(`(()=>{const events=window.${GLOBAL}.events,push=events.push;events.push=function(e){const n=push.call(this,e);if(e.stage===${JSON.stringify(stage)}&&e.edge==='start'){delete events.push;queueMicrotask(()=>${button(CANCEL)}.click());}return n;};})()`);

  const summary = {};
  for (const [name, reference, sources] of [['32 small files', smallReference, smallSources], ['largest job', largeReference, largestSources]]) {
    await choose(reference, sources);
    // To the end.
    await press(START); await wait(done);
    let events = await record();
    assert.deepEqual(phases(events), [...BUILT, ...COMPARED, ...ENDED]);
    assert(events.length > OLD_LIMIT, name + ' needs more than the old limit');
    assert.equal(events.filter((e) => e.stage === 'read').length, 2 * reads(reference, sources), 'every read is recorded');
    assert(events.filter((e) => e.stage === 'read').every((e) => e.bytes <= READ_CHUNK));
    checkMemory(events);
    // The loader keeps its own, unraised limit; its records do not grow with the number of files.
    // The worker makes two "allocation" records of its own for each file it reads.
    const loaderEvents = events.filter((e) => LOADER_STAGES.includes(e.stage)).length - 2 * (sources.length + 3);
    assert(loaderEvents > 0 && loaderEvents < LOADER_LIMIT);
    const lastEngineCall = events.slice(events.findIndex((e) => label(e) === 'worker output start' && e.sequence > events.find((x) => x.stage === 'compare').sequence));
    // After the comparison the engine still validates and hashes the report: two calls, two samples each.
    assert.equal(lastEngineCall.filter((e) => e.stage === 'linear-memory').length, 4, 'the loader still records the last engine calls');
    summary[name] = { events: events.length, loaderEvents, reads: reads(reference, sources), combinedBytes: combined(reference, sources) };
    if (name === '32 small files') summary.digest = await page.digest();

    // Cancel in a late phase: the page has seen the comparison start and nothing after it.
    await cancelAt('compare'); await press(START);
    events = await record();
    assert.deepEqual(phases(events), [...BUILT, 'worker compare start', ...CANCELLED]);
    checkMemory(events);
    assert.equal(await evaluate(done), false, 'a cancelled job shows no report');

    // Cancel in an early phase, from the keyboard, while the engine is still loading.
    holdWasm = true; await press(START);
    await wait(`window.${GLOBAL}.events.some(e=>e.operationId===${job + 1}&&e.stage==='assets')&&!!${button(CANCEL)}`);
    for (let i = 0; i < 100 && !held.length; i++) await delay(50);
    assert(held.length, 'the engine request is being held');
    await press(CANCEL);
    events = await record();
    assert.deepEqual(phases(events), ['worker assets start', ...CANCELLED]);
    holdWasm = false; for (const release of held.splice(0)) release();
    await delay(200);
    assert.equal(await evaluate(`window.${GLOBAL}.events.at(-1).stage`), 'ready', 'nothing is recorded after the job ended');
    assert.equal(await evaluate(`!!${button(CANCEL)}`), false); assert.equal(await evaluate(`${button(START)}.disabled`), false);
  }
  assert.equal(await stored(), storedBefore, 'nothing is stored');

  // ---- The normal build, with every switch a visitor could try ----
  const tricks = `
    window.process={env:{SHELF_TEST_COLLECTOR:'1'}};window.SHELF_TEST_COLLECTOR='1';
    window.${GLOBAL}={events:[],jobs:[]};
    try{for(const s of [localStorage,sessionStorage])s.setItem('SHELF_TEST_COLLECTOR','1');document.cookie='SHELF_TEST_COLLECTOR=1';}catch{}
    window.__probe={asked:[],messages:0,observations:0};
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(m,...rest){
      if(m&&'coreObserve' in m){window.__probe.asked.push(m.coreObserve);m={...m,coreObserve:true};}
      this.addEventListener('message',e=>{window.__probe.messages++;if(e.data?.observation)window.__probe.observations++;});
      return post.call(this,m,...rest);
    };`;
  const normal = await open(normalSite.origin + '/?SHELF_TEST_COLLECTOR=1&coreObserve=true&' + GLOBAL + '=1', tricks);
  await normal.choose(smallReference, smallSources);
  await normal.press(normal.START); await normal.wait(normal.done);
  assert.equal(await normal.digest(), summary.digest, 'both builds give the same report');
  holdWasm = true; await normal.press(normal.START); await normal.wait(`!!${normal.button(normal.CANCEL)}`);
  await normal.press(normal.CANCEL); await normal.wait(`!${normal.button(normal.CANCEL)}`);
  holdWasm = false; for (const release of held.splice(0)) release();
  const probe = await normal.evaluate('window.__probe');
  assert.deepEqual(probe.asked, [false, false], 'the page never asks its worker to record');
  assert(probe.messages > 0); assert.equal(probe.observations, 0, 'a worker told to record still sends no record');
  assert.deepEqual(await normal.evaluate('window.' + GLOBAL), { events: [], jobs: [] });

  // ---- Nothing is sent ----
  assert(requests.every((r) => r.startsWith('GET ')));
  assert(sent.every((r) => r.method === 'GET' && !r.hasPostData && [testSite.origin, normalSite.origin].some((o) => r.url.startsWith(o + '/')) || /^(data|blob):/.test(r.url)), 'only same-origin GET requests');
  assert(!sent.some((r) => names.some((n) => r.url.includes(n))));
  assert.deepEqual(exceptions, []);
  console.log(JSON.stringify({ scope: 'collector correctness on made-up files; not a WEB.6 baseline', jobs: job, ...summary, normalBuild: 'no collector', passed: true }, null, 2));
} finally {
  ws?.close(); chrome.kill(); testSite.server.closeAllConnections(); normalSite.server.closeAllConnections(); testSite.server.close(); normalSite.server.close();
  await delay(500); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

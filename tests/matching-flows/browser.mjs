/** Headless Chrome checks shared by Fingerprint, Catalogue comparison and Replay report:
 * - keyboard focus after Start, Cancel, completion and an error;
 * - the candidate source files picker;
 * - refusals that name the catalogue over a limit, or the source files refused;
 * - a refused file leaves the earlier selection, its result and its download in place, and says so once;
 * - one ID per element once every tab has been opened;
 * - 320 px width and an axe scan of the changed views.
 * Serves the static export in out/ (or SHELF_RENDER_ROOT). All inputs are made-up test content.
 * Every case runs even if an earlier one failed, so one run reports every failure.
 * Not checked here: screen reader speech, the system file dialog, physical devices.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { engineOracle } from '../support/engine-oracle.mjs';
import { HOLD_JOBS, jobHold } from '../support/hold-jobs.mjs';

const load = createRequire(import.meta.url);
const root = process.cwd();
const outDir = path.resolve(process.env.SHELF_RENDER_ROOT || path.join(root, 'out'));
const evidence = process.env.MATCHING_FLOWS_EVIDENCE_DIR || null;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-matching-flows-'));
const inTmp = (name) => path.join(tmp, name);
const write = (name, data) => { fs.writeFileSync(inTmp(name), data); return inTmp(name); };

const source = write('case.go', 'package main\nfunc Sum(a,b int) int { return a+b }\n');
const second = write('other.go', 'package other\nfunc Scale(v int) int { return v*3 + 1 }\n');
const badName = write('Not Allowed.go', 'package main\n');
fs.writeFileSync(inTmp('wasm.cjs'), ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/wasm.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
const configs = load(inTmp('wasm.cjs'));
const extraction = write('extract.json', configs.getExtractionConfigJson('go-tokens'));
const comparison = write('compare.json', configs.getComparisonConfigJson('go-tokens'));
const oracle = await engineOracle(root, tmp);
const reference = inTmp('reference.json');
oracle.buildCatalogue(extraction, [['case.go', source]], reference);
const body = inTmp('body.json');
oracle.compareBody(comparison, reference, reference, body);
// A valid catalogue one entry over the 1,000-entry limit.
fs.mkdirSync(inTmp('entries'));
const crowded = inTmp('crowded.json');
oracle.buildCatalogue(extraction, Array.from({ length: 1001 }, (_, i) => [`e${i}.go`, write(`entries/e${i}.go`, `package main\nfunc f${i}(a int) int { return a+${i} }\n`)]), crowded);
assert.equal(JSON.parse(fs.readFileSync(crowded)).artifacts.length, 1001);
// An allowed source file whose catalogue is larger than the 4 MiB catalogue limit.
let dense = 'package main\n';
for (let i = 0, x = 1; i < 8000; i++) {
  x = (Math.imul(x, 1103515245) + 12345) >>> 0;
  dense += `func f${x}(a int) int { return a+${x % 99991} }\n`;
}
assert(Buffer.byteLength(dense) < 1_048_576);
const denseSource = write('dense.go', dense);

const types = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = cp.spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-default-apps', '--metrics-recording-only', '--use-mock-keychain', '--password-store=basic', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${tmp}/profile`, '--remote-debugging-port=0', 'about:blank',
], { stdio: 'ignore' });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
const passed = [], failures = [];
try {
  let port;
  for (let i = 0; i < 100; i++) { try { port = fs.readFileSync(tmp + '/profile/DevToolsActivePort', 'utf8').split('\n'); break; } catch { await delay(100); } }
  assert(port, 'Chrome is ready');
  ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let next = 0;
  const pending = new Map(), events = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (!m.id) { events.push(m); return; }
    const p = pending.get(m.id); pending.delete(m.id);
    if (m.error) p.reject(Error(JSON.stringify(m.error))); else p.resolve(m.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (m, p) => send(m, p, sessionId);
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const wait = async (expression) => {
    for (let i = 0; i < 200; i++) { if (await evaluate(expression)) return; await delay(50); }
    throw Error('Timed out: ' + expression);
  };
  const press = async (key, modifiers = 0) => {
    const windowsVirtualKeyCode = { Enter: 13, Tab: 9 }[key];
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, modifiers, windowsVirtualKeyCode, text: key === 'Enter' ? '\r' : undefined });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, modifiers, windowsVirtualKeyCode });
    // Two frames, so the browser has dropped focus from a control that was disabled or removed.
    await evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`);
  };
  const SHIFT = 8;
  const shot = async (name) => { if (evidence) fs.writeFileSync(path.join(evidence, name + '.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
  const width = async (w, h = 900) => call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 });
  await call('Page.enable'); await call('Runtime.enable'); await call('Page.bringToFront');
  await width(1280);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: HOLD_JOBS });
  const jobs = jobHold(evaluate);
  await call('Page.navigate', { url: origin });
  await wait(`document.readyState==='complete'&&document.querySelectorAll('[role="tab"]').length>0`);
  await delay(800);
  await call('Runtime.evaluate', { expression: fs.readFileSync(load.resolve('axe-core/axe.min.js'), 'utf8') });

  // Everything below looks only at the visible tab panel.
  const PANEL = `document.querySelector('[role="tabpanel"]:not([hidden])')`;
  const button = (label) => `Array.from(${PANEL}.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(label)})`;
  const status = () => evaluate(`${PANEL}.querySelector('[role="status"]').textContent`);
  const place = () => evaluate(`(()=>{const a=document.activeElement;return a.getAttribute('role')==='status'?'status':a===document.body?'lost':a.disabled?'disabled: '+a.textContent:a.textContent;})()`);
  const open = async (panel) => { await evaluate(`document.querySelector('#tab-${panel}').click()`); await wait(`!document.querySelector('#panel-${panel}').hidden`); };
  const select = async (selector, files) => {
    const doc = await call('DOM.getDocument');
    const { nodeId } = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
    await call('DOM.setFileInputFiles', { nodeId, files });
    await delay(60);
  };
  const mode = async (value) => { await evaluate(`(()=>{const s=document.querySelector('#catalogue-path');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`); await delay(60); };
  const check = async (name, fn) => {
    try { await fn(); passed.push(name); } catch (error) { failures.push(`${name}: ${error.message.split('\n').filter(Boolean).slice(0, 6).join(' ')}`); }
    await jobs.release(false); await delay(50);
    await evaluate(`(()=>{const c=Array.from(${PANEL}.querySelectorAll('button')).find(b=>/^Cancel /.test(b.textContent));c?.click();document.activeElement.blur();})()`);
  };
  const scan = async (name) => {
    const found = await evaluate(`axe.run(${PANEL},{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}).then(r=>r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')))`);
    assert.deepEqual(found, [], 'axe: ' + name);
  };
  const fits = async (name) => {
    // A phone view zooms out to fit content that is too wide, so innerWidth itself must still be 320.
    assert.deepEqual(await evaluate(`[innerWidth,document.documentElement.scrollWidth<=innerWidth]`), [320, true], 'no sideways scroll: ' + name);
    assert.deepEqual(await evaluate(`Array.from(${PANEL}.querySelectorAll('.replay-file button,.replay-file p,.replay-file span,.fingerprint-names,.fingerprint-names *,.catalogue-file button,.catalogue-file p,.catalogue-file span,.catalogue-file li,[role="status"],[role="alert"]')).filter(n=>n.getClientRects().length).filter(n=>{const r=n.getBoundingClientRect();return r.left<0||r.right>innerWidth;}).map(n=>n.textContent)`), [], 'inside the screen: ' + name);
  };

  const flows = [
    { name: 'Fingerprint', panel: 'fingerprint', start: 'Fingerprint files', cancel: 'Cancel fingerprinting', done: 'Catalogue ready.', download: 'Download catalogue', prepare: () => select('#fingerprint-files', [source]) },
    { name: 'Catalogue comparison', panel: 'catalogue', start: 'Compare catalogue inputs', cancel: 'Cancel catalogue comparison', done: 'Report ready.', download: 'Download report', prepare: async () => { await select('#catalogue-reference', [reference]); await select('#catalogue-candidate', [reference]); await wait(`!!document.querySelector('a[download="comparison-config.json"]')&&${PANEL}.innerText.includes('picked from the reference catalogue.')`); } },
    { name: 'Replay report', panel: 'replay', start: 'Replay comparison', cancel: 'Cancel replay', done: 'Reproduced.', download: 'Download recomputed body', prepare: async () => { await select('#replay-loaded', [body]); await select('#replay-config', [comparison]); await select('#replay-reference', [reference]); await select('#replay-candidate', [reference]); } },
  ];
  // Panel IDs come from the page, so the tabs are found by their visible names.
  const tabIds = await evaluate(`Object.fromEntries(Array.from(document.querySelectorAll('[role="tab"]')).map(t=>[t.textContent.trim(),t.id.replace(/^tab-/,'')]))`);
  for (const flow of flows) { assert(tabIds[flow.name], 'tab ' + flow.name); flow.panel = tabIds[flow.name]; }
  const [, compare, replay] = flows;

  for (const flow of flows) {
    await open(flow.panel);
    if (flow !== flows[0]) await check(flow.name + ': a refused start keeps focus on Start', async () => {
      await evaluate(`${button(flow.start)}.focus()`); await press('Enter');
      await wait(`!!${PANEL}.querySelector('[role="alert"]')`);
      assert.equal(await place(), flow.start);
    });
    await flow.prepare();
    const startHeld = async () => {
      await jobs.hold();
      await evaluate(`${button(flow.start)}.focus()`); await press('Enter');
      assert(await jobs.held(), 'the job is running');
    };
    const finish = async (ok = true) => { await jobs.release(ok); await wait(ok ? `${PANEL}.querySelector('[role="status"]').textContent.startsWith(${JSON.stringify(flow.done)})` : `!!${PANEL}.querySelector('[role="alert"]')`); await delay(60); };
    await check(flow.name + ': focus after Start, then completion', async () => {
      await startHeld();
      await evaluate(`${button(flow.cancel)}.scrollIntoView({block:'center'})`); await shot(flow.panel + '-running');
      assert.equal(await place(), 'status');
      assert(await evaluate(`document.activeElement.matches(':focus-visible')&&getComputedStyle(document.activeElement).boxShadow!=='none'`), 'the focused status line is visibly marked');
      await press('Enter'); assert.equal(await evaluate(`!!${button(flow.cancel)}`), true, 'a second Enter does not cancel');
      await finish(); assert.equal(await place(), 'status');
      await press('Tab'); assert.equal(await place(), await evaluate(`${PANEL}.querySelector('.table-scroll')?.textContent??${JSON.stringify(flow.download)}`), 'Tab goes on to the result');
    });
    await check(flow.name + ': focus after Cancel', async () => {
      await startHeld();
      await press('Tab', SHIFT); assert.equal(await place(), flow.cancel);
      await press('Enter'); await wait(`!${button(flow.cancel)}`); await delay(60);
      await shot(flow.panel + '-cancelled');
      assert.equal(await place(), 'status'); assert.match(await status(), /^Cancelled\./);
      await press('Tab', SHIFT); assert.equal(await place(), flow.start, 'Start is one step back');
    });
    for (const ok of [true, false]) await check(`${flow.name}: focus on Cancel when the job ${ok ? 'completes' : 'fails'}`, async () => {
      await startHeld(); await evaluate(`${button(flow.cancel)}.focus()`);
      await finish(ok); assert.equal(await place(), 'status');
      const before = await status(); await press('Enter'); assert.equal(await status(), before, 'a late Enter changes nothing');
    });
    await check(flow.name + ': focus after Start, then an error', async () => {
      await startHeld(); await finish(false); assert.equal(await place(), 'status');
      await press('Tab', SHIFT); assert.equal(await place(), flow.start);
    });
    for (const ok of [true, false]) await check(`${flow.name}: focus stays where the user moved it when the job ${ok ? 'completes' : 'fails'}`, async () => {
      await startHeld(); await evaluate(`${PANEL}.querySelector('.limits-block a').focus()`);
      const link = await place(); await finish(ok); assert.equal(await place(), link);
    });
    await check(flow.name + ': axe and 320 px', async () => {
      await startHeld(); await scan('running'); await width(320); await fits('running'); await finish(); await scan('done at 320 px'); await fits('done');
      await evaluate(`${PANEL}.querySelector('[role="status"]').scrollIntoView({block:'center'})`); await shot(flow.panel + '-done-320');
    });
    await width(1280);
  }

  const refusal = async (flow, message, name) => {
    await evaluate(`${button(flow.start)}.click()`); await wait(`!!${PANEL}.querySelector('[role="alert"]')&&!${button(flow.cancel)}`);
    await evaluate(`${PANEL}.querySelector('[role="alert"]').scrollIntoView({block:'center'})`); await shot(name);
    assert.equal(await evaluate(`${PANEL}.querySelector('[role="alert"]').textContent`), message);
    assert.equal(await evaluate(`!!${button(flow.download)}`), false, 'no download');
  };

  // Candidate source files picker.
  await open(compare.panel);
  const pickSources = async (files) => { await select('#catalogue-sources', files); };
  const picker = () => evaluate(`(()=>{const i=document.querySelector('#catalogue-sources'),e=document.querySelector('#catalogue-sources-error');return{native:i.getClientRects().length>0,left:i.files.length,shown:document.querySelector('#catalogue-sources-selection')?.textContent??null,list:Array.from(i.closest('.panel').querySelectorAll('li')).map(l=>l.textContent).filter(t=>/ bytes$/.test(t)),refusal:e?.textContent??null,role:e?.getAttribute('role')??null,alerts:i.closest('.panel').querySelectorAll('[role="alert"]').length};})()`);
  const described = async () => {
    const doc = await call('DOM.getDocument'), node = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#catalogue-sources-choose' });
    const ax = (await call('Accessibility.getPartialAXTree', { nodeId: node.nodeId, fetchRelatives: false })).nodes.find((n) => n.role?.value === 'button');
    return [ax.name.value, ax.description.value];
  };
  const show = async (name) => { await evaluate(`document.querySelector('#catalogue-sources').parentElement.scrollIntoView({block:'center'})`); await shot(name); };
  const NAME = 'Choose files Candidate source files (one profile; unique filenames)';
  const RULE = (names) => names + ': candidate source IDs must match the engine rule: 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Rename incompatible files before selecting them; filenames are used unchanged.';
  const BAD = RULE('Not Allowed.go');
  const none = { native: false, left: 0, shown: 'No files selected', list: [], refusal: null, role: null, alerts: 0 };
  const sizes = [source, second].map((f) => `${path.basename(f)} — ${fs.statSync(f).size} bytes`);
  const both = { ...none, shown: '2 files selected', list: sizes };
  const refused = { ...none, refusal: BAD, role: 'alert', alerts: 1 };
  await check('Candidate source files: accepted, refused and chosen again', async () => {
    await mode('catalogues'); await mode('sources');
    await pickSources([source, second]); await show('sources-accepted');
    await pickSources([source, badName]); await show('sources-refused');
    const kept = BAD + ' None of the 2 files just chosen is in use. Still selected: case.go and other.go, chosen earlier.';
    assert.deepEqual(await picker(), { ...both, refusal: kept, role: 'alert', alerts: 1 }); assert.deepEqual(await described(), [NAME, kept]);
    await pickSources([source, second]); assert.deepEqual(await picker(), both); assert.deepEqual(await described(), [NAME, '2 files selected']);
    await pickSources([source]); assert.deepEqual(await picker(), { ...none, shown: '1 file selected', list: [sizes[0]] });
    await pickSources([source]); assert.equal((await picker()).shown, '1 file selected');
    // Another field leaves the refusal in place; changing what is compared clears it.
    await mode('catalogues'); await mode('sources'); await pickSources([badName]); assert.deepEqual(await described(), [NAME, 'No files selected ' + BAD]);
    await select('#catalogue-extractionConfig', [extraction]);
    assert.deepEqual(await picker(), refused);
    await mode('catalogues'); await mode('sources'); assert.deepEqual(await picker(), none);
  });
  await check('Candidate source files: every file with a refused name is named', async () => {
    await mode('catalogues'); await mode('sources');
    await pickSources([badName, source, write('Upper.go', 'package main\n'), write('turn\u202earound.go', 'package main\n')]);
    assert.equal((await picker()).refusal, RULE('Not Allowed.go, Upper.go, turn\\u202earound.go') + ' None of the 4 files just chosen is in use.');
  });
  await check('Candidate source files: every file over the configured size is named', async () => {
    await mode('catalogues'); await mode('sources');
    const small = write('small-cap.json', fs.readFileSync(extraction, 'utf8').replace('"maxInputBytes":1048576', '"maxInputBytes":60'));
    const big = ['big-a.go', 'big-b.go'].map((name) => write(name, `package main\n// ${'x'.repeat(80)}\n`));
    assert(fs.statSync(source).size <= 60);
    await select('#catalogue-reference', [reference]); await select('#catalogue-extractionConfig', [small]); await pickSources([big[0], source, big[1]]);
    await wait(`${PANEL}.innerText.includes('picked from the reference catalogue.')`);
    await refusal(compare, "big-a.go, big-b.go: larger than the selected config's 60 byte cap; sources were not read.", 'source-over-cap');
  });
  await check('Candidate source files: keyboard opens a chooser for several files', async () => {
    await call('Page.setInterceptFileChooserDialog', { enabled: true });
    await evaluate(`document.querySelector('#catalogue-extractionConfig-choose').focus()`); await press('Tab');
    assert.equal(await evaluate('document.activeElement.id'), 'catalogue-sources-choose');
    events.length = 0; await press('Enter');
    for (let i = 0; i < 40 && !events.some((e) => e.method === 'Page.fileChooserOpened'); i++) await delay(50);
    assert.deepEqual(events.filter((e) => e.method === 'Page.fileChooserOpened').map((e) => e.params.mode), ['selectMultiple']);
    await pickSources([badName]); assert.equal(await evaluate('document.activeElement.id'), 'catalogue-sources-choose');
  });
  await call('Page.setInterceptFileChooserDialog', { enabled: false });
  await check('Candidate source files: axe and 320 px', async () => {
    await mode('catalogues'); await mode('sources'); await pickSources([source, second]); await scan('accepted'); await width(320); await fits('accepted');
    await pickSources([badName]); await show('sources-refused-320'); await scan('refused at 320 px'); await fits('refused');
  });
  await width(1280);
  await check('Candidate source files: a run uses the accepted files and disables the picker', async () => {
    await mode('catalogues'); await mode('sources');
    await select('#catalogue-reference', [reference]); await select('#catalogue-extractionConfig', [extraction]); await pickSources([source]);
    await wait(`${PANEL}.innerText.includes('picked from the reference catalogue.')`);
    await jobs.hold(); await evaluate(`${button(compare.start)}.click()`); assert(await jobs.held(), 'the job is running');
    assert.equal(await evaluate(`document.querySelector('#catalogue-sources-choose').disabled`), true);
    await jobs.release(true); await wait(`${PANEL}.querySelector('[role="status"]').textContent.startsWith('Report ready.')`);
  });

  // Refusals name the catalogue.
  for (const side of ['reference', 'candidate']) await check(`Catalogue comparison names the ${side} catalogue over the entry limit`, async () => {
    await mode('sources'); await mode('catalogues');
    await select('#catalogue-reference', [side === 'reference' ? crowded : reference]); await select('#catalogue-candidate', [side === 'candidate' ? crowded : reference]);
    await wait(`${PANEL}.innerText.includes('picked from the reference catalogue.')`);
    await refusal(compare, `${side === 'reference' ? 'Reference' : 'Candidate'} catalogue exceeds 1,000 entries.`, 'compare-entries-' + side);
  });
  await check('Catalogue comparison names the generated candidate catalogue over the size limit', async () => {
    await mode('catalogues'); await mode('sources');
    await select('#catalogue-reference', [reference]); await select('#catalogue-extractionConfig', [extraction]); await pickSources([denseSource]);
    await wait(`${PANEL}.innerText.includes('picked from the reference catalogue.')`);
    await refusal(compare, 'Candidate catalogue built from your source files exceeds the 4,194,304 byte limit.', 'generated-too-large');
  });
  await open(replay.panel);
  for (const side of ['reference', 'candidate', 'suppression']) await check(`Replay names the ${side} catalogue over the entry limit`, async () => {
    for (const key of ['reference', 'candidate']) await select('#replay-' + key, [side === key ? crowded : reference]);
    if (side === 'suppression') await select('#replay-suppression', [crowded]);
    await refusal(replay, `${side[0].toUpperCase()}${side.slice(1)} catalogue exceeds 1,000 entries.`, 'replay-entries-' + side);
  });

  // A refused file changes nothing but its own message.
  const bigConfig = write('big-config.json', Buffer.alloc(65_537)), bigCatalogue = write('big-catalogue.json', Buffer.alloc(4_194_305)), bigSource = write('big.go', Buffer.alloc(1_048_577));
  const TOO_BIG = { config: 'maximum 65,536 bytes; refused before reading.', catalogue: 'maximum 4,194,304 bytes; refused before reading.' };
  const TOO_LARGE = 'Too large (the limit is 1,048,576 bytes per file): ';
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent??null`);
  // Records what the page's live regions say from here on: new alerts, and changed status and selection lines.
  const listen = () => evaluate(`(()=>{const p=${PANEL};window.__said=[];window.__listener?.disconnect();window.__listener=new MutationObserver(list=>{const now=new Set();for(const m of list){const e=m.target.nodeType===1?m.target:m.target.parentElement;const live=e?.closest('[role="alert"],[aria-live="polite"]');if(live)now.add(live);for(const n of m.addedNodes)if(n.nodeType===1){if(n.matches('[role="alert"]'))now.add(n);n.querySelectorAll('[role="alert"]').forEach(a=>now.add(a));}}for(const n of now)if(n.isConnected)window.__said.push(n.textContent);});window.__listener.observe(p,{subtree:true,childList:true,characterData:true});})()`);
  const said = () => evaluate('window.__said');
  const save = async (label, file) => {
    const target = inTmp('downloads'); fs.rmSync(target, { recursive: true, force: true }); fs.mkdirSync(target);
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: target });
    await evaluate(`${button(label)}.click()`);
    for (let i = 0; i < 100 && !(fs.existsSync(path.join(target, file)) && fs.statSync(path.join(target, file)).size); i++) await delay(50);
    return fs.readFileSync(path.join(target, file));
  };
  const finishRun = async (flow) => { await evaluate(`${button(flow.start)}.click()`); await wait(`${PANEL}.querySelector('[role="status"]').textContent.startsWith(${JSON.stringify(flow.done)})`); };
  /** Refuses `files` twice: one announcement each time, and the status, selection and result do not move. */
  const refuseAndKeep = async ({ flow, input, files, error, message, selection, result }) => {
    const chooser = input + '-choose', before = [await status(), await evaluate(`${PANEL}.querySelector('details.verification-details .mono')?.textContent??''`), await text(selection)];
    await evaluate(`document.querySelector('${chooser}').focus()`);
    for (let i = 0; i < 2; i++) {
      await listen(); await select(input, files);
      assert.equal(await text(error), message);
      assert.deepEqual(await said(), [message], 'announced once');
    }
    assert.equal(await evaluate(`${PANEL}.querySelectorAll('[role="alert"]').length`), 1);
    assert.equal(await evaluate(`'#'+document.activeElement.id`), chooser, 'focus stays');
    assert.deepEqual([await status(), await evaluate(`${PANEL}.querySelector('details.verification-details .mono')?.textContent??''`), await text(selection)], before);
    assert.equal(await evaluate(`!!${button(flow.download)}`), result, 'download');
    assert.equal(await evaluate(`document.querySelector('${chooser}').getAttribute('aria-describedby').split(' ').some(id=>document.getElementById(id)?.textContent.includes('Still selected: '))`), true, 'the button is described by it');
  };
  const [fingerprint] = flows;
  const refuseFingerprint = async (files, message, result) => {
    const before = [await status(), await text('#fingerprint-selection')];
    await evaluate(`document.querySelector('#fingerprint-choose').focus()`);
    for (let i = 0; i < 2; i++) { await listen(); await select('#fingerprint-files', files); assert.equal(await text('#fingerprint-names'), message); assert.deepEqual(await said(), [message], 'announced once'); }
    assert.equal(await evaluate('document.activeElement.id'), 'fingerprint-choose');
    assert.deepEqual([await status(), await text('#fingerprint-selection')], before);
    assert.equal(await evaluate(`!!${button(fingerprint.download)}`), result, 'download');
  };
  const profile = async (value) => { await evaluate(`(()=>{const s=document.querySelector('#fingerprint-profile');s.value='${value}';s.dispatchEvent(new Event('change',{bubbles:true}));})()`); await delay(60); };
  const NAMES = (name, hint) => `Check the filenamesFile 2 · ${name}${hint}`;
  await check('Fingerprint: refused files keep the earlier files, catalogue and download', async () => {
    await open(fingerprint.panel); await profile('rs-tokens'); await profile('go-tokens');
    await select('#fingerprint-files', [source, second]); await finishRun(fingerprint);
    const saved = await save(fingerprint.download, 'case.go-and-1-more.go-tokens.catalogue.json');
    await refuseFingerprint([bigSource], 'File refused ' + TOO_LARGE + 'big.go.Still selected: case.go and other.go, chosen earlier.', true);
    await select('#fingerprint-files', [source, badName]); await evaluate(`document.querySelector('#fingerprint-names').scrollIntoView({block:'center'})`); await shot('fingerprint-refused-kept');
    const names = await text('#fingerprint-names');
    assert(names.startsWith(NAMES('Not Allowed.go', 'Try not-allowed.go')), names); assert(names.includes('None of the 2 files just chosen is in use. Still selected: case.go and other.go, chosen earlier.'), names);
    await width(320); await fits('fingerprint refused'); await scan('fingerprint refused at 320 px'); await width(1280);
    assert.deepEqual(await save(fingerprint.download, 'case.go-and-1-more.go-tokens.catalogue.json'), saved, 'same bytes');
    const many = Array.from({ length: 33 }, (_, i) => write(`many${i}.go`, 'package main\n'));
    await select('#fingerprint-files', many);
    assert.equal(await text('#fingerprint-names'), 'Files refused At most 32 source files are allowed.None of the 33 files just chosen (many0.go and 32 more) is in use. Still selected: case.go and other.go, chosen earlier.');
    await select('#fingerprint-files', [source]); assert.equal(await text('#fingerprint-names'), null); assert.equal(await evaluate(`!!${button(fingerprint.download)}`), false, 'an accepted choice removes the old catalogue');
  });
  await check('Fingerprint: changing the profile clears the files and the refusal', async () => {
    await open(fingerprint.panel); await profile('go-tokens'); await select('#fingerprint-files', [source]); await select('#fingerprint-files', [bigSource]);
    assert((await text('#fingerprint-names')).includes('Still selected: case.go, chosen earlier.'));
    await profile('rs-tokens'); assert.equal(await text('#fingerprint-names'), null); assert.equal(await text('#fingerprint-selection'), 'No files selected.');
    await select('#fingerprint-files', [source]); assert.equal(await text('#fingerprint-names'), 'File refused Not .rs files: case.go. Choose .rs files or change the profile.');
    await profile('go-tokens');
  });
  // Several files refused at once: every one is named, by reason.
  fs.mkdirSync(inTmp('again'));
  const large = Array.from({ length: 12 }, (_, i) => write(`large-${i + 1}.go`, Buffer.alloc(1_048_577)));
  const twice = [source, second].flatMap((file) => [file, write('again/' + path.basename(file), 'package again\n')]);
  const wrong = ['notes.txt', 'tool.py'].map((name) => write(name, 'x\n'));
  const REPEATED = 'Same name more than once: case.go, other.go. Rename files so that each name is different.';
  const LARGE = TOO_LARGE + 'large-1.go, large-2.go, large-3.go, large-4.go, large-5.go and 7 more.';
  const KEPT = (count) => `None of the ${count} files just chosen is in use. Still selected: case.go, chosen earlier.`;
  /** Each reason is on a line of its own on screen, inside the message. */
  const lines = (selector) => evaluate(`document.querySelector('${selector}').innerText.split('\\n').filter(Boolean)`);
  await check('Fingerprint: every refused file is named, by reason', async () => {
    await open(fingerprint.panel); await profile('rs-tokens'); await profile('go-tokens'); await select('#fingerprint-files', [source]);
    const show = async (name) => { await evaluate(`document.querySelector('#fingerprint-names').scrollIntoView({block:'center'})`); await shot(name); };
    await select('#fingerprint-files', large); await show('fingerprint-many-too-large');
    assert.equal(await text('#fingerprint-names'), 'Files refused ' + LARGE + KEPT(12));
    await select('#fingerprint-files', twice); assert.equal(await text('#fingerprint-names'), 'Files refused ' + REPEATED + KEPT(4));
    await select('#fingerprint-files', [...wrong, second]); assert.equal(await text('#fingerprint-names'), 'Files refused Not .go files: notes.txt, tool.py. Choose .go files or change the profile.' + KEPT(3));
    await select('#fingerprint-files', [...large, ...twice, ...wrong]); await show('fingerprint-refused-by-reason');
    assert.deepEqual(await lines('#fingerprint-names'), ['Files refused Not .go files: notes.txt, tool.py. Choose .go files or change the profile.', REPEATED, LARGE, KEPT(18)]);
    await width(320); await fits('many refused'); await scan('many refused at 320 px'); await show('fingerprint-refused-by-reason-320'); await width(1280);
    // Beside a name that needs changing, the other reasons are given too.
    await select('#fingerprint-files', [badName, ...large]);
    const names = await text('#fingerprint-names'); assert(names.startsWith('Check the filenamesFile 1 · Not Allowed.goTry not-allowed.go'), names); assert(names.endsWith(LARGE + KEPT(13)), names);
  });
  await check('Candidate source files: every refused file is named, by reason', async () => {
    await open(compare.panel); await mode('catalogues'); await mode('sources'); await pickSources([source]);
    await pickSources(large); await show('sources-many-too-large'); assert.equal(await text('#catalogue-sources-error'), LARGE + ' ' + KEPT(12));
    await pickSources(twice); assert.equal(await text('#catalogue-sources-error'), REPEATED + ' ' + KEPT(4));
    await pickSources([badName, ...large, ...twice]); await show('sources-refused-by-reason');
    assert.deepEqual(await lines('#catalogue-sources-error'), [BAD, REPEATED, LARGE, KEPT(17)]);
    await width(320); await fits('many sources refused'); await scan('many sources refused at 320 px'); await width(1280);
    // The extension depends on the extraction configuration, so it is checked at the start of a run.
    await select('#catalogue-reference', [reference]); await select('#catalogue-extractionConfig', [extraction]); await pickSources([source, ...wrong]); await wait(`${PANEL}.innerText.includes('picked from the reference catalogue.')`);
    await refusal(compare, 'Not .go files: notes.txt, tool.py. The candidate extraction configuration needs .go files; sources were not read.', 'sources-wrong-extension');
  });
  const shipped = () => wait(`${PANEL}.innerText.includes('Using Shelf’s comparison configuration for Go (go-tokens), picked from the reference catalogue.')`);
  await check('Catalogue comparison: a refused file keeps the earlier file, report and download', async () => {
    await open(compare.panel); await mode('sources'); await mode('catalogues'); await compare.prepare(); await finishRun(compare);
    const saved = await save(compare.download, 'comparison.body.json');
    for (const [key, label] of [['reference', 'Reference catalogue'], ['candidate', 'Candidate catalogue']]) {
      await refuseAndKeep({ flow: compare, input: '#catalogue-' + key, files: [bigCatalogue], error: `#catalogue-${key}-error`, selection: `#catalogue-${key}-selection`, result: true,
        message: `big-catalogue.json was refused. ${label}: ${TOO_BIG.catalogue} Still selected: reference.json, chosen earlier.` });
      await evaluate(`document.querySelector('#catalogue-${key}-choose').scrollIntoView({block:'center'})`); await shot(`catalogue-${key}-refused-kept`);
      await select('#catalogue-' + key, [reference]); assert.equal(await text(`#catalogue-${key}-error`), null); await shipped(); await finishRun(compare);
    }
    await select('#catalogue-reference', [bigCatalogue]); await shipped();
    await width(320); await fits('catalogue refused'); await scan('catalogue refused at 320 px'); await evaluate(`document.querySelector('#catalogue-reference-choose').scrollIntoView({block:'center'})`); await shot('catalogue-refused-kept-320'); await width(1280);
    assert.deepEqual(await save(compare.download, 'comparison.body.json'), saved, 'same bytes');
    await mode('sources'); assert.equal(await text('#catalogue-reference-error'), null); assert.equal(await text('#catalogue-reference-selection'), 'No file selected');
    assert.equal(await status(), 'Comparison type changed. Select the files again.');
  });
  await check('Catalogue comparison: a refused configuration keeps the one in use, yours or Shelf’s', async () => {
    await open(compare.panel); await mode('sources'); await mode('catalogues'); await compare.prepare(); await finishRun(compare);
    const CONFIG = 'big-config.json was refused. Comparison configuration (exact bytes): ' + TOO_BIG.config;
    await evaluate(`document.querySelector('#catalogue-comparisonConfig').closest('details').open=true`);
    await select('#catalogue-comparisonConfig', [bigConfig]);
    assert.equal(await text('#catalogue-comparisonConfig-error'), CONFIG + ' Shelf’s comparison configuration for Go (go-tokens) will be used unless you choose another file.');
    await shipped(); assert.equal(await evaluate(`!!${button(compare.download)}`), true, 'the report made with Shelf’s configuration stays');
    await evaluate(`${PANEL}.querySelector('[aria-label="Clear comparison configuration"]').click()`); await delay(60);
    assert.equal(await text('#catalogue-comparisonConfig-error'), null); assert.equal(await evaluate(`!!${button(compare.download)}`), true, 'clearing a refusal changes no input');
    await select('#catalogue-comparisonConfig', [comparison]); await finishRun(compare);
    await refuseAndKeep({ flow: compare, input: '#catalogue-comparisonConfig', files: [bigConfig], error: '#catalogue-comparisonConfig-error', selection: '#catalogue-comparisonConfig-selection', result: true, message: CONFIG + ' Still selected: compare.json, chosen earlier.' });
    assert(await evaluate(`${PANEL}.innerText.includes('Using your comparison configuration: compare.json.')`));
    await evaluate(`document.querySelector('#catalogue-comparisonConfig').closest('details').open=false`);
  });
  await check('Candidate source files: one refused keeps the earlier set, report and extraction configuration', async () => {
    await open(compare.panel); await mode('catalogues'); await mode('sources');
    await select('#catalogue-reference', [reference]); await select('#catalogue-extractionConfig', [extraction]); await pickSources([source, second]); await shipped(); await finishRun(compare);
    await refuseAndKeep({ flow: compare, input: '#catalogue-sources', files: [source, badName], error: '#catalogue-sources-error', selection: '#catalogue-sources-selection', result: true, message: BAD + ' None of the 2 files just chosen is in use. Still selected: case.go and other.go, chosen earlier.' });
    assert.deepEqual((await picker()).list, sizes);
    await width(320); await delay(100); await fits('sources refused beside a report'); await scan('sources refused beside a report at 320 px'); await show('sources-refused-kept-320'); await width(1280);
    await select('#catalogue-sources', [bigSource]);
    assert.equal(await text('#catalogue-sources-error'), TOO_LARGE + 'big.go. Still selected: case.go and other.go, chosen earlier.');
    await pickSources([source, second]); await finishRun(compare);
    await refuseAndKeep({ flow: compare, input: '#catalogue-extractionConfig', files: [bigConfig], error: '#catalogue-extractionConfig-error', selection: '#catalogue-extractionConfig-selection', result: true, message: `big-config.json was refused. Candidate extraction configuration (exact bytes): ${TOO_BIG.config} Still selected: extract.json, chosen earlier.` });
  });
  await check('Replay report: a refused file keeps the earlier file, result and download', async () => {
    await open(replay.panel); await replay.prepare();
    await evaluate(`${PANEL}.querySelector('[aria-label="Clear suppression catalogue"]')?.click()`); await finishRun(replay);
    const saved = await save(replay.download, 'replayed.body.json');
    // Optional: with none selected, a refused one leaves the replay without one, and the result still fits.
    await select('#replay-suppression', [bigCatalogue]);
    const SUPPRESSION = `big-catalogue.json was refused. Suppression catalogue (optional; required when the original used one): ${TOO_BIG.catalogue}`;
    assert.equal(await text('#replay-suppression-error'), SUPPRESSION + ' Replay will run without this catalogue unless you choose another file.');
    assert.equal(await evaluate(`!!${button(replay.download)}`), true);
    await evaluate(`${PANEL}.querySelector('[aria-label="Clear suppression catalogue"]').click()`); await delay(60);
    assert.equal(await text('#replay-suppression-error'), null); assert.equal(await evaluate(`!!${button(replay.download)}`), true, 'clearing a refusal changes no input');
    for (const [key, label, file, kept, limit] of [['loaded', 'Saved report (report body or full report)', bigCatalogue, 'body.json', 'catalogue'], ['config', 'Comparison configuration (exact bytes)', bigConfig, 'compare.json', 'config'], ['reference', 'Reference catalogue (exact bytes)', bigCatalogue, 'reference.json', 'catalogue'], ['candidate', 'Candidate catalogue (exact bytes)', bigCatalogue, 'reference.json', 'catalogue']]) {
      await refuseAndKeep({ flow: replay, input: '#replay-' + key, files: [file], error: `#replay-${key}-error`, selection: `#replay-${key}-selection`, result: true, message: `${path.basename(file)} was refused. ${label}: ${TOO_BIG[limit]} Still selected: ${kept}, chosen earlier.` });
      if (key === 'reference') { await evaluate(`document.querySelector('#replay-reference-choose').scrollIntoView({block:'center'})`); await shot('replay-refused-kept'); }
      assert.deepEqual(await save(replay.download, 'replayed.body.json'), saved, 'same bytes');
      await select('#replay-' + key, [{ loaded: body, config: comparison }[key] ?? reference]); await finishRun(replay);
    }
    await select('#replay-suppression', [reference]); await evaluate(`${button(replay.start)}.click()`); await wait(`!!${button(replay.download)}`);
    await refuseAndKeep({ flow: replay, input: '#replay-suppression', files: [bigCatalogue], error: '#replay-suppression-error', selection: '#replay-suppression-selection', result: true, message: SUPPRESSION + ' Still selected: reference.json, chosen earlier.' });
    await width(320); await fits('replay refused'); await scan('replay refused at 320 px'); await evaluate(`document.querySelector('#replay-suppression-choose').scrollIntoView({block:'center'})`); await shot('replay-refused-kept-320'); await width(1280);
    await evaluate(`${PANEL}.querySelector('[aria-label="Clear suppression catalogue"]').click()`); await delay(60);
    assert.equal(await text('#replay-suppression-selection'), 'No file selected'); assert.equal(await evaluate(`!!${button(replay.download)}`), false, 'clearing a selected file changes the inputs');
  });

  await check('IDs are unique once every tab has been opened', async () => {
    for (const id of Object.values(await evaluate(`Array.from(document.querySelectorAll('[role="tab"]')).map(t=>t.id.replace(/^tab-/,''))`))) await open(id);
    assert.deepEqual(await evaluate(`(()=>{const n={};for(const e of document.querySelectorAll('[id]'))n[e.id]=(n[e.id]??0)+1;return Object.entries(n).filter(([,c])=>c>1);})()`), []);
    const notes = await evaluate(`Array.from(document.querySelectorAll('section.limits-block[aria-labelledby]')).map(s=>document.getElementById(s.getAttribute('aria-labelledby'))===s.querySelector('h2')&&s.querySelector('h2').textContent)`);
    assert.deepEqual(notes, Array(5).fill('What a match does not show'));
  });
  await check('No page errors', async () => assert.deepEqual(events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.text), []));
  console.log(JSON.stringify({ chrome: (await send('Browser.getVersion')).product, nativeParity: oracle.native, passed, failures }, null, 2));
  assert.equal(failures.length, 0, `${failures.length} of ${failures.length + passed.length} cases failed`);
} finally {
  if (ws) ws.close();
  chrome.kill('SIGTERM'); server.close(); server.closeAllConnections();
  await delay(800);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

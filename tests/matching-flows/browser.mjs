/** Headless Chrome checks shared by Fingerprint, Catalogue comparison and Replay report:
 * - keyboard focus after Start, Cancel, completion and an error;
 * - the candidate source files picker;
 * - refusals that name the catalogue over a limit, or the source files refused;
 * - one ID per element once every tab has been opened;
 * - 320 px width and an axe scan of the changed views.
 * Serves the static export in out/ (or SHELF_RENDER_ROOT). All inputs are made-up test content.
 * Every case runs even if an earlier one failed, so one run reports every failure.
 * The scan leaves out link-in-text-block: links in running text are marked by colour alone across
 * the whole site, which is a separate design change.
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

let assets = 'serve';
const held = [];
const wasmFile = path.join(outDir, 'wasm/tw_wasm.wasm');
const settleHeld = (ok) => { for (const res of held.splice(0)) if (!res.destroyed) { if (ok) res.end(fs.readFileSync(wasmFile)); else res.writeHead(503).end(); } };
const types = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  if (assets === 'hold' && route === '/wasm/tw_wasm.wasm') { held.push(res); return; }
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
    assets = 'serve'; settleHeld(false); await delay(50);
    await evaluate(`(()=>{const c=Array.from(${PANEL}.querySelectorAll('button')).find(b=>/^Cancel /.test(b.textContent));c?.click();document.activeElement.blur();})()`);
  };
  const scan = async (name) => {
    const found = await evaluate(`axe.run(${PANEL},{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice'],rules:{'link-in-text-block':{enabled:false}}}).then(r=>r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')))`);
    assert.deepEqual(found, [], 'axe: ' + name);
  };
  const fits = async (name) => {
    assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`), 'no sideways scroll: ' + name);
    assert.deepEqual(await evaluate(`Array.from(${PANEL}.querySelectorAll('.catalogue-file button,.catalogue-file p,.catalogue-file span,.catalogue-file li,[role="status"],[role="alert"]')).filter(n=>n.getClientRects().length).filter(n=>{const r=n.getBoundingClientRect();return r.left<0||r.right>innerWidth;}).map(n=>n.textContent)`), [], 'inside the screen: ' + name);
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
      assets = 'hold';
      await evaluate(`${button(flow.start)}.focus()`); await press('Enter');
      for (let i = 0; i < 100 && !held.length; i++) await delay(50);
      assert(held.length, 'the job is waiting for the engine');
    };
    const finish = async (ok = true) => { assets = 'serve'; settleHeld(ok); await wait(ok ? `${PANEL}.querySelector('[role="status"]').textContent.startsWith(${JSON.stringify(flow.done)})` : `!!${PANEL}.querySelector('[role="alert"]')`); await delay(60); };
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
    assert.deepEqual(await picker(), refused); assert.deepEqual(await described(), [NAME, 'No files selected ' + BAD]);
    await pickSources([source, second]); assert.deepEqual(await picker(), both); assert.deepEqual(await described(), [NAME, '2 files selected']);
    await pickSources([source]); assert.deepEqual(await picker(), { ...none, shown: '1 file selected', list: [sizes[0]] });
    await pickSources([source]); assert.equal((await picker()).shown, '1 file selected');
    // Another field leaves the refusal in place; changing what is compared clears it.
    await pickSources([badName]); await select('#catalogue-extractionConfig', [extraction]);
    assert.deepEqual(await picker(), refused);
    await mode('catalogues'); await mode('sources'); assert.deepEqual(await picker(), none);
  });
  await check('Candidate source files: every file with a refused name is named', async () => {
    await mode('catalogues'); await mode('sources');
    await pickSources([badName, source, write('Upper.go', 'package main\n'), write('turn\u202earound.go', 'package main\n')]);
    assert.equal((await picker()).refusal, RULE('Not Allowed.go, Upper.go, turn\\u202earound.go'));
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
    assets = 'hold'; await evaluate(`${button(compare.start)}.click()`); for (let i = 0; i < 100 && !held.length; i++) await delay(50);
    assert.equal(await evaluate(`document.querySelector('#catalogue-sources-choose').disabled`), true);
    assets = 'serve'; settleHeld(true); await wait(`${PANEL}.querySelector('[role="status"]').textContent.startsWith('Report ready.')`);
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

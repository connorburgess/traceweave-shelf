/** Headless Chrome checks for batch B1 of the Shelf UX audit:
 * - N1: leaving a tab keeps its work (Compare text inputs and result; Catalogue comparison
 *   files, result and downloads), and a job still running when you leave is stopped, says so,
 *   and does not block another tab.
 * - N1b: manual activation in the tab bar (arrows move focus; Enter or Space selects).
 * - N3: each group is a tablist named by its label, the Shelf tab's name includes the card
 *   count, and document.title follows the tab.
 * - N5: the count badge appearing does not move the other tabs.
 * Serves the static export in out/. All inputs are made-up test content.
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
const outDir = path.join(root, 'out');
const evidence = process.env.TAB_STATE_EVIDENCE_DIR || null;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-tab-state-'));
const downloads = path.join(tmp, 'downloads');
fs.mkdirSync(downloads);

// Made-up Go source and the catalogues and expected body the pinned engine produces for it.
const source = path.join(tmp, 'case.go');
fs.writeFileSync(source, 'package main\nfunc Sum(a, b int) int { return a + b }\n');
const oracle = await engineOracle(root, tmp);
fs.writeFileSync(path.join(tmp, 'wasm.cjs'), ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/wasm.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
const configs = load(path.join(tmp, 'wasm.cjs'));
const extraction = path.join(tmp, 'extract.json');
const comparison = path.join(tmp, 'compare.json');
const reference = path.join(tmp, 'reference.json');
const candidate = path.join(tmp, 'candidate.json');
const expected = path.join(tmp, 'expected.body.json');
fs.writeFileSync(extraction, configs.getExtractionConfigJson('go-tokens'));
fs.writeFileSync(comparison, configs.getComparisonConfigJson('go-tokens'));
oracle.buildCatalogue(extraction, [['case.go', source]], reference);
oracle.buildCatalogue(extraction, [['case.go', source]], candidate);
oracle.compareBody(comparison, reference, candidate, expected);

let holdWasm = false;
const held = [];
const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  if (holdWasm && route === '/wasm/tw_wasm.wasm') {
    held.push(res);
    return;
  }
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = cp.spawn(
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-default-apps',
    '--metrics-recording-only', '--use-mock-keychain', '--password-store=basic', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${tmp}/profile`,
    '--remote-debugging-port=0', 'about:blank',
  ],
  { stdio: 'ignore' },
);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;

try {
  let port;
  for (let i = 0; i < 300 && !port; i++) {
    try {
      const lines = fs.readFileSync(path.join(tmp, 'profile/DevToolsActivePort'), 'utf8').split('\n');
      if (lines[0] && lines[1]) port = lines; else await delay(100);
    } catch { await delay(100); }
  }
  assert(port, 'Chrome CDP readiness');
  ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let next = 0;
  const pending = new Map();
  const events = [];
  const exceptions = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params);
    else events.push(m);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (m, p = {}) => send(m, p, sessionId);
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const wait = async (expr) => {
    for (let i = 0; i < 200; i++) { if (await evaluate(expr)) return; await delay(100); }
    throw new Error('Timeout: ' + expr + '\n' + (await evaluate('document.body.innerText')));
  };
  const key = async (k) => {
    const vk = { Enter: 13, Tab: 9, ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35, ' ': 32 }[k] || 0;
    const code = k === ' ' ? 'Space' : k;
    const text = k === 'Enter' ? '\r' : k === ' ' ? ' ' : undefined;
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  };
  const shot = async (name) => {
    if (!evidence) return;
    await delay(150);
    const r = await call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(evidence, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  const panel = `document.querySelector('[role="tabpanel"]:not([hidden])')`;
  const selectedId = () => evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').id`);
  const openTab = async (id) => {
    await evaluate(`document.querySelector('#tab-${id}').click()`);
    await wait(`${panel}?.id === 'panel-${id}' && ${panel}.childElementCount > 0`);
  };
  const button = (label) => `Array.from(${panel}.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
  const panelText = () => evaluate(`${panel}.innerText`);
  const setText = (selector, value) => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const chooseFiles = async (selector, files) => {
    const doc = await call('DOM.getDocument');
    const node = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
    await call('DOM.setFileInputFiles', { nodeId: node.nodeId, files });
  };
  const waitDownload = async (name) => {
    for (let i = 0; i < 100; i++) {
      const begun = events.find((e) => e.method === 'Browser.downloadWillBegin' && e.params.suggestedFilename === name);
      if (begun && events.some((e) => e.method === 'Browser.downloadProgress' && e.params.guid === begun.params.guid && e.params.state === 'completed') && fs.existsSync(path.join(downloads, name))) return;
      await delay(100);
    }
    throw new Error('Download did not complete: ' + name);
  };
  // Accessible name as Chrome computes it, from the accessibility tree.
  const axName = async (selector) => {
    const doc = await call('DOM.getDocument');
    const node = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
    const { nodes } = await call('Accessibility.getPartialAXTree', { nodeId: node.nodeId, fetchRelatives: false });
    return nodes[0]?.name?.value ?? null;
  };

  await call('Page.enable');
  await call('Runtime.enable');
  await call('DOM.enable');
  await call('Accessibility.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  await call('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: origin + '/' });
  await wait(`document.readyState === 'complete' && document.querySelectorAll('[role="tab"]').length === 8`);
  await delay(300);
  const SITE_TITLE = 'Traceweave Shelf — Local Registration, Verification & Fingerprint Comparison';
  assert.equal(await evaluate(`document.querySelectorAll('title').length`), 1, 'one title element');
  const counts = { names: 0, keyboard: 0, title: 0, badge: 0, compare: 0, catalogue: 0, stopped: 0 };

  // N3: three tablists, each named by its visible group label and owning only tabs.
  const lists = await evaluate(`Array.from(document.querySelectorAll('[role="tablist"]')).map(l => ({
    label: l.getAttribute('aria-label'),
    shown: l.parentElement.querySelector('.nav-group-label').textContent.trim(),
    onlyTabs: Array.from(l.children).every(c => c.getAttribute('role') === 'tab'),
    tabs: l.children.length,
  }))`);
  assert.deepEqual(lists, [
    { label: 'Your records', shown: 'Your records', onlyTabs: true, tabs: 3 },
    { label: 'Find reuse', shown: 'Find reuse', onlyTabs: true, tabs: 3 },
    { label: 'Advanced', shown: 'Advanced', onlyTabs: true, tabs: 2 },
  ]);
  assert.equal(await axName('[role="tablist"]'), 'Your records');
  assert.equal(await axName('#tab-shelf'), 'Shelf', 'no cards: name is just the label');
  counts.names++;

  // N3: document.title per tab.
  assert.equal(await evaluate('document.title'), SITE_TITLE);
  await openTab('register');
  assert.equal(await evaluate('document.title'), 'Register · Traceweave Shelf');
  await openTab('catalogue-compare');
  assert.equal(await evaluate('document.title'), 'Catalogue comparison · Traceweave Shelf');
  await openTab('shelf');
  assert.equal(await evaluate('document.title'), SITE_TITLE);
  counts.title++;

  // N1b: arrows, Home and End move focus only; Enter and Space select.
  await evaluate(`document.querySelector('#tab-shelf').focus()`);
  await key('ArrowRight');
  assert.equal(await evaluate('document.activeElement.id'), 'tab-register');
  assert.equal(await selectedId(), 'tab-shelf', 'ArrowRight does not select');
  assert.equal(await evaluate(`${panel}.id`), 'panel-shelf');
  await key('ArrowRight');
  await key('ArrowRight');
  assert.equal(await evaluate('document.activeElement.id'), 'tab-compare', 'arrows cross from one group to the next');
  await key('End');
  assert.equal(await evaluate('document.activeElement.id'), 'tab-report-replay');
  await key('Home');
  assert.equal(await evaluate('document.activeElement.id'), 'tab-shelf');
  assert.equal(await selectedId(), 'tab-shelf', 'Home and End do not select');
  await key('ArrowLeft');
  assert.equal(await evaluate('document.activeElement.id'), 'tab-report-replay');
  await key('Enter');
  await wait(`${panel}?.id === 'panel-report-replay'`);
  assert.equal(await selectedId(), 'tab-report-replay');
  await key('Home');
  await key(' ');
  await wait(`${panel}?.id === 'panel-shelf'`);
  assert.equal(await selectedId(), 'tab-shelf');
  assert.equal(await evaluate(`document.querySelectorAll('[role="tab"][tabindex="0"]').length`), 1, 'one tab stop for the whole bar');
  counts.keyboard++;

  // N5: the count badge appearing does not move any tab. N3: the Shelf tab's name then includes the count.
  // Measured from the tab bar's left edge: on platforms with classic scrollbars the whole page
  // narrows when the cards make it scroll, which is not what N5 is about.
  const positions = () => evaluate(`(() => { const bar = document.querySelector('.nav-tabs').getBoundingClientRect().left; return Array.from(document.querySelectorAll('[role="tab"]')).map(t => Math.round(t.getBoundingClientRect().left - bar)); })()`);
  const before = await positions();
  await shot('badge-before');
  await evaluate(`Array.from(document.querySelectorAll('.landing button')).find(b => b.textContent.includes('explore sample cards')).click()`);
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);
  await wait(`document.querySelector('#tab-shelf .tab-count').textContent === '4'`);
  assert.deepEqual(await positions(), before, 'tab positions unchanged when the badge appears');
  await shot('badge-after');
  assert.equal(await axName('#tab-shelf'), 'Shelf, 4 cards');
  counts.badge++;
  counts.names++;

  // N1: Compare text keeps pasted text and its result after leaving and returning.
  const refText = 'The lighthouse keeper counted seven gulls on the north rail each morning,\nthen wrote the number in a small green ledger before breakfast.\n';
  const candText = 'Each morning the keeper counted seven gulls on the north rail,\nthen wrote the number in a small green ledger before breakfast.\n';
  await openTab('compare');
  await evaluate(`${button('Plain text')}.click()`);
  await setText('#cmp-ref', refText);
  await setText('#cmp-cand', candText);
  await evaluate(`${button('Run offline comparison')}.click()`);
  await wait(`${panel}.innerText.includes('bodySha256')`);
  const compareResult = await evaluate(`${panel}.querySelector('details')?.innerText ?? ''`);
  const compareShaBefore = (await evaluate(`${panel}.textContent`)).match(/bodySha256:\s*([0-9a-f]{64})/)?.[1];
  assert(compareShaBefore, 'Compare result shows a body digest');
  await openTab('register');
  await openTab('verify');
  await openTab('compare');
  assert.equal(await evaluate(`document.querySelector('#cmp-ref').value`), refText, 'reference text kept');
  assert.equal(await evaluate(`document.querySelector('#cmp-cand').value`), candText, 'candidate text kept');
  assert.equal((await evaluate(`${panel}.textContent`)).match(/bodySha256:\s*([0-9a-f]{64})/)?.[1], compareShaBefore, 'result kept');
  assert.equal(await evaluate(`${panel}.querySelector('details')?.innerText ?? ''`), compareResult);
  await shot('compare-after-return');
  counts.compare++;

  // N1: Catalogue comparison keeps its files, result and downloads after leaving, even when
  // another tab runs its own engine job in between.
  await openTab('catalogue-compare');
  await chooseFiles('#catalogue-comparisonConfig', [comparison]);
  await chooseFiles('#catalogue-reference', [reference]);
  await chooseFiles('#catalogue-candidate', [candidate]);
  await evaluate(`${button('Compare catalogue inputs')}.click()`);
  await wait(`${panel}.innerText.includes('Report ready. Inspect outcomes before using it.')`);
  const catalogueText = await panelText();
  await openTab('report-replay');
  await openTab('fingerprint');
  await chooseFiles('#fingerprint-files', [source]);
  await wait(`${panel}.innerText.includes('1 file(s) selected')`);
  await evaluate(`${button('Fingerprint files')}.click()`);
  await wait(`${panel}.innerText.includes('Catalogue ready. Review every entry')`);
  await openTab('catalogue-compare');
  assert.equal(await panelText(), catalogueText, 'catalogue comparison panel unchanged after returning');
  for (const name of ['compare.json', 'reference.json', 'candidate.json']) assert(catalogueText.includes(name), `${name} still selected`);
  await evaluate(`${button('Download report')}.click()`);
  await waitDownload('comparison.body.json');
  assert.deepEqual(fs.readFileSync(path.join(downloads, 'comparison.body.json')), fs.readFileSync(expected), 'download after returning is the exact body');
  await shot('catalogue-after-return');
  counts.catalogue++;

  // A job still running when the user leaves is stopped: the hidden tab does no more work, holds
  // no lease, and says what happened when the user comes back. Fresh page so the engine loads again.
  holdWasm = true;
  await call('Page.navigate', { url: origin + '/#catalogue-comparison' });
  await wait(`document.readyState === 'complete' && !!document.querySelector('#catalogue-reference')`);
  await delay(300);
  await chooseFiles('#catalogue-comparisonConfig', [comparison]);
  await chooseFiles('#catalogue-reference', [reference]);
  await chooseFiles('#catalogue-candidate', [candidate]);
  await evaluate(`${button('Compare catalogue inputs')}.click()`);
  for (let i = 0; i < 100 && !held.length; i++) await delay(50);
  assert(held.length, 'engine asset request held');
  assert(await evaluate(`!!${button('Cancel catalogue comparison')}`), 'job running');
  await openTab('fingerprint');
  holdWasm = false;
  for (const res of held.splice(0)) if (!res.destroyed) res.end(fs.readFileSync(path.join(outDir, 'wasm/tw_wasm.wasm')));
  // The lease is free: Fingerprint can start straight away.
  await chooseFiles('#fingerprint-files', [source]);
  await wait(`${panel}.innerText.includes('1 file(s) selected')`);
  await evaluate(`${button('Fingerprint files')}.click()`);
  await wait(`${panel}.innerText.includes('Catalogue ready. Review every entry')`);
  assert(!(await panelText()).includes('Another core job is active'));
  await openTab('catalogue-compare');
  const stoppedText = await panelText();
  assert(stoppedText.includes('Stopped when you left this tab.'), stoppedText);
  assert(stoppedText.includes('Stopped because you left this tab before it finished.'));
  assert(!stoppedText.includes('Report ready.'));
  assert.equal(await evaluate(`${button('Compare catalogue inputs')}.disabled`), false);
  await shot('catalogue-stopped');
  // Running it again works with the files still selected.
  await evaluate(`${button('Compare catalogue inputs')}.click()`);
  await wait(`${panel}.innerText.includes('Report ready. Inspect outcomes before using it.')`);
  counts.stopped++;

  assert.equal(exceptions.length, 0, `Runtime exceptions: ${JSON.stringify(exceptions)}`);
  console.log(JSON.stringify({ scope: 'loopback headless Chrome; static export; made-up inputs', counts }, null, 2));
} finally {
  ws?.close();
  const exited = chrome.exitCode !== null ? Promise.resolve() : new Promise((r) => chrome.once('exit', r));
  chrome.kill('SIGTERM');
  server.close();
  await Promise.race([exited, delay(5000)]);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch (error) { console.warn(`Could not remove ${tmp}: ${error.message}`); }
}

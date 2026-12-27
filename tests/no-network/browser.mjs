/** Once the page has loaded, nothing on it may use the network.
 * Loads the page, waits until it says it has loaded, cuts the network, then completes each flow:
 * sample cards, Compare text, How matching works, Fingerprint, Catalogue comparison, Replay, Register, Verify.
 * It records what reached the server and, through Chrome's own network events for the page and
 * its workers, also anything Chrome answered from its cache. Either one is a failure.
 * Serves the static export in out/ (or SHELF_RENDER_ROOT). Files are made up and the only key is the public test key.
 *
 * NETWORK_LIST=1 leaves the network on and only prints the requests by action (used for the before list).
 * NETWORK_ONLY=<words> runs, of the cases before the page has loaded, only those with these words in their name.
 * Not checked here: other browsers, physical devices. This is not a WEB.6 measurement.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { artifact, publicTestKey } from '../register-verify/fixture.mjs';
import { engineOracle } from '../support/engine-oracle.mjs';
import { readDownload } from '../support/wait-for-download.mjs';

const load = createRequire(import.meta.url);
const root = process.cwd();
const outDir = path.resolve(process.env.SHELF_RENDER_ROOT || path.join(root, 'out'));
const listOnly = process.env.NETWORK_LIST === '1', only = process.env.NETWORK_ONLY ?? '';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-no-network-'));
const inTmp = (name) => path.join(tmp, name);
const write = (name, data) => { fs.writeFileSync(inTmp(name), data); return inTmp(name); };
const downloads = inTmp('downloads'); fs.mkdirSync(downloads);

// Expected bytes, made by the same pinned engine under Node (or the native CLI).
const oracle = await engineOracle(root, tmp);
const goConfig = path.join(root, 'public/testing-fixtures/config/config-go.json');
const comparisonConfig = path.join(root, 'public/testing-fixtures/config/comparison-config.json');
const referenceSource = write('ref.go', 'package a\n\nfunc Total(items []int) int {\n\tsum := 0\n\tfor _, item := range items {\n\t\tsum += item\n\t}\n\treturn sum\n}\n');
const candidateSource = write('cand.go', 'package b\n\nfunc Add(values []int) int {\n\tout := 0\n\tfor _, value := range values {\n\t\tout += value\n\t}\n\treturn out\n}\n');
const reference = inTmp('ref.catalogue.json'), candidate = inTmp('cand.catalogue.json'), body = inTmp('expected.body.json');
oracle.buildCatalogue(goConfig, [['ref.go', referenceSource]], reference);
oracle.buildCatalogue(goConfig, [['cand.go', candidateSource]], candidate);
oracle.compareBody(comparisonConfig, reference, candidate, body);
const testKey = publicTestKey();
const crypt = load(write('crypto.cjs', ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/crypto.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText));
const { bundle } = await crypt.createSignedRegistrationBundle({ subjectName: 'note.txt', artifactBytes: new Uint8Array(artifact), contentKind: 'text', key: testKey });
const record = write('note.bundle.json', JSON.stringify(bundle)), original = write('note.txt', artifact);

let action = 'page load', online = true, engine = 'serve', picture = 'serve', font = 'serve';
const seen = []; // {action, via, url}
const held = []; // {res, body}: requests left without an answer, or with half of one
// A valid module that asks for an import ("a"."b", a function). The engine never does.
const importingModule = Buffer.from('0061736d01000000010401600000020701016101620000', 'hex');
const types = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  seen.push({ action, via: 'server', url: route });
  // "Offline": the attempt is recorded, then the connection is cut without an answer.
  if (!online) { res.destroy(); return; }
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  if (route === '/wasm/tw_wasm.wasm') {
    const body = fs.readFileSync(file);
    if (engine === 'hold') { held.push({ res, body }); return; }
    if (engine === 'late') { setTimeout(() => { if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(body); }, 4500); return; }
    if (engine === 'half') { res.writeHead(200, { 'Content-Type': 'application/wasm', 'Content-Length': body.length }); res.write(body.subarray(0, body.length >> 1)); held.push({ res, body: body.subarray(body.length >> 1) }); return; }
    if (engine === 'slow') { // About five seconds, never silent for long.
      const size = Math.ceil(body.length / 12); let sent = 0; res.writeHead(200, { 'Content-Type': 'application/wasm', 'Content-Length': body.length });
      const more = () => { if (res.destroyed) return; res.write(body.subarray(sent, sent += size)); if (sent < body.length) setTimeout(more, 400); else res.end(); }; more(); return;
    }
    if (engine === 'fail') { res.writeHead(503).end(); return; }
    if (engine === 'error with a good body') { res.writeHead(503, { 'Content-Type': 'application/wasm' }).end(body); return; }
    if (engine === 'asks for an import') { res.writeHead(200, { 'Content-Type': 'application/wasm' }).end(importingModule); return; }
  }
  if (route === '/card-art/specimen-audio.jpg' && picture !== 'serve') { if (picture === 'hold') held.push({ res, body: fs.readFileSync(file) }); else res.writeHead(503).end(); return; }
  if (/ibm-plex-sans-latin-400.*woff2$/.test(route) && font === 'hold') { held.push({ res, body: fs.readFileSync(file) }); return; }
  // The same freshness headers the live site sends.
  res.setHeader('Cache-Control', route.startsWith('/_next/static/') ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate');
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
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
  let workers = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.reject(Error(JSON.stringify(m.error))); else p.resolve(m.result); return; }
    events.push(m);
    if (m.method === 'Network.requestWillBeSent' && !/^(blob|data):/.test(m.params.request.url)) seen.push({ action, via: 'Chrome', url: m.params.request.url.replace(origin, '') });
    // Workers wait here until their network events are on, so their first request is seen too.
    if (m.method === 'Target.attachedToTarget' && m.params.waitingForDebugger) {
      const id = m.params.sessionId;
      if (m.params.targetInfo.type === 'worker') workers++;
      void Promise.allSettled([send('Network.enable', {}, id), send('Target.setAutoAttach', autoAttach, id), send('Runtime.runIfWaitingForDebugger', {}, id)]);
    }
  };
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  /** Opens the site in its own browser context: no cache, storage or earlier page to help it. */
  const openPage = async ({ hash = '', init = '', width = 1280, complete = true } = {}) => {
    const { browserContextId } = await send('Target.createBrowserContext');
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true, browserContextId });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const call = (m, p) => send(m, p, sessionId);
    const evaluate = async (expression) => {
      const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    };
    const wait = async (expression, tries = 100) => {
      for (let i = 0; i < tries; i++) { if (await evaluate(expression)) return; await delay(50); }
      throw Error('Timed out: ' + expression + '; the page says: ' + await evaluate(`Array.from(document.querySelectorAll('[role="alert"],[role="tabpanel"]:not([hidden]) [role="status"]')).map(e=>e.textContent).join(' | ')`));
    };
    await call('Page.enable'); await call('Runtime.enable'); await call('Network.enable'); await call('Target.setAutoAttach', autoAttach); await call('Page.bringToFront');
    await call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    // The public test key only; the page may not make a new one.
    await call('Page.addScriptToEvaluateOnNewDocument', { source: `if(location.origin===${JSON.stringify(origin)}){crypto.subtle.generateKey=()=>{throw Error('TEST: new key generation forbidden')};localStorage.setItem('tw_shelf_keys_v1',${JSON.stringify(JSON.stringify([testKey]))});${init}}` });
    await call('Page.navigate', { url: origin + '/' + hash });
    await wait(`${complete ? `document.readyState==='complete'&&` : ''}Object.keys(document.querySelector('[role="tab"]')??{}).some(k=>k.startsWith('__reactProps'))`); // React has taken over: earlier clicks are lost.
    const PANEL = `document.querySelector('[role="tabpanel"]:not([hidden])')`;
    const button = (label) => `Array.from(document.querySelectorAll('[role="tabpanel"]:not([hidden]) button,[role="dialog"] button,.local-strip button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.hidden)`;
    return {
      call, evaluate, wait, button, PANEL,
      close: () => send('Target.disposeBrowserContext', { browserContextId }),
      state: () => evaluate(`document.querySelector('[data-page-load]')?.dataset.pageLoad??null`),
      open: async (tab) => { await evaluate(`document.querySelector('#tab-${tab}').click()`); await wait(`!document.querySelector('#panel-${tab}').hidden`); },
      click: async (label) => { await wait(`!!${button(label)}&&!${button(label)}.disabled`); await evaluate(`${button(label)}.click()`); },
      text: async (value) => wait(`${PANEL}.innerText.includes(${JSON.stringify(value)})`),
      type: (selector, value) => evaluate(`(()=>{const e=${PANEL}.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));})()`),
      select: async (selector, files) => {
        await wait(`!!document.querySelector(${JSON.stringify(selector)})`); // A tab opened by its address appears a moment after the page.
        const doc = await call('DOM.getDocument');
        const { nodeId } = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
        await call('DOM.setFileInputFiles', { nodeId, files }); await delay(100);
      },
    };
  };
  const requestsOf = (name) => [...new Set(seen.filter((r) => r.action === name).map((r) => r.url))];
  const step = async (name, fn) => {
    if (only) return;
    action = name;
    try {
      await fn(); await delay(250);
      if (!listOnly) assert.deepEqual(requestsOf(name), [], 'requests made');
      passed.push(name);
    } catch (error) { failures.push(`${name}: ${error.message.split('\n').filter(Boolean).slice(0, 12).join(' ')}`); }
    if (listOnly) console.log(`${name}: ${JSON.stringify(requestsOf(name))}`);
  };

  const page = await openPage();
  // A build that does not say when it has loaded gets two quiet seconds instead.
  const saysLoaded = await page.state() !== null;
  if (!saysLoaded) { let count = -1; while (count !== seen.length) { count = seen.length; await delay(2000); } }
  else await page.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`, 600);
  if (listOnly) console.log(`page load: ${JSON.stringify(requestsOf('page load'))}`);
  online = listOnly;

  await step('Open every tab, the Keys & Backup drawer and the other theme', async () => {
    for (const tab of ['register', 'verify', 'compare', 'testing', 'fingerprint', 'catalogue-compare', 'report-replay', 'shelf']) await page.open(tab);
    await page.evaluate(`document.querySelector('.header-actions button[aria-haspopup="dialog"]').click()`); await page.wait(`!!document.querySelector('[role="dialog"]')`);
    await page.evaluate(`document.querySelector('[aria-label="Close drawer"]').click()`);
    await page.evaluate(`document.querySelector('.header-actions button[aria-label^="Switch to"]').click()`);
  });
  await step('Compare text', async () => {
    await page.open('compare'); await page.click('Try a sample'); await page.click('Run offline comparison');
    await page.wait(`!!${page.PANEL}.querySelector('#cmp-highlight-mode')`);
  });
  await step('Compare text: type words in other alphabets', async () => {
    await page.type('#cmp-ref', 'Ελληνικά, Кириллица, Tiếng Việt, Łódź, ӁҐ'); await page.type('#cmp-cand', 'Ελληνικά, Кириллица, Tiếng Việt, Łódź, ӁҐ'); await page.evaluate(`document.fonts.ready.then(()=>true)`);
  });
  await step('How matching works', async () => {
    await page.open('testing'); await page.text('native body digest reproduced');
    await page.evaluate(`Array.from(${page.PANEL}.querySelectorAll('button')).find(b=>b.textContent.startsWith('D2 ')).click()`);
    await page.wait(`${page.PANEL}.innerText.includes('native body digest reproduced')&&Array.from(${page.PANEL}.querySelectorAll('h2')).some(h=>h.textContent.startsWith('D2 '))`);
    await page.click('Reformat current input'); await page.text('reformat applied'); await page.text('Live browser result updated.');
  });
  await step('How matching works: download the example file list', async () => {
    events.length = 0; await page.open('testing'); await page.evaluate(`Array.from(${page.PANEL}.querySelectorAll('a[download]')).find(a=>a.textContent==='Download the example file list').click()`);
    assert.equal(await readDownload(events, downloads, 'provenance.json'), fs.readFileSync(path.join(root, 'public/testing-fixtures/provenance.json'), 'utf8'), 'the list is byte for byte the shipped one');
  });
  await step('Fingerprint', async () => {
    await page.open('fingerprint'); await page.select('#fingerprint-files', [referenceSource]); await page.click('Fingerprint files'); await page.text('Catalogue ready');
    await page.click('Download catalogue'); assert.equal(await readDownload(events, downloads, 'ref.go.go-tokens.catalogue.json'), fs.readFileSync(reference, 'utf8'), 'the catalogue is byte for byte the expected one');
  });
  await step('Catalogue comparison: choose a Go reference catalogue', async () => {
    await page.open('catalogue-compare'); await page.select('#catalogue-reference', [reference]); await page.text('Using Shelf’s comparison configuration');
  });
  await step('Catalogue comparison: two catalogues', async () => {
    await page.select('#catalogue-candidate', [candidate]); await page.click('Compare catalogue inputs'); await page.text('Report ready.');
    await page.click('Download report');
    assert.equal(await readDownload(events, downloads, 'comparison.body.json'), fs.readFileSync(body, 'utf8'), 'the report is byte for byte the expected one');
  });
  await step('Catalogue comparison: catalogue and source files', async () => {
    await page.type('#catalogue-path', 'sources'); await page.select('#catalogue-reference', [reference]); await page.select('#catalogue-extractionConfig', [goConfig]); await page.select('#catalogue-sources', [candidateSource]);
    await page.click('Compare catalogue inputs'); await page.text('Report ready.');
  });
  for (const tab of ['catalogue-compare', 'report-replay']) await step(`Download the Go comparison settings (${tab})`, async () => {
    fs.rmSync(path.join(downloads, 'comparison-config.json'), { force: true }); events.length = 0;
    await page.open(tab); await page.evaluate(`${page.PANEL}.querySelector('a[download="comparison-config.json"]').click()`);
    assert.equal(await readDownload(events, downloads, 'comparison-config.json'), fs.readFileSync(comparisonConfig, 'utf8'), 'the settings file is byte for byte the shipped one');
  });
  await step('Replay report', async () => {
    await page.open('report-replay');
    for (const [key, file] of [['loaded', body], ['config', comparisonConfig], ['reference', reference], ['candidate', candidate]]) await page.select(`#replay-${key}`, [file]);
    await page.click('Replay comparison'); await page.text('Reproduced: these files give exactly the same report');
  });
  await step('Verify registration', async () => {
    await page.open('verify'); await page.select('#panel-verify input[accept=".json,application/json"]', [record]); await page.select('#panel-verify input[type="file"]:not([accept])', [original]);
    await page.click('Verify record'); await page.text('Exact bytes match');
  });
  await step('Shelf: load the sample cards', async () => {
    await page.open('shelf'); await page.evaluate(`Array.from(${page.PANEL}.querySelectorAll('button')).find(b=>b.textContent.trim()==='explore sample cards').click()`);
    await page.wait(`document.querySelectorAll('.specimen-img').length>=4&&Array.from(document.querySelectorAll('.specimen-img')).every(i=>i.complete&&i.naturalWidth>0)`);
  });
  await step('Register', async () => {
    await page.open('register'); await page.select('#panel-register input[type=file]', [original]); await page.wait(`document.querySelector('#reg-subject').value==='note.txt'`);
    await page.click('Sign & save to Shelf'); await page.text('Saved to your Shelf'); await page.click('View on Shelf'); await page.wait(`!!document.querySelector('.specimen-img')`);
  });
  await page.close();
  if (!workers && !only) failures.push('No job ran in a worker');

  if (!listOnly && !saysLoaded) failures.push('The page never says it has loaded, so what happens before that cannot be checked');
  else if (!listOnly) {
    // ---- Before the page has loaded: waiting, cancelling, failing, trying again ----
    const load = async (name, mode, fn, { picture: pictureMode = 'serve', font: fontMode = 'serve', ...options } = {}) => {
      if (!name.includes(only)) return;
      action = name; online = true; engine = mode; picture = pictureMode; font = fontMode; workers = 0;
      let early;
      try { early = await openPage(options); await fn(early); passed.push(name); } catch (error) { failures.push(`${name}: ${error.message.split('\n').filter(Boolean).slice(0, 12).join(' ')}`); }
      recover(); for (const { res } of held.splice(0)) res.destroy();
      await early?.close();
    };
    /** The connection works again for new requests. Those already held stay dead. */
    const recover = () => { engine = picture = font = 'serve'; };
    /** The held requests get their answer after all. */
    const release = () => { recover(); for (const { res, body } of held.splice(0)) res.end(body); };
    const reaches = (p, state) => p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad===${JSON.stringify(state)}`);
    const start = async (p) => { await p.open('compare'); await p.click('Try a sample'); await p.click('Run offline comparison'); };
    const finished = (p) => p.wait(`!!${p.PANEL}.querySelector('#cmp-highlight-mode')`);
    const engineRequests = () => seen.filter((r) => r.action === action && r.via === 'server' && r.url === '/wasm/tw_wasm.wasm').length;
    await load('A job started while the engine is loading waits, then completes', 'hold', async (p) => {
      assert.equal(await p.state(), 'loading');
      await start(p); await p.text('Waiting for the engine to load'); assert.equal(workers, 0, 'no worker yet');
      release(); await finished(p); await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`);
      assert.equal(engineRequests(), 1, 'the page and the job share one request');
    });
    await load('A job cancelled while the engine is loading never starts', 'hold', async (p) => {
      await start(p); await p.text('Waiting for the engine to load'); await p.click('Cancel comparison');
      release(); await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`); await delay(300);
      assert.equal(workers, 0); assert.equal(await p.evaluate(`!!${p.PANEL}.querySelector('#cmp-highlight-mode')`), false);
      await p.click('Run offline comparison'); await finished(p);
    });
    await load('A failed load is shown, stops the job with a reason, and Try again repairs it', 'fail', async (p) => {
      await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='failed'`);
      await start(p); await p.text('the engine did not load'); assert.equal(workers, 0);
      await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='failed'`);
      engine = 'serve'; await p.evaluate(`${p.button('Try again')}.focus()`); await p.click('Try again'); await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`);
      assert.equal(await p.evaluate(`document.activeElement===document.querySelector('[data-page-load]')`), true, 'focus stays by the message');
      online = false; await p.click('Run offline comparison'); await finished(p);
    });
    await load('Starting a job after a failed load also tries again', 'fail', async (p) => {
      await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='failed'`);
      engine = 'serve'; await start(p); await finished(p); await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`);
    });
    await load('Cancel ends the running worker', 'serve', async (p) => {
      await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`);
      // The worker never gets its input, so it is still there to cancel.
      await p.evaluate(`Worker.prototype.postMessage=function(){}`);
      const from = events.length; await start(p);
      const target = (method) => events.slice(from).filter((e) => e.method === method);
      for (let i = 0; i < 100 && !target('Target.attachedToTarget').length; i++) await delay(50);
      const id = target('Target.attachedToTarget')[0]?.params.sessionId; assert(id, 'a worker is running');
      assert.equal(target('Target.detachedFromTarget').length, 0, 'and has not ended');
      await p.click('Cancel comparison');
      for (let i = 0; i < 100 && !target('Target.detachedFromTarget').some((e) => e.params.sessionId === id); i++) await delay(50);
      assert(target('Target.detachedFromTarget').some((e) => e.params.sessionId === id), 'the worker is gone, and its engine memory with it');
    });

    // ---- Every flow, in a tab opened directly while the engine is on its way ----
    const files = async (p, chosen) => { for (const [selector, file] of chosen) await p.select(selector, [file]); };
    const flows = [
      { name: 'Compare text', hash: '#compare', prepare: (p) => p.click('Try a sample'), start: (p) => p.click('Run offline comparison'), cancel: 'Cancel comparison', done: finished },
      // This tab starts by itself. A cancelled comparison starts again with the example.
      { name: 'How matching works', hash: '#how-matching-works', start: () => {}, again: (p) => p.click('Retry / reset recipe'), cancel: 'Cancel live comparison', done: (p) => p.text('native body digest reproduced') },
      { name: 'How matching works, named operation', hash: '#how-matching-works', prepare: (p) => p.click('Cancel live comparison'), start: (p) => p.click('Reformat current input'), cancel: 'Cancel live comparison', done: async (p) => { await p.text('reformat applied'); await p.text('Live browser result updated.'); } },
      { name: 'Fingerprint', hash: '#fingerprint', prepare: (p) => files(p, [['#fingerprint-files', referenceSource]]), start: (p) => p.click('Fingerprint files'), cancel: 'Cancel fingerprinting', done: (p) => p.text('Catalogue ready') },
      { name: 'Catalogue comparison', hash: '#catalogue-comparison', prepare: (p) => files(p, [['#catalogue-reference', reference], ['#catalogue-candidate', candidate]]), start: (p) => p.click('Compare catalogue inputs'), cancel: 'Cancel catalogue comparison', done: (p) => p.text('Report ready.') },
      { name: 'Replay report', hash: '#replay-report', prepare: (p) => files(p, [['#replay-loaded', body], ['#replay-config', comparisonConfig], ['#replay-reference', reference], ['#replay-candidate', candidate]]), start: (p) => p.click('Replay comparison'), cancel: 'Cancel replay', done: (p) => p.text('Reproduced: these files give exactly the same report') },
      { name: 'Verify registration', hash: '#verify', prepare: (p) => files(p, [['#panel-verify input[accept=".json,application/json"]', record], ['#panel-verify input[type="file"]:not([accept])', original]]), start: (p) => p.click('Verify record'), cancel: 'Cancel verification', done: (p) => p.text('Exact bytes match') },
      { name: 'Register', hash: '#register', prepare: async (p) => { await files(p, [['#panel-register input[type=file]', original]]); await p.wait(`document.querySelector('#reg-subject').value==='note.txt'`); }, start: (p) => p.click('Sign & save to Shelf'), done: (p) => p.text('Saved to your Shelf') },
      { name: 'Sample cards', hash: '#shelf', start: (p) => p.evaluate(`Array.from(${p.PANEL}.querySelectorAll('button')).find(b=>b.textContent.trim()==='explore sample cards').click()`), done: (p) => p.wait(`document.querySelectorAll('.specimen-img').length>=4`) },
    ];
    for (const flow of flows) {
      await load(`${flow.name}: opened directly, started while the engine is loading, completes`, 'hold', async (p) => {
        let said = false;
        await flow.prepare?.(p); await flow.start(p); if (flow.cancel) for (let i = 0; i < 40 && !said; i++) { said = await p.evaluate(`${p.PANEL}.innerText.includes('Waiting for the engine to load')`); await delay(50); } else await delay(300);
        release(); await flow.done(p); await reaches(p, 'ready');
        if (flow.cancel) assert(said, 'the job says it is waiting');
      }, { hash: flow.hash });
      // Register and the sample cards have no Cancel; the time limit is their way out (below).
      if (flow.cancel) await load(`${flow.name}: cancelled while the engine request has stalled, starting again recovers`, 'hold', async (p) => {
        await flow.prepare?.(p); await flow.start(p); await p.text('Waiting for the engine to load'); await p.click(flow.cancel);
        await p.wait(`${p.PANEL}.innerText.includes('Cancelled.')`); recover();
        await delay(200); assert.equal(workers, 0, 'the cancelled job started no worker');
        // A silent request is replaced after three seconds.
        await (flow.again ?? flow.start)(p); await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`, 300); await flow.done(p);
        // An applied operation is followed by a comparison of its result.
        assert.equal(workers, flow.name.endsWith('operation') ? 2 : 1, 'only the second job ran');
      }, { hash: flow.hash });
    }

    // The workers never get their input, so each job is still at work when the page is looked at.
    for (const flow of flows.filter((flow) => flow.cancel)) await load(`${flow.name}: once the engine has arrived, a working job no longer says it is waiting`, 'hold', async (p) => {
      await flow.prepare?.(p); await flow.start(p); await p.text('Waiting for the engine to load');
      await p.evaluate(`Worker.prototype.postMessage=function(){}`); release(); await reaches(p, 'ready');
      await p.text('The engine has loaded. Working…'); assert.equal(await p.evaluate(`${p.PANEL}.innerText.includes('Waiting for the engine')`), false);
    }, { hash: flow.hash });
    await load('How matching works: edits while the engine is arriving slowly do not restart its download', 'slow', async (p) => {
      for (let i = 0; i < 4; i++) { await p.text('Waiting for the engine to load'); await p.type('#testing-copy', `package main\nfunc edit${i}(a int) int { return a+${i} }\n`); await delay(700); }
      await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`, 300); await p.text('Live browser result updated.');
      assert.equal(engineRequests(), 1);
    }, { hash: '#how-matching-works' });
    await load('Compare text: cancelled after half the engine arrived and nothing more, starting again recovers', 'half', async (p) => {
      await start(p); await p.text('Waiting for the engine to load'); await p.click('Cancel comparison'); recover();
      await p.click('Run offline comparison'); await p.wait(`document.querySelector('[data-page-load]').dataset.pageLoad==='ready'`, 300); await finished(p);
      assert.equal(engineRequests(), 2);
    });

    await load('Compare text: an engine that takes about five seconds to answer still arrives when the job is cancelled and restarted again and again', 'late', async (p) => {
      await start(p);
      // The first request is replaced after three silent seconds. The second is allowed six, so it gets its answer.
      for (let i = 0; i < 40 && await p.state() !== 'ready'; i++) {
        await p.evaluate(`${p.button('Cancel comparison')}?.click()`); await delay(100);
        await p.evaluate(`${p.button('Run offline comparison')}?.click()`); await delay(400);
      }
      await reaches(p, 'ready'); await finished(p); assert.equal(engineRequests(), 2);
    });

    // ---- Before the keys and cards kept in this browser are read ----
    // Made up: two keys, two cards, one more trusted key. Nothing done early may change any of it.
    const oldKey = { ...testKey, keyid: 'a'.repeat(16), keySha256: 'a'.repeat(64), label: 'MADE-UP RETIRED KEY', status: 'retired' };
    const madeUpCard = (n) => ({ id: `made-up-${n}`, twRef: `tw1-made-up-${n}`, title: `Made-up work ${n}`, subjectName: 'note.txt', mediaCategory: 'writing', contentKind: 'text', artifactSha256: String(n).repeat(64), artifactBytes: 42, keyid: testKey.keyid, keySha256: testKey.keySha256, registeredAt: '2026-01-01T00:00:00Z', timeStatus: 'signed-only', bundle, renderedText: 'Made up.' });
    const stored = { tw_shelf_keys_v1: JSON.stringify([testKey, oldKey]), tw_shelf_cards_v1: JSON.stringify([madeUpCard(1), madeUpCard(2)]), tw_shelf_trusted_keys_v1: JSON.stringify(['b'.repeat(64)]), tw_shelf_lookback_days_v1: '45' };
    // Here a new key can be made, as in a real browser: one that replaces the stored keys is the fault looked for.
    const seeded = `delete crypto.subtle.generateKey;for(const [k,v] of Object.entries(${JSON.stringify(stored)}))localStorage.setItem(k,v);`;
    // Holds the callback that reads storage (the one that also reads data-theme) until __read() is called.
    const holdRead = `{const then=Promise.prototype.then;Promise.prototype.then=function(ok,...rest){if(window.__read||typeof ok!=='function'||!ok.toString().includes('data-theme'))return then.call(this,ok,...rest);let go;const gate=new Promise(r=>{go=r});window.__read=()=>go();return then.call(this,v=>then.call(gate,()=>ok(v)));};}`;
    /** What is stored now: which of the made-up items are no longer exactly as they were, and the cards added to them. */
    const storage = async (p) => {
      const now = await p.evaluate(`Object.fromEntries(${JSON.stringify(Object.keys(stored))}.map(k=>[k,localStorage.getItem(k)]))`);
      const cards = JSON.parse(now.tw_shelf_cards_v1), added = cards.filter((c) => !c.id.startsWith('made-up-'));
      now.tw_shelf_cards_v1 = JSON.stringify(cards.filter((c) => !added.includes(c)));
      return { changed: Object.keys(stored).filter((k) => now[k] !== stored[k]), added };
    };
    const untouched = async (p) => assert.deepEqual(await storage(p), { changed: [], added: [] }, 'what was stored has been replaced');
    /** The cards added since, once everything that was there is found unchanged. */
    const addedCards = async (p) => { const { changed, added } = await storage(p); assert.deepEqual(changed, [], 'what was stored has been replaced'); return added; };
    const early = { init: seeded + holdRead };
    const READING = 'Reading the keys and cards kept in this browser…';
    const samplesButton = `Array.from(document.querySelectorAll('.landing button')).find(b=>/sample cards/.test(b.textContent))`;
    await load('Stored data: clicking the sample cards from the first moment the page takes a click replaces nothing', 'serve', async (p) => {
      await p.wait(`document.querySelectorAll('[data-card-id]').length>=2`); await reaches(p, 'ready'); await delay(500);
      assert(await p.evaluate('window.__clicks>0'), 'the button was clicked'); await addedCards(p);
    }, { init: `${seeded}{window.__clicks=0;const c=new MessageChannel(),end=performance.now()+5000;c.port1.onmessage=()=>{const b=${samplesButton};if(b&&Object.keys(b).some(k=>k.startsWith('__reactProps'))){b.click();window.__clicks++;}if((b||!window.__clicks)&&performance.now()<end)c.port2.postMessage(0);};c.port2.postMessage(0);}` });
    await load('Stored data: the sample cards wait until it is read', 'serve', async (p) => {
      await p.wait(`typeof window.__read==='function'`); // The page starts to read a moment after it takes clicks; from then on reading is held.
      await p.evaluate(`${samplesButton}.click()`); await reaches(p, 'ready'); await delay(500);
      await untouched(p); assert.equal(await p.evaluate(`${samplesButton}.disabled`), true);
      await p.evaluate('window.__read()'); await p.wait(`document.querySelectorAll('[data-card-id]').length===2`);
      await p.click('Load sample cards'); await p.wait(`document.querySelectorAll('[data-card-id]').length===6`);
      const added = await addedCards(p); assert.equal(added.length, 4); assert(added.every((c) => c.isSample && c.keyid === testKey.keyid), 'signed with the stored key');
    }, early);
    await load('Stored data: Register and Verify wait until it is read', 'serve', async (p) => {
      const file = '#panel-register input[type=file]';
      await p.open('register'); await delay(100);
      if (await p.evaluate(`!!document.querySelector('${file}')`)) { await p.select(file, [original]); await p.wait(`document.querySelector('#reg-subject').value==='note.txt'`); await p.click('Sign & save to Shelf'); await p.text('Saved to your Shelf'); }
      await untouched(p); await p.text(READING);
      await p.open('verify'); await p.text(READING);
      await p.evaluate('window.__read()'); await p.wait(`!!document.querySelector('#panel-verify input[type=file]')`); await p.open('register');
      await p.select(file, [original]); await p.wait(`document.querySelector('#reg-subject').value==='note.txt'`); await p.click('Sign & save to Shelf'); await p.text('Saved to your Shelf');
      const added = await addedCards(p); assert.equal(added.length, 1); assert.equal(added[0].keyid, testKey.keyid);
    }, early);
    await load('Stored data: Keys & Backup opens once it is read', 'serve', async (p) => {
      const opener = `document.querySelector('.header-actions button[aria-haspopup="dialog"]')`, dialog = `document.querySelector('[role="dialog"]')`;
      await p.evaluate(`${opener}.focus();${opener}.click()`); await delay(100);
      if (await p.evaluate(`!!${dialog}`)) { await p.click('Generate key'); await p.wait(`${dialog}.innerText.includes('New signing key saved')`); }
      await untouched(p); assert.equal(await p.evaluate(`!!${dialog}`), false); assert.equal(await p.evaluate(`${opener}.getAttribute('aria-expanded')`), 'false', 'not said to be open before it is');
      await p.evaluate('window.__read()'); await p.wait(`!!${dialog}`); assert.equal(await p.evaluate(`${opener}.getAttribute('aria-expanded')`), 'true'); assert.equal(await p.evaluate(`${dialog}.innerText.toLowerCase().includes('your signing keys (2)')`), true);
      await p.evaluate(`${dialog}.querySelector('[aria-label="Close drawer"]').click()`); assert.equal(await p.evaluate(`document.activeElement===${opener}`), true, 'focus goes back to the button');
      await untouched(p);
    }, early);

    // ---- Files that never arrive. The page's own waits of ten seconds and more run sixty times as fast. ----
    const quick = { init: `{const real=window.setTimeout;window.setTimeout=(fn,ms,...rest)=>real(fn,ms>=10000?ms/60:ms,...rest);}` };
    for (const [mode, what] of [['hold', 'no answer'], ['half', 'half the file']]) await load(`The engine request stalls (${what}): the waiting job ends with the reason and Try again repairs it`, mode, async (p) => {
      await start(p); await p.text('the engine did not load'); await reaches(p, 'failed');
      recover(); await p.click('Try again'); await reaches(p, 'ready');
      online = false; await p.click('Run offline comparison'); await finished(p);
    }, quick);
    await load('The engine request stalls while registering: the form keeps its file and signing again works', 'hold', async (p) => {
      const register = flows.find((flow) => flow.name === 'Register');
      await register.prepare(p); await register.start(p); await p.text('the engine did not load');
      recover(); await register.start(p); await register.done(p); await reaches(p, 'ready');
    }, { ...quick, hash: '#register' });
    const pictureLine = 'Some card pictures did not load. Everything else works.';
    for (const [mode, what] of [['fail', 'fails'], ['hold', 'never arrives']]) await load(`One card picture ${what}: the page says so, jobs work, and Try again repairs it`, 'serve', async (p) => {
      await start(p); await finished(p); await p.open('testing'); await p.text('native body digest reproduced');
      await p.wait(`document.querySelector('[data-page-load]').innerText.includes(${JSON.stringify(pictureLine)})`);
      recover(); await p.click('Try again'); await reaches(p, 'ready');
      online = false; await p.open('shelf'); await p.wait(`Array.from(${p.PANEL}.querySelectorAll('img')).every(i=>i.naturalWidth>0)&&${p.PANEL}.querySelectorAll('img[src^="/card-art/"]').length===4`);
    }, { ...quick, picture: mode, complete: false });
    await load('A stalled card picture on screen: Try again asks for it anew and shows it', 'serve', async (p) => {
      await reaches(p, 'pictures-missing'); recover(); await p.click('Try again'); await reaches(p, 'ready');
      online = false; await p.wait(`Array.from(${p.PANEL}.querySelectorAll('img')).every(i=>i.naturalWidth>0)&&${p.PANEL}.querySelectorAll('img[src^="/card-art/"]').length===4`);
    }, { ...quick, picture: 'hold', complete: false });
    await load('While only a picture is missing, the page is not "loaded" and a job does not say it waits for the engine', 'serve', async (p) => {
      for (let i = 0; i < 100 && !held.length; i++) await delay(50);
      assert(held.length, 'the picture was asked for'); await delay(500); assert.equal(await p.state(), 'loading');
      await p.evaluate(`window.__said='';new MutationObserver(()=>{window.__said+=document.querySelector('main').textContent}).observe(document.querySelector('main'),{subtree:true,childList:true,characterData:true})`);
      await start(p); await finished(p); assert.equal(await p.evaluate(`window.__said.includes('Waiting for the engine')`), false);
      release(); await reaches(p, 'ready');
    }, { picture: 'hold', complete: false });
    await load('A font that never arrives holds back neither the engine nor "loaded" for good', 'serve', async (p) => {
      await reaches(p, 'ready'); online = false; await start(p); await finished(p);
    }, { ...quick, font: 'hold', complete: false });

    // ---- The checks on the engine, at load ----
    for (const [mode, what] of [['error with a good body', 'An error answer is refused, even with a good engine in it'], ['asks for an import', 'An engine that asks for an import is refused at load']]) await load(what, mode, async (p) => {
      await reaches(p, 'failed'); await start(p); await p.text('the engine did not load'); assert.equal(workers, 0);
    });

    for (const width of [320, 390, 480]) await load(`At ${width} px the line under the header keeps its height when loading ends`, 'hold', async (p) => {
      // Not the page below it: the notice about the signing key appears in its own time.
      const height = () => p.evaluate(`document.fonts.ready.then(()=>document.querySelector('.local-strip').getBoundingClientRect().height)`);
      const before = await height(); release(); await reaches(p, 'ready'); const moved = Math.abs(await height() - before); assert(moved < 1, `changed by ${moved} px`);
    }, { width });
    for (const [ends, message, options] of [['ready', 'Loaded'], ['failed', 'The engine did not load'], ['pictures-missing', 'Some card pictures did not load', { picture: 'hold', complete: false }]])
      await load(`At every width from 320 to 1400 px the line under the header keeps its height when loading ends (${ends})`, options ? 'serve' : 'hold', async (p) => {
        const measure = async () => {
          const found = {}; await p.evaluate(`document.fonts.ready.then(()=>true)`);
          for (let width = 320; width <= 1400; width += 20) {
            await p.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
            // `tap` is the height of Try again that takes a tap: from its top edge to its bottom edge, not covered by anything.
            // `covered` is how far Try again reaches over a line of the text that stands above or below it.
            found[width] = await p.evaluate(`(()=>{const b=${p.button('Try again')},r=b?.getBoundingClientRect(),on=(y)=>document.elementFromPoint(r.x+r.width/2,y)===b;
              const text=b?.parentElement.querySelector('[role="alert"]');
              const covered=text?Math.max(0,...Array.from(text.getClientRects(),l=>Math.min(l.right,r.right)-Math.max(l.left,r.left)>0?Math.min(l.bottom,r.bottom)-Math.max(l.top,r.top):0)):0;
              return {height:document.querySelector('.local-strip').getBoundingClientRect().height,tap:r&&on(r.top+1)&&on(r.bottom-1)?r.height:0,covered};})()`);
          }
          return found;
        };
        const before = await measure();
        if (ends === 'ready') release();
        else { if (options) picture = 'fail'; for (const { res } of held.splice(0)) res.writeHead(503).end(); }
        await reaches(p, ends); assert((await p.evaluate(`document.querySelector('[data-page-load]').innerText`)).startsWith(message));
        const after = await measure(), moved = Object.keys(before).filter((width) => Math.abs(after[width].height - before[width].height) >= 1);
        assert.equal(moved.map((width) => `${width}: ${after[width].height - before[width].height}`).join(', '), '', 'widths at which it moved');
        if (ends !== 'ready') assert.equal(Object.keys(after).filter((width) => after[width].tap < 28).join(' '), '', 'widths at which Try again is too small to tap');
        assert.equal(Object.keys(after).filter((width) => after[width].covered > 0.5).map((width) => `${width}: ${after[width].covered}`).join(', '), '', 'widths at which Try again covers the text');
      }, options);
  }

  const unexpected = events.filter((e) => e.method === 'Runtime.exceptionThrown');
  if (unexpected.length) failures.push('Page errors: ' + JSON.stringify(unexpected.map((e) => e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text)));
} finally { ws?.close(); chrome.kill('SIGTERM'); server.closeAllConnections(); server.close(); await delay(500); fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`${passed.length} passed, ${failures.length} failed`);
for (const failure of failures) console.error('FAILED ' + failure);
if (failures.length) process.exitCode = 1;

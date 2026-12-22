/** Headless Chrome checks for Compare text, Verify registration and Register, and for links in running text:
 * - keyboard focus after Start, Cancel, completion, an error, Clear and Dismiss;
 * - Register: focus while and after signing, Register another work, Insert sample text, Dismiss error;
 * - Cancel is not shown while nothing runs;
 * - links inside a sentence are underlined in both themes; navigation, buttons and the footer are not.
 * Serves the static export in out/ (or SHELF_RENDER_ROOT). Text is made up and the only key is the public test key.
 * Chrome can reach nothing but this server. Every case runs even if an earlier one failed.
 * Not checked here: screen reader speech, the system file dialog, physical devices, other browsers.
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

const load = createRequire(import.meta.url);
const root = process.cwd();
const outDir = path.resolve(process.env.SHELF_RENDER_ROOT || path.join(root, 'out'));
const evidence = process.env.TEXT_VERIFY_EVIDENCE_DIR || null;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-text-verify-'));
const inTmp = (name) => path.join(tmp, name);
const write = (name, data) => { fs.writeFileSync(inTmp(name), data); return inTmp(name); };

const testKey = publicTestKey();
const crypt = load(write('crypto.cjs', ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/crypto.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText));
const { bundle } = await crypt.createSignedRegistrationBundle({ subjectName: 'note.txt', artifactBytes: new Uint8Array(artifact), contentKind: 'text', key: testKey });
const record = write('note.bundle.json', JSON.stringify(bundle));
const original = write('note.txt', artifact);
const different = write('different.txt', 'Different made-up text.\n');
const tooLargeRecord = write('large.bundle.json', Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));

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
  // The public test key only; the page may not make a new one.
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `if(location.origin===${JSON.stringify(origin)}){crypto.subtle.generateKey=()=>{throw Error('TEST: new key generation forbidden')};localStorage.setItem('tw_shelf_keys_v1',${JSON.stringify(JSON.stringify([testKey]))});}` });
  await call('Page.navigate', { url: origin });
  await wait(`document.readyState==='complete'&&document.querySelectorAll('[role="tab"]').length>0`);
  await delay(800);
  await call('Runtime.evaluate', { expression: fs.readFileSync(load.resolve('axe-core/axe.min.js'), 'utf8') });

  // Everything below looks only at the visible tab panel.
  const PANEL = `document.querySelector('[role="tabpanel"]:not([hidden])')`;
  const button = (label) => `Array.from(${PANEL}.querySelectorAll('button')).find(b=>b.textContent.trim()===${JSON.stringify(label)}&&!b.hidden)`;
  const open = async (panel) => { await evaluate(`document.querySelector('#tab-${panel}').click()`); await wait(`!document.querySelector('#panel-${panel}').hidden`); };
  const select = async (selector, files) => {
    const doc = await call('DOM.getDocument');
    const { nodeId } = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
    await call('DOM.setFileInputFiles', { nodeId, files });
    await delay(60);
  };
  const check = async (name, fn) => {
    try { await fn(); passed.push(name); } catch (error) { failures.push(`${name}: ${error.message.split('\n').filter(Boolean).slice(0, 6).join(' ')}`); }
    assets = 'serve'; settleHeld(false); await delay(50);
    await evaluate(`(()=>{const c=Array.from(${PANEL}.querySelectorAll('button')).find(b=>/^Cancel /.test(b.textContent)&&!b.hidden);c?.click();document.activeElement.blur();})()`);
  };
  /** What holds focus: "lost" is the page body, or a control that is disabled or no longer shown. */
  const place = () => evaluate(`(()=>{const a=document.activeElement;return a===document.body||a.disabled||!a.getClientRects().length?'lost':a.matches('p[role="status"]')?'status':(a.id||a.textContent.trim());})()`);
  const statusText = () => evaluate(`${PANEL}.querySelector('p[role="status"]')?.textContent`);
  const focus = (expression) => evaluate(`${expression}.focus()`);
  const settle = () => evaluate(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`);
  const type = async (selector, value) => { await evaluate(`(()=>{const e=${PANEL}.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`); await settle(); };
  const theme = (name) => evaluate(`document.documentElement.setAttribute('data-theme',${JSON.stringify(name)})`);
  const RECORD = '#panel-verify input[accept=".json,application/json"]', ORIGINAL = '#panel-verify input[type="file"]:not([accept])';
  const DROP = (n) => `${PANEL}.querySelectorAll('.dropzone')[${n}]`;

  await theme('light');
  await check('The link in the empty Shelf introduction is underlined', async () => {
    await shot('links-landing-light');
    assert.equal(await evaluate(`getComputedStyle(${PANEL}.querySelector('.landing-secondary a')).textDecorationLine`), 'underline');
  });

  const LINE = 'The lighthouse keeper counted gulls every morning before the fog rolled in over the grey harbour wall.';
  const flows = [
    { name: 'Compare text', panel: 'compare', start: 'Run offline comparison', cancel: 'Cancel comparison', done: 'Comparison finished. The result is below.', cancelled: 'Cancelled. That comparison produced no result.', prepare: async () => { await type('#cmp-ref', LINE); await type('#cmp-cand', LINE); } },
    { name: 'Verify registration', panel: 'verify', start: 'Verify record', cancel: 'Cancel verification', done: 'Check finished.', cancelled: 'Cancelled. No result from this check.', prepare: async () => { await select(RECORD, [record]); await wait(`${PANEL}.querySelector('textarea').value.length>10`); } },
  ];
  const [compare, verify] = flows;
  const startHeld = async (flow) => {
    assets = 'hold'; await focus(button(flow.start)); await press('Enter');
    for (let i = 0; i < 100 && !held.length; i++) await delay(50);
    assert(held.length, 'the job is waiting for the engine');
  };
  const finish = async (flow, ok = true) => { assets = 'serve'; settleHeld(ok); await wait(`!!${button(flow.start)}&&!${button(flow.start)}.disabled`); await delay(100); await settle(); };

  for (const flow of flows) {
    await open(flow.panel); await flow.prepare();
    // Not ${button()}, which skips hidden buttons: a class can still show one.
    const cancelShown = () => evaluate(`Array.from(${PANEL}.querySelectorAll('button')).some(b=>b.textContent.trim()===${JSON.stringify(flow.cancel)}&&b.getClientRects().length>0)`);
    await check(flow.name + ': Cancel is shown only while a job runs', async () => {
      await shot(flow.panel + '-idle'); assert.equal(await cancelShown(), false, 'before'); await startHeld(flow);
      assert.equal(await cancelShown(), true, 'running'); await finish(flow); assert.equal(await cancelShown(), false, 'after');
    });
    await check(flow.name + ': focus after Start, then completion', async () => {
      await startHeld(flow); await shot(flow.panel + '-running');
      assert.equal(await place(), 'status');
      assert(await evaluate(`document.activeElement.matches(':focus-visible')&&getComputedStyle(document.activeElement).boxShadow!=='none'`), 'the focused status line is visibly marked');
      await press('Enter'); assert(await evaluate(`!!${button(flow.cancel)}`), 'a second Enter does not cancel');
      await finish(flow); await shot(flow.panel + '-done');
      assert.equal(await place(), 'status'); assert.equal(await statusText(), flow.done);
    });
    await check(flow.name + ': focus after Cancel', async () => {
      await startHeld(flow); await focus(button(flow.cancel)); await press('Enter'); await delay(60); await shot(flow.panel + '-cancelled');
      assert.equal(await place(), 'status'); assert.equal(await statusText(), flow.cancelled);
      await press('Tab', SHIFT); assert.equal(await place(), flow.start, 'Start is one step back');
    });
    for (const ok of [true, false]) await check(`${flow.name}: focus on Cancel when the job ${ok ? 'completes' : 'fails'}`, async () => {
      await startHeld(flow); await focus(button(flow.cancel)); await finish(flow, ok);
      assert.equal(await place(), 'status');
    });
    await check(flow.name + ': focus after Start, then an error', async () => {
      await startHeld(flow); await finish(flow, false); assert(await evaluate(`!!${PANEL}.querySelector('[role="alert"]')`));
      assert.equal(await place(), 'status');
    });
    for (const ok of [true, false]) await check(`${flow.name}: focus stays where the user moved it when the job ${ok ? 'completes' : 'fails'}`, async () => {
      await startHeld(flow); await focus(`${PANEL}.querySelector('.section-lead a,#cmp-ref')`); const there = await place();
      await finish(flow, ok); assert.notEqual(there, 'lost'); assert.equal(await place(), there);
    });
    await check(flow.name + ': 320 px and axe', async () => {
      await width(320); await startHeld(flow); await finish(flow); await shot(flow.panel + '-done-320');
      assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`), 'no sideways scroll');
      assert.deepEqual(await evaluate(`axe.run(${PANEL},{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}).then(r=>r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')))`), []);
    });
    await width(1280);
  }

  // Compare text: controls inside the earlier result, and the sample question.
  await open(compare.panel); await compare.prepare();
  const DOWNLOAD = button('Download report');
  const result = async () => { await startHeld(compare); await finish(compare); await wait(`!!${DOWNLOAD}&&!${DOWNLOAD}.disabled`); };
  for (const ok of [true, false]) await check(`Compare text: focus on Download report when a new run ${ok ? 'replaces' : 'removes'} the result`, async () => {
    await result(); await startHeld(compare); await focus(DOWNLOAD); assert.equal(await place(), 'Download report');
    await finish(compare, ok); assert.equal(await place(), ok ? 'Download report' : 'status');
  });
  for (const answer of ['Keep my text', 'Replace with sample']) await check('Compare text: focus after ' + answer, async () => {
    await compare.prepare(); await focus(button('Try a sample')); await press('Enter');
    await focus(button(answer)); await press('Enter'); assert.equal(await evaluate(`!!${button(answer)}`), false);
    assert.equal(await place(), 'Try a sample');
  });

  // Verify registration: clear, dismiss, a mismatched file, and the Shelf list.
  await open(verify.panel); await verify.prepare();
  const at = (n) => evaluate(`document.activeElement===${DROP(n)}`);
  await check('Verify registration: focus after Clear original file', async () => {
    await select(ORIGINAL, [original]); await wait(`!!${button('Clear original file')}`);
    await focus(button('Clear original file')); await press('Enter'); await shot('verify-cleared');
    assert(await at(1), 'on the original file picker, not ' + await place());
  });
  await check('Verify registration: focus after Dismiss error for a refused record file', async () => {
    await select(RECORD, [tooLargeRecord]); await wait(`!!${button('Dismiss error')}`);
    await focus(button('Dismiss error')); await press('Enter'); assert(await at(0), 'on the record file picker, not ' + await place());
  });
  await check('Verify registration: focus after Dismiss error for a refused original file', async () => {
    // More than one file dropped is refused before anything is read.
    await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File(['a'],'a.txt'));d.items.add(new File(['b'],'b.txt'));${DROP(1)}.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:d}));})()`);
    await wait(`!!${button('Dismiss error')}`); await focus(button('Dismiss error')); await press('Enter');
    assert(await at(1), 'on the original file picker, not ' + await place());
  });
  await check('Verify registration: focus on Cancel through the second check after a file mismatch', async () => {
    await select(ORIGINAL, [different]); await wait(`!!${button('Clear original file')}`);
    await startHeld(verify); await focus(button(verify.cancel)); assets = 'serve'; settleHeld(true);
    await wait(`${PANEL}.innerText.includes('does not match this registration.')`); await settle();
    assert.equal(await place(), 'status'); assert.equal(await statusText(), verify.done);
    await evaluate(`${button('Clear original file')}.click()`); await settle(); assert.equal(await statusText(), '', 'no "finished" once the result is gone');
  });

  // Register signs in the page with the test key; the card it saves fills the Shelf list on Verify.
  await open('register');
  const SIGN = button('Sign & save to Shelf'), SAVED = `${PANEL}.innerText.includes('Saved to your Shelf')`;
  const onFile = () => evaluate(`document.activeElement===document.querySelector('#panel-register .dropzone')`);
  const cardCount = () => evaluate(`JSON.parse(localStorage.getItem('tw_shelf_cards_v1')||'[]').length`);
  const dismiss = async () => { await wait(`!!${button('Dismiss error')}`); await focus(button('Dismiss error')); await press('Enter'); assert.equal(await evaluate(`!!${button('Dismiss error')}`), false); };
  await check('Register: focus after Dismiss error for a refused file', async () => {
    await select('#panel-register input[type="file"]', [write('empty.txt', '')]); await dismiss(); await shot('register-dismissed');
    assert(await onFile(), 'on the file picker, not ' + await place());
  });
  await check('Register: focus after Insert sample text', async () => {
    await evaluate(`${button('Paste text')}.click()`); await settle(); await focus(button('Insert sample text')); await press('Enter');
    assert.equal(await place(), 'reg-text');
  });
  await evaluate(`${button('Paste text')}.click()`); await settle(); await type('#reg-text', LINE); await wait(`!${SIGN}.disabled`);
  await check('Register: focus after Dismiss error for a refused file name', async () => {
    const name = await evaluate(`document.querySelector('#reg-subject').value`);
    await type('#reg-subject', 'Not Allowed.txt'); await focus(SIGN); await press('Enter');
    try { await dismiss(); assert.equal(await place(), 'reg-subject'); } finally { await type('#reg-subject', name); }
  });
  await check('Register: focus when signing fails, then after Dismiss error', async () => {
    // Held, so the page is seen while it signs; then refused before anything is signed.
    await evaluate(`(()=>{const real=crypto.subtle.sign;crypto.subtle.sign=()=>new Promise((_,no)=>{window.__refuse=()=>{crypto.subtle.sign=real;no(Error('Made-up signing failure.'));};});})()`);
    await focus(SIGN); await press('Enter'); await wait('!!window.__refuse'); await settle();
    const during = await place(); await shot('register-signing'); await evaluate('window.__refuse()'); await wait(`!!${button('Dismiss error')}`); await settle();
    await shot('register-failed'); assert.equal(during, 'status', 'while signing'); assert.equal(await place(), 'status', 'after the failure');
    assert.equal(await statusText(), 'Signing did not finish.'); assert.equal(await cardCount(), 0);
    await dismiss(); assert.equal(await place(), 'Sign & save to Shelf'); assert.equal(await statusText(), '');
  });
  if (await evaluate(`!!${button('Dismiss error')}`)) await evaluate(`${button('Dismiss error')}.click()`);
  await check('Register: focus after signing', async () => {
    await focus(SIGN); await press('Enter'); await wait(SAVED); await settle(); await evaluate(`${SIGN}.scrollIntoView({block:'center'})`); await shot('register-signed');
    assert.equal(await place(), 'status'); assert.equal(await statusText(), 'Signing finished.'); assert.equal(await cardCount(), 1);
    await press('Enter'); assert.equal(await cardCount(), 1, 'a second Enter does not sign again');
  });
  await check('Register: axe and 320 px after signing', async () => {
    await width(320); await shot('register-signed-320'); assert(await evaluate(`document.documentElement.scrollWidth<=innerWidth`), 'no sideways scroll');
    assert.deepEqual(await evaluate(`axe.run(${PANEL},{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}).then(r=>r.violations.map(v=>v.id+': '+v.nodes.map(n=>n.target.join(' ')).join(', ')))`), []);
  });
  await width(1280);
  await check('Register: focus after Register another work, with text and with a file', async () => {
    await focus(button('Register another work')); await press('Enter'); assert.equal(await place(), 'reg-text'); assert.equal(await statusText(), '');
    await evaluate(`${button('Drop or pick file')}.click()`); await settle(); await select('#panel-register input[type="file"]', [original]);
    await wait(`!${SIGN}.disabled`); await focus(SIGN); await press('Enter'); await wait(SAVED); await settle();
    await focus(button('Register another work')); await press('Enter'); await shot('register-another'); assert(await onFile(), 'on the file picker, not ' + await place());
  });
  if (await evaluate(`!!${button('Register another work')}`)) await evaluate(`${button('Register another work')}.click()`);
  if (!await cardCount()) throw Error('no card for the Shelf list');
  await open(verify.panel);
  await check('Verify registration: focus after picking a card from the Shelf list', async () => {
    assets = 'hold'; await focus(`document.querySelector('#verify-shelf-select')`);
    await evaluate(`(()=>{const s=document.querySelector('#verify-shelf-select');s.value=s.options[1].value;s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    for (let i = 0; i < 100 && !held.length; i++) await delay(50);
    await settle(); assert.equal(await place(), 'status'); await finish(verify); assert.equal(await place(), 'status');
  });

  // Links.
  const tabs = await evaluate(`Array.from(document.querySelectorAll('[role="tab"]')).map(t=>t.id.replace(/^tab-/,''))`);
  const drawn = `getComputedStyle(a).textDecorationLine.includes('underline')`;
  for (const mode of ['light', 'dark']) {
    await check(`Links in running text are underlined (${mode})`, async () => {
      await theme(mode); const plain = [], seen = [], flagged = [];
      const look = async (where, scope) => {
        // Running text: the link shares its paragraph or list item with other words.
        const links = await evaluate(`Array.from(${scope}.querySelectorAll('a[href]')).filter(a=>{const t=a.closest('p,li');return t&&t.textContent.trim()!==a.textContent.trim();}).map(a=>[a.textContent.trim(),${drawn}])`);
        for (const [text, ok] of links) { seen.push(text); if (!ok) plain.push(`${where}: ${text}`); }
        flagged.push(...await evaluate(`axe.run(${scope},{runOnly:{type:'rule',values:['link-in-text-block']}}).then(r=>r.violations.flatMap(v=>v.nodes.map(n=>${JSON.stringify(where)}+': '+n.html)))`));
      };
      for (const id of tabs) { await open(id); await settle(); if (id === 'verify' || id === 'compare') { await evaluate('scrollTo(0,0)'); await shot(`links-${id}-${mode}`); } await look(id, PANEL); }
      await evaluate(`Array.from(document.querySelectorAll('header button')).find(b=>b.textContent.includes('Keys & Backup')).click()`); await wait(`!!document.querySelector('[role="dialog"]')`);
      await evaluate(`document.querySelectorAll('[role="dialog"] details').forEach(d=>{d.open=true;})`); await look('drawer', `document.querySelector('[role="dialog"]')`);
      await evaluate(`document.querySelector('[aria-label="Close drawer"]').click()`); await wait(`!document.querySelector('[role="dialog"]')`);
      assert(seen.length >= 10, 'found the links: ' + seen.length);
      assert.deepEqual(plain, []); assert.deepEqual(flagged, []);
    });
    await check(`Navigation, buttons and the footer keep their look (${mode})`, async () => {
      await theme(mode);
      assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('header a,footer a,.skip-link,.btn,.nav-tab')).filter(a=>${drawn}).map(a=>a.textContent.trim())`), ['Help'], 'only Help, which was underlined already');
    });
  }
  await check('No page errors', async () => assert.deepEqual(events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.text), []));
  console.log(JSON.stringify({ chrome: (await send('Browser.getVersion')).product, passed, failures }, null, 2));
  assert.equal(failures.length, 0, `${failures.length} of ${failures.length + passed.length} cases failed`);
} finally {
  if (ws) ws.close();
  chrome.kill('SIGTERM'); server.close(); server.closeAllConnections();
  await delay(800);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Disposable loopback headless Chrome verification for Priority #5:
 * accessibility, keyboard controls, input-limit handling, and responsive/mobile layouts.
 * Not a physical-device, screen-reader AT, or WEB.6 baseline/certification run.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { publicTestKey } from '../register-verify/fixture.mjs';

const root = process.cwd();
const outDir = process.env.SHELF_RENDER_ROOT || path.join(root, 'out');
const evidence = process.env.SHELF_A11Y_EVIDENCE_DIR || null;
if (evidence) fs.mkdirSync(evidence, { recursive: true });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-p5-browser-'));
const keyFixture = publicTestKey();

// Write synthetic test files for input-limit verification
const emptyFile = path.join(tmp, 'empty.txt');
fs.writeFileSync(emptyFile, Buffer.alloc(0));
const badJsonFile = path.join(tmp, 'malformed.json');
fs.writeFileSync(badJsonFile, '{not valid json');
const nullJsonFile = path.join(tmp, 'null.json');
fs.writeFileSync(nullJsonFile, 'null');
const badBackupCardFile = path.join(tmp, 'bad-card-backup.json');
fs.writeFileSync(badBackupCardFile, JSON.stringify({
  backupVersion: 'traceweave-shelf-backup-v1',
  keys: [],
  cards: [{ id: 'broken' }],
}));
const over4MiBFile = path.join(tmp, 'over-4mib.json');
fs.writeFileSync(over4MiBFile, Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));
const over16MiBFile = path.join(tmp, 'over-16mib.bin');
fs.writeFileSync(over16MiBFile, Buffer.alloc(16 * 1024 * 1024 + 1, 0x61));

const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  const ct = file.endsWith('.js') ? 'text/javascript'
    : file.endsWith('.css') ? 'text/css'
    : file.endsWith('.wasm') ? 'application/wasm'
    : file.endsWith('.html') ? 'text/html'
    : file.endsWith('.svg') ? 'image/svg+xml'
    : file.endsWith('.jpg') ? 'image/jpeg'
    : file.endsWith('.png') ? 'image/png'
    : file.endsWith('.woff2') ? 'font/woff2'
    : 'application/octet-stream';
  res.setHeader('Content-Type', ct);
  res.end(fs.readFileSync(file));
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = cp.spawn(
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--disable-default-apps',
    '--metrics-recording-only',
    '--use-mock-keychain',
    '--password-store=basic',
    '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    `--user-data-dir=${tmp}/profile`,
    '--remote-debugging-port=0',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;

try {
  let port;
  for (let i = 0; i < 100; i++) {
    try {
      port = fs.readFileSync(path.join(tmp, 'profile/DevToolsActivePort'), 'utf8').split('\n');
      break;
    } catch {
      await delay(100);
    }
  }
  assert(port, 'Chrome CDP readiness');

  ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let next = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      exceptions.push(m.params);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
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
    for (let i = 0; i < 150; i++) {
      if (await evaluate(expr)) return;
      await delay(100);
    }
    throw new Error('Timeout: ' + expr + '\n' + (await evaluate('document.body.innerText')));
  };
  const setViewport = (width, height, mobile = false) =>
    call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const shot = async (name) => {
    if (!evidence) return;
    await delay(150);
    const r = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(evidence, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  const key = async (k, code = k, modifiers = 0) => {
    const vkMap = { Enter: 13, Tab: 9, Escape: 27, ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35 };
    const vk = vkMap[k] || 0;
    await call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: k,
      code,
      modifiers,
      windowsVirtualKeyCode: vk,
      text: k === 'Enter' ? '\r' : undefined,
    });
    await call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: k,
      code,
      modifiers,
      windowsVirtualKeyCode: vk,
    });
  };
  const chooseFile = async (selector, filePath, index = 0) => {
    const doc = await call('DOM.getDocument');
    const all = await call('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector });
    assert(all.nodeIds[index], `Missing file input ${selector}[${index}]`);
    await call('DOM.setFileInputFiles', { nodeId: all.nodeIds[index], files: [filePath] });
  };
  const setInputValue = async (selector, value) =>
    evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.origin === ${JSON.stringify(origin)}) {
      crypto.subtle.generateKey = () => { throw Error('TEST: new key generation forbidden'); };
      localStorage.setItem('tw_shelf_keys_v1', ${JSON.stringify(JSON.stringify([keyFixture]))});
    }`,
  });

  await setViewport(1280, 720, false);
  await call('Page.navigate', { url: origin });
  await wait(`document.readyState === 'complete' && document.querySelectorAll('[role="tab"]').length === 8`);
  await delay(300);

  // Instrument File.prototype.arrayBuffer & text to verify pre-read refusals perform 0 reads
  await evaluate(`(() => {
    window.__fileReads = 0;
    const origAB = File.prototype.arrayBuffer;
    const origText = File.prototype.text;
    File.prototype.arrayBuffer = function (...args) { window.__fileReads++; return origAB.apply(this, args); };
    File.prototype.text = function (...args) { window.__fileReads++; return origText.apply(this, args); };
  })()`);

  // === 1. Skip link & keyboard tablist verification ===
  await key('Tab');
  const skipFocus = await evaluate(`({
    href: document.activeElement?.getAttribute('href'),
    cls: document.activeElement?.className,
    text: document.activeElement?.textContent?.trim(),
  })`);
  assert.equal(skipFocus.href, '#main-content');
  assert.equal(skipFocus.text, 'Skip to main content');
  await shot('desktop-1280x720-skip-link-focus');

  // Verify tablist ARIA wiring + ArrowRight / ArrowLeft / End / Home
  const tabAttrs = await evaluate(`(() => {
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const panel = document.querySelector('[role="tabpanel"]:not([hidden])');
    const active = tabs.find(t => t.getAttribute('aria-selected') === 'true');
    return {
      count: tabs.length,
      rovingZeroCount: tabs.filter(t => t.tabIndex === 0).length,
      hasAriaControls: tabs.every(t => !!t.getAttribute('aria-controls')),
      panelMatches: !!panel && panel.id === active?.getAttribute('aria-controls') && panel.getAttribute('aria-labelledby') === active?.id,
      groupNames: tabs.map(t => t.closest('[role="tablist"]')?.getAttribute('aria-label') ?? null),
      tablistsOwnOnlyTabs: Array.from(document.querySelectorAll('[role="tablist"]')).every(list => Array.from(list.children).every(n => n.getAttribute('role') === 'tab')),
      tablistCount: document.querySelectorAll('[role="tablist"]').length,
    };
  })()`);
  assert.equal(tabAttrs.count, 8);
  assert.equal(tabAttrs.rovingZeroCount, 1);
  assert.equal(tabAttrs.hasAriaControls, true);
  assert.equal(tabAttrs.panelMatches, true);
  // Each group is its own tablist named by its visible label, and each tablist owns only tabs.
  assert.equal(tabAttrs.tablistCount, 3);
  assert.deepEqual(tabAttrs.groupNames, ['Your records', 'Your records', 'Your records', 'Find reuse', 'Find reuse', 'Find reuse', 'Advanced', 'Advanced']);
  assert.equal(tabAttrs.tablistsOwnOnlyTabs, true);

  await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').focus()`);
  await key('ArrowRight');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Register');
  await key('End');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Replay report');
  await key('ArrowRight');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Shelf');
  await key('ArrowLeft');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Replay report');
  await key('Home');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Shelf');

  // === 2. Keys & Backup Drawer: focus on open, Tab trap, Shift+Tab trap, Escape + focus restore ===
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Keys & Backup')).focus()`);
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-haspopup')`), 'dialog');
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-expanded')`), 'false');
  await key('Enter');
  await wait(`!!document.querySelector('[role="dialog"][aria-modal="true"]')`);
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), 'Close drawer');
  await shot('desktop-1280x720-keys-drawer');

  // Trust settings sit in a collapsed advanced section; open it so its controls are reachable.
  await evaluate(`document.querySelector('[role="dialog"] details.drawer-advanced').open = true`);
  await delay(50);

  // Shift+Tab from first focusable element inside drawer must wrap to last focusable element inside drawer
  await key('Tab', 'Tab', 8); // shiftKey = 8
  assert.equal(await evaluate(`!!document.activeElement.closest('[role="dialog"]')`), true);
  const lastInDialog = await evaluate(`document.activeElement.id`);
  assert.equal(lastInDialog, 'lookback-days');

  // Tab from last focusable element must wrap back to Close drawer
  await key('Tab');
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), 'Close drawer');

  // Changing #lookback-days updates parent state; focus must stay on #lookback-days (not yank to Close drawer)
  await evaluate(`document.querySelector('#lookback-days').focus()`);
  await setInputValue('#lookback-days', '45');
  await delay(100);
  assert.equal(await evaluate(`document.querySelector('#lookback-days').value`), '45');
  assert.equal(await evaluate(`document.activeElement.id`), 'lookback-days');

  // Trusted key validation feedback & valid add/remove without focus yank
  await evaluate(`document.querySelector('#trusted-key-sha').focus()`);
  await setInputValue('#trusted-key-sha', 'not-valid-hex');
  await evaluate(`document.querySelector('#trusted-key-sha').form.requestSubmit()`);
  await wait(`!!document.querySelector('#trusted-key-error')`);
  const validSha = 'b'.repeat(64);
  await setInputValue('#trusted-key-sha', validSha);
  await evaluate(`document.querySelector('#trusted-key-sha').form.requestSubmit()`);
  await wait(`document.body.innerText.includes(${JSON.stringify(validSha)})`);
  assert.equal(await evaluate(`document.activeElement.id`), 'trusted-key-sha');
  await evaluate(`document.querySelector('[aria-label^="Remove trusted key"]').click()`);
  await wait(`!document.body.innerText.includes(${JSON.stringify(validSha)})`);

  // Backup import limits (0-byte, > 4 MiB pre-read, malformed JSON, null JSON, broken card entry)
  const readsBeforeBackup = await evaluate('window.__fileReads');
  await chooseFile('[role="dialog"] input[type="file"]', emptyFile);
  await wait(`document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('empty (0 bytes)')`);
  await chooseFile('[role="dialog"] input[type="file"]', over4MiBFile);
  await wait(`document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('refused before reading')`);
  assert.equal(await evaluate('window.__fileReads'), readsBeforeBackup);

  await chooseFile('[role="dialog"] input[type="file"]', badJsonFile);
  await wait(`document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('not valid JSON')`);
  await chooseFile('[role="dialog"] input[type="file"]', nullJsonFile);
  await wait(`document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('JSON object')`);
  await chooseFile('[role="dialog"] input[type="file"]', badBackupCardFile);
  await wait(`document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('card entry #1')`);

  // Escape closes drawer and restores focus to trigger button
  await key('Escape');
  await wait(`!document.querySelector('[role="dialog"]')`);
  assert((await evaluate(`document.activeElement.textContent`)).includes('Keys & Backup'));

  // === 3. Input-limit handling on Register, Verify, and Compare ===
  // Visited tabs stay mounted but hidden, so lookups are scoped to the visible panel.
  await evaluate(`document.querySelector('#tab-register').click()`);
  await wait(`!!document.querySelector('#reg-subject')`);
  const readsBeforeReg = await evaluate('window.__fileReads');
  await chooseFile('[role="tabpanel"]:not([hidden]) input[type="file"]', emptyFile);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('empty (0 bytes)')`);
  await chooseFile('[role="tabpanel"]:not([hidden]) input[type="file"]', over16MiBFile);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('refused before reading')`);
  assert.equal(await evaluate('window.__fileReads'), readsBeforeReg);

  // Verify tab input limits (0-byte bundle, >4 MiB bundle pre-read, 0-byte artifact, >16 MiB artifact pre-read)
  await evaluate(`document.querySelector('#tab-verify').click()`);
  await wait(`!!document.querySelector('textarea[aria-label="Registration bundle JSON"]')`);
  const readsBeforeVerify = await evaluate('window.__fileReads');
  await chooseFile('[role="tabpanel"]:not([hidden]) input[type="file"]', emptyFile, 0);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('empty (0 bytes)')`);
  await chooseFile('[role="tabpanel"]:not([hidden]) input[type="file"]', over4MiBFile, 0);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('refused before reading')`);
  await chooseFile('[role="tabpanel"]:not([hidden]) input[type="file"]', emptyFile, 1);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('Original file is empty')`);
  await chooseFile('[role="tabpanel"]:not([hidden]) input[type="file"]', over16MiBFile, 1);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('refused before reading')`);
  assert.equal(await evaluate('window.__fileReads'), readsBeforeVerify);

  // Malformed bundle JSON in Verify does not crash
  await setInputValue('textarea[aria-label="Registration bundle JSON"]', '{broken json');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Verify registration bundle')).click()`);
  await wait(`!!document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"] details summary')`);

  // Verify <summary> focus ring is present
  await evaluate(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"] details summary').focus()`);
  const summaryRing = await evaluate(`getComputedStyle(document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"] details summary')).boxShadow`);
  assert.notEqual(summaryRing, 'none', 'summary element should receive visible focus ring');

  // Compare tab input limits (invalid filename & >1 MiB input)
  await evaluate(`document.querySelector('#tab-compare').click()`);
  await wait(`!!document.querySelector('#cmp-ref')`);
  const clickButton = (label) => evaluate(`Array.from(document.querySelectorAll('[role="tabpanel"]:not([hidden]) button')).find(b => b.textContent.trim() === ${JSON.stringify(label)}).click()`);
  // Opens on Plain text with empty boxes; the sample loads only through "Try a sample".
  assert.equal(await evaluate(`document.querySelector('[role="tabpanel"]:not([hidden]) .filter-btn[aria-pressed="true"]').textContent.trim()`), 'Plain text');
  assert.equal(await evaluate(`document.querySelector('#cmp-ref').value`), '');
  await clickButton('Try a sample');
  await wait(`document.querySelector('#cmp-ref').value.length > 0`);
  await setInputValue('#cmp-ref-name', 'Invalid Name!.txt');
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Run offline comparison')).click()`);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('Reference name must be')`);
  await setInputValue('#cmp-ref-name', 'notes.txt');
  await evaluate(`(() => {
    const el = document.querySelector('#cmp-ref');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'a'.repeat(1048577));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Run offline comparison')).click()`);
  await wait(`document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')?.textContent.includes('exceeds the 1,048,576-byte limit')`);

  // Picking a language keeps pasted text (made-up prose from the UX audit's sample).
  const auditRef = 'The lighthouse keeper counted gulls every morning before the fog rolled in over the grey harbour wall. He wrote each number in a green ledger, and on Sundays he added the columns twice to be sure. Nobody asked him to do it, but the habit kept the long winters orderly and gave the days a shape.';
  const auditCand = 'Every morning the keeper of the lighthouse counted gulls before the fog rolled in over the grey harbour wall. He wrote each number in a green ledger, and on Sundays he added the columns twice to be sure. The tide charts on the wall had faded to the colour of weak tea.';
  await setInputValue('#cmp-ref', auditRef);
  await setInputValue('#cmp-cand', auditCand);
  for (const label of ['Go', 'Python', 'Plain text']) {
    await clickButton(label);
    await delay(50);
    assert.equal(await evaluate(`document.querySelector('#cmp-ref').value`), auditRef, `${label}: reference text kept`);
    assert.equal(await evaluate(`document.querySelector('#cmp-cand').value`), auditCand, `${label}: candidate text kept`);
  }
  // Highlight count equals visible passages on every channel and both sides.
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Run offline comparison')).click()`);
  await wait(`!!document.querySelector('pre[data-side="reference"]') && !document.querySelector('[role="tabpanel"]:not([hidden]) [role="alert"]')`);
  const channelSentences = await evaluate(`Array.from(document.querySelectorAll('[role="tabpanel"]:not([hidden]) [role="status"] li')).map(li => li.textContent)`);
  assert.deepEqual(channelSentences, [
    'Exact wording: 1 passage strong enough to report.',
    'Ignoring capitals: 1 passage strong enough to report.',
    'Lookalike letters merged: 0 passages strong enough to report, 1 more too short to count.',
  ]);
  for (const [value, strong, short] of [['exact', 1, 0], ['folded', 1, 0], ['skeleton', 0, 1]]) {
    await evaluate(`(() => { const el = document.querySelector('#cmp-highlight-mode'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await delay(50);
    for (const side of ['reference', 'candidate']) {
      const shown = await evaluate(`(() => {
        const pre = document.querySelector('pre[data-side="${side}"]');
        const kinds = Array.from(pre.querySelectorAll('mark[data-passage]')).map(m => m.dataset.passage);
        // Visible separate runs: no two passage marks may touch.
        const touching = Array.from(pre.querySelectorAll('mark[data-passage]')).some(m => m.nextSibling && m.nextSibling.nodeName === 'MARK');
        return { strong: kinds.filter(k => k === 'reportable').length, short: kinds.filter(k => k === 'short').length, touching, text: pre.textContent };
      })()`);
      assert.deepEqual([shown.strong, shown.short, shown.touching], [strong, short, false], `${value} ${side}: marks shown`);
      assert.equal(shown.text, side === 'reference' ? auditRef : auditCand);
    }
  }
  // The technical report still lists both engine regions for Exact wording, and the profile id.
  await evaluate(`document.querySelector('[role="tabpanel"]:not([hidden]) details.verification-details').open = true`);
  const tech = await evaluate(`document.querySelector('[role="tabpanel"]:not([hidden]) details.verification-details').innerText`);
  assert(tech.includes('profile: text-plain'), 'profile id in the technical report');
  assert(tech.includes('ref [80..141]') && tech.includes('ref [135..187]'), 'engine regions unchanged in the technical report');
  // Download report saves the engine's body, the same file name as Catalogue comparison.
  await wait(`!Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Download report').disabled`);

  // Back to a sample and run a real comparison so the results table renders
  await clickButton('Go');
  await clickButton('Try a sample');
  await wait(`!!Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Replace with sample')`);
  await clickButton('Replace with sample');
  await wait(`document.querySelector('#cmp-ref').value.startsWith('package ')`);
  await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Run offline comparison')).click()`);
  await wait(`document.body.innerText.includes('bodySha256') && !!document.querySelector('[role="tabpanel"]:not([hidden]) table.ledger-table')`);

  // === 4. Responsive layout & horizontal overflow verification across ALL 8 tabs + drawer ===
  const tabIds = [
    'shelf',
    'register',
    'verify',
    'fingerprint',
    'compare',
    'catalogue-compare',
    'report-replay',
    'testing',
  ];

  const layoutResults = [];
  const inspectLayout = (label) => evaluate(`(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const sw = document.documentElement.scrollWidth;
    const headerH = Math.round(document.querySelector('header.site-header').getBoundingClientRect().height);
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      let p = el.parentElement;
      let inScroller = false;
      while (p && p !== document.body) {
        const pst = getComputedStyle(p);
        if (pst.overflowX === 'auto' || pst.overflowX === 'scroll') { inScroller = true; break; }
        p = p.parentElement;
      }
      if (!inScroller && rect.right > vw + 1) {
        offenders.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 50), right: Math.round(rect.right) });
      }
    }
    const unlabeledInputs = Array.from(document.querySelectorAll('input, textarea, select')).filter((el) => {
      if (el.type === 'hidden' || getComputedStyle(el).display === 'none') return false;
      if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return false;
      if (el.id && document.querySelector('label[for="' + el.id + '"]')) return false;
      if (el.closest('label')) return false;
      return true;
    }).length;
    const genericAriaLabels = Array.from(document.querySelectorAll('div[aria-label], span[aria-label]')).filter((el) => !el.getAttribute('role')).length;
    const caption = document.querySelector('[role="tabpanel"]:not([hidden]) table caption');
    const captionWidth = caption ? Math.round(caption.getBoundingClientRect().width) : null;
    return { label: ${JSON.stringify(label)}, vw, vh, sw, overflow: sw > vw, headerH, offenders: offenders.slice(0, 5), unlabeledInputs, genericAriaLabels, captionWidth };
  })()`);

  for (const vp of [
    { name: 'desktop-1280x720', w: 1280, h: 720, mobile: false, theme: 'light' },
    { name: 'mobile-390x844', w: 390, h: 844, mobile: true, theme: 'dark' },
  ]) {
    await setViewport(vp.w, vp.h, vp.mobile);
    await evaluate(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(vp.theme)})`);
    for (const id of tabIds) {
      await evaluate(`document.querySelector('#tab-${id}').click()`);
      await delay(200);
      if (id === 'compare') {
        // Unmounted tabs start empty; a kept-mounted tab still holds the Go sample, so no confirmation is asked.
        await clickButton('Try a sample');
        await wait(`document.querySelector('#cmp-ref').value.length > 0`);
        await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Run offline comparison')).click()`);
        await wait(`document.body.innerText.includes('bodySha256') && !!document.querySelector('[role="tabpanel"]:not([hidden]) table.ledger-table')`);
      }
      if (id === 'testing') {
        await wait(`document.body.innerText.includes('native body digest reproduced')`);
      }
      const m = await inspectLayout(`${vp.name}:${id}`);
      layoutResults.push(m);
      assert.equal(m.vw, vp.w, `${m.label}: layout viewport shifted from ${vp.w} to ${m.vw}`);
      assert.equal(m.overflow, false, `${m.label}: horizontal overflow ${m.sw} > ${m.vw}`);
      assert.equal(m.offenders.length, 0, `${m.label}: overflowing elements ${JSON.stringify(m.offenders)}`);
      assert.equal(m.unlabeledInputs, 0, `${m.label}: unlabeled inputs`);
      assert.equal(m.genericAriaLabels, 0, `${m.label}: generic div/span aria-label without role`);
      assert(m.headerH <= 105, `${m.label}: header height ${m.headerH}px exceeds 105px`);
      if (vp.mobile && id === 'testing') {
        assert(m.captionWidth >= 300, `${m.label}: mobile table caption collapsed to ${m.captionWidth}px`);
      }
      await shot(`${vp.name}-${id}`);
      if (vp.mobile && id === 'compare') {
        await evaluate(`document.querySelector('.table-scroll')?.scrollIntoView({ block: 'center' })`);
        await shot(`${vp.name}-compare-table`);
      }
    }
    // Check Keys & Backup drawer layout at this viewport
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Keys & Backup')).click()`);
    await wait(`!!document.querySelector('[role="dialog"]')`);
    const dm = await inspectLayout(`${vp.name}:keys-drawer`);
    layoutResults.push(dm);
    assert.equal(dm.overflow, false, `${dm.label}: overflow`);
    assert.equal(dm.unlabeledInputs, 0, `${dm.label}: unlabeled inputs`);
    await shot(`${vp.name}-keys-drawer`);
    await key('Escape');
    await wait(`!document.querySelector('[role="dialog"]')`);
  }

  assert.equal(exceptions.length, 0, `Runtime exceptions: ${JSON.stringify(exceptions)}`);
  const report = {
    scope: 'Priority #5 disposable loopback headless Chrome verification (not physical-device/AT/WEB6 certification)',
    chrome: await send('Browser.getVersion'),
    keyboard: {
      skipLinkFocusedFirst: true,
      tablistRovingAndArrows: true,
      drawerInitialFocusTrapEscapeRestore: true,
      drawerFocusStableOnStateUpdates: true,
      summaryFocusRing: summaryRing,
    },
    inputLimits: {
      backupZeroAndOversizePreRead: true,
      backupMalformedAndSchemaRefused: true,
      registerZeroAndOversizePreRead: true,
      verifyZeroAndOversizePreRead: true,
      compareNameAndOversizeRefused: true,
    },
    layoutChecks: layoutResults.length,
    desktopMaxHeaderH: Math.max(...layoutResults.filter((r) => r.vw === 1280).map((r) => r.headerH)),
    mobileMaxHeaderH: Math.max(...layoutResults.filter((r) => r.vw === 390).map((r) => r.headerH)),
    zeroOverflowAllViewports: true,
    zeroUnlabeledInputs: true,
    zeroGenericAriaLabels: true,
    exceptions: exceptions.length,
  };
  if (evidence) {
    fs.writeFileSync(path.join(evidence, 'p5-browser-results.json'), JSON.stringify({ ...report, layoutResults }, null, 2) + '\n');
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  ws?.close();
  chrome.kill('SIGTERM');
  server.close();
  await delay(300);
  fs.rmSync(tmp, { recursive: true, force: true });
}

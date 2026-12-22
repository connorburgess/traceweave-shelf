/** Headless Chrome checks for the first-run screen, grouped tabs, tab hash links,
 * drawer focus return and the record details panel. Serves the static export in out/.
 * Records every request and fails on any origin other than the local test server.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';

const root = process.cwd();
const outDir = process.env.SHELF_RENDER_ROOT || path.join(root, 'out');
const evidence = process.env.FIRST_RUN_EVIDENCE_DIR || null;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-first-run-'));

const TAB_ORDER = [
  'Shelf',
  'Register',
  'Verify registration',
  'Compare text',
  'How matching works',
  'Fingerprint',
  'Catalogue comparison',
  'Replay report',
];
const WHAT_THIS_IS = "Shelf makes a signed record of a file's exact contents, using a key that lives only in this browser.";
const LIMIT_SENTENCES = [
  'It does not show who created the content, that it is original, that the registrant was first to create it, who owns it, or that its use is permitted.',
  'First to register is not first to create.',
  'Comparing the times of two registrations does not show which was made first.',
];

const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404).end();
    return;
  }
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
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
  // A cold Chrome start on a CI runner can take longer than 10 s; also wait until both lines are written.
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
  const exceptions = [];
  const requests = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params);
    else if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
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
  const key = async (k, modifiers = 0) => {
    const vk = { Enter: 13, Tab: 9, Escape: 27, ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35, ' ': 32 }[k] || 0;
    const code = k === ' ' ? 'Space' : k;
    const text = k === 'Enter' ? '\r' : k === ' ' ? ' ' : undefined;
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: vk, text });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: vk });
  };
  // A real pointer click at the element's centre, so the browser applies its own focus rules.
  const click = async (selectorExpr) => {
    const rect = await evaluate(`(() => { const el = ${selectorExpr}; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await delay(50);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    }
  };
  const shot = async (name) => {
    if (!evidence) return;
    await delay(150);
    const r = await call('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(evidence, `${name}.png`), Buffer.from(r.data, 'base64'));
  };
  const viewport = (width, height, mobile) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const load = async (url) => {
    await call('Page.navigate', { url: 'about:blank' });
    await delay(100);
    await call('Page.navigate', { url });
    await wait(`document.readyState === 'complete' && document.querySelectorAll('[role="tab"]').length === 8`);
    await delay(300);
  };
  const selectedTab = () => evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim()`);
  const tabByText = (text) => `Array.from(document.querySelectorAll('[role="tab"]')).find(t => t.textContent.trim() === ${JSON.stringify(text)})`;
  const keysButton = `Array.from(document.querySelectorAll('header button')).find(b => b.textContent.includes('Keys & Backup'))`;

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const counts = { firstScreen: 0, tabs: 0, hash: 0, drawer: 0, record: 0 };

  // 1. Fresh storage: the explanation and three steps fit without scrolling, desktop and phone.
  for (const vp of [{ name: 'desktop-1366x900', w: 1366, h: 900, mobile: false }, { name: 'phone-390x844', w: 390, h: 844, mobile: true }]) {
    await viewport(vp.w, vp.h, vp.mobile);
    await load(origin + '/');
    assert.equal(await evaluate('localStorage.length'), 0, 'fresh storage');
    await evaluate('document.fonts.ready.then(() => true)');
    const fit = await evaluate(`(() => {
      const what = document.querySelector('.landing-what');
      const steps = Array.from(document.querySelectorAll('.first-steps li'));
      const buttons = steps.map(li => li.querySelector('button'));
      return {
        scrollY: window.scrollY,
        text: what?.textContent.replace(/\\s+/g, ' ').trim(),
        steps: steps.map(li => li.querySelector('strong').textContent),
        bottoms: [what, ...steps, ...buttons].map(el => el.getBoundingClientRect().bottom),
        vh: window.innerHeight,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()`);
    assert.equal(fit.scrollY, 0);
    assert(fit.text.startsWith(WHAT_THIS_IS), fit.text);
    assert.deepEqual(fit.steps, ['Register a work', 'Back up your key', 'Verify a record']);
    assert(fit.bottoms.every((b) => b <= fit.vh), `${vp.name}: landing below the fold ${JSON.stringify(fit.bottoms)} > ${fit.vh}`);
    assert.equal(fit.overflow, false, `${vp.name}: horizontal overflow`);
    assert.equal(await evaluate(`!!document.querySelector('.key-notice')`), false, 'no key notice before a key exists');
    // Help should share the brand row at the tested widths.
    assert(await evaluate(`(() => {
      const brand = document.querySelector('header .brand-title').getBoundingClientRect();
      const help = document.querySelector('header a[href*="/docs/concepts"]').getBoundingClientRect();
      return help.top < brand.bottom && help.bottom > brand.top;
    })()`), vp.name + ' help wrapped onto a second row');
    assert.equal(await evaluate(`document.querySelector('header a[href*="/docs/concepts"]').innerText.trim()`), 'Help');
    assert(await evaluate(`document.querySelector('footer').innerText.includes('Verification runs in your browser.')`));
    // Check destinations without leaving the local test page.
    const help = await evaluate(`Array.from(document.querySelectorAll('header a, footer a'))
      .filter(a => a.checkVisibility() && (a.pathname === '/docs/concepts' || a.pathname.endsWith('/registration-record.md')))
      .map(a => [a.getAttribute('aria-label') || a.textContent.trim(), a.href, a.target, a.relList.contains('noreferrer')])`);
    assert.deepEqual(help, [
      ['Help with Shelf terms (opens in a new tab)', 'https://docs.traceweave.org/docs/concepts#the-ideas-in-plain-words', '_blank', true],
      ['Record format (draft 5)', 'https://github.com/connorburgess/traceweave-spec/blob/roadmap-v2/spec/registration-record.md', '_blank', true],
      ['Technical glossary', 'https://docs.traceweave.org/docs/concepts#glossary', '_blank', true],
    ]);
    await shot(`${vp.name}-first-screen`);
    counts.firstScreen++;
  }

  // 2. Phone: hidden tabs are signalled, and the arrow keys still reach every tab in order (focus only; Shelf stays selected).
  {
    const cue = await evaluate(`(() => {
      const list = document.querySelector('.nav-tabs');
      const right = document.querySelector('.nav-scroll-cue-right');
      return { scrolls: list.scrollWidth > list.clientWidth, rightShown: getComputedStyle(right).display !== 'none' };
    })()`);
    assert(cue.scrolls, 'tab bar scrolls at 390px');
    assert(cue.rightShown, 'right edge cue shown while tabs are out of view');
    await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').focus()`);
    const seen = [await evaluate('document.activeElement.textContent.trim()')];
    for (let i = 1; i < TAB_ORDER.length; i++) {
      await key('ArrowRight');
      seen.push(await evaluate('document.activeElement.textContent.trim()'));
    }
    assert.deepEqual(seen, TAB_ORDER);
    await delay(300);
    const end = await evaluate(`(() => {
      const r = document.activeElement.getBoundingClientRect();
      return { right: r.right, vw: window.innerWidth, leftShown: getComputedStyle(document.querySelector('.nav-scroll-cue-left')).display !== 'none' };
    })()`);
    assert(end.right <= end.vw + 1, 'last tab scrolled into view');
    assert(end.leftShown, 'left edge cue shown after scrolling to the end');
    await key('Home');
    assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'Shelf');
    await key('End');
    assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'Replay report');
    await key('ArrowRight');
    assert.equal(await evaluate('document.activeElement.textContent.trim()'), 'Shelf');
    assert.equal(await selectedTab(), 'Shelf', 'arrow keys move focus without selecting');
    await shot('phone-390x844-tabs');
    counts.tabs++;
  }

  // 3. Tabs have #hash links; Back and Forward move between them; a link opens its tab directly.
  await viewport(1366, 900, false);
  await load(origin + '/');
  assert.equal(await selectedTab(), 'Shelf');
  // The brand on a bare URL replaces the entry. Arrow keys only move focus and add no entry;
  // Enter or Space selects the focused tab and adds one entry each.
  const startLength = await evaluate('history.length');
  await evaluate(`document.querySelector('.brand-title').click()`);
  await wait(`location.hash === '#shelf'`);
  assert.equal(await evaluate('history.length'), startLength, 'brand on a bare URL adds no entry');
  await evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').focus()`);
  await key('ArrowRight');
  await delay(200);
  assert.equal(await evaluate('location.hash'), '#shelf', 'arrow move does not select');
  assert.equal(await evaluate('history.length'), startLength, 'arrow move adds no entry');
  await key('Enter');
  await wait(`location.hash === '#register'`);
  assert.equal(await evaluate('history.length'), startLength + 1, 'Enter selects and adds one entry');
  await key('ArrowRight');
  await key(' ');
  await wait(`location.hash === '#verify'`);
  assert.equal(await evaluate('history.length'), startLength + 2, 'Space selects and adds one entry');
  await evaluate('history.back()');
  await wait(`location.hash === '#register'`);
  await evaluate('history.back()');
  await wait(`location.hash === '#shelf'`);
  await wait(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim() === 'Shelf'`);
  await evaluate(`${tabByText('Verify registration')}.click()`);
  await wait(`location.hash === '#verify'`);
  await evaluate(`${tabByText('How matching works')}.click()`);
  await wait(`location.hash === '#how-matching-works'`);
  assert.equal(await selectedTab(), 'How matching works');
  await evaluate('history.back()');
  await wait(`location.hash === '#verify'`);
  await wait(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim() === 'Verify registration'`);
  await evaluate('history.forward()');
  await wait(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim() === 'How matching works'`);
  await evaluate('history.back()');
  await evaluate('history.back()');
  await wait(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim() === 'Shelf'`);
  for (const [hash, label] of [['fingerprint', 'Fingerprint'], ['catalogue-comparison', 'Catalogue comparison'], ['replay-report', 'Replay report'], ['compare', 'Compare text'], ['register', 'Register']]) {
    await load(`${origin}/#${hash}`);
    assert.equal(await selectedTab(), label, `#${hash} opens ${label}`);
    assert.equal(await evaluate(`document.querySelector('[role="tabpanel"]:not([hidden])').id`), await evaluate(`${tabByText(label)}.getAttribute('aria-controls')`));
  }
  // The skip link's #main-content hash leaves the current tab alone.
  await evaluate(`document.querySelector('.skip-link').click()`);
  await delay(200);
  assert.equal(await selectedTab(), 'Register');
  counts.hash++;

  // 4. The drawer returns focus to "Keys & Backup" on Escape and on Close, however it was opened.
  await load(origin + '/');
  for (const how of ['pointer-escape', 'pointer-close', 'script-escape']) {
    if (how === 'script-escape') {
      await evaluate(`document.activeElement?.blur(); ${keysButton}.click()`);
    } else {
      await click(keysButton);
    }
    await wait(`!!document.querySelector('[role="dialog"][aria-modal="true"]')`);
    assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), 'Close drawer');
    if (how === 'pointer-close') await click(`document.querySelector('[aria-label="Close drawer"]')`);
    else await key('Escape');
    await wait(`!document.querySelector('[role="dialog"]')`);
    assert(await evaluate(`document.activeElement === ${keysButton}`), `${how}: focus returned to Keys & Backup`);
    counts.drawer++;
  }
  // Trust settings are collapsed until needed; human-readable backup size.
  await click(keysButton);
  await wait(`!!document.querySelector('[role="dialog"]')`);
  assert.equal(await evaluate(`document.querySelector('[role="dialog"] details.drawer-advanced').open`), false);
  assert.equal(await evaluate(`document.querySelector('#trusted-key-sha').checkVisibility()`), false);
  // With the section closed, Shift+Tab from Close wraps to its summary, not to a hidden control.
  await key('Tab', 8);
  assert.equal(await evaluate(`document.activeElement.tagName`), 'SUMMARY');
  assert(await evaluate(`document.querySelector('[role="dialog"]').innerText.includes('up to 4 MB')`));
  await key('Escape');
  await wait(`!document.querySelector('[role="dialog"]')`);
  counts.drawer++;

  // 5. Samples are labelled; Details scrolls to its record panel and focuses the heading; Escape returns.
  await click(`Array.from(document.querySelectorAll('.landing button')).find(b => b.textContent.includes('explore sample cards'))`);
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);
  assert(await evaluate(`document.querySelector('.sample-note').textContent.includes('Sample cards are fictional works.')`));
  assert(await evaluate(`!!document.querySelector('.key-notice')`), 'key notice after a key is created');
  // Details sits in the card's More menu; the menu button is what focus returns to.
  const opener = `document.querySelectorAll('.cards-grid article')[3].querySelector('button[aria-haspopup="menu"]')`;
  assert.equal(await evaluate(`${opener}.getAttribute('aria-expanded')`), 'false');
  await click(opener);
  await wait(`document.activeElement?.getAttribute('role') === 'menuitem'`);
  await click(`Array.from(document.querySelectorAll('[role="menuitem"]')).find(b => b.textContent.trim() === 'Details')`);
  await wait(`document.activeElement?.id === 'record-inspection-title'`);
  await wait(`(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; })()`);
  const panel = await evaluate(`document.querySelector('.record-panel').innerText.replace(/\\s+/g, ' ')`);
  assert(panel.includes('Sample record — fictional work'));
  for (const sentence of LIMIT_SENTENCES) {
    assert.equal(panel.split(sentence).length - 1, 1, `limits sentence visible once: ${sentence}`);
  }
  await shot('desktop-record-panel');
  await key('Escape');
  await wait(`!document.querySelector('.record-panel')`);
  assert(await evaluate(`document.activeElement === ${opener}`), 'focus back on the More button that opened Details');
  counts.record++;

  // 6. The key notice stays dismissed across reloads.
  await click(`Array.from(document.querySelectorAll('.key-notice button')).find(b => b.textContent === 'Dismiss')`);
  await wait(`!document.querySelector('.key-notice')`);
  await load(origin + '/');
  assert.equal(await evaluate(`!!document.querySelector('.key-notice')`), false);

  // 7. Footer maintainer wordmark matches traceweave.org and links to seatbeltlabs.com.
  const mark = await evaluate(`(async () => {
    const a = document.querySelector('footer a.seatbelt-wordmark');
    await document.fonts.ready;
    const st = getComputedStyle(a);
    return { href: a.href, text: a.textContent.trim(), weight: st.fontWeight, family: st.fontFamily, loaded: document.fonts.check('800 16px Archivo') };
  })()`);
  assert.equal(mark.href, 'https://seatbeltlabs.com/');
  assert.equal(mark.text, 'SEATBELT LABS');
  assert.equal(mark.weight, '800');
  assert(mark.family.startsWith('Archivo'), mark.family);
  assert(mark.loaded, 'Archivo 800 served from this origin');

  // 8. No request left the local origin.
  const foreign = requests.filter((u) => !u.startsWith(origin + '/') && !/^(data|blob|about):/.test(u));
  assert.deepEqual(foreign, [], 'requests to other origins');
  assert.equal(exceptions.length, 0, `Runtime exceptions: ${JSON.stringify(exceptions)}`);
  console.log(JSON.stringify({ scope: 'loopback headless Chrome; static export', counts, requests: requests.length, foreign: foreign.length }, null, 2));
} finally {
  ws?.close();
  // Wait for Chrome to exit before removing its profile; it may still be writing to it.
  const exited = chrome.exitCode !== null ? Promise.resolve() : new Promise((r) => chrome.once('exit', r));
  chrome.kill('SIGTERM');
  server.close();
  await Promise.race([exited, delay(5000)]);
  // Chrome's helper processes can still be writing the profile; a leftover temp dir is not a test failure.
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch (error) { console.warn(`Could not remove ${tmp}: ${error.message}`); }
}

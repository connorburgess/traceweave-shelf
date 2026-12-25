/** Headless Chrome checks for Shelf cards (B4): status lines and dates, sort, the More menu
 * by keyboard, Details next to its card, record download name and bytes, Remove with Undo,
 * backup wording after a restore, and the first-run backup step. Serves the static export
 * in out/. Records every request and fails on any origin other than the local test server.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { readDownload } from '../support/wait-for-download.mjs';

const root = process.cwd();
const outDir = process.env.SHELF_RENDER_ROOT || path.join(root, 'out');
const evidence = process.env.SHELF_CARDS_EVIDENCE_DIR || null;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-cards-'));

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
  const downloads = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error))); else p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params);
    else if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    else if (m.method.startsWith('Browser.download')) downloads.push(m);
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
    const vk = { Enter: 13, Tab: 9, Escape: 27, ArrowRight: 39, ArrowLeft: 37, Home: 36, End: 35 }[k] || 0;
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, modifiers, windowsVirtualKeyCode: vk });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, modifiers, windowsVirtualKeyCode: vk });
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
  // Arrow keys and Enter (with its text, so a focused button activates) for the menu checks.
  const press = async (k) => {
    const vk = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35 }[k] || 0;
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: vk, text: k === 'Enter' ? '\r' : undefined });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk });
    await delay(80);
  };
  const stored = () => evaluate(`localStorage.getItem('tw_shelf_cards_v1')`);
  const article = (i) => `document.querySelectorAll('.cards-grid article')[${i}]`;
  const moreButton = (i) => `${article(i)}.querySelector('button[aria-haspopup="menu"]')`;
  const menuItem = (label) => `Array.from(document.querySelectorAll('[role="menuitem"]')).find(b => b.textContent.trim() === ${JSON.stringify(label)})`;
  const titles = () => evaluate(`Array.from(document.querySelectorAll('.cards-grid article .concrete-title')).map(h => h.textContent.trim())`);
  const keysButton = `Array.from(document.querySelectorAll('header button')).find(b => b.textContent.includes('Keys & Backup'))`;
  const button = (text, scope = 'document') => `Array.from(${scope}.querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
  const download = path.join(tmp, 'downloads');
  fs.mkdirSync(download);
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: download, eventsEnabled: true });
  const waitFile = (name) => readDownload(downloads, download, name);

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Network.enable');
  await call('DOM.enable');
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await viewport(1366, 900, false);
  const counts = { firstRun: 0, status: 0, sort: 0, menu: 0, details: 0, download: 0, undo: 0, restore: 0, phone: 0 };

  // S9. Fresh storage: "Back up your key" waits for a key; the tiles are not controls.
  await load(origin + '/');
  assert.equal(await evaluate('localStorage.length'), 0, 'fresh storage');
  const backupStep = `Array.from(document.querySelectorAll('.first-steps li')).find(li => li.textContent.includes('Back up your key')).querySelector('button')`;
  assert.equal(await evaluate(`${backupStep}.disabled`), true, 'no key yet');
  assert(await evaluate(`document.querySelector('.first-steps').textContent.includes('After your first registration.')`));
  assert.equal(await evaluate(`document.querySelectorAll('.specimen-strip button, .specimen-strip a, .specimen-strip [tabindex]').length`), 0);
  await shot('first-run-no-key');

  // K-1. Download an empty backup before creating any sample keys. Midnight in Bangkok
  // is still the previous day in UTC. Reload to discard the fixed clock and export status.
  await call('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Bangkok' });
  await click(keysButton);
  await wait(`!!document.querySelector('[role="dialog"]')`);
  await evaluate(`window.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : ['2027-12-31T17:00:00Z'])); }
  }; true`);
  await click(button('Export JSON backup'));
  const emptyBackup = JSON.parse(await waitFile('traceweave-shelf-backup-2028-01-01.json'));
  assert.equal(emptyBackup.exportedAt, '2027-12-31T17:00:00Z');
  assert.deepEqual(emptyBackup.keys, []);
  counts.download++;
  await evaluate('localStorage.clear()');
  await call('Emulation.setTimezoneOverride', { timezoneId: '' });
  await load(origin + '/');

  await click(`Array.from(document.querySelectorAll('.landing button')).find(b => b.textContent.includes('explore sample cards'))`);
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);
  await click(button('Clear sample cards'));
  await wait(`!!document.querySelector('.first-steps')`);
  assert.equal(await evaluate(`${backupStep}.disabled`), false, 'a key exists after sample cards');
  counts.firstRun++;
  // K-4. Review the sample key change without generating another key.
  {
    const drawer = `document.querySelector('[role="dialog"]')`;
    const review = `document.querySelector('#rotate-key-review')`;
    const rotate = button('Rotate key', drawer);
    const cancel = button('Cancel', review);
    const openReview = async () => {
      await click(rotate);
      await wait(`!!${review} && document.activeElement === ${cancel}`);
      assert(await evaluate(`${review}.innerText.includes('Export again afterward')`));
    };
    await evaluate(`(() => {
      const read = () => localStorage.getItem('tw_shelf_keys_v1');
      const original = read();
      window.sampleKeysUnchanged = () => !!original && read() === original;
    })()`);
    await click(keysButton);
    await wait(`!!${drawer}`);
    await openReview();
    await key('Escape');
    await wait(`!!${drawer} && !${review} && document.activeElement === ${rotate}`);
    await openReview();
    await click(cancel);
    await wait(`!!${drawer} && !${review} && document.activeElement === ${rotate}`);
    await openReview();
    await click(`${drawer}.querySelector('[aria-label="Close drawer"]')`);
    await wait(`!${drawer}`);
    await click(keysButton);
    await wait(`!!${drawer} && !${review}`);
    assert(await evaluate('window.sampleKeysUnchanged()'));
    await evaluate('delete window.sampleKeysUnchanged');
    await key('Escape');
    await wait(`!${drawer}`);
  }


  // Cards with distinct, made-up dates and titles (stored card fields only; bundles untouched).
  await click(`Array.from(document.querySelectorAll('.landing button')).find(b => b.textContent.includes('explore sample cards'))`);
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);
  await evaluate(`(() => {
    const cards = JSON.parse(localStorage.getItem('tw_shelf_cards_v1'));
    const plan = [['Quiet Orchard Ledger', '2026-12-02T10:00:00Z'], ['basalt study', '2026-12-09T10:00:00Z'], ['Amber Corridor', '2026-12-05T10:00:00Z'], ['Cedar Notes 10', '2026-12-07T10:00:00Z']];
    cards.forEach((c, i) => { c.title = plan[i][0]; c.registeredAt = plan[i][1]; c.isSample = false; });
    localStorage.setItem('tw_shelf_cards_v1', JSON.stringify(cards));
    localStorage.setItem('tw_shelf_key_notice_dismissed_v1', '1');
  })()`);
  await load(origin + '/');
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);

  // S2, S3. The positive fact leads; the limits keep their words and stay visible.
  const lines = await evaluate(`Array.from(document.querySelectorAll('.cards-grid article')).map(a => ({
    signed: a.querySelector('.concrete-fixed-line').innerText,
    limits: a.querySelector('.concrete-limits-line').innerText,
    limitsVisible: a.querySelector('.concrete-limits-line').checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    claim: a.querySelector('.concrete-claim-line')?.innerText ?? null,
  }))`);
  for (const l of lines) {
    assert.match(l.signed, /^Signed with your key · registered \S.*\d{4}$/, l.signed);
    assert.equal(l.limits, 'time not proved · not checked here');
    assert.equal(l.limitsVisible, true);
    assert.match(l.claim, /^You said: made \S.*\d{4}$/, String(l.claim));
  }
  counts.status++;

  // S3. Sort: newest first by default, then by title.
  assert.deepEqual(await titles(), ['basalt study', 'Cedar Notes 10', 'Amber Corridor', 'Quiet Orchard Ledger']);
  const before = await stored();
  await evaluate(`(() => {
    const select = document.querySelector('.sort-control select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'title');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(`document.querySelector('.cards-grid article .concrete-title').textContent.trim() === 'Amber Corridor'`);
  assert.deepEqual(await titles(), ['Amber Corridor', 'basalt study', 'Cedar Notes 10', 'Quiet Orchard Ledger']);
  assert.equal(await stored(), before, 'sorting does not rewrite storage');
  await evaluate(`(() => {
    const select = document.querySelector('.sort-control select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'newest');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await wait(`document.querySelector('.cards-grid article .concrete-title').textContent.trim() === 'basalt study'`);
  counts.sort++;
  await shot('desktop-cards');

  // S6. Primary, secondary, then a keyboard menu with the rest.
  const visible = await evaluate(`Array.from(${article(0)}.querySelectorAll('.concrete-actions > button')).map(b => [b.textContent.trim(), b.classList.contains('btn-primary')])`);
  assert.deepEqual(visible, [['Download record', true], ['Copy reference', false], ['Verify', false]]);
  await evaluate(`${moreButton(0)}.focus()`);
  await press('Enter');
  await wait(`document.activeElement?.getAttribute('role') === 'menuitem'`);
  assert.equal(await evaluate(`${moreButton(0)}.getAttribute('aria-expanded')`), 'true');
  assert.equal(await evaluate(`document.querySelector('[role="menu"]').id === ${moreButton(0)}.getAttribute('aria-controls')`), true);
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[role="menuitem"]')).map(b => b.textContent.trim())`), ['Copy web badge (HTML)', 'Details', 'Remove from Shelf']);
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Copy web badge (HTML)');
  await press('ArrowDown');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Details');
  await press('End');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Remove from Shelf');
  await press('ArrowDown');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Copy web badge (HTML)', 'wraps');
  await press('ArrowUp');
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`), 'Remove from Shelf', 'wraps back');
  await shot('desktop-menu');
  await press('Escape');
  await wait(`!document.querySelector('[role="menu"]')`);
  assert(await evaluate(`document.activeElement === ${moreButton(0)}`), 'Escape returns to the menu button');
  await press('ArrowUp');
  await wait(`document.activeElement?.textContent.trim() === 'Remove from Shelf'`);
  await press('Tab');
  await wait(`!document.querySelector('[role="menu"]')`);
  // A click outside closes it too.
  await click(moreButton(0));
  await wait(`!!document.querySelector('[role="menu"]')`);
  await click(`document.querySelector('.section-title')`);
  await wait(`!document.querySelector('[role="menu"]')`);
  counts.menu++;

  // S4. Details opens in the row right under its card, with a facts table.
  const first = JSON.parse(await evaluate(`JSON.stringify(JSON.parse(localStorage.getItem('tw_shelf_cards_v1')).find(c => c.title === 'basalt study'))`));
  await evaluate(`${moreButton(0)}.focus()`);
  await press('Enter');
  await wait(`!!${menuItem('Details')}`);
  await press('ArrowDown');
  await press('Enter');
  await wait(`document.activeElement?.id === 'record-inspection-title'`);
  const place = await evaluate(`(() => {
    const cards = document.querySelectorAll('.cards-grid article');
    const panel = document.querySelector('.record-panel');
    const r = (el) => el.getBoundingClientRect();
    return { c0: r(cards[0]).toJSON(), c1: r(cards[1]).toJSON(), c2: r(cards[2]).toJSON(), panel: r(panel).toJSON(),
      afterFirst: cards[0].nextElementSibling === panel,
      facts: Object.fromEntries(Array.from(panel.querySelectorAll('.facts-table tr')).map(tr => [tr.querySelector('th').textContent.trim(), tr.querySelector('td').innerText.trim()])) };
  })()`);
  assert.equal(place.afterFirst, true, 'panel follows its card in reading order');
  assert.equal(Math.round(place.c1.top), Math.round(place.c0.top), 'the card beside it stays in the same row');
  assert(place.panel.top > place.c0.bottom && place.panel.top - Math.max(place.c0.bottom, place.c1.bottom) < 40, JSON.stringify(place));
  assert(place.c2.top > place.panel.bottom, 'the next row comes after the panel');
  assert.equal(place.facts['File name'], first.subjectName);
  assert.equal(place.facts['SHA-256'], first.artifactSha256);
  assert.equal(place.facts['Reference'], first.twRef);
  assert(place.facts['Registered'].endsWith(first.registeredAt), place.facts['Registered']);
  assert(place.facts['You said: made'].includes('your own claim, not checked') && place.facts['You said: made'].endsWith(first.claimedCreatedAt));
  assert(place.facts['Signing key'].startsWith(first.keyid) && place.facts['Signing key'].includes('your key'));
  assert(await evaluate(`document.querySelector('${'.cards-grid article'}').classList.contains('concrete-card-inspected')`));
  await shot('desktop-details');
  const record = "document.querySelector('.record-panel details.verification-record')";
  const summary = `${record}.querySelector('summary')`;
  assert.equal(await evaluate(`${summary}.textContent`), 'What the record says (plain text)');
  assert.equal(await evaluate(`${record}.open`), false, 'record starts closed');
  await click(summary);
  assert.equal(await evaluate(`${record}.open`), true, 'summary opens the record');
  const recordText = `${record}.querySelector('pre')`;
  assert(await evaluate(`${recordText}.checkVisibility()`), 'record text is visible');
  assert.equal(await evaluate(`${recordText}.textContent`), first.renderedText, 'exact stored text');
  assert((await evaluate(`${record}.innerText`)).includes(
    'This text was produced when the record was made. Where it says the file matches, it means the file used at that time; no file is checked on this screen.'
  ), 'Details explains when the file was checked');
  await click(summary);
  assert.equal(await evaluate(`${record}.open`), false, 'summary closes the record');
  await press('Escape');
  await wait(`!document.querySelector('.record-panel')`);
  assert(await evaluate(`document.activeElement === ${moreButton(0)}`), 'focus back on the More button');
  counts.details++;

  // S7. Download name: file name plus a short reference; bytes as before.
  await click(`${article(0)}.querySelector('.concrete-actions .btn-primary')`);
  const expectedName = `${first.subjectName}.${first.twRef.slice(0, 12)}.bundle.json`;
  assert.equal(await waitFile(expectedName), JSON.stringify(first.bundle, null, 2), 'downloaded bytes are the stored bundle, two-space JSON, as before');
  counts.download++;

  // S5. Remove offers Undo; Undo puts back the exact card in the same place.
  const fullBefore = await stored();
  const second = await evaluate(`${article(1)}.querySelector('.concrete-title').textContent.trim()`);
  const secondStoredIndex = JSON.parse(fullBefore).findIndex((c) => c.title === second);
  await evaluate(`${moreButton(1)}.focus()`);
  await press('ArrowUp');
  await wait(`document.activeElement?.textContent.trim() === 'Remove from Shelf'`);
  await press('Enter');
  await wait(`document.querySelectorAll('.cards-grid article').length === 3`);
  assert.equal(JSON.parse(await stored()).length, 3);
  const toast = await evaluate(`document.querySelector('.undo-toast-region').innerText`);
  assert(toast.includes(`Removed “${second}” from this Shelf.`) && toast.includes('You can undo this for 10 seconds.'), toast);
  assert.equal(await evaluate(`document.querySelector('.undo-toast-region').getAttribute('role')`), 'status');
  await wait(`document.activeElement?.textContent.trim() === 'Undo'`);
  await shot('desktop-undo');
  await press('Enter');
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);
  assert.equal(await stored(), fullBefore, 'Undo restores the exact card at its stored position');
  assert.equal(JSON.parse(await stored())[secondStoredIndex].title, second);
  assert.equal(await evaluate(`!!document.querySelector('.undo-toast')`), false);
  await wait(`document.activeElement?.closest('article')?.querySelector('.concrete-title')?.textContent.trim() === ${JSON.stringify(second)}`);
  counts.undo++;

  // Two removals, one Undo: both come back where they were.
  for (let n = 0; n < 2; n++) {
    await click(moreButton(0));
    await wait(`!!${menuItem('Remove from Shelf')}`);
    await click(menuItem('Remove from Shelf'));
    await wait(`document.querySelectorAll('.cards-grid article').length === ${3 - n}`);
  }
  assert((await evaluate(`document.querySelector('.undo-toast').innerText`)).includes('Removed 2 cards from this Shelf.'));
  await click(button('Undo'));
  await wait(`document.querySelectorAll('.cards-grid article').length === 4`);
  assert.equal(await stored(), fullBefore, 'both cards back in their places');
  counts.undo++;

  // "Download record" from the toast, then the offer lapses after about 10 s.
  const third = JSON.parse(fullBefore).find((c) => c.title === 'Amber Corridor');
  await click(moreButton(2));
  await wait(`!!${menuItem('Remove from Shelf')}`);
  await click(menuItem('Remove from Shelf'));
  await wait(`!!document.querySelector('.undo-toast')`);
  await click(button('Download record', `document.querySelector('.undo-toast')`));
  assert.equal(await waitFile(`${third.subjectName}.${third.twRef.slice(0, 12)}.bundle.json`), JSON.stringify(third.bundle, null, 2));
  await evaluate(`document.activeElement.blur()`);
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
  await delay(10_600);
  assert.equal(await evaluate(`!!document.querySelector('.undo-toast')`), false, 'Undo lapses after 10 s');
  assert.equal(JSON.parse(await stored()).some((c) => c.id === third.id), false);
  counts.undo++;

  const restoredTime = '2026-12-01T10:00:00Z';
  const checkRestored = async (suffix) => {
    const time = `document.querySelector('[role="dialog"] time[datetime="${restoredTime}"]')`;
    await wait(`${time}?.parentElement.textContent.endsWith(${JSON.stringify(suffix)})`);
    const expected = await evaluate(`new Date('${restoredTime}').toLocaleString(undefined, {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    })`);
    assert(await evaluate(`${time}.checkVisibility({ opacityProperty: true, visibilityProperty: true })`));
    assert.equal(await evaluate(`${time}.title`), restoredTime);
    assert.equal(await evaluate(`${time}.parentElement.innerText`), `Restored from a backup exported ${expected}${suffix}`);
  };

  // S10. After a restore the drawer does not say "No backup exported" until a card is added.
  const backup = await evaluate(`JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', exportedAt: '2026-12-01T10:00:00Z', keys: JSON.parse(localStorage.getItem('tw_shelf_keys_v1')), cards: JSON.parse(${JSON.stringify(fullBefore)}), trustedKeys: [], compromiseLookbackDays: 30 })`);
  fs.writeFileSync(path.join(tmp, 'made-up-backup.json'), backup);
  await click(keysButton);
  await wait(`!!document.querySelector('[role="dialog"]')`);
  assert((await evaluate(`document.querySelector('[role="dialog"]').innerText`)).includes('No backup exported from this browser yet.'));
  const emptyFile = path.join(tmp, 'empty-backup.json');
  fs.writeFileSync(emptyFile, JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', exportedAt: '2026-12-01T10:00:00Z', keys: [], cards: [] }));
  const preview = `document.querySelector('#backup-import-preview')`;
  const chooseBackup = async (file) => {
    const { root } = await call('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeId } = await call('DOM.querySelector', { nodeId: root.nodeId, selector: '[role="dialog"] input[type=file]' });
    await call('DOM.setFileInputFiles', { nodeId, files: [file] });
    await wait(`${preview} && document.activeElement === ${button('Cancel', preview)}`);
  };
  await evaluate(`(() => {
    const names = ['keys', 'cards', 'trusted_keys', 'lookback_days', 'restored_backup'];
    const read = name => localStorage.getItem('tw_shelf_' + name + '_v1');
    const initial = names.map(read);
    window.restoreUnchanged = () => names.every((name, i) => read(name) === initial[i]);
  })()`);
  // Even an empty backup could remove everything. Choosing it must be reversible.
  await chooseBackup(emptyFile);
  assert.deepEqual(await evaluate(`Array.from(${preview}.querySelectorAll('tbody tr:first-child td'), c => c.textContent)`), ['3', '0']);
  assert(await evaluate('window.restoreUnchanged()'));
  await press('Enter');
  await wait(`!${preview} && document.activeElement === ${button('Import backup')}`);
  assert(await evaluate('window.restoreUnchanged()'));
  await chooseBackup(emptyFile);
  await key('Escape');
  await wait(`!document.querySelector('[role="dialog"]')`);
  await click(keysButton);
  await wait(`!!document.querySelector('[role="dialog"]')`);
  assert(await evaluate(`!${preview} && window.restoreUnchanged()`));

  // A change made in another tab invalidates the counts under review.
  await chooseBackup(emptyFile);
  const trusted = (text) => evaluate(`localStorage.setItem('tw_shelf_trusted_keys_v1', ${JSON.stringify(text)}); window.dispatchEvent(new StorageEvent('storage', { key: 'tw_shelf_trusted_keys_v1', storageArea: localStorage }))`);
  const trustedBefore = await evaluate(`localStorage.getItem('tw_shelf_trusted_keys_v1')`);
  await trusted(JSON.stringify(['c'.repeat(64)]));
  await wait(`${button('Replace Shelf data', preview)}?.disabled`);
  assert(await evaluate(`document.querySelector('[role="dialog"]').innerText.includes('Your Shelf changed. Choose the backup again to review the new counts.')`));
  if (trustedBefore === null) await evaluate(`localStorage.removeItem('tw_shelf_trusted_keys_v1')`); else await trusted(trustedBefore);
  assert(await evaluate('window.restoreUnchanged()'));
  await load(origin + '/');
  await click(keysButton);
  await wait(`!!document.querySelector('[role="dialog"]')`);
  await chooseBackup(path.join(tmp, 'made-up-backup.json'));
  assert.deepEqual(await evaluate(`Array.from(${preview}.querySelectorAll('tbody tr:first-child td'), c => c.textContent)`), ['3', '4']);
  assert.equal(JSON.parse(await stored()).length, 3);
  await click(button('Replace Shelf data', preview));
  await checkRestored('. No cards added since.');
  assert(!(await evaluate(`document.querySelector('[role="dialog"]').innerText`)).includes('No backup exported'));
  assert.equal(await stored(), fullBefore, 'the confirmed backup replaces the current cards');
  await shot('desktop-restored');
  await key('Escape');
  await wait(`!document.querySelector('[role="dialog"]')`);
  // A card added after the restore (made-up copy with a new id) is counted, across a reload.
  await evaluate(`(() => {
    const cards = JSON.parse(localStorage.getItem('tw_shelf_cards_v1'));
    cards.unshift({ ...cards[0], id: 'made-up-new-card', title: 'Newer Made-up Card' });
    localStorage.setItem('tw_shelf_cards_v1', JSON.stringify(cards));
  })()`);
  await load(origin + '/');
  await click(keysButton);
  await wait(`!!document.querySelector('[role="dialog"]')`);
  await checkRestored('. 1 card added since is not in a backup yet.');
  await key('Escape');
  await wait(`!document.querySelector('[role="dialog"]')`);
  counts.restore++;

  // Phone width: no sideways scroll, and the open menu stays on screen.
  await viewport(375, 812, true);
  await load(origin + '/');
  await wait(`document.querySelectorAll('.cards-grid article').length === 5`);
  assert.equal(await evaluate(`document.documentElement.scrollWidth > window.innerWidth`), false, 'no horizontal overflow');
  await click(moreButton(0));
  await wait(`!!document.querySelector('[role="menu"]')`);
  const menuBox = await evaluate(`document.querySelector('[role="menu"]').getBoundingClientRect().toJSON()`);
  assert(menuBox.left >= 0 && menuBox.right <= 375, JSON.stringify(menuBox));
  await shot('phone-menu');
  await press('Escape');
  await click(moreButton(0));
  await wait(`!!${menuItem('Remove from Shelf')}`);
  await click(menuItem('Remove from Shelf'));
  await wait(`!!document.querySelector('.undo-toast')`);
  const toastBox = await evaluate(`document.querySelector('.undo-toast').getBoundingClientRect().toJSON()`);
  assert(toastBox.left >= 0 && toastBox.right <= 375 && toastBox.bottom <= 812, JSON.stringify(toastBox));
  assert.equal(await evaluate(`document.documentElement.scrollWidth > window.innerWidth`), false);
  await shot('phone-undo');
  counts.phone++;

  const foreign = requests.filter((u) => !u.startsWith(origin + '/') && !/^(data|blob|about):/.test(u));
  assert.deepEqual(foreign, [], 'requests to other origins');
  assert.equal(exceptions.length, 0, `Runtime exceptions: ${JSON.stringify(exceptions)}`);
  console.log(JSON.stringify({ scope: 'loopback headless Chrome; static export; made-up card titles and dates', counts, requests: requests.length, foreign: foreign.length }, null, 2));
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

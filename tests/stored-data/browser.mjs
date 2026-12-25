/** Stored keys and cards are never lost: two tabs, a page restored with Back, samples while registering,
 * data that cannot be read, a failed import and full storage (docs/stored-data.md).
 * Compares the stored text byte for byte, not only what the page shows.
 * Serves the static export in out/ (or SHELF_RENDER_ROOT) to headless Chrome with a fresh profile.
 * Every key, card and backup is made up. Each case has its own browser context, so its own storage;
 * a few run at a time in one Chrome.
 *
 * STORED_DATA_ONLY=<words> runs only the cases with these words in their name.
 * STORED_DATA_EVIDENCE_DIR=<folder> also saves a screenshot of each message.
 * Not checked here: other browsers, physical devices.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { readDownload } from '../support/wait-for-download.mjs';

const outDir = path.resolve(process.env.SHELF_RENDER_ROOT || 'out');
const only = process.env.STORED_DATA_ONLY ?? '', evidence = process.env.STORED_DATA_EVIDENCE_DIR ?? '';
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-stored-data-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Made-up data ----
const KEYS = 'tw_shelf_keys_v1', CARDS = 'tw_shelf_cards_v1', TRUSTED = 'tw_shelf_trusted_keys_v1', DAYS = 'tw_shelf_lookback_days_v1', COUNT = 'tw_shelf_save_count_v1', LAST_BACKUP = 'tw_shelf_last_backup_v1';
const madeUpKey = (label, status = 'active') => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32), hash = createHash('sha256').update(raw).digest('hex');
  return { keyid: hash.slice(0, 16), keySha256: hash, publicKeyHex: raw.toString('hex'), privateKeyPkcs8Base64: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), label, createdAt: '2026-01-01T00:00:00Z', status };
};
const madeUpCard = (n, key, extra = {}) => ({ id: `made-up-${n}`, twRef: `tw1-made-up-${n}`, title: `Made-up work ${n}`, subjectName: 'note.txt', mediaCategory: 'writing', contentKind: 'text-document', artifactSha256: createHash('sha256').update(String(n)).digest('hex'), artifactBytes: 42, keyid: key.keyid, keySha256: key.keySha256, registeredAt: '2026-01-01T00:00:00Z', timeStatus: 'signed-only', bundle: { madeUp: n }, renderedText: 'Made up.', ...extra });
const K1 = madeUpKey('Made-up key 1'), K2 = madeUpKey('Made-up key 2', 'retired'), K3 = madeUpKey('Made-up key 3');
const [C1, C2, C3] = [madeUpCard(1, K1), madeUpCard(2, K2), madeUpCard(3, K1)];
const json = JSON.stringify;
const usual = { [KEYS]: json([K1, K2]), [CARDS]: json([C1, C2, C3]), [TRUSTED]: json(['b'.repeat(64)]), [DAYS]: '45' };
const backup = (keys, cards, trustedKeys = []) => json({ backupVersion: 'traceweave-shelf-backup-v1', exportedAt: '2026-02-02T00:00:00Z', keys, cards, trustedKeys, compromiseLookbackDays: 30 });
let files = 0;
const write = (text) => { const file = path.join(tmp, `made-up-${++files}.json`); fs.writeFileSync(file, text); return file; };

const types = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const route = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (route === '/elsewhere') { res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Another page'); return; }
  const file = path.resolve(outDir, '.' + (route === '/' ? '/index.html' : route));
  if (!file.startsWith(outDir + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = cp.spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions', '--disable-default-apps', '--metrics-recording-only', '--use-mock-keychain', '--password-store=basic', '--no-proxy-server', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', `--user-data-dir=${tmp}/profile`, '--remote-debugging-port=0', 'about:blank',
], { stdio: 'ignore' });

let ws;
const passed = [], failures = [], cases = [];
/** Adds a case. `stored` is in storage before the first page opens. */
const test = (name, stored, fn) => { if (name.includes(only)) cases.push({ name, stored, fn }); };

/** Hears nothing about other tabs, like a tab in the moment before the news arrives. Its saves must be right even so. */
const DEAF = `for(const t of [window,document]){const add=t.addEventListener;t.addEventListener=function(type,...rest){if(!['storage','pageshow','visibilitychange'].includes(type))add.call(this,type,...rest);};}`;
const CANNOT_SAVE = 'Shelf cannot read some of its stored data, so it cannot save.';
/** Holds the engine back until __engine() is called. */
const HOLD_ENGINE = `{const real=window.fetch;let go;const gate=new Promise(r=>{go=r});window.__engine=()=>go();window.fetch=async(url,...rest)=>{if(String(url).includes('.wasm'))await gate;return real(url,...rest);};}`;
/** Holds every signature back until __sign() is called. */
const HOLD_SIGN = `{const real=crypto.subtle.sign.bind(crypto.subtle);let go;const gate=new Promise(r=>{go=r});window.__sign=()=>go();crypto.subtle.sign=async(...a)=>{window.__signing=true;await gate;return real(...a);};}`;

/** Holds every new key back until __key() is called. */
const HOLD_KEY = `{const real=crypto.subtle.generateKey.bind(crypto.subtle);let go;const gate=new Promise(r=>{go=r});window.__key=()=>go();crypto.subtle.generateKey=async(...a)=>{window.__making=true;await gate;return real(...a);};}`;
/** Sees the storage as __see says, once that is set: a tab that another tab's writes have not reached yet. Counts in __asked how often it looked for a later save. */
const LAG = `{const real=Storage.prototype.getItem;window.__see=null;Storage.prototype.getItem=function(k){return window.__see?window.__see[k]??null:real.call(this,k);};
  const query=navigator.locks.query.bind(navigator.locks);window.__asked=0;navigator.locks.query=(...a)=>{window.__asked++;return query(...a);};}`;
/** Keeps in __writes, for every write, its name and what all items were right after it. */
const RECORD = `{const real=Storage.prototype.setItem;window.__writes=[];Storage.prototype.setItem=function(k,v){real.call(this,k,v);if(k!=='filler')window.__writes.push({k,all:Object.fromEntries(Object.entries(localStorage).filter(([n])=>n!=='filler'))});};}`;
/** Nothing is written after the first `n` writes, as if the tab had died there. */
const dieAfter = (n) => `{let left=${n};const {setItem,removeItem}=Storage.prototype;Storage.prototype.setItem=function(...a){if(left-->0)setItem.apply(this,a);else window.__dead=true;};Storage.prototype.removeItem=function(...a){if(left>0)removeItem.apply(this,a);};}`;
const held = (page) => page.evaluate(`navigator.locks.query().then(({held,pending})=>({held:held.map(l=>l.name),pending:pending.map(l=>l.name)}))`);
/** Does not hear these events. */
const deafTo = (...events) => DEAF.replace(`['storage','pageshow','visibilitychange']`, json(events));

/** Fills what is left of the storage, except `room` characters. */
const fill = (room) => `(()=>{let size=4194304,text=localStorage.getItem('filler')??'';while(size>=1){try{localStorage.setItem('filler',text+'x'.repeat(size));text+='x'.repeat(size);}catch{size=Math.floor(size/2);}}localStorage.setItem('filler',text.slice(${room}));})()`;

test('Two new tabs: a work registered in each keeps both cards and one shared key', {}, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF);
  await a.register('first tab'); await b.register('second tab');
  const now = await stored(); signedByStoredKeys(now); assert.deepEqual(titles(now), ['second tab', 'first tab']); assert.equal(parse(now, KEYS).length, 1);
});
test('Two new tabs: works registered at the same moment keep both cards and one shared key', {}, async ({ tab, stored }) => {
  const a = await tab(DEAF + HOLD_KEY), b = await tab(DEAF + HOLD_KEY);
  await Promise.all([a.fill('first tab'), b.fill('second tab')]);
  // Both find no key and make one before either is stored.
  for (const page of [a, b]) { await page.click('Sign & save to Shelf'); await page.wait('window.__making===true'); }
  await Promise.all([a, b].map(async (page) => { await page.evaluate('window.__key()'); await page.says('Saved to your Shelf', 200); }));
  const now = await stored(); signedByStoredKeys(now); assert.deepEqual(titles(now).sort(), ['first tab', 'second tab']); assert.equal(parse(now, KEYS).length, 1);
});
test('Two tabs: sample cards loaded in one keep the card registered in the other', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF);
  await a.register('registered'); const before = await stored();
  await b.click('Load sample cards'); await b.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`);
  const now = await stored(), cards = parse(now, CARDS); signedByStoredKeys(now, 'sample-');
  assert.equal(json(cards.slice(0, 4)), before[CARDS]); assert(cards.slice(4).every((c) => c.isSample) && cards.length === 8); assert.equal(now[KEYS], usual[KEYS]);
  // Clearing the samples in the first tab, which never saw them, takes only the samples.
  await a.open('shelf'); await b.click('Clear sample cards'); await b.wait(`!document.querySelector('[data-card-id^="sample-"]')`);
  assert.equal((await stored())[CARDS], before[CARDS]);
});
test('Two tabs: a storm of saves at once loses none', { ...usual, [CARDS]: json(Array.from({ length: 24 }, (_, n) => madeUpCard(n, K1, { sampleArtifactText: 'x'.repeat(20_000) }))) }, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF);
  // Cards this large take a moment to reach the other tab, longer than the lock takes.
  await Promise.all([a, b].map((page, half) => page.evaluate(`(async()=>{const until=async(met)=>{for(const end=Date.now()+20000;!met();){if(Date.now()>end)throw Error('waited too long');await new Promise(r=>setTimeout(r,2));}};for(let n=${half};n<22;n+=2){const card=document.querySelector('[data-card-id="made-up-'+n+'"]');if(!card)throw Error('no card '+n);
    card.querySelector('[aria-haspopup="menu"]').click();await until(()=>document.querySelector('[role="menuitem"]'));
    Array.from(document.querySelectorAll('[role="menuitem"]')).find(b=>b.textContent==='Remove from Shelf').click();await until(()=>!card.isConnected);}})()`)));
  assert.deepEqual(parse(await stored(), CARDS).map((c) => c.id), ['made-up-22', 'made-up-23']);
});
test('Two tabs: one shows what the other saved, without a reload', usual, async ({ tab }) => {
  const a = await tab(), b = await tab();
  await a.register('registered'); await b.wait(`document.querySelectorAll('[data-card-id]').length===4&&document.querySelector('#tab-shelf').textContent.includes('4')`);
  await b.drawer(); await a.drawer(); await a.click('Rotate key'); await a.click('Switch signing keys'); await a.says('New signing key saved.');
  await b.says('Your signing keys (3)');
  assert.equal(await b.evaluate(`Array.from(document.querySelectorAll('[role="dialog"] .chip')).map(c=>c.textContent).join()`), 'active,retired,retired');
});
test('Two tabs: keys switched in both. The second is told, and no key is lost', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF);
  for (const page of [a, b]) { await page.drawer(); await page.click('Rotate key'); }
  await a.click('Switch signing keys'); await a.says('New signing key saved.'); const now = await stored(), keys = parse(now, KEYS);
  assert.deepEqual(keys.slice(1), [{ ...K1, status: 'retired' }, K2]); assert.equal(keys[0].status, 'active');
  await b.click('Switch signing keys'); await b.says('Your keys changed in another tab. Nothing was changed. Check them and try again.');
  assert.deepEqual(await stored(), now); await b.says('Your signing keys (3)'); await b.shot('keys-changed-in-another-tab');
});
test('Two tabs: a first key generated in both leaves one key', {}, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF); await a.drawer(); await b.drawer();
  await a.click('Generate key'); await a.says('New signing key saved.'); const now = await stored();
  await b.click('Generate key'); await b.says('Your keys changed in another tab.'); assert.deepEqual(await stored(), now);
});
test('Two tabs: a backup imported while the other signs. No card is kept without its key', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF + HOLD_SIGN);
  await b.fill('signed too late'); await b.click('Sign & save to Shelf'); await b.wait('window.__signing===true');
  await a.importFile(backup([K3], [madeUpCard(9, K3)])); await a.click('Replace Shelf data'); await a.says('Restored 1 card(s) and 1 key(s).'); const now = await stored();
  assert.equal(now[KEYS], json([K3])); assert.equal(now[CARDS], json([madeUpCard(9, K3)]));
  await b.evaluate('window.__sign()'); await b.says('The key that signed this is no longer in this browser, so nothing was saved. Try again.');
  assert.deepEqual(await stored(), now); await b.shot('key-no-longer-here');
  await b.sign(); const after = await stored(); assert.deepEqual(titles(after), ['signed too late', 'Made-up work 9']); assert.equal(parse(after, CARDS)[0].keySha256, K3.keySha256); assert.equal(after[KEYS], now[KEYS]);
});
test('Two tabs: a card registered during the review of a backup stops the import', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF);
  await a.importFile(backup([K3], [])); await b.register('just registered'); const now = await stored();
  await a.click('Replace Shelf data'); await a.says('Your Shelf changed. Choose the backup again to review the new counts.');
  assert.deepEqual(await stored(), now);
});
test('Two tabs: remove and Undo while the other tab saves', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF), b = await tab(DEAF);
  await a.remove('made-up-2'); await b.register('from the other tab');
  // This tab still shows the removed card. Removing it again changes nothing.
  await b.open('shelf'); let now = await stored(); assert.deepEqual(titles(now), ['from the other tab', 'Made-up work 1', 'Made-up work 3']);
  await a.click('Undo'); await a.wait(`!!document.querySelector('[data-card-id="made-up-2"]')`); now = await stored();
  assert.deepEqual(titles(now).sort(), ['Made-up work 1', 'Made-up work 2', 'Made-up work 3', 'from the other tab']); assert.equal(json(parse(now, CARDS).find((c) => c.id === 'made-up-2')), json(C2));
});
test('Two tabs: Undo does not bring back a card whose key an import removed', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF); await a.remove('made-up-1');
  const b = await tab(DEAF); await b.importFile(backup([K3], [])); await b.click('Replace Shelf data'); await b.says('Restored 0 card(s) and 1 key(s).'); const now = await stored();
  // On a phone the message is far below the top of the page.
  await a.phone(); await a.evaluate('scrollTo(0,0)');
  await a.click('Undo'); await a.says('The card was not put back. The key that signed it is no longer in this browser.');
  assert.equal(await a.evaluate(`(()=>{const r=document.querySelector('#panel-shelf .field-error').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()`), true, 'the message is on screen'); assert.deepEqual(await stored(), now);
  assert.equal(await a.evaluate(`!!${a.button('Download record')}`), true, 'its record can still be downloaded'); await a.shot('undo-refused');
});
test('A page restored with Back shows the card registered meanwhile, and its samples keep it', usual, async ({ tab, stored }) => {
  const a = await tab(`addEventListener('pageshow',e=>{window.__restored=e.persisted});`), b = await tab();
  await a.go('/elsewhere'); await b.register('registered meanwhile'); const before = await stored();
  await a.back(); await a.wait(`window.__restored===true`);
  // Clicked at once, as a person might; then the page must also show the card.
  await a.click('Load sample cards'); await a.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`);
  assert.equal(json(parse(await stored(), CARDS).slice(0, 4)), before[CARDS]); assert.equal((await stored())[KEYS], usual[KEYS]);
});
test('A page restored with Back shows what was saved meanwhile', usual, async ({ tab }) => {
  const a = await tab(`addEventListener('pageshow',e=>{window.__restored=e.persisted});${deafTo('storage', 'visibilitychange')}`), b = await tab();
  await a.go('/elsewhere'); await b.register('registered meanwhile'); await a.back(); await a.wait(`window.__restored===true`);
  await a.wait(`document.querySelectorAll('[data-card-id]').length===4`);
});
test('A tab looked at again shows what was saved meanwhile', usual, async ({ tab }) => {
  const a = await tab(deafTo('storage', 'pageshow')), b = await tab(); await b.register('registered meanwhile'); await delay(300);
  assert.equal(await a.evaluate(`document.querySelectorAll('[data-card-id]').length`), 3);
  await a.evaluate(`void document.dispatchEvent(new Event('visibilitychange'))`); await a.wait(`document.querySelectorAll('[data-card-id]').length===4`);
});
test('One tab: a work registered while the sample cards are being signed stays', usual, async ({ tab, stored }) => {
  const a = await tab(HOLD_ENGINE);
  await a.click('Load sample cards'); await a.fill('registered during samples'); await a.click('Sign & save to Shelf'); await delay(300);
  await a.evaluate('window.__engine()'); await a.says('Saved to your Shelf'); await a.open('shelf'); await a.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`);
  const now = await stored(); assert.deepEqual(titles(now).slice(0, 4), ['registered during samples', 'Made-up work 1', 'Made-up work 2', 'Made-up work 3']); assert.equal(parse(now, CARDS).length, 8); assert.equal(now[KEYS], usual[KEYS]);
});

// ---- The counter that tells a tab whether it sees the last save ----
const manyCards = Array.from({ length: 60 }, (_, n) => madeUpCard(n, K1, { sampleArtifactText: 'x'.repeat(20_000) }));
for (const [what, count, room] of [['the counter goes up', '1', 5000], ['with no room for the counter, the lock is held', null, 10]])
  test(`Two tabs, almost full storage: a failed import that was put back is waited for (${what})`, { ...usual, [CARDS]: json(manyCards), ...(count && { [COUNT]: count }) }, async ({ tab, stored }) => {
    const a = await tab(DEAF + RECORD), b = await tab(DEAF + LAG + HOLD_SIGN);
    await b.fill('from the other tab'); await b.click('Sign & save to Shelf'); await b.wait('window.__signing===true');
    await a.evaluate(fill(room)); const before = await stored();
    // The backup's one small card is written first; then its key, longer than all the cards, does not fit.
    await a.importFile(backup([{ ...K3, label: 'z'.repeat(1_300_000) }], [madeUpCard(99, K3)]));
    await a.evaluate(`void(window.__status=Array.from(document.querySelectorAll('[role="dialog"] [role="status"]')).filter(e=>!e.textContent))`); await a.click('Replace Shelf data');
    const half = `window.__writes.find(w=>w.k==='${CARDS}'&&w.all['${CARDS}'].length<5000)?.all`; await a.wait(`!!(${half})`);
    // The other tab still sees the half-written state, and wants to save now.
    await b.evaluate(`window.__see=${json(await a.evaluate(half))};window.__asked=0;window.__sign()`);
    if (count) await b.wait('window.__asked>=3'); // It looked, and looked again: it waits.
    else for (let i = 0; !(await held(a)).pending.includes('tw-shelf-save'); i++) { assert(i < 60, 'the other tab waits for the lock'); await delay(50); }
    assert.deepEqual(await stored(), before, 'nothing is saved on top of the half-written state');
    if (!count) { // The lock is held for five seconds. The page says what it is doing, in a region that was there before.
      assert.equal(await a.evaluate(`window.__status.some(e=>e.isConnected&&e.checkVisibility()&&e.offsetHeight>5&&e.textContent==='Replacing your Shelf data…')`), true);
      await a.evaluate(`window.__status.find(e=>e.textContent).scrollIntoView({block:'center'})`); await a.shot('replacing');
    }
    await a.evaluate(`localStorage.removeItem('filler')`); await b.evaluate('window.__see=null'); await b.says('Saved to your Shelf', 200);
    const now = await stored(); assert.equal(titles(now)[0], 'from the other tab'); assert.equal(json(parse(now, CARDS).slice(1)), before[CARDS]); assert.equal(now[KEYS], before[KEYS]);
    await a.says('Browser local storage quota exceeded.', 200); await a.wait(`!document.querySelector('[role="dialog"]').innerText.includes('Replacing your Shelf data')`);
  });
// The old and new keys fit together, but not the cards, so the keys are put back. The second order starts with the cards and writes nothing.
test('Two tabs: a put-back in the first order counts even if the second order writes nothing', { ...usual, [DAYS]: '30', [COUNT]: '1' }, async ({ tab, stored }) => {
  const a = await tab(DEAF + RECORD), b = await tab(DEAF + LAG + HOLD_SIGN);
  await b.fill('from the other tab'); await b.click('Sign & save to Shelf'); await b.wait('window.__signing===true');
  await a.evaluate(fill(5000)); const before = await stored();
  await a.importFile(backup([K1, K2, K3], [C1, C2, C3, madeUpCard(9, K3, { renderedText: 'y'.repeat(60_000) })], ['b'.repeat(64)])); await a.click('Replace Shelf data'); await a.says('Browser local storage quota exceeded.', 200);
  const writes = await a.evaluate('window.__writes'); assert.equal(writes.filter((w) => w.k === CARDS).length, 0, 'the cards never fit'); const half = writes.find((w) => w.k === KEYS).all; assert.equal(half[KEYS], json([K1, K2, K3]));
  // The other tab still sees the keys of the failed import, and waits.
  await b.evaluate(`window.__see=${json(half)};window.__asked=0;window.__sign()`); await b.wait('window.__asked>=3'); assert.deepEqual(await stored(), before);
  await b.evaluate('window.__see=null'); await b.says('Saved to your Shelf', 200);
  const now = await stored(); assert.deepEqual(titles(now), ['from the other tab', 'Made-up work 1', 'Made-up work 2', 'Made-up work 3']); assert.equal(now[KEYS], before[KEYS]);
});
for (const count of ['-1', 'Infinity', '9007199254740992', '1000000000', '1.5', 'text', '', '999999999'])
  test(`A counter of "${count}" neither stops saving nor switches the protection off`, { ...usual, [COUNT]: count }, async ({ tab, stored }) => {
    const a = await tab(DEAF), b = await tab(DEAF + LAG + HOLD_SIGN), counted = (page) => page.evaluate(`localStorage.getItem('${COUNT}')`);
    await b.fill('from the other tab'); await b.click('Sign & save to Shelf'); await b.wait('window.__signing===true');
    const old = await a.evaluate('Object.fromEntries(Object.entries(localStorage))');
    await a.remove('made-up-1'); const first = count === '999999999' ? '0' : '1'; assert.equal(await counted(a), first);
    // The other tab does not see that save yet.
    await b.evaluate(`window.__see=${json(old)};window.__asked=0;window.__sign()`); await b.wait('window.__asked>=3'); await b.evaluate('window.__see=null'); await b.says('Saved to your Shelf', 200);
    assert.deepEqual(titles(await stored()), ['from the other tab', 'Made-up work 2', 'Made-up work 3']); assert.equal(await counted(b), String(Number(first) + 1)); // Asked of the tab that saved: the other sees it a moment later.
  });
test('Each save writes the counter once, and last', { ...usual, [KEYS]: json([K1, ...Array(40).fill(K2)]) }, async ({ tab, stored }) => {
  const a = await tab(RECORD);
  const check = async (what) => {
    const writes = (await a.evaluate('window.__writes.splice(0)')).filter((w) => [KEYS, CARDS, TRUSTED, DAYS, COUNT].includes(w.k)), now = await stored();
    assert.equal(writes.map((w) => w.k).indexOf(COUNT), writes.length - 1, `${what}: ${writes.map((w) => w.k)}`);
    for (const key of [KEYS, CARDS, TRUSTED, DAYS]) assert.equal(writes.at(-1).all[key], now[key], `${what}: everything is in place when the counter goes up`);
  };
  await a.register('registered'); await check('register'); await a.remove('made-up-1'); await check('remove');
  await a.evaluate(fill(200)); await a.importFile(backup([K3], [madeUpCard(9, K3, { renderedText: 'y'.repeat(10_000) })], Array.from({ length: 500 }, (_, n) => createHash('sha256').update('t' + n).digest('hex'))));
  await a.evaluate('window.__writes=[]'); await a.click('Replace Shelf data'); await a.says('Browser local storage quota exceeded.');
  // What is put back goes through the same writes, so the counter comes after that too.
  await check('an import put back');
  await a.evaluate(`localStorage.removeItem('filler')`); await a.importFile(backup([K3], [madeUpCard(9, K3)])); await a.click('Replace Shelf data'); await a.says('Restored 1 card(s) and 1 key(s).'); await check('import');
});
test('A save stays marked long enough for the other tabs to see it', usual, async ({ tab }) => {
  const a = await tab(); await a.remove('made-up-1');
  assert((await a.evaluate(`new Promise(r=>setTimeout(r,1000)).then(()=>navigator.locks.query()).then(({held})=>held.map(l=>l.name))`)).includes('tw-shelf-saved-1'));
});
test('After the stored data is cleared in another tab, the first save works', usual, async ({ tab, stored }) => {
  // The clock of the first tab stands still, so its mark ends only because its save is gone.
  const a = await tab('{const now=Date.now();Date.now=()=>now;}'), b = await tab(), c = await tab();
  await a.remove('made-up-1'); assert((await held(a)).held.includes('tw-shelf-saved-1')); await stored();
  await c.evaluate('localStorage.clear()'); await b.wait(`!!document.querySelector('.landing')`);
  await b.click('explore sample cards'); await b.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`);
  const now = await stored(); signedByStoredKeys(now); assert.equal(parse(now, CARDS).length, 4);
});
test('A lock that never comes free ends in a message', usual, async ({ tab, stored }) => {
  const a = await tab(`{const real=window.setTimeout;window.setTimeout=(fn,ms,...rest)=>real(fn,ms===8000?800:ms,...rest);}`), b = await tab();
  await b.evaluate(`new Promise(ok=>void navigator.locks.request('tw-shelf-save',()=>{ok(true);return new Promise(()=>{});}))`);
  await a.click('Load sample cards'); await a.says('The sample cards were not added. Shelf could not save just now.'); assert.deepEqual(await stored(), usual);
});

// ---- A tab that dies during an import ----
for (const [what, oldKeys, newKeys] of [['many old keys', [K1, K2, ...Array.from({ length: 40 }, (_, n) => ({ ...K2, label: `Old ${n}` }))], [K3]], ['many new keys', [K1, K2], [K3, ...Array.from({ length: 40 }, (_, n) => ({ ...K2, keySha256: createHash('sha256').update('new' + n).digest('hex'), label: `New ${n}` }))]]])
  test(`A tab that dies at any point of an import leaves no card without its key (${what})`, { ...usual, [KEYS]: json(oldKeys) }, async ({ tab, stored }) => {
    const seen = new Set(), seed = { ...usual, [KEYS]: json(oldKeys) }, first = await tab('', '/elsewhere');
    for (let n = 0; n <= 6; n++) {
      await first.evaluate(`localStorage.clear();for(const [k,v] of Object.entries(${json(seed)}))localStorage.setItem(k,v)`); await stored();
      const a = await tab(DEAF + dieAfter(n)); await a.importFile(backup(newKeys, [madeUpCard(9, K3, { renderedText: 'y'.repeat(3000) })])); await a.click('Replace Shelf data'); await a.says('Restored');
      const now = await stored(); signedByStoredKeys(now); seen.add(json(titles(now)));
    }
    assert.equal(seen.size, 2, 'some died before the cards were written, some after');
  });
for (const [what, room, oldKeys, newKeys, newCards] of [
  ['both lists shrink', 10, [K1, K2, { ...K2, label: 'Old 3' }], [K3], [madeUpCard(9, K3)]],
  ['both lists grow', 1100, [K1, K2], [K3, { ...K2, label: 'New 2' }, { ...K2, label: 'New 3' }], [6, 7, 8, 9].map((n) => madeUpCard(n, K3))],
]) test(`Full storage: a tab that dies during an import drops no key before the new cards are in (${what})`, { ...usual, [KEYS]: json(oldKeys) }, async ({ tab, stored }) => {
  // There is no room to store the old and new keys together.
  const seen = new Set(), seed = { ...usual, [KEYS]: json(oldKeys) }, first = await tab('', '/elsewhere');
  for (let n = 0; n <= 7; n++) {
    await first.evaluate(`localStorage.clear();for(const [k,v] of Object.entries(${json(seed)}))localStorage.setItem(k,v)`); await first.evaluate(fill(room)); await stored();
    const a = await tab(DEAF + dieAfter(n)); await a.importFile(backup(newKeys, newCards)); await a.click('Replace Shelf data'); await a.says('Restored');
    const now = await stored(); if (now[CARDS] === usual[CARDS]) signedByStoredKeys(now); seen.add(now[CARDS]);
  }
  assert.deepEqual([...seen], [usual[CARDS], json(newCards)]);
});
test('Full storage: an import that fits once the old keys are gone is not refused', { ...usual, [KEYS]: json([K1, ...Array.from({ length: 40 }, (_, n) => ({ ...K2, label: `Old ${n}` }))]) }, async ({ tab, stored }) => {
  const a = await tab(), cards = [madeUpCard(9, K3, { renderedText: 'y'.repeat(10_000) })]; await a.evaluate(fill(200));
  await a.importFile(backup([K3], cards)); await a.click('Replace Shelf data'); await a.says('Restored 1 card(s) and 1 key(s).');
  const now = await stored(); assert.equal(now[KEYS], json([K3])); assert.equal(now[CARDS], json(cards));
});
test('Two tabs: sample cards are not saved once an import removed their key', usual, async ({ tab, stored }) => {
  const a = await tab(DEAF + HOLD_SIGN), b = await tab(DEAF);
  await a.click('Load sample cards'); await a.wait('window.__signing===true');
  await b.importFile(backup([K3], [])); await b.click('Replace Shelf data'); await b.says('Restored 0 card(s) and 1 key(s).'); const now = await stored();
  await a.evaluate('window.__sign()'); await a.says('The sample cards were not added. The key that signed this is no longer in this browser, so nothing was saved. Try again.'); assert.deepEqual(await stored(), now);
});
test('Two tabs: a backup holds what the other tab just saved', usual, async ({ tab, stored, downloaded }) => {
  const a = await tab(DEAF), b = await tab(DEAF); await b.register('just saved'); await stored();
  await a.drawer(); await a.click('Export JSON backup'); const file = JSON.parse(await downloaded(/^traceweave-shelf-backup-/)); assert.equal(json(file.cards), (await stored())[CARDS]);
});
test('Undo keeps focus when another tab empties the Shelf', usual, async ({ tab }) => {
  const a = await tab(), b = await tab(DEAF); const undo = `document.activeElement===${a.button('Undo')}`;
  await a.remove('made-up-1'); await a.wait(undo); await delay(300);
  await b.evaluate(`location.reload()`); await delay(300); await b.wait(`document.querySelectorAll('[data-card-id]').length===2`);
  await b.importFile(backup([K1], [])); await b.click('Replace Shelf data'); await b.says('Restored 0 card(s) and 1 key(s).');
  await a.wait(`!!document.querySelector('.landing')`); assert.equal(await a.evaluate(undo), true);
});

const CANNOT_READ = 'Shelf cannot read some of the data stored in this browser. Shelf has not deleted anything and will not save over it.';
const DOWNLOAD = 'Download the stored data to keep a copy. It is not a backup, and Shelf cannot import it. It can include your private signing keys, unencrypted. Anyone who has those keys can sign as you.';
const WAY_OUT = "To use Shelf again, download the data first, then clear this site's data in your browser settings. This deletes the keys and cards stored here.";
for (const [what, damage] of [
  ['cards cut short', { [CARDS]: usual[CARDS].slice(0, -9) + '\ud800' }],
  ['keys cut short', { [KEYS]: usual[KEYS].slice(0, -9) }],
  ['both cut short', { [KEYS]: usual[KEYS].slice(0, -9), [CARDS]: usual[CARDS].slice(0, -9) }],
  ['cards that are not a list', { [CARDS]: '{"cards":[]}' }],
  ['trusted keys cut short', { [TRUSTED]: '["bbb' }],
]) test(`Unreadable: ${what}. The page says so and saves nothing over it`, { ...usual, ...damage }, async ({ tab, stored, downloaded }) => {
  const before = await stored(), a = await tab();
  // Every way to save, as far as each version of the page offers it.
  for (const label of ['explore sample cards', 'Load sample cards']) if (await a.evaluate(`!!${a.button(label)}`)) { await a.click(label); await delay(400); }
  assert.deepEqual(await stored(), before);
  await a.says(CANNOT_READ); await a.says(DOWNLOAD); await a.says(WAY_OUT); assert.equal(await a.evaluate(`document.querySelector('.stored-data-notice').getAttribute('role')`), 'alert'); assert.equal(await a.evaluate(`!document.querySelector('.landing')`), true, 'does not look like an empty Shelf'); await a.shot(`unreadable-${what.replaceAll(' ', '-')}`);
  await a.fill('cannot be saved'); await a.click('Sign & save to Shelf'); await a.says(CANNOT_SAVE); assert.deepEqual(await stored(), before);
  await a.drawer(); await a.says(CANNOT_SAVE); await a.says('A backup leaves out the stored data that Shelf cannot read.');
  assert.equal(await a.evaluate(`/signing keys \\(0\\)/i.test(document.querySelector('[role="dialog"]').innerText)`), false, 'does not say there are no keys');
  // A backup of the rest is possible, but does not count as one. The look-back setting is not saved either.
  await a.click('Export JSON backup'); await downloaded(/^traceweave-shelf-backup-/); assert.equal(await a.evaluate(`localStorage.getItem('${LAST_BACKUP}')`), null); await a.says('No backup exported from this browser yet.');
  await a.evaluate(`(()=>{document.querySelector('.drawer-advanced').open=true;const e=document.querySelector('#lookback-days');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'50');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await a.wait(`document.querySelector('#trusted-key-error')?.textContent===${json(CANNOT_SAVE)}`); assert.deepEqual(await stored(), before);
  await a.evaluate(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(b=>/^(Generate|Rotate) key$/.test(b.textContent)).click()`);
  await a.importFile(backup([K3], [])); assert.equal(await a.evaluate(`${a.button('Replace Shelf data')}.disabled`), true); assert.equal(await a.evaluate(`document.querySelector('#backup-import-preview table').checkVisibility()`), false, 'no counts of what cannot be read'); await a.shot(`unreadable-drawer-${what.replaceAll(' ', '-')}`);
  await a.closeDrawer(); await a.click('Download stored data');
  const file = JSON.parse(await downloaded(/^traceweave-shelf-stored-data-\d{4}-\d\d-\d\d\.json$/));
  assert.deepEqual(file, before, 'the download holds the exact stored text'); assert.deepEqual(await stored(), before);
});
test('Unreadable: a browser that refuses to read but would save', usual, async ({ tab, stored }) => {
  const before = await stored(), a = await tab(`{const real=Storage.prototype.getItem;window.__real=real;Storage.prototype.getItem=function(k){if(k==='${CARDS}')throw new DOMException('made up','SecurityError');return real.call(this,k);};}`);
  for (const label of ['explore sample cards', 'Load sample cards']) if (await a.evaluate(`!!${a.button(label)}`)) { await a.click(label); await delay(400); }
  assert.deepEqual(await stored(), before); await a.says('This browser does not let Shelf read its stored data. Shelf cannot show or save your keys and cards.'); await a.shot('storage-blocked');
  await a.fill('cannot be saved'); await a.click('Sign & save to Shelf'); await a.says('Could not save to browser local storage.'); assert.deepEqual(await stored(), before);
});
test('A few bad entries cost neither the page nor the others, and stay stored', { ...usual, [KEYS]: json([null, K1, K2]), [CARDS]: json([C1, null, C2, { id: 'half a card' }, 7, C3]) }, async ({ tab, stored, downloaded }) => {
  const a = await tab(), before = await stored();
  await a.wait(`document.querySelectorAll('[data-card-id]').length===3`); await a.says('Shelf cannot read 4 stored entries. They were not deleted, and everything else works.'); await a.says(DOWNLOAD); assert.equal(await a.evaluate(`document.body.innerText.includes('To use Shelf again')`), false); await a.shot('bad-entries');
  await a.remove('made-up-2'); assert.equal((await stored())[CARDS], json([C1, null, { id: 'half a card' }, 7, C3]));
  await a.click('Undo'); await a.wait(`document.querySelectorAll('[data-card-id]').length===3`); assert.equal((await stored())[CARDS], before[CARDS], 'back in its place');
  await a.register('next to bad entries'); const now = await stored(); assert.equal(json(parse(now, CARDS).slice(1)), before[CARDS]); assert.equal(now[KEYS], before[KEYS]);
  await a.drawer(); await a.click('Export JSON backup'); const file = JSON.parse(await downloaded(/^traceweave-shelf-backup-/)); assert.equal(file.cards.length, 4); assert.deepEqual(file.keys, [K1, K2]);
  // One key is not in that file, so the reminder to back up stays.
  assert.equal(await a.evaluate(`localStorage.getItem('${LAST_BACKUP}')`), null); await a.shot('backup-without-a-bad-key');
  await a.closeDrawer(); await a.open('shelf'); assert.equal(await a.evaluate(`!!document.querySelector('.key-notice')`), true); await a.drawer();
  await a.click('Rotate key'); await a.click('Switch signing keys'); await a.says('New signing key saved.'); assert.deepEqual(parse(await stored(), KEYS).slice(1), [null, { ...K1, status: 'retired' }, K2]);
  await a.importFile(json(file)); await a.says('So will the stored data that Shelf cannot read.');
});
test('Bad entries stay stored when sample cards come and go', { ...usual, [CARDS]: json([C1, null, 7, C2]) }, async ({ tab, stored }) => {
  const a = await tab(), before = await stored();
  await a.click('Load sample cards'); await a.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`); assert.equal(json(parse(await stored(), CARDS).slice(0, 4)), before[CARDS]);
  await a.click('Clear sample cards'); await a.wait(`!document.querySelector('[data-card-id^="sample-"]')`); assert.equal((await stored())[CARDS], before[CARDS]);
});
test('Bad key entries stay stored when the first usable key is made', { [KEYS]: json([null, { label: 'half a key' }]) }, async ({ tab, stored }) => {
  const a = await tab(); await a.register('first'); const now = await stored(), [fresh, ...rest] = parse(now, KEYS);
  assert.deepEqual(rest, [null, { label: 'half a key' }]); assert.equal(parse(now, CARDS)[0].keySha256, fresh.keySha256);
});
test('Bad trusted entries stay stored when a trusted key is added or removed', { ...usual, [TRUSTED]: json(['b'.repeat(64), 7, null]) }, async ({ tab, stored }) => {
  const a = await tab(), trusted = async () => parse(await stored(), TRUSTED); await a.drawer();
  await a.evaluate(`(()=>{const e=document.querySelector('#trusted-key-sha');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'${'c'.repeat(64)}');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await a.click('Add'); await a.wait(`!!document.querySelector('[aria-label="Remove trusted key cccccccccccc"]')`); assert.deepEqual(await trusted(), ['b'.repeat(64), 7, null, 'c'.repeat(64)]);
  await a.evaluate(`document.querySelector('[aria-label="Remove trusted key bbbbbbbbbbbb"]').click()`); await a.wait(`!document.querySelector('[aria-label="Remove trusted key bbbbbbbbbbbb"]')`); assert.deepEqual(await trusted(), [7, null, 'c'.repeat(64)]);
});
test('One bad entry is named in the singular', { ...usual, [CARDS]: json([null, C1]) }, async ({ tab, downloaded }) => {
  const a = await tab(); await a.says('Shelf cannot read 1 stored entry. It was not deleted, and everything else works.'); assert.equal(await a.evaluate(`document.querySelectorAll('[data-card-id]').length`), 1);
  // Every key is in a backup, so it counts as one.
  await a.drawer(); await a.click('Export JSON backup'); await downloaded(/^traceweave-shelf-backup-/); await a.wait(`!!localStorage.getItem('${LAST_BACKUP}')&&!document.querySelector('.key-notice')`);
});
test('Opening the page and looking around writes nothing', usual, async ({ tab, stored }) => {
  const a = await tab(); await a.open('register'); await a.open('verify'); await a.drawer(); await a.closeDrawer(); await a.open('shelf'); await delay(200); assert.deepEqual(await stored(), usual);
});

// The backup's cards fit, but take the room the old keys would need to go back; then its trusted keys do not fit.
const manyKeys = Array.from({ length: 40 }, (_, n) => ({ ...K2, label: `Made-up key ${n}`, keySha256: createHash('sha256').update('key' + n).digest('hex') }));
for (const [what, cards] of [['the trusted keys', [madeUpCard(9, K3, { renderedText: 'y'.repeat(10_000) })]], ['the cards', [madeUpCard(9, K3, { renderedText: 'y'.repeat(60_000) })]]])
  test(`Full storage: an import that fails at ${what} leaves everything as it was`, { ...usual, [KEYS]: json([K1, ...manyKeys]) }, async ({ tab, stored }) => {
    const a = await tab(); await a.evaluate(fill(200)); const before = await stored();
    await a.importFile(backup([K3], cards, Array.from({ length: 500 }, (_, n) => createHash('sha256').update('trusted' + n).digest('hex'))));
    await a.click('Replace Shelf data'); await a.says('Browser local storage quota exceeded.'); assert.deepEqual(await stored(), before);
    await a.closeDrawer(); assert.equal(await a.evaluate(`document.querySelectorAll('[data-card-id]').length`), 3);
    // Making room still works, and then so does saving.
    await a.remove('made-up-1'); assert.deepEqual(titles(await stored()), ['Made-up work 2', 'Made-up work 3']);
  });
for (const [where, stored0, label] of [['the empty Shelf', { [KEYS]: json([K1]) }, 'explore sample cards'], ['a Shelf with cards', usual, 'Load sample cards']])
  test(`Full storage: sample cards that do not fit say so (${where})`, stored0, async ({ tab, stored }) => {
    const a = await tab(); await a.evaluate(fill(300)); const before = await stored();
    await a.click(label); await a.says('The sample cards were not added. Browser local storage quota exceeded.'); assert.deepEqual(await stored(), before); await a.shot(`samples-full-storage-${stored0 === usual ? 'cards' : 'empty'}`);
    await a.evaluate(`localStorage.removeItem('filler')`); await a.click(label); await a.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`);
    assert.equal(await a.evaluate(`document.querySelector('main').innerText.includes('were not added')`), false, 'the message goes');
  });
test('Sample cards that fail while another tab of the page is open say so on the way back', usual, async ({ tab, stored }) => {
  const a = await tab(HOLD_ENGINE); await a.evaluate(fill(300)); await a.click('Load sample cards'); await a.open('register'); await a.evaluate('window.__engine()'); await delay(1000);
  await a.open('shelf'); await a.says('The sample cards were not added.'); assert.deepEqual(await stored(), usual);
});
test('A browser without Web Locks saves nothing and says why', usual, async ({ tab, stored }) => {
  const a = await tab(`delete Navigator.prototype.locks;`); await a.click('Load sample cards'); await a.says('The sample cards were not added. This browser is too old for Shelf to save safely. Nothing was changed.');
  assert.deepEqual(await stored(), usual); await a.shot('no-web-locks');
});
test('A save that has not arrived from another tab is waited for, not overwritten', usual, async ({ tab, stored }) => {
  const a = await tab(), b = await tab();
  // The other tab says it has saved, but what it saved never comes.
  await b.evaluate(`new Promise(ok=>void navigator.locks.request('tw-shelf-saved-999',()=>{ok(true);return new Promise(r=>{window.__done=r});}))`);
  await a.click('Load sample cards'); await a.says('Shelf could not save just now. Nothing was changed. Try again in a few seconds.', 200); assert.deepEqual(await stored(), usual); await a.shot('could-not-save-just-now');
  await b.evaluate('window.__done()'); await a.click('Load sample cards'); await a.wait(`document.querySelectorAll('[data-card-id^="sample-"]').length===4`);
});

const parse = (now, key) => JSON.parse(now[key] ?? '[]');
const titles = (now) => parse(now, CARDS).map((c) => c.title);
/** Every card made in the test was signed by a key that is still stored. */
function signedByStoredKeys(now, prefix = '') {
  const held = new Set(parse(now, KEYS).map((k) => k.keySha256));
  for (const card of parse(now, CARDS)) if (card.id.startsWith(prefix)) assert(held.has(card.keySha256), `the key of "${card.title}" is lost`);
}

try {
  let port;
  for (let i = 0; i < 300 && !port; i++) { try { const lines = fs.readFileSync(tmp + '/profile/DevToolsActivePort', 'utf8').split('\n'); if (lines[1]) port = lines; } catch { /* not yet */ } if (!port) await delay(100); }
  assert(port, 'Chrome is ready');
  ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let next = 0;
  const pending = new Map(), events = [];
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); ws.send(json({ id, method, params, sessionId })); });
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.reject(Error(json(m.error))); else p.resolve(m.result); } else events.push(m);
  };

  const run = async ({ name, stored: initial, fn }) => {
    const { browserContextId } = await send('Target.createBrowserContext');
    const downloads = fs.mkdtempSync(path.join(tmp, 'downloads-')), sessions = [], tabs = [];
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true, browserContextId });
    /** A real tab on the page, or on `at`. `init` runs before the page's own code. */
    const tab = async (init = '', at = '/') => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }); sessions.push(sessionId);
      const call = (m, p) => send(m, p, sessionId);
      const evaluate = async (expression) => {
        const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      };
      const wait = async (expression, tries = 120) => {
        for (let i = 0; i < tries; i++) { try { if (await evaluate(expression)) return; } catch (error) { if (i === tries - 1 || !/context|navigat/i.test(error.message)) throw error; } await delay(50); }
        throw Error(`Timed out: ${expression}; the page says: ${(await evaluate(`Array.from(document.querySelectorAll('[role="alert"],[role="status"]')).map(e=>e.textContent).filter(Boolean).join(' | ')`))}`);
      };
      const SHOWN = `Array.from(document.querySelectorAll('.stored-data-notice button,[role="tabpanel"]:not([hidden]) button,[role="dialog"] button'))`;
      const button = (label) => `${SHOWN}.find(b=>b.textContent.trim()===${json(label)})`;
      const page = {
        evaluate, wait, button,
        go: async (to) => { await call('Page.navigate', { url: origin + to }); await wait(`location.pathname===${json(to)}&&document.readyState==='complete'`); await delay(200); },
        back: () => evaluate('void setTimeout(()=>history.back())'),
        click: async (label) => { await wait(`!!${button(label)}&&!${button(label)}.disabled`); await evaluate(`${button(label)}.click()`); },
        // The drawer's headings are shown in capitals.
        says: (text, tries) => wait(`(document.querySelector('[role="dialog"]')??document.querySelector('main')).innerText.replace(/\\s+/g,' ').toLowerCase().includes(${json(text.toLowerCase())})`, tries),
        open: async (id) => { await evaluate(`document.querySelector('#tab-${id}').click()`); await wait(`!document.querySelector('#panel-${id}').hidden`); },
        drawer: async () => { if (await evaluate(`!document.querySelector('[role="dialog"]')`)) await evaluate(`document.querySelector('.header-actions button[aria-haspopup="dialog"]').click()`); await wait(`!!document.querySelector('[role="dialog"]')`); },
        closeDrawer: async () => { await evaluate(`document.querySelector('[aria-label="Close drawer"]').click()`); await wait(`!document.querySelector('[role="dialog"]')`); },
        /** Writes a title and text on Register, ready to sign. */
        fill: async (title) => {
          await page.open('register'); await page.click('Paste text'); await wait(`!!document.querySelector('#reg-text')`);
          for (const [id, value] of [['reg-text', `Made-up text: ${title}`], ['reg-title', title]]) await evaluate(`(()=>{const e=document.querySelector('#${id}');Object.getOwnPropertyDescriptor(e.constructor.prototype,'value').set.call(e,${json(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
        },
        sign: async () => { await page.click('Sign & save to Shelf'); await page.says('Saved to your Shelf', 200); },
        register: async (title) => { await page.fill(title); await page.sign(); },
        remove: async (id) => {
          await page.open('shelf'); await evaluate(`document.querySelector('[data-card-id="${id}"] [aria-haspopup="menu"]').click()`); await wait(`!!document.querySelector('[role="menuitem"]')`);
          await evaluate(`Array.from(document.querySelectorAll('[role="menuitem"]')).find(b=>b.textContent==='Remove from Shelf').click()`); await wait(`!document.querySelector('[data-card-id="${id}"]')`);
        },
        importFile: async (text) => {
          await page.drawer(); const doc = await call('DOM.getDocument'), { nodeId } = await call('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '[role="dialog"] input[type=file]' });
          await call('DOM.setFileInputFiles', { nodeId, files: [write(text)] }); await wait(`!!document.querySelector('#backup-import-preview')`);
        },
        phone: () => call('Emulation.setDeviceMetricsOverride', { width: 375, height: 600, deviceScaleFactor: 1, mobile: true }),
        shot: async (file) => {
          if (!evidence) return;
          for (const [size, width, height] of [['desktop', 1280, 900], ['phone', 375, 812]]) {
            await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: size === 'phone' });
            await evaluate(`(()=>{const at=Array.from(document.querySelectorAll('[role="dialog"] [role="alert"],[role="tabpanel"]:not([hidden]) [role="alert"],.stored-data-notice,[role="dialog"] .field-error')).find(e=>e.checkVisibility());at?.scrollIntoView({block:'center'});})()`); await delay(250);
            fs.writeFileSync(path.join(evidence, `${file}-${size}.png`), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
          }
          await call('Emulation.clearDeviceMetricsOverride');
        },
      };
      await call('Page.enable'); await call('Runtime.enable');
      if (init) await call('Page.addScriptToEvaluateOnNewDocument', { source: `if(location.origin===${json(origin)}){${init}}` });
      await call('Page.navigate', { url: origin + at });
      if (at === '/') await wait(`Object.keys(document.querySelector('[role="tab"]')??{}).some(k=>k.startsWith('__reactProps'))&&document.querySelector('[data-page-load]').dataset.pageLoad===${json(init.includes('__engine') ? 'loading' : 'ready')}`, 400);
      else await wait(`location.pathname===${json(at)}&&document.readyState==='complete'`);
      tabs.push(page);
      return page;
    };
    try {
      // A plain page of the same site puts the made-up data in place and later reads what is stored.
      const plain = await tab('', '/elsewhere');
      await plain.evaluate(`for(const [k,v] of Object.entries(${json(initial)}))localStorage.setItem(k,v)`); await delay(150);
      /**
       * The stored text of every item, except the save count and the notes about backups and messages.
       * A save reaches the other tabs a moment later, so this waits until every tab sees the same.
       */
      const stored = async () => {
        await delay(100);
        const views = () => Promise.all(tabs.map((page) => page.evaluate(`Object.fromEntries(Object.entries(localStorage).filter(([k])=>!['filler','tw_shelf_save_count_v1','tw_shelf_restored_backup_v1','tw_shelf_last_backup_v1','tw_shelf_key_notice_dismissed_v1'].includes(k)).sort())`)));
        for (let i = 0; i < 100; i++) { const [first, ...rest] = await views(); if (rest.every((view) => json(view) === json(first))) return first; await delay(100); }
        throw Error('The tabs never agreed on what is stored');
      };
      const downloaded = async (pattern) => {
        for (let i = 0; i < 100; i++) { const found = events.find((e) => e.method === 'Browser.downloadWillBegin' && pattern.test(e.params.suggestedFilename) && !e.used); if (found && fs.readdirSync(downloads).includes(found.params.suggestedFilename)) { found.used = true; return readDownload(events, downloads, found.params.suggestedFilename); } await delay(50); }
        throw Error(`No download like ${pattern}`);
      };
      // A case that hangs fails like any other.
      let timer; const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Not finished after 2 minutes')), 120_000); });
      try { await Promise.race([fn({ tab, stored, downloaded }), limit]); } finally { clearTimeout(timer); }
      const thrown = events.filter((e) => e.method === 'Runtime.exceptionThrown' && sessions.includes(e.sessionId)).map((e) => e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text);
      assert.deepEqual(thrown, [], 'errors on the page');
      passed.push(name);
    } catch (error) { failures.push(`${name}: ${String(error.message).split('\n').filter(Boolean).slice(0, 8).join(' ').slice(0, 700)}`); }
    await send('Target.disposeBrowserContext', { browserContextId });
  };
  const queue = [...cases];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await run(queue.shift()); }));
} finally {
  ws?.close();
  const exited = chrome.exitCode !== null ? Promise.resolve() : new Promise((r) => chrome.once('exit', r));
  chrome.kill('SIGTERM'); server.closeAllConnections(); server.close(); await Promise.race([exited, delay(5000)]);
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (error) { console.warn(`Could not remove ${tmp}: ${error.message}`); }
}
console.log(`${passed.length} passed, ${failures.length} failed`);
for (const failure of failures) console.error('FAILED ' + failure);
if (failures.length || !passed.length) process.exitCode = 1;

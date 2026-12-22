/** Shelf cards (B4): card dates and status lines, sort, record download name and bytes,
 * backup wording after a restore, the action hierarchy and the first-run steps.
 * Node only: the components are rendered with react-dom/server; no browser.
 * Run in a zone behind UTC so a date-only claim would show the wrong day if it were shifted.
 */
process.env.TZ = 'America/Los_Angeles';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ts from 'typescript';

const root = process.cwd();
const nodeRequire = createRequire(import.meta.url);
const React = nodeRequire('react');
const { renderToStaticMarkup } = nodeRequire('react-dom/server');
const counts = { download: 0, dates: 0, sort: 0, backup: 0, card: 0, landing: 0 };

// Minimal module loader for src/: "@/lib/x" and "./X" resolve to the TypeScript sources.
const cache = new Map();
const mocks = {
  '@/lib/storage': {
    mediaCategoryLabel: (c) => ({ code: 'Code', writing: 'Writing', image: 'Still Image', audio: 'Audio' })[c],
    specimenImageForCategory: () => '/card-art/x.jpg',
    loadStoredKeys: () => [],
  },
  '@/lib/crypto': {
    buildReferenceMatrix: () => [],
    concreteFormworkFromRef: () => ({ jointX: 0, tieLeftX: 0, tieRightX: 0, ticks: [] }),
  },
};
mocks['./storage'] = mocks['@/lib/storage'];
function loadSrc(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const source = fs.readFileSync(path.join(root, 'src', file), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  cache.set(file, mod);
  const dir = path.dirname(file);
  const require = (spec) => {
    if (mocks[spec]) return mocks[spec];
    if (spec.startsWith('@/')) return loadSrc(resolve(spec.slice(2)));
    if (spec.startsWith('./')) return loadSrc(resolve(path.join(dir, spec)));
    return nodeRequire(spec);
  };
  vm.runInThisContext(`(function (exports, require, module) {${js}\n})`)(mod.exports, require, mod);
  return mod.exports;
}
function resolve(base) {
  for (const ext of ['.ts', '.tsx']) if (fs.existsSync(path.join(root, 'src', base + ext))) return base + ext;
  throw new Error('Cannot resolve ' + base);
}

const display = loadSrc('lib/card-display.ts');
const bundle = { bundleVersion: 'traceweave-registration-bundle-draft-5', envelope: { payloadType: 'application/vnd.in-toto+json', payload: 'eyJ4IjoxfQ==', signatures: [{ keyid: 'abc', sig: 'c2ln' }] }, verificationMaterial: { publicKeys: [] }, timeEvidence: [] };
const baseCard = {
  id: 'card-1',
  twRef: 'tw1-GA59BND88EQ7Q2VYE6CTS0HY860',
  title: 'Made-up Test Note',
  subjectName: 'made-up-test-note.txt',
  mediaCategory: 'writing',
  contentKind: 'text',
  artifactSha256: 'ab'.repeat(32),
  artifactBytes: 12,
  keyid: '409cb19b214fe466',
  keySha256: 'cd'.repeat(32),
  registeredAt: '2026-12-16T09:30:00Z',
  timeStatus: 'signed-only',
  bundle,
  renderedText: 'Made-up record text.',
};

// S7: file name plus a short reference; never a path, hidden file or reserved character.
{
  const name = (subjectName, twRef = baseCard.twRef) => display.recordDownloadName({ subjectName, twRef });
  assert.equal(name('audit-test-note.txt'), 'audit-test-note.txt.tw1-GA59BND8.bundle.json');
  assert.equal(name('../../etc/passwd'), 'etc-passwd.tw1-GA59BND8.bundle.json');
  assert.equal(name('C:\\Users\\x\\a b?.png'), 'C-Users-x-a-b-.png.tw1-GA59BND8.bundle.json');
  assert.equal(name('.hidden'), 'hidden.tw1-GA59BND8.bundle.json');
  assert.equal(name('...'), 'tw1-GA59BND8.bundle.json');
  assert.equal(name('line\nbreak\u0000.txt'), 'line-break-.txt.tw1-GA59BND8.bundle.json');
  assert.equal(name('x', 'tw1-AB/../CD'), 'x.tw1-ABCD.bundle.json');
  assert.equal(name('x', ''), 'x.record.bundle.json');
  const long = name('y'.repeat(300) + '.txt');
  assert(long.length <= 80 + '.tw1-GA59BND8.bundle.json'.length, long);
  for (const n of [name('a/b\\c:d*e?f"g<h>i|j'), long, name('中文 图.png')]) {
    assert(!/[\\/:*?"<>|\u0000-\u001f]/.test(n), n);
    assert(!n.startsWith('.'), n);
    assert(n.endsWith('.bundle.json'), n);
  }
  assert.equal(name('中文 图.png'), '中文-图.png.tw1-GA59BND8.bundle.json');
  counts.download += 12;
  // The bytes are exactly what the card's download wrote before the rename (two-space JSON).
  assert.equal(display.recordDownloadText(baseCard), JSON.stringify(bundle, null, 2));
  counts.download++;
}

// S3: registered date in the local zone; a date-only claim keeps the day that was picked.
{
  assert.equal(display.formatLocalDate('2026-11-25T00:00:00Z', 'en-GB'), '24 Nov 2026');
  assert.equal(display.formatClaimedDate('2026-11-25T00:00:00Z', 'en-GB'), '25 Nov 2026');
  assert.equal(display.formatClaimedDate('2026-11-25T07:30:00Z', 'en-GB'), '24 Nov 2026');
  assert.equal(display.formatClaimedDate(undefined), null);
  assert.equal(display.formatLocalDate('not a date'), null);
  counts.dates += 5;
}

// S3: sort newest first or by title; ties and unreadable dates keep the stored order.
{
  const c = (id, title, registeredAt) => ({ ...baseCard, id, title, registeredAt });
  const cards = [
    c('a', 'beta', '2026-12-01T00:00:00Z'),
    c('b', 'Alpha 10', '2026-12-03T00:00:00Z'),
    c('c', 'alpha 9', '2026-12-03T00:00:00Z'),
    c('d', 'Gamma', 'garbage'),
    c('e', 'delta', '2026-12-02T00:00:00Z'),
  ];
  const before = JSON.stringify(cards);
  assert.deepEqual(display.sortCards(cards, 'newest').map((x) => x.id), ['b', 'c', 'e', 'a', 'd']);
  assert.deepEqual(display.sortCards(cards, 'title').map((x) => x.id), ['c', 'b', 'a', 'e', 'd']);
  assert.equal(JSON.stringify(cards), before, 'sort does not change the stored list');
  assert.deepEqual(display.CARD_SORTS.map((s) => s.label), ['Newest first', 'Title (A–Z)']);
  counts.sort += 4;
}

// K-1. Generated instants follow the local clock. Date-only claims keep their day.
{
  const previousTZ = process.env.TZ;
  const fields = value => value.match(/[A-Za-z]+|\d+/g)?.map(part => /^\d+$/.test(part) ? Number(part) : part);
  try {
    for (const [zone, iso, stamp, expected] of [
      ['America/Los_Angeles', '2028-01-01T00:00:00Z', '2027-12-31', [31, 'Dec', 2027, 16, 0]],
      ['America/Los_Angeles', '2026-03-08T10:00:00Z', '2026-03-08', [8, 'Mar', 2026, 3, 0]],
      ['Asia/Bangkok', '2027-12-31T16:59:59Z', '2027-12-31', [31, 'Dec', 2027, 23, 59]],
      ['Asia/Bangkok', '2027-12-31T17:00:00Z', '2028-01-01', [1, 'Jan', 2028, 0, 0]],
      ['Asia/Bangkok', '2028-02-29T03:07:42.123Z', '2028-02-29', [29, 'Feb', 2028, 10, 7]],
    ]) {
      process.env.TZ = zone;
      assert.equal(display.localBackupDateStamp(iso), stamp, iso);
      assert.deepEqual(fields(display.formatShelfTime(iso, 'en-GB')), expected, iso);
      counts.dates += 2;
    }

    for (const iso of ['bad', '2027-02-29T01:00:00Z', '2028-04-31T01:00:00Z',
      '2028-02-29', '2028-02-29T03:07:42', '2028-02-29T25:00:00Z']) {
      assert.equal(display.formatShelfTime(iso), null, iso);
      counts.dates += 1;
    }

    process.env.TZ = 'America/Los_Angeles';
    assert.deepEqual(fields(display.formatClaimedDate('2028-01-01T00:00:00Z', 'en-GB')), [1, 'Jan', 2028]);
    assert.deepEqual(fields(display.formatClaimedDate('2028-01-01T00:01:00Z', 'en-GB')), [31, 'Dec', 2027]);
    counts.dates += 2;
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
}

// Imported instants retain the original value. Keep ambiguous or overly precise text raw.
{
  const { KeysBackupDrawer } = loadSrc('components/KeysBackupDrawer.tsx');
  const renderDrawer = (createdAt) => renderToStaticMarkup(React.createElement(KeysBackupDrawer, {
    open: true, keys: [{ label: 'Example', keySha256: 'a'.repeat(64), createdAt }],
    cards: [], trustedKeys: [], lookbackDays: 30, lastBackupAt: '2028-01-01T00:00:00Z',
  }));
  const iso = '2028-01-01T00:30:00.125+01:00';
  const html = renderDrawer(iso);
  assert(html.includes('title="2027-12-31T23:30:00.125Z"'));
  assert(html.includes(iso));
  assert(html.includes(display.formatShelfTime(iso)));
  assert(html.includes('title="2028-01-01T00:00:00Z"'));
  assert(html.includes(display.formatShelfTime('2028-01-01T00:00:00Z')));
  for (const raw of ['2027-02-29T00:00:00Z', '2028-01-01T00:30:00.123456+01:00']) {
    assert.equal(display.formatShelfTime(raw), null);
    assert(renderDrawer(raw).includes('>' + raw + '</span>'));
  }
  counts.dates += 9;
}

// S10: a restore counts as backed up until cards are added after it.
{
  const marker = { restoredAt: '2026-12-10T12:00:00Z', backupExportedAt: '2026-12-01T10:00:00Z', cardIds: ['r1', 'r2'] };
  const r1 = { ...baseCard, id: 'r1' }, r2 = { ...baseCard, id: 'r2' };
  const status = (...args) => {
    const { prefix, timestamp, suffix } = display.backupStatus(...args);
    return prefix + (timestamp ?? '') + suffix;
  };
  assert.equal(status(null, null, [r1]), 'No backup exported from this browser yet.');
  assert.equal(status(null, marker, [r1, r2]), 'Restored from a backup exported 2026-12-01T10:00:00Z. No cards added since.');
  assert.equal(status(null, marker, [r1, { ...baseCard, id: 'sample', isSample: true }]), 'Restored from a backup exported 2026-12-01T10:00:00Z. No cards added since.');
  assert.equal(status(null, marker, [{ ...baseCard, id: 'new' }, r1]), 'Restored from a backup exported 2026-12-01T10:00:00Z. 1 card added since is not in a backup yet.');
  assert.equal(status(null, marker, [{ ...baseCard, id: 'n1' }, { ...baseCard, id: 'n2' }]), 'Restored from a backup exported 2026-12-01T10:00:00Z. 2 cards added since are not in a backup yet.');
  assert.equal(status('2026-12-05T00:00:00Z', marker, [{ ...baseCard, id: 'new' }]), 'Restored from a backup exported 2026-12-01T10:00:00Z. 1 card added since is not in a backup yet.', 'an export before the restore does not cover it');
  assert.equal(status('2026-12-11T00:00:00Z', marker, [{ ...baseCard, id: 'new' }]), 'Last backup exported: 2026-12-11T00:00:00Z');
  assert.equal(status('2026-12-11T00:00:00Z', null, []), 'Last backup exported: 2026-12-11T00:00:00Z');
  assert.equal(status(marker.restoredAt, marker, [r1]), 'Last backup exported: 2026-12-10T12:00:00Z');
  counts.backup += 9;
}

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');

// S2, S3, S6: the card leads with the positive fact, keeps the limits word for word, and
// shows Download record first, then Copy reference and Verify, with the rest under More.
{
  const { ConcreteCard } = loadSrc('components/ConcreteCard.tsx');
  const render = (props) => renderToStaticMarkup(React.createElement(ConcreteCard, { onVerify() {}, onInspect() {}, onDelete() {}, ...props }));
  const regLocal = new Date('2026-12-16T09:30:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const own = render({ card: { ...baseCard, claimedCreatedAt: '2026-11-25T00:00:00Z' }, signedWithOwnKey: true });
  const ownText = text(own);
  assert.doesNotMatch(own, /class="[^"]*\bqr-box\b|aria-label="Reference code matrix for /);
  assert.equal(own.match(/class="concrete-ref"[^>]*>([^<]*)</)?.[1], baseCard.twRef);
  assert(ownText.includes(`Signed with your key · registered ${regLocal}`), ownText);
  assert(ownText.includes('time not proved · not checked here'), 'limits keep their exact words, visible');
  assert(!/class="sr-only"[^>]*>[^<]*time not proved/.test(own), 'limits are not hidden');
  const claimedLocal = new Date('2026-11-25T00:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  assert(ownText.includes(`You said: made ${claimedLocal}`), ownText);
  const other = text(render({ card: baseCard, signedWithOwnKey: false }));
  assert(other.includes(`Signed by key 409cb19b214fe466 · registered ${regLocal}`), other);
  assert(other.includes('time not proved · not checked here'));
  assert(!other.includes('You said'), 'no claim line without a claim');
  const timed = text(render({ card: { ...baseCard, timeStatus: 'single-source', notAfterUtc: '2026-12-16T10:00:00Z' }, signedWithOwnKey: true }));
  assert(timed.includes('claimed no later than 2026-12-16T10:00:00Z (one time source) · not checked here'), timed);
  // Visible buttons, in order; badge, Details and Remove sit in the closed More menu.
  const buttons = [...own.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map((m) => ({ attrs: m[1], label: text(m[2]).trim() }));
  assert.deepEqual(buttons.map((b) => b.label), ['Download record', 'Copy reference', 'Verify', 'More ▾']);
  assert(buttons[1].attrs.includes(`title="Copy ${baseCard.twRef}, a short reference to this record"`));
  assert(buttons[0].attrs.includes('btn-primary'), 'Download record is the primary action');
  assert(!buttons[1].attrs.includes('btn-primary') && !buttons[2].attrs.includes('btn-primary'));
  assert(buttons[3].attrs.includes('aria-haspopup="menu"') && buttons[3].attrs.includes('aria-expanded="false"'));
  assert(buttons[3].attrs.includes('aria-label="More actions for Made-up Test Note"'));
  assert(!own.includes('role="menu"'), 'menu closed by default');
  assert(own.includes('title="The record file (made-up-test-note.txt.tw1-GA59BND8.bundle.json).'), 'download names its file');
  // Register's unsigned preview still names no key and no date.
  const preview = text(render({ card: baseCard, unsigned: true, showActions: false }));
  assert(preview.includes('Not signed yet') && !preview.includes('Signed') && !preview.includes('registered'), preview);
  counts.card += 20;
}

// S9: "Back up your key" waits for a key; the specimen tiles are illustrations, not controls.
{
  const { ShelfTab } = loadSrc('components/ShelfTab.tsx');
  const noop = () => {};
  const props = { cards: [], loadingSamples: false, onLoadSamples: noop, onClearSamples: noop, onGoRegister: noop, onGoVerify: noop, onGoMatching: noop, onBackUpKey: noop, onVerifyCard: noop, onDeleteCard: noop, onRestoreCards: noop, ownKeyIds: [] };
  const step = (html) => /<li[^>]*>(?:(?!<\/li>).)*Back up your key(?:(?!<\/li>).)*<\/li>/s.exec(html)[0];
  const without = renderToStaticMarkup(React.createElement(ShelfTab, { ...props, hasKey: false }));
  assert(/<button[^>]*disabled=""[^>]*>Back up your key<\/button>/.test(step(without)), step(without));
  assert(text(step(without)).includes('After your first registration.'));
  const withKey = renderToStaticMarkup(React.createElement(ShelfTab, { ...props, hasKey: true }));
  assert(!/disabled/.test(step(withKey)), step(withKey));
  const strip = /<figure class="specimen-strip".*?<\/figure>/s.exec(without)[0];
  assert(!/<button|<a |role="button"|tabindex/i.test(strip), 'tiles are not controls');
  assert(text(strip).includes('Kinds of work you can register'));
  // With cards: a sort control offering newest first and title.
  const list = renderToStaticMarkup(React.createElement(ShelfTab, { ...props, hasKey: true, ownKeyIds: [baseCard.keyid], cards: [baseCard] }));
  assert(/<select[^>]*>.*Newest first.*Title \(A–Z\).*<\/select>/s.test(list), 'sort control');
  assert(text(list).includes('Signed with your key'), 'ShelfTab passes ownership from the key list');
  counts.landing += 7;
}

console.log(JSON.stringify({ scope: 'node unit and static render, TZ=America/Los_Angeles', counts }, null, 2));

/** Unit & mocked-component regressions for Priority #5 (input limits & backup validation). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { publicTestKey } from '../register-verify/fixture.mjs';

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-p5-unit-'));
const load = createRequire(import.meta.url);

function transpile(relPath) {
  return ts.transpileModule(fs.readFileSync(path.join(root, 'src', relPath), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}

const counts = { limits: 0, backup: 0, registerComponent: 0 };

try {
  fs.writeFileSync(path.join(tmp, 'input-limits.cjs'), transpile('lib/input-limits.ts'));
  fs.writeFileSync(path.join(tmp, 'registration-label.cjs'), transpile('lib/registration-label.ts'));
  fs.writeFileSync(path.join(tmp, 'claimed-date.cjs'), transpile('lib/claimed-date.ts'));
  // Transpile storage.ts with relative ./input-limits pointed to input-limits.cjs
  const storageCode = transpile('lib/storage.ts')
    .replaceAll('require("./input-limits")', 'require("./input-limits.cjs")')
    .replaceAll('require("./crypto")', '({})')
    .replaceAll('require("./page-load")', '({})');
  fs.writeFileSync(path.join(tmp, 'storage.cjs'), storageCode);

  const limits = load(path.join(tmp, 'input-limits.cjs'));
  const storage = load(path.join(tmp, 'storage.cjs'));

  // 1. Input limit helper boundary checks
  assert.equal(limits.checkFileSizeBeforeRead({ size: undefined }, { maxBytes: 100, label: 'Doc' }), null);
  assert.equal(limits.checkFileSizeBeforeRead({ size: 1 }, { maxBytes: 100, label: 'Doc' }), null);
  assert.equal(limits.checkFileSizeBeforeRead({ size: 100 }, { maxBytes: 100, label: 'Doc' }), null);
  assert.match(limits.checkFileSizeBeforeRead({ size: 0 }, { maxBytes: 100, label: 'Doc' }), /empty \(0 bytes\)/);
  assert.equal(limits.checkFileSizeBeforeRead({ size: 0 }, { maxBytes: 100, label: 'Doc', allowEmpty: true }), null);
  assert.match(limits.checkFileSizeBeforeRead({ size: 101 }, { maxBytes: 100, label: 'Doc' }), /refused before reading/);
  assert.match(limits.checkFileSizeBeforeRead({ size: -1 }, { maxBytes: 100, label: 'Doc' }), /invalid size/);
  assert.match(limits.checkFileSizeBeforeRead({ size: Number.NaN }, { maxBytes: 100, label: 'Doc' }), /invalid size/);
  counts.limits += 8;

  assert.equal(limits.checkByteLengthAfterRead(100, { maxBytes: 100, label: 'Doc' }), null);
  assert.match(limits.checkByteLengthAfterRead(0, { maxBytes: 100, label: 'Doc' }), /empty \(0 bytes\)/);
  assert.match(limits.checkByteLengthAfterRead(101, { maxBytes: 100, label: 'Doc' }), /exceeds/);
  assert.equal(limits.utf8ByteLength('hello'), 5);
  assert.equal(limits.utf8ByteLength('中文'), 6);
  counts.limits += 5;

  // 2. parseBackupPayload hardening checks
  const key = publicTestKey();
  const validCard = {
    id: 'card-1',
    twRef: 'tw1-TESTREF000000000000000000',
    title: 'Sample',
    subjectName: 'sample.txt',
    mediaCategory: 'writing',
    contentKind: 'text-document',
    artifactSha256: 'a'.repeat(64),
    artifactBytes: 12,
    keyid: key.keyid,
    keySha256: key.keySha256,
    registeredAt: '2026-11-30T00:00:00Z',
    timeStatus: 'signed-only',
    bundle: { bundleVersion: 'traceweave-registration-bundle-draft-5' },
    renderedText: 'rendered',
  };

  for (const [bad, pattern] of [
    ['', /empty/i],
    ['   ', /empty/i],
    ['{not-json', /not valid JSON/i],
    ['null', /JSON object/i],
    ['[]', /JSON object/i],
    ['"hello"', /JSON object/i],
    ['123', /JSON object/i],
    [JSON.stringify({ backupVersion: 'wrong' }), /Unrecognized backup format/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: null, cards: [] }), /missing keys or cards/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [null], cards: [] }), /key entry #1/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [{ ...key, status: 'bogus' }], cards: [] }), /key entry #1/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [], cards: [null] }), /card entry #1/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [], cards: [{ ...validCard, mediaCategory: 'invalid' }] }), /card entry #1/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [], cards: [{ ...validCard, artifactBytes: -5 }] }), /card entry #1/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [], cards: [], trustedKeys: 'not-array' }), /trustedKeys field must be an array/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [], cards: [], trustedKeys: ['short'] }), /trustedKeys entry #1/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: Array(limits.BACKUP_MAX_KEYS + 1).fill(key), cards: [] }), /maximum of/],
    [JSON.stringify({ backupVersion: 'traceweave-shelf-backup-v1', keys: [], cards: Array(limits.BACKUP_MAX_CARDS + 1).fill(validCard) }), /maximum of/],
  ]) {
    assert.throws(() => storage.parseBackupPayload(bad), pattern);
    counts.backup++;
  }

  const validBackup = storage.parseBackupPayload(JSON.stringify({
    backupVersion: 'traceweave-shelf-backup-v1',
    exportedAt: '2026-11-30T00:00:00Z',
    keys: [key],
    cards: [validCard],
    trustedKeys: ['A'.repeat(64), 'a'.repeat(64)],
    compromiseLookbackDays: 999,
  }));
  assert.equal(validBackup.keys.length, 1);
  assert.equal(validBackup.cards.length, 1);
  assert.deepEqual(validBackup.trustedKeys, ['a'.repeat(64)]);
  assert.equal(validBackup.compromiseLookbackDays, 365);
  counts.backup += 4;

  // 3. RegisterTab pre-read empty/oversize, multi-drop, and pasted text limit checks
  const labels = load(path.join(tmp, 'registration-label.cjs'));
  const claimedDate = load(path.join(tmp, 'claimed-date.cjs'));
  let slots = [];
  let cursor = 0;
  let effects = [];
  let tree;
  const React = {
    useState(v) {
      const i = cursor++;
      slots[i] ??= { value: typeof v === 'function' ? v() : v };
      return [slots[i].value, (n) => { slots[i].value = typeof n === 'function' ? n(slots[i].value) : n; }];
    },
    useRef(v) {
      const i = cursor++;
      slots[i] ??= { current: v };
      return slots[i];
    },
    useMemo(fn) {
      cursor++;
      return fn();
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((x, j) => x !== slots[i].deps[j])) {
        slots[i] = { deps };
        effects.push(fn);
      }
    },
  };
  const context = {
    exports: {},
    Error,
    TextEncoder,
    Uint8Array,
    Date,
    Number,
    require: (p) =>
      p === 'react'
        ? { ...React, default: React }
        : p === 'react/jsx-runtime'
          ? { jsx: (tag, props) => ({ tag, props }), jsxs: (tag, props) => ({ tag, props }) }
          : p === '@/lib/registration-label'
            ? labels
            : p === '@/lib/claimed-date'
            ? claimedDate
            : p === '@/lib/crypto'
              ? { sha256Hex: async () => '0'.repeat(64), createSignedRegistrationBundle: async () => ({ bundle: {}, artifactSha256: '0'.repeat(64) }) }
              : p === '@/lib/storage'
                ? { inferMediaCategory: () => 'writing', mediaCategoryToContentKind: () => 'text-document' }
                : p === '@/lib/page-load'
                  ? { runOfflineVerify: async () => ({ twRef: 'tw1-test', renderedText: 'ok' }) }
                  : {},
  };
  vm.runInNewContext(transpile('components/RegisterTab.tsx'), context);
  const render = () => {
    cursor = 0;
    tree = context.exports.RegisterTab({
      activeKey: key,
      policy: { trustedKeys: [] },
      onEnsureKey: async () => key,
      onCardCreated() {},
      onVerifyCard() {},
    });
    const q = effects;
    effects = [];
    q.forEach((fn) => fn());
  };
  const all = (n) => (Array.isArray(n) ? n.flatMap(all) : n && typeof n === 'object' ? [n, ...all(n.props?.children)] : []);
  const txt = (n) => (Array.isArray(n) ? n.map(txt).join('') : n && typeof n === 'object' ? txt(n.props?.children) : n ?? '');
  const find = (fn) => all(tree).find(fn);

  render();
  let reads = 0;
  const fileInput = () => find((n) => n.tag === 'input' && n.props.type === 'file');

  // Empty file refused before reading
  await fileInput().props.onChange({
    target: { files: [{ name: 'empty.txt', size: 0, arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }], value: 'empty.txt' },
  });
  render();
  assert.equal(reads, 0);
  assert(txt(tree).includes('empty (0 bytes)'));
  counts.registerComponent++;

  // Oversized file (> 16 MiB) refused before reading
  await fileInput().props.onChange({
    target: { files: [{ name: 'huge.bin', size: limits.REGISTER_FILE_LIMIT + 1, arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }], value: 'huge.bin' },
  });
  render();
  assert.equal(reads, 0);
  assert(txt(tree).includes('refused before reading'));
  counts.registerComponent++;

  // Multi-file drop refused cleanly
  const dropzone = find((n) => n.props?.onDrop);
  await dropzone.props.onDrop({
    preventDefault() {},
    dataTransfer: { files: [{ name: 'a.txt', size: 1 }, { name: 'b.txt', size: 1 }] },
  });
  render();
  assert(txt(tree).includes('one file at a time'));
  counts.registerComponent++;

  // Pasted text > 1 MiB refused on submit
  find((n) => n.tag === 'button' && txt(n) === 'Paste text').props.onClick();
  render();
  find((n) => n.props?.id === 'reg-text').props.onChange({ target: { value: 'x'.repeat(limits.REGISTER_TEXT_LIMIT + 1) } });
  render();
  await find((n) => n.tag === 'form').props.onSubmit({ preventDefault() {} });
  render();
  assert(txt(tree).includes('local text limit'));
  counts.registerComponent++;

  console.log(JSON.stringify({
    scope: 'Priority #5 unit & mocked-component input-limit and backup-validation regressions',
    counts,
    passed: true,
  }, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

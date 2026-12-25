import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { artifact, publicTestKey } from './fixture.mjs';

// Focused unit, component, and pinned-WASM checks for Verify B6 (V1-V10).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-verify-b6-'));
const load = createRequire(import.meta.url);

function compile(file) {
  return ts
    .transpileModule(fs.readFileSync(path.join(root, 'src', file), 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    .outputText.replace(/require\("(\.\.?\/[^".]+)"\)/g, 'require("$1.cjs")');
}

const counts = {
  v1Claims: 0,
  v2TrustNextStep: 0,
  v3Fingerprint: 0,
  v4MismatchTable: 0,
  v5ErrorCodes: 0,
  v6PastedLabel: 0,
  v7ShelfSelect: 0,
  v8Terminology: 0,
  v9NoRedundantCommitment: 0,
  v10SimulatedHidden: 0,
};

try {
  fs.mkdirSync(path.join(tmp, 'lib'));
  for (const name of [
    'core-observation',
    'core-job',
    'card-display',
    'verify-display',
    'verification-summary',
    'input-limits',
    'crypto',
  ]) {
    fs.writeFileSync(path.join(tmp, 'lib', `${name}.cjs`), compile(`lib/${name}.ts`));
  }

  const lib = (name) => load(path.join(tmp, 'lib', `${name}.cjs`));
  const { CoreJobLease } = lib('core-job');
  const verifyDisplay = lib('verify-display');
  const summaryLib = lib('verification-summary');
  const crypt = lib('crypto');

  // --- V3: Full 64-hex key SHA-256 grouped in 4s with 16-hex keyid prefix ---
  const testKey = publicTestKey();
  const fp = verifyDisplay.formatKeyFingerprint(testKey.keySha256, testKey.keyid);
  assert.equal(fp.raw, testKey.keySha256);
  assert.equal(fp.keyid, testKey.keySha256.slice(0, 16));
  assert.equal(fp.prefixGrouped.replace(/\s+/g, ''), testKey.keyid);
  assert.equal(fp.fullGrouped.replace(/\s+/g, ''), testKey.keySha256);
  assert.equal(fp.fullGrouped.split(' ').length, 16);
  assert.equal(fp.prefixGrouped.split(' ').length, 4);
  const fallbackFp = verifyDisplay.formatKeyFingerprint(undefined, '409cb19b214fe466');
  assert.equal(fallbackFp.raw, null);
  assert.equal(fallbackFp.prefixGrouped, '409c b19b 214f e466');
  counts.v3Fingerprint += 2;

  // --- V1: Extract "What this record says" from real signed bundle + pinned WASM ---
  const { bundle, artifactSha256 } = await crypt.createSignedRegistrationBundle({
    subjectName: 'audit-test-note.txt',
    artifactBytes: new Uint8Array(artifact),
    contentKind: 'writing',
    key: testKey,
    claimedCreatedAt: '2026-12-01T00:00:00Z',
    aiUse: { declared: 'modified', tool: 'CopyEditor' },
  });
  fs.copyFileSync(path.join(root, 'public/wasm/tw-wasm.js'), path.join(tmp, 'loader.mjs'));
  const { loadTraceweave } = await import(pathToFileURL(path.join(tmp, 'loader.mjs')));
  const tw = await loadTraceweave(fs.readFileSync(path.join(root, 'public/wasm/tw_wasm.wasm')));
  const basePolicy = {
    quorum: 2,
    timeRoots: [],
    trustedKeys: [],
    recoveryKeys: [],
    revocationData: [],
    compromiseLookbackSeconds: 2592000,
    verificationTime: '2026-12-19T00:00:00Z',
  };
  const bundleJson = JSON.stringify(bundle, null, 2);
  const verMatch = JSON.parse(
    new TextDecoder().decode(
      tw.verifyRegistration({
        bundleJson,
        policyJson: JSON.stringify(basePolicy),
        artifacts: [{ index: 0, data: new Uint8Array(artifact) }],
      }),
    ),
  );
  const claims = verifyDisplay.extractRecordClaims(bundleJson, verMatch, 'en-GB');
  assert.equal(claims.subjects.length, 1);
  assert.equal(claims.subjects[0].name, 'audit-test-note.txt');
  assert.equal(claims.subjects[0].sha256, artifactSha256);
  assert(claims.claimedCreatedAtText.includes('1 Dec 2026'));
  assert(claims.claimedCreatedAtText.includes("signer's claim, not checked"));
  assert(claims.aiUseText.includes('Modified with AI (CopyEditor)'));
  assert(claims.aiUseText.includes("signer's claim, not checked"));
  assert.equal(claims.signingKeys[0].raw, testKey.keySha256);
  counts.v1Claims++;

  // --- V9: No redundant "File commitment" row in top-level check table ---
  const matchSummary = summaryLib.summarizeVerification(verMatch);
  assert.equal(matchSummary.rows.some((r) => r.label.startsWith('File commitment')), false);
  const fileRow = matchSummary.rows.find((r) => r.label === 'Original file');
  assert.equal(fileRow.outcome, 'Exact bytes match');
  assert(fileRow.detail.includes('salted file commitment'));
  assert(matchSummary.possessionDetails.some((d) => d.includes('matches supplied bytes')));
  counts.v9NoRedundantCommitment++;

  // --- V5: Verifier error codes mapped to plain-English sentences + raw code kept ---
  for (const [code, expectedPhrase] of [
    ['envelope-shape', 'no signed envelope'],
    ['not strict JSON', 'not valid JSON'],
    ['bundle-version', 'unsupported record bundle version'],
    ['payload-type', 'in-toto registration statement'],
    ['statement-shape', 'missing required Traceweave registration fields'],
    ['tsa-signature-invalid', 'external time evidence'],
  ]) {
    const desc = summaryLib.describeVerificationError(code);
    assert(desc.reasonSentence.toLowerCase().includes(expectedPhrase.toLowerCase()), `${code}: ${desc.reasonSentence}`);
    assert.equal(desc.code, code);
    counts.v5ErrorCodes++;
  }

  // --- V10: isDevTestingMode ---
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(verifyDisplay.isDevTestingMode(''), false);
    assert.equal(verifyDisplay.isDevTestingMode('?foo=bar'), false);
    assert.equal(verifyDisplay.isDevTestingMode('?dev=0'), false);
    assert.equal(verifyDisplay.isDevTestingMode('?dev=false'), false);
    assert.equal(verifyDisplay.isDevTestingMode('?dev'), true);
    assert.equal(verifyDisplay.isDevTestingMode('?dev=1'), true);
    assert.equal(verifyDisplay.isDevTestingMode('?a=1&dev'), true);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
  counts.v10SimulatedHidden++;

  // --- Component mount helper for VerifyTab ---
  function mountVerify(props, search = '') {
    let slots = [];
    let cursor = 0;
    let effects = [];
    const workers = [];
    const React = {
      useState(initial) {
        const i = cursor++;
        slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
        return [
          slots[i].value,
          (v) => {
            slots[i].value = typeof v === 'function' ? v(slots[i].value) : v;
          },
        ];
      },
      useRef(value) {
        const i = cursor++;
        slots[i] ??= { current: value };
        return slots[i];
      },
      useEffect(fn, deps) {
        const i = cursor++;
        const old = slots[i];
        if (!old || !deps || deps.some((v, j) => v !== old.deps[j])) {
          effects.push(() => {
            old?.cleanup?.();
            slots[i] = { deps, cleanup: fn() };
          });
        }
      },
    };
    const react = { ...React, default: React };
    const jsx = {
      jsx: (tag, p) => ({ tag, props: p }),
      jsxs: (tag, p) => ({ tag, props: p }),
      Fragment: Symbol('Fragment'),
    };
    const clock = { setTimeout: () => 1, clearTimeout() {}, setInterval: () => 2, clearInterval() {} };
    const hook = { exports: {}, require: () => react, ...clock };
    vm.runInNewContext(compile('lib/use-core-job.ts'), hook);
    class FakeWorker {
      onmessage = null;
      onerror = null;
      sent = [];
      constructor() {
        workers.push(this);
      }
      postMessage(v) {
        this.sent.push(v);
      }
      terminate() {}
    }
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const context = {
      exports: {},
      TextEncoder,
      TextDecoder,
      Uint8Array,
      Promise,
      URL,
      URLSearchParams,
      atob,
      window: { location: { search } },
      process: { env: { NODE_ENV: 'production' } },
      ...clock,
      require: (p) => {
        if (p === 'react') return react;
        if (p === 'react/jsx-runtime') return jsx;
        if (p === '@/lib/use-core-job') return hook.exports;
        if (p === '@/lib/page-load') return { engineWorker: () => new FakeWorker() };
        if (p === './Icons.cjs' || p === './Icons') return { ArrowUpRightIcon: () => null };
        if (p === './LimitsBlock.cjs' || p === './LimitsBlock') return { LimitsBlock: () => null };
        if (p.startsWith('@/lib/')) return lib(p.replace('@/lib/', ''));
        throw new Error(`unexpected import ${p}`);
      },
    };
    vm.runInNewContext(
      compile('components/VerifyTab.tsx').replaceAll(
        'import.meta.url',
        JSON.stringify('file:///mock-verify-tab.tsx'),
      ),
      context,
    );
    process.env.NODE_ENV = prevEnv;

    let tree = null;
    const expand = (n) =>
      n && typeof n === 'object' && typeof n.tag === 'function' ? expand(n.tag(n.props ?? {})) : n;
    const all = (n) => {
      const node = expand(n);
      return Array.isArray(node)
        ? node.flatMap(all)
        : node && typeof node === 'object'
          ? [node, ...all(node.props?.children)]
          : [];
    };
    const text = (n) => {
      const node = expand(n);
      return Array.isArray(node)
        ? node.map(text).join('')
        : node && typeof node === 'object'
          ? text(node.props?.children)
          : typeof node === 'string' || typeof node === 'number'
            ? String(node)
            : '';
    };
    const render = () => {
      const savedEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        cursor = 0;
        tree = context.exports.VerifyTab(props);
        const pending = effects;
        effects = [];
        pending.forEach((fn) => fn());
      } finally {
        process.env.NODE_ENV = savedEnv;
      }
      return tree;
    };
    render();
    return {
      workers,
      render,
      all: () => all(tree),
      find: (fn) => all(tree).find(fn),
      page: () => text(tree),
      text,
    };
  }

  // --- V7, V8, V10 in VerifyTab ---
  const eightCards = Array.from({ length: 8 }, (_, idx) => ({
    id: `card-${idx + 1}`,
    twRef: `tw1-REF0000000${idx + 1}`,
    title: `Work ${idx + 1}`,
    subjectName: `file-${idx + 1}.txt`,
    registeredAt: '2026-12-16T03:34:00Z',
    bundle,
  }));
  let openedKeys = 0;
  const lease = new CoreJobLease();
  const tab = mountVerify({
    cards: eightCards,
    policy: basePolicy,
    preloadedCard: null,
    lease,
    onOpenKeys: () => openedKeys++,
  });

  // V8: Record terminology
  assert.equal(tab.text(tab.find((n) => n.tag === 'h1')), 'Verify a record');
  assert(tab.page().includes('1. Record file (.bundle.json)'));
  assert(tab.find((n) => n.tag === 'button' && tab.text(n) === 'Verify record'));
  assert(!tab.page().includes('Verify registration bundle'));
  counts.v8Terminology++;

  // V7: Select dropdown lists ALL 8 cards (no 6-card chip bar) and is placed after the drop zone
  assert(!tab.page().includes('Quick-load from Shelf'));
  const select = tab.find((n) => n.tag === 'select' && n.props.id === 'verify-shelf-select');
  assert(select, 'Shelf dropdown exists');
  const options = tab.all().filter((n) => n.tag === 'option');
  assert.equal(options.length, 9, 'placeholder + all 8 cards');
  assert(tab.text(options[0]).includes('Pick from your Shelf'));
  assert(tab.text(options[8]).includes('Work 8'));
  assert(tab.text(options[8]).includes('tw1-REF00000'));
  const allNodes = tab.all();
  const dropzoneIdx = allNodes.findIndex((n) => n.props?.className === 'dropzone');
  const selectIdx = allNodes.indexOf(select);
  assert(dropzoneIdx >= 0 && selectIdx > dropzoneIdx, 'Shelf select is placed after the drop zone');
  counts.v7ShelfSelect++;

  // V10: Simulated time fixtures hidden by default in production mode, shown with ?dev
  assert(!tab.page().includes('Allow simulated time fixtures'));
  const devTab = mountVerify(
    { cards: [], policy: basePolicy, preloadedCard: null, lease: new CoreJobLease() },
    '?dev',
  );
  devTab.render();
  assert(devTab.page().includes('Allow simulated time fixtures'));
  counts.v10SimulatedHidden++;

  // V6: Load a file, then paste over it -> filename label clears to "Pasted record"
  const fileInput = tab.find((n) => n.tag === 'input' && n.props.type === 'file');
  await fileInput.props.onChange({
    target: {
      files: [{ name: 'loaded-from-disk.bundle.json', size: bundleJson.length, text: async () => bundleJson }],
      value: '',
    },
  });
  await new Promise((r) => setImmediate(r));
  tab.render();
  assert(tab.page().includes('loaded-from-disk.bundle.json'));
  const textarea = tab.find((n) => n.tag === 'textarea');
  textarea.props.onChange({ target: { value: bundleJson + '\n' } });
  tab.render();
  assert(!tab.page().includes('loaded-from-disk.bundle.json'));
  assert(tab.page().includes('Pasted record'));
  counts.v6PastedLabel++;

  // V1, V2, V3 in VerifyTab result (untrusted key)
  const verNoFile = JSON.parse(
    new TextDecoder().decode(
      tw.verifyRegistration({
        bundleJson,
        policyJson: JSON.stringify(basePolicy),
      }),
    ),
  );
  const verifyBtn = () => tab.find((n) => n.tag === 'button' && tab.text(n) === 'Verify record');
  verifyBtn().props.onClick();
  tab.render();
  tab.workers[0].onmessage({
    data: { result: { twRef: 'tw1-TEST', verification: verNoFile, renderedText: 'Record text' } },
  });
  tab.render();

  const pageAfterVerify = tab.page();
  // V1: "What this record says" appears BEFORE the check rows
  const claimsHeadingPos = pageAfterVerify.indexOf('What this record says');
  const checksPos = pageAfterVerify.indexOf('Statement format');
  assert(claimsHeadingPos > -1 && checksPos > claimsHeadingPos, 'What this record says sits above checks');
  assert(pageAfterVerify.includes('audit-test-note.txt'));
  assert(pageAfterVerify.includes(artifactSha256));
  assert(pageAfterVerify.includes("signer's claim, not checked"));
  counts.v1Claims++;

  // V2 & V3: Untrusted key guidance + full grouped SHA-256 + Keys & Backup button, NO one-click trust
  assert(pageAfterVerify.includes('Not trusted by local policy'));
  assert(pageAfterVerify.includes(fp.prefixGrouped));
  assert(pageAfterVerify.includes(fp.restGrouped));
  assert(!tab.all().some((n) => n.tag === 'button' && /trust this key/i.test(tab.text(n))), 'D3: no one-click trust button');
  const keysBtn = tab.find((n) => n.tag === 'button' && tab.text(n).includes('Keys & Backup'));
  assert(keysBtn, 'Open Keys & Backup button present');
  keysBtn.props.onClick();
  assert.equal(openedKeys, 1);
  counts.v2TrustNextStep++;

  // V4: On file mismatch with supplied file, follow-up check keeps check table visible with Original file "Doesn't match"
  const fileInputs = tab.all().filter((n) => n.tag === 'input' && n.props.type === 'file');
  const wrongBytes = new TextEncoder().encode('wrong file bytes');
  await fileInputs[1].props.onChange({
    target: {
      files: [{ name: 'wrong.txt', size: wrongBytes.byteLength, arrayBuffer: async () => wrongBytes.buffer }],
      value: '',
    },
  });
  await new Promise((r) => setImmediate(r));
  tab.render();
  verifyBtn().props.onClick();
  tab.render();
  assert.equal(tab.workers.length, 2);
  // First worker reports subject-mismatch -> VerifyTab starts follow-up bundle check without file
  tab.workers[1].onmessage({ data: { error: 'subject-mismatch' } });
  tab.render();
  assert.equal(tab.workers.length, 3, 'follow-up bundle check started');
  assert.equal(tab.workers[2].sent[0].artifactBytes, null, 'follow-up checks bundle without file');
  tab.workers[2].onmessage({
    data: { result: { twRef: 'tw1-TEST', verification: verNoFile, renderedText: 'Record text' } },
  });
  tab.render();
  const mismatchPage = tab.page();
  assert(mismatchPage.includes('The file does not match this record'));
  assert(mismatchPage.includes("Doesn't match"));
  assert(mismatchPage.includes('Valid signature'), 'user can see the record itself is validly signed');
  assert(mismatchPage.includes('What this record says'));
  assert(mismatchPage.includes('subject-mismatch'), 'raw error kept under Technical details');
  counts.v4MismatchTable++;

  console.log(JSON.stringify({ scope: 'Verify B6 (V1-V10) unit, component, and pinned-WASM checks', counts }, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

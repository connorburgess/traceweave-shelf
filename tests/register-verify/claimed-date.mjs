/**
 * "When you made it" date picker: the stored claim is byte-for-byte what the earlier
 * free-text field stored for the same date, empty stays empty, clearing works, and a
 * record signed before the picker still verifies.
 *
 * Uses the actual Register component with mocked React, signing and engine (no keys
 * generated), the pinned WASM, and the existing public synthetic fixture key.
 * The earlier component is read with `git show` at CLAIMED_DATE_BASELINE (default 87e9f35,
 * the last main commit with the free-text field), so CI needs fetch-depth: 0.
 * Run with `--fixture` to rewrite the frozen bundle from that earlier signing code.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {artifact, publicTestKey} from './fixture.mjs';

const root = process.cwd();
const baseline = process.env.CLAIMED_DATE_BASELINE || '87e9f35';
const fixturePath = path.join(root, 'tests/register-verify/fixtures/claimed-date-before-picker.bundle.json');
const FIXTURE_CLAIM = '2026-11-25T00:00:00Z';
const transpile = (source) => ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX}}).outputText;
const atBaseline = (file) => cp.execFileSync('git', ['show', `${baseline}:${file}`], {cwd: root, encoding: 'utf8'});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-claimed-date-'));
const load = createRequire(import.meta.url);
const counts = {library: 0, timeZones: 0, component: 0, record: 0};

/** Same rule the earlier field applied to whatever was typed. */
const oldStored = (text) => new Date(text.trim()).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Earlier and current signing code with the test-only fixed nonce: deterministic bundles. */
async function withFixedNonce(run) {
  const original = crypto.getRandomValues;
  crypto.getRandomValues = (buffer) => { buffer.fill(42); return buffer; };
  try { return await run(); } finally { crypto.getRandomValues = original; }
}

try {
  fs.writeFileSync(path.join(tmp, 'claimed-date.cjs'), transpile(fs.readFileSync(path.join(root, 'src/lib/claimed-date.ts'), 'utf8')));
  fs.writeFileSync(path.join(tmp, 'registration-label.cjs'), transpile(fs.readFileSync(path.join(root, 'src/lib/registration-label.ts'), 'utf8')));
  fs.writeFileSync(path.join(tmp, 'crypto.cjs'), transpile(fs.readFileSync(path.join(root, 'src/lib/crypto.ts'), 'utf8')));
  fs.writeFileSync(path.join(tmp, 'old-crypto.cjs'), transpile(atBaseline('src/lib/crypto.ts')));
  const claimedDate = load(path.join(tmp, 'claimed-date.cjs'));
  const labels = load(path.join(tmp, 'registration-label.cjs'));
  const {claimedCreatedAtFromPicker, describeStoredClaim, CLAIMED_DATE_MESSAGES} = claimedDate;
  const key = publicTestKey();

  if (process.argv.includes('--fixture')) {
    const previous = load(path.join(tmp, 'old-crypto.cjs'));
    const {bundle} = await withFixedNonce(() => previous.createSignedRegistrationBundle({subjectName: 'valid.png', artifactBytes: new Uint8Array(artifact), contentKind: 'image', key, claimedCreatedAt: oldStored('2026-11-25')}));
    fs.mkdirSync(path.dirname(fixturePath), {recursive: true});
    fs.writeFileSync(fixturePath, JSON.stringify(bundle, null, 2) + '\n');
    console.log('wrote', path.relative(root, fixturePath), 'from signing code at', baseline);
    process.exit(0);
  }

  // 1. Library: a picked date stores what the old field stored for that date typed in.
  const dates = ['2026-11-25', '2026-01-01', '2026-12-31', '2024-02-29', '2000-02-29', '1999-12-31', '1970-01-01', '0001-01-01', '9999-12-31', '2026-03-29', '2026-10-25'];
  for (const date of dates) {
    const result = claimedCreatedAtFromPicker(date, '');
    assert.deepEqual(result, {ok: true, value: oldStored(date)}, date);
    assert.equal(result.value, `${date}T00:00:00Z`);
    counts.library++;
  }
  assert.deepEqual(claimedCreatedAtFromPicker('', ''), {ok: true, value: undefined});
  assert.equal(claimedCreatedAtFromPicker('', '09:30').ok, false);
  assert.equal(claimedCreatedAtFromPicker('', '09:30').message, CLAIMED_DATE_MESSAGES.timeWithoutDate);
  for (const bad of ['2026-02-30', '2026-13-01', '2025-02-29', '26-11-25', '+012026-11-25', 'yesterday']) {
    const result = claimedCreatedAtFromPicker(bad, '');
    assert.equal(result.ok, false, bad);
    assert.equal(result.field, 'date');
    counts.library++;
  }
  for (const bad of ['9', '24:00', '9:30', '09:60']) {
    assert.equal(claimedCreatedAtFromPicker('2026-11-25', bad).field, 'time', bad);
    counts.library++;
  }
  assert.equal(describeStoredClaim('2026-11-25T00:00:00Z'), '25 November 2026, 00:00 UTC');
  assert.equal(describeStoredClaim('2026-01-05T17:30:09Z'), '5 January 2026, 17:30:09 UTC');
  counts.library += 2;

  // 2. Date and time: the old field read "date T time" as local time; so does the picker.
  // Checked in several time zones, including DST changes and the date line.
  const zones = ['UTC', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];
  const zoneCheck = `
    const {claimedCreatedAtFromPicker} = require(${JSON.stringify(path.join(tmp, 'claimed-date.cjs'))});
    const oldStored = ${oldStored.toString()};
    let n = 0;
    for (const date of ${JSON.stringify(dates.filter((d) => !d.startsWith('0001') && !d.startsWith('9999')))}) {
      for (const time of ['00:00', '00:30', '09:30', '12:00', '23:59', '23:59:59']) {
        const picked = claimedCreatedAtFromPicker(date, time);
        if (!picked.ok || picked.value !== oldStored(date + 'T' + time)) throw new Error(process.env.TZ + ' ' + date + ' ' + time + ' ' + JSON.stringify(picked));
        n++;
      }
      const alone = claimedCreatedAtFromPicker(date, '');
      if (!alone.ok || alone.value !== oldStored(date)) throw new Error(process.env.TZ + ' ' + date);
      n++;
    }
    console.log(n);`;
  for (const TZ of zones) {
    const n = Number(cp.execFileSync(process.execPath, ['-e', zoneCheck], {env: {...process.env, TZ}, encoding: 'utf8'}).trim());
    assert(n > 0);
    counts.timeZones += n;
  }

  // 3. The actual Register component, earlier (free text) and current (picker), same mocks.
  function harness(source) {
    let slots = [], cursor = 0, effects = [], tree;
    const signed = [], cards = [];
    const React = {
      useState(v) { const i = cursor++; slots[i] ??= {value: typeof v === 'function' ? v() : v}; return [slots[i].value, (n) => { slots[i].value = typeof n === 'function' ? n(slots[i].value) : n; }]; },
      useRef(v) { const i = cursor++; slots[i] ??= {current: v}; return slots[i]; },
      useMemo(fn) { cursor++; return fn(); },
      useEffect(fn, deps) { const i = cursor++; if (!slots[i] || deps.some((x, j) => x !== slots[i].deps[j])) { slots[i] = {deps}; effects.push(fn); } },
    };
    const jsx = (tag, props) => ({tag, props});
    const context = {
      exports: {}, Error, TextEncoder, Uint8Array, Date,
      require: (p) => p === 'react' ? {...React, default: React}
        : p === 'react/jsx-runtime' ? {jsx, jsxs: jsx}
        : p === './LimitsBlock' ? {LimitsBlock: () => null}
        : p === '@/lib/registration-label' ? labels
        : p === '@/lib/claimed-date' ? claimedDate
        : p === '@/lib/crypto' ? {sha256Hex: async () => '0'.repeat(64), createSignedRegistrationBundle: async (params) => { signed.push(params); return {bundle: {}, artifactSha256: '0'.repeat(64)}; }}
        : p === '@/lib/storage' ? {inferMediaCategory: () => 'writing', mediaCategoryToContentKind: () => 'text-document', loadLastBackupAt: () => '2026-12-01T00:00:00Z'}
        : p === '@/lib/page-load' || p === '@/lib/wasm' ? {runOfflineVerify: async () => ({twRef: 'tw1-test', renderedText: 'record'})}
        : {},
    };
    vm.runInNewContext(transpile(source), context);
    const render = () => { cursor = 0; tree = context.exports.RegisterTab({activeKey: key, policy: {trustedKeys: []}, onEnsureKey: async () => key, onCardCreated: (c) => cards.push(c), onVerifyCard() {}}); const q = effects; effects = []; q.forEach((fn) => fn()); };
    const all = (n) => Array.isArray(n) ? n.flatMap(all) : n && typeof n === 'object' ? [n, ...all(n.props?.children)] : [];
    const txt = (n) => Array.isArray(n) ? n.map(txt).join('') : n && typeof n === 'object' ? txt(n.props?.children) : n ?? '';
    const find = (fn) => all(tree).find(fn);
    const byId = (id) => find((n) => n.props?.id === id);
    const button = (label) => find((n) => n.tag === 'button' && txt(n).trim() === label);
    const submit = async () => { await find((n) => n.tag === 'form').props.onSubmit({preventDefault() {}}); render(); };
    render();
    button('Paste text').props.onClick(); render();
    byId('reg-text').props.onChange({target: {value: 'Some text to register.'}}); render();
    return {render, byId, button, find, txt, submit, signed, cards, text: () => txt(tree), slots: () => slots};
  }
  const previous = (typed) => { const h = harness(atBaseline('src/components/RegisterTab.tsx')); h.byId('reg-created').props.onChange({target: {value: typed}}); h.render(); return h; };
  // A native date input element as React sees it; badInput marks a half-typed value.
  // Like a browser, setting the value (Clear date does) discards a half-typed entry.
  const element = (value, badInput = false) => {
    const el = {validity: {badInput}, _value: value};
    Object.defineProperty(el, 'value', {get() { return el._value; }, set(v) { el._value = v; el.validity.badInput = false; }});
    return el;
  };
  const current = () => harness(fs.readFileSync(path.join(root, 'src/components/RegisterTab.tsx'), 'utf8'));
  const pick = (h, id, value, badInput = false) => {
    const target = element(value, badInput);
    const ref = h.byId(id).props.ref;
    if (ref && typeof ref === 'object') ref.current = target;
    h.byId(id).props.onChange({target}); h.render();
  };

  for (const date of ['2026-11-25', '2024-02-29', '1999-12-31']) {
    const before = previous(date); await before.submit();
    const after = current();
    assert.equal(after.byId('reg-created').props.type, 'date');
    pick(after, 'reg-created', date); await after.submit();
    assert.equal(before.signed.length, 1); assert.equal(after.signed.length, 1);
    assert.equal(after.signed[0].claimedCreatedAt, before.signed[0].claimedCreatedAt);
    assert.equal(after.cards[0].claimedCreatedAt, before.cards[0].claimedCreatedAt);
    assert.equal(after.signed[0].claimedCreatedAt, `${date}T00:00:00Z`);
    assert(after.text().includes(`Saved in the record as ${describeStoredClaim(`${date}T00:00:00Z`)}`));
    counts.component++;
  }
  {
    // Date and local time: same as the earlier field given the same local text.
    const before = previous('2026-11-25T09:30'); await before.submit();
    const after = current(); pick(after, 'reg-created', '2026-11-25'); pick(after, 'reg-created-time', '09:30'); await after.submit();
    assert.equal(after.signed[0].claimedCreatedAt, before.signed[0].claimedCreatedAt);
    assert(after.text().includes('your local time, converted to UTC'));
    counts.component++;
  }
  {
    // Empty by default, never filled in, and signing with it empty makes no claim.
    const h = current();
    assert.equal(h.byId('reg-created').props.value, '');
    assert.equal(h.byId('reg-created-time'), undefined, 'time appears only after a date');
    assert.equal(h.button('Clear date'), undefined);
    assert(h.text().includes('When you made it (optional · declared, not checked)'));
    assert(h.text().includes('Shelf cannot prove when the work was made.'));
    assert(!/\d{4}-\d{2}-\d{2}/.test(h.text()), 'no raw ISO date in the form');
    await h.submit();
    assert.equal(h.signed[0].claimedCreatedAt, undefined);
    assert.equal(h.cards[0].claimedCreatedAt, undefined);
    assert.equal(h.byId('reg-created').props.value, '');
    counts.component++;
  }
  {
    // Clearing removes the date and the time, and the next record makes no claim.
    const h = current();
    pick(h, 'reg-created', '2026-11-25'); pick(h, 'reg-created-time', '09:30');
    const dateEl = h.byId('reg-created').props.ref.current, timeEl = h.byId('reg-created-time').props.ref.current;
    let focused = false; dateEl.focus = () => { focused = true; };
    h.button('Clear date').props.onClick(); h.render();
    assert.equal(dateEl.value, ''); assert.equal(timeEl.value, ''); assert(focused, 'focus returns to the date');
    assert.equal(h.byId('reg-created').props.value, '');
    assert.equal(h.byId('reg-created-time'), undefined);
    assert.equal(h.button('Clear date'), undefined);
    await h.submit();
    assert.equal(h.signed[0].claimedCreatedAt, undefined);
    // The picker's own clear (an empty value) also removes the time.
    const g = current(); pick(g, 'reg-created', '2026-11-25'); pick(g, 'reg-created-time', '09:30'); pick(g, 'reg-created', '');
    assert.equal(g.byId('reg-created-time'), undefined); await g.submit(); assert.equal(g.signed[0].claimedCreatedAt, undefined);
    counts.component++;
  }
  {
    // A half-typed date blocks signing with a message at the field, then clears.
    const h = current();
    const dateRef = h.byId('reg-created').props.ref;
    let focused = false;
    dateRef.current = Object.assign(element('', true), {focus: () => { focused = true; }});
    await h.submit();
    assert.equal(h.signed.length, 0);
    assert(focused, 'focus moves to the date');
    assert.equal(h.byId('reg-created').props['aria-invalid'], true);
    assert(h.byId('reg-created').props['aria-describedby'].split(' ').includes('reg-created-error'));
    assert.equal(h.txt(h.byId('reg-created-error')), CLAIMED_DATE_MESSAGES.incompleteDate);
    h.button('Clear date').props.onClick(); h.render();
    assert.equal(h.byId('reg-created-error'), undefined);
    assert.equal(h.byId('reg-created').props['aria-invalid'], false);
    await h.submit();
    assert.equal(h.signed.length, 1); assert.equal(h.signed[0].claimedCreatedAt, undefined);
    counts.component++;
  }
  {
    // A bad AI tool name is shown at its field, which takes focus.
    const h = current();
    h.byId('reg-ai').props.onChange({target: {value: 'generated'}}); h.render();
    h.byId('reg-ai-tool').props.onChange({target: {value: 'has space'}}); h.render();
    let focused = false; h.byId('reg-ai-tool').props.ref.current = {focus: () => { focused = true; }};
    await h.submit();
    assert.equal(h.signed.length, 0); assert(focused);
    assert.equal(h.byId('reg-ai-tool').props['aria-invalid'], true);
    assert(h.byId('reg-ai-tool-error'));
    h.byId('reg-ai-tool').props.onChange({target: {value: 'tool-1'}}); h.render();
    assert.equal(h.byId('reg-ai-tool-error'), undefined);
    await h.submit(); assert.equal(h.signed.length, 1, h.text()); assert.equal(h.signed[0].aiUse.tool, 'tool-1');
    counts.component++;
  }

  // 4. A record signed before the picker still verifies, and the picker signs the same bytes.
  const fixtureJson = fs.readFileSync(fixturePath, 'utf8');
  const fixture = JSON.parse(fixtureJson);
  const payload = JSON.parse(Buffer.from(fixture.envelope.payload, 'base64').toString('utf8'));
  assert.equal(payload.predicate.claims.createdAt, FIXTURE_CLAIM);
  const currentCrypto = load(path.join(tmp, 'crypto.cjs'));
  const picked = claimedCreatedAtFromPicker('2026-11-25', '');
  const {bundle: fresh} = await withFixedNonce(() => currentCrypto.createSignedRegistrationBundle({subjectName: 'valid.png', artifactBytes: new Uint8Array(artifact), contentKind: 'image', key, claimedCreatedAt: picked.value}));
  assert.equal(JSON.stringify(fresh, null, 2) + '\n', fixtureJson, 'picked date signs the same bytes as the earlier field');
  counts.record++;
  fs.copyFileSync(path.join(root, 'public/wasm/tw-wasm.js'), path.join(tmp, 'loader.mjs'));
  const {loadTraceweave} = await import(pathToFileURL(path.join(tmp, 'loader.mjs')));
  const tw = await loadTraceweave(fs.readFileSync(path.join(root, 'public/wasm/tw_wasm.wasm')));
  const policy = {quorum: 2, timeRoots: [], trustedKeys: [key.keySha256], recoveryKeys: [], revocationData: [], compromiseLookbackSeconds: 2592000, verificationTime: '2026-12-16T00:00:00Z'};
  const request = {bundleJson: fixtureJson, policyJson: JSON.stringify(policy), artifacts: [{index: 0, data: new Uint8Array(artifact)}]};
  const verification = JSON.parse(new TextDecoder().decode(tw.verifyRegistration(request)));
  assert.equal(verification.outcomes.signatures[0].outcome, 'valid');
  assert.equal(verification.outcomes.signerTrust[0].outcome, 'trusted');
  assert.equal(verification.outcomes.subjects[0].outcome, 'match');
  assert.equal(verification.outcomes.possession[0].outcome, 'match');
  const rendered = tw.renderRegistration(request);
  assert(rendered.includes(FIXTURE_CLAIM), 'record text states the claimed date');
  counts.record++;
  // With a time: the bytes the earlier field would sign for the same local text.
  for (const [date, time] of [['2026-11-25', '09:30'], ['2024-02-29', '23:59'], ['0001-01-01', ''], ['9999-12-31', '']]) {
    const p = claimedCreatedAtFromPicker(date, time);
    const {bundle} = await withFixedNonce(() => currentCrypto.createSignedRegistrationBundle({subjectName: 'valid.png', artifactBytes: new Uint8Array(artifact), contentKind: 'image', key, claimedCreatedAt: p.value}));
    const v = JSON.parse(new TextDecoder().decode(tw.verifyRegistration({...request, bundleJson: JSON.stringify(bundle)})));
    assert.equal(v.outcomes.signatures[0].outcome, 'valid');
    assert.equal(JSON.parse(Buffer.from(bundle.envelope.payload, 'base64')).predicate.claims.createdAt, oldStored(time ? `${date}T${time}` : date));
    counts.record++;
  }

  console.log(JSON.stringify({scope: 'claimed creation date picker: unit, actual component with mocked signing, pinned WASM', baseline, counts, keySource: 'existing public fixture recipe; no generated key'}, null, 2));
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}

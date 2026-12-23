/**
 * B3 (R2–R9) Register form lifecycle tests:
 * - R2: switching files resets title, claimed date, and AI-use declaration
 * - R3: post-sign "Register another work" primary action, disabled Sign for unchanged input,
 *       and duplicate SHA-256 warning with explicit confirmation
 * - R4: helper line when Sign is disabled due to missing input
 * - R5: Paste text prefills editable "statement.txt" and suggests title from first line
 *       without overwriting a user-typed title
 * - R6: unsigned preview card shows "Reference assigned when you sign" with no QR matrix
 * - R7: plain-English "What the record says (plain text)" in Register success panel
 * - R8: "Signed with your browser key (<4-char>…)" linking to Keys & Backup
 * - R9: coarse-pointer dropzone copy ("Choose a file") via @media (pointer: coarse)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { artifact, publicTestKey } from './fixture.mjs';

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-register-b3-'));
const load = createRequire(import.meta.url);
const transpile = (relPath) =>
  ts.transpileModule(fs.readFileSync(path.join(root, 'src', relPath), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;

const tick = () => new Promise((r) => setImmediate(r));
const sha256 = (bytes) => createHash('sha256').update(Buffer.from(bytes)).digest('hex');

try {
  fs.writeFileSync(path.join(tmp, 'registration-label.cjs'), transpile('lib/registration-label.ts'));
  fs.writeFileSync(path.join(tmp, 'claimed-date.cjs'), transpile('lib/claimed-date.ts'));
  fs.writeFileSync(path.join(tmp, 'card-display.cjs'), transpile('lib/card-display.ts'));
  const labels = load(path.join(tmp, 'registration-label.cjs'));
  const claimedDate = load(path.join(tmp, 'claimed-date.cjs'));
  const cardDisplay = load(path.join(tmp, 'card-display.cjs'));
  const key = publicTestKey();

  function createHarness(initialCards = []) {
    let slots = [];
    let cursor = 0;
    let effects = [];
    let tree;
    let openKeysCalls = 0;
    const cards = [...initialCards];
    const signed = [];

    const React = {
      useState(v) {
        const i = cursor++;
        slots[i] ??= { value: typeof v === 'function' ? v() : v };
        return [
          slots[i].value,
          (n) => {
            slots[i].value = typeof n === 'function' ? n(slots[i].value) : n;
          },
        ];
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
    const jsx = (tag, props) => ({ tag, props });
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
            ? { jsx, jsxs: jsx }
            : p === './LimitsBlock'
              ? { LimitsBlock: () => null }
              : p === '@/lib/registration-label'
                ? labels
                : p === '@/lib/claimed-date'
                  ? claimedDate
                  : p === '@/lib/crypto'
                    ? {
                        sha256Hex: async (bytes) => sha256(bytes),
                        createSignedRegistrationBundle: async (params) => {
                          signed.push(params);
                          return { bundle: {}, artifactSha256: sha256(params.artifactBytes) };
                        },
                      }
                    : p === '@/lib/storage'
                      ? {
                          inferMediaCategory: (name) => (name.endsWith('.png') ? 'image' : 'writing'),
                          mediaCategoryToContentKind: (cat) => (cat === 'image' ? 'still-image' : 'text-document'),
                          loadLastBackupAt: () => '2026-12-01T00:00:00Z',
                        }
                      : p === '@/lib/page-load'
                        ? {
                            runOfflineVerify: async () => ({
                              twRef: `tw1-TESTREF0000000000000000${cards.length + 1}`,
                              renderedText: 'Plain text record wording.',
                            }),
                          }
                        : {},
    };

    vm.runInNewContext(transpile('components/RegisterTab.tsx'), context);

    const render = () => {
      cursor = 0;
      tree = context.exports.RegisterTab({
        activeKey: key,
        policy: { trustedKeys: [] },
        cards,
        onEnsureKey: async () => key,
        onCardCreated: (c) => cards.unshift(c),
        onVerifyCard() {},
        onOpenKeys: () => {
          openKeysCalls++;
        },
      });
      const q = effects;
      effects = [];
      q.forEach((fn) => fn());
    };

    const all = (n) =>
      Array.isArray(n) ? n.flatMap(all) : n && typeof n === 'object' ? [n, ...all(n.props?.children)] : [];
    const txt = (n) =>
      Array.isArray(n) ? n.map(txt).join('') : n && typeof n === 'object' ? txt(n.props?.children) : n ?? '';
    const find = (fn) => all(tree).find(fn);
    const byId = (id) => find((n) => n.props?.id === id);
    const button = (label) => find((n) => n.tag === 'button' && txt(n).trim() === label);
    const submit = async () => {
      await find((n) => n.tag === 'form').props.onSubmit({ preventDefault() {} });
      render();
    };
    const selectFile = async (name, bytes, type = 'text/plain') => {
      await find((n) => n.tag === 'input' && n.props.type === 'file').props.onChange({
        target: {
          files: [{ name, type, size: bytes.length, arrayBuffer: async () => Uint8Array.from(bytes).buffer }],
          value: name,
        },
      });
      await tick();
      render();
      await tick();
      render();
    };

    render();
    return {
      render,
      all,
      txt,
      find,
      byId,
      button,
      submit,
      selectFile,
      cards,
      signed,
      text: () => txt(tree),
      exports: context.exports,
      get openKeysCalls() {
        return openKeysCalls;
      },
    };
  }

  // R4: Disabled Sign button explains why when no file/text is provided.
  {
    const h = createHarness();
    const signBtn = h.button('Sign & save to Shelf');
    assert.equal(signBtn.props.disabled, true);
    assert.equal(signBtn.props['aria-describedby'], 'reg-sign-hint');
    assert.equal(h.txt(h.byId('reg-sign-hint')), 'Add a file or paste text to sign');
  }

  // R8: Signing key line shows 4-char prefix and links to Keys & Backup.
  {
    const h = createHarness();
    assert(h.text().includes(`Signed with your browser key (${key.keyid.slice(0, 4)}…)`));
    const keysBtn = h.button('Keys & Backup');
    assert(keysBtn, 'Keys & Backup link button present');
    keysBtn.props.onClick();
    assert.equal(h.openKeysCalls, 1);
  }

  // R2: Switching to a new file resets title, claimed date, and AI-use declaration.
  {
    const h = createHarness();
    await h.selectFile('audit-note.txt', [1, 2, 3, 4], 'text/plain');
    h.byId('reg-title').props.onChange({ target: { value: 'Audit Test Note' } });
    h.byId('reg-created').props.onChange({ target: { value: '2026-12-01', validity: { badInput: false } } });
    h.byId('reg-ai').props.onChange({ target: { value: 'modified' } });
    h.render();
    h.byId('reg-ai-tool').props.onChange({ target: { value: 'tool-x' } });
    h.render();
    assert.equal(h.byId('reg-title').props.value, 'Audit Test Note');
    assert.equal(h.byId('reg-created').props.value, '2026-12-01');
    assert.equal(h.byId('reg-ai').props.value, 'modified');
    assert.equal(h.byId('reg-ai-tool').props.value, 'tool-x');

    // Switch to a second file: title, claimed date, and AI-use must all reset.
    await h.selectFile('photo.png', [9, 8, 7, 6], 'image/png');
    assert.equal(h.byId('reg-title').props.value, 'photo');
    assert.equal(h.byId('reg-created').props.value, '');
    assert.equal(h.byId('reg-ai').props.value, 'none');
    assert.equal(h.byId('reg-ai-tool'), undefined);
    await h.submit();
    assert.equal(h.signed.length, 1);
    assert.equal(h.signed[0].claimedCreatedAt, undefined);
    assert.equal(h.signed[0].aiUse, undefined);
  }

  // R3 & R7: After signing -> primary "Register another work", disabled Sign for unchanged input,
  // plain-English record text summary, and duplicate SHA-256 warning with explicit confirmation.
  {
    const h = createHarness();
    await h.selectFile('note.txt', artifact, 'text/plain');
    await h.submit();
    assert.equal(h.cards.length, 1);

    // R7: Plain English record text summary, no §11 jargon.
    const details = h.find((n) => n.tag === 'details' && h.txt(n).includes('What the record says (plain text)'));
    assert(details, 'Plain-English record text summary shown');
    assert(!h.text().includes('§11'), 'No §11 jargon in RegisterTab');

    // R3: Primary "Register another work", disabled Sign for unchanged input.
    const anotherBtn = h.button('Register another work');
    assert(anotherBtn, '"Register another work" button shown after sign');
    assert(anotherBtn.props.className.includes('btn-primary'), '"Register another work" is primary');
    const signBtn = h.button('Sign & save to Shelf');
    assert.equal(signBtn.props.disabled, true, 'Sign disabled for unchanged input');
    assert(!signBtn.props.className.includes('btn-primary'), 'Sign is no longer primary after sign');
    // Submitting unchanged input is a no-op.
    await h.submit();
    assert.equal(h.cards.length, 1);

    // Clicking "Register another work" clears the form cleanly.
    anotherBtn.props.onClick();
    h.render();
    assert.equal(h.byId('reg-title').props.value, '');
    assert.equal(h.byId('reg-subject').props.value, '');
    assert.equal(h.button('Register another work'), undefined);
    assert.equal(h.txt(h.byId('reg-sign-hint')), 'Add a file or paste text to sign');

    // Re-selecting the exact same bytes triggers duplicate warning & requires explicit confirmation.
    await h.selectFile('note-copy.txt', artifact, 'text/plain');
    assert(h.text().includes('You registered these exact bytes on '), 'Duplicate warning shown');
    assert(h.text().includes('Sign again anyway?'), 'Duplicate question shown');
    assert.equal(h.button('Sign & save to Shelf').props.disabled, true, 'Sign disabled until duplicate confirmed');
    await h.submit();
    assert.equal(h.cards.length, 1, 'Submit refused without confirmation');

    // Checking explicit confirmation allows signing again.
    h.byId('reg-confirm-duplicate').props.onChange({ target: { checked: true } });
    h.render();
    assert.equal(h.button('Sign & save to Shelf').props.disabled, false);
    await h.submit();
    assert.equal(h.cards.length, 2);
  }

  // R5: Paste text prefills editable statement.txt and suggests title from first line without overwriting user title.
  {
    const h = createHarness();
    assert.equal(h.exports.suggestTitleFromText('\n  First non-empty line  \nSecond line'), 'First non-empty line');
    assert.equal(h.exports.suggestTitleFromText('a'.repeat(80)).length, 72);

    h.button('Paste text').props.onClick();
    h.render();
    assert.equal(h.byId('reg-subject').props.value, 'statement.txt');
    h.byId('reg-text').props.onChange({ target: { value: '\nThe Road Not Taken\nTwo roads diverged' } });
    h.render();
    assert.equal(h.byId('reg-title').props.value, 'The Road Not Taken');
    assert.equal(h.byId('reg-subject').props.value, 'statement.txt');

    // User-typed title is never overwritten by subsequent text edits.
    h.byId('reg-title').props.onChange({ target: { value: 'My Own Poem Title' } });
    h.render();
    h.byId('reg-text').props.onChange({ target: { value: 'Different first line\nMore text' } });
    h.render();
    assert.equal(h.byId('reg-title').props.value, 'My Own Poem Title');
  }

  // R6: Live Preview card shows "Reference assigned when you sign" and omits QR matrix.
  {
    const h = createHarness();
    await h.selectFile('draft.txt', [5, 6, 7], 'text/plain');
    const previewEl = h.find((n) => n.props?.card && n.props?.unsigned === true);
    assert(previewEl, 'Unsigned preview card rendered');
    assert(!previewEl.props.card.twRef.includes('PREVIEW'), 'No fake tw1-PREVIEW string');

    const jsx = (tag, props) => ({ tag, props });
    const cardModule = {
      exports: {},
      require: (p) =>
        p === 'react'
          ? { useState: (v) => [v, () => {}], useMemo: (fn) => fn() }
          : p === 'react/jsx-runtime'
            ? { jsx, jsxs: jsx }
            : p === '@/lib/crypto'
              ? {
                  buildReferenceMatrix: () => {
                    throw new Error('Preview must not build a QR matrix');
                  },
                  concreteFormworkFromRef: () => ({ jointX: 40, tieLeftX: 15, tieRightX: 80, ticks: [true, false] }),
                }
              : p === '@/lib/embed'
                ? { buildStaticHtmlEmbed: () => '', cardFixedRecordLine: () => 'fixed', cardAiUseLine: () => null }
                : p === '@/lib/storage'
                  ? { mediaCategoryLabel: () => 'Writing', specimenImageForCategory: () => '/x.png', loadStoredKeys: () => [] }
                  : p === '@/lib/card-display'
                    ? cardDisplay
                    : p === './CardActionsMenu'
                      ? { CardActionsMenu: () => null }
                      : {},
    };
    vm.runInNewContext(transpile('components/ConcreteCard.tsx'), cardModule);
    const renderedPreview = cardModule.exports.ConcreteCard({ card: previewEl.props.card, unsigned: true, showActions: false });
    const allNodes = (n) =>
      Array.isArray(n) ? n.flatMap(allNodes) : n && typeof n === 'object' ? [n, ...allNodes(n.props?.children)] : [];
    const previewText = h.txt(renderedPreview);
    assert(previewText.includes('Reference assigned when you sign'));
    assert(!previewText.includes('tw1-PREVIEW'));
    assert.equal(
      allNodes(renderedPreview).some((n) => n.props?.className === 'qr-box'),
      false,
      'No .qr-box in unsigned preview',
    );
  }

  // R9: Dropzone includes coarse-pointer copy and globals.css swaps it under @media (pointer: coarse).
  {
    const h = createHarness();
    const fine = h.find((n) => n.props?.className === 'dropzone-prompt-fine');
    const coarse = h.find((n) => n.props?.className === 'dropzone-prompt-coarse');
    assert.equal(h.txt(fine), 'Drop any file here, or click to select');
    assert.equal(h.txt(coarse), 'Choose a file');
    const css = fs.readFileSync(path.join(root, 'src/app/globals.css'), 'utf8');
    assert.match(css, /@media\s*\(\s*pointer:\s*coarse\s*\)/);
    assert(css.includes('.dropzone-prompt-coarse'));
  }

  console.log(
    JSON.stringify(
      {
        scope: 'B3 (R2–R9) Register form lifecycle unit & component checks',
        passed: ['R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'],
      },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

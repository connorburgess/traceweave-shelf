// Unit and WASM integration checks for tsx-tokens (.tsx, .jsx, .js, .mjs, .cjs)
// and TSOD-14 extension routing (.ts, .mts, .cts -> ts-tokens).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-tsx-tokens-check-'));
const load = createRequire(import.meta.url);

try {
  for (const name of ['core-admission', 'core-observation', 'wasm', 'fingerprint', 'catalogue-compare']) {
    const code = ts
      .transpileModule(fs.readFileSync(path.join(root, `src/lib/${name}.ts`), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      })
      .outputText.replace(/require\("\.\/([^"]+)"\)/g, 'require("./$1.cjs")');
    fs.writeFileSync(path.join(tmp, `${name}.cjs`), code);
  }

  const wasmLib = load(path.join(tmp, 'wasm.cjs'));
  const fpLib = load(path.join(tmp, 'fingerprint.cjs'));
  const ccLib = load(path.join(tmp, 'catalogue-compare.cjs'));

  fs.copyFileSync(path.join(root, 'public/wasm/tw-wasm.js'), path.join(tmp, 'loader.mjs'));
  const { loadTraceweave } = await import(pathToFileURL(path.join(tmp, 'loader.mjs')));
  const tw = await loadTraceweave(fs.readFileSync(path.join(root, 'public/wasm/tw_wasm.wasm')));

  // Zero-import invariant preserved after WASM rebuild.
  assert.equal(tw.imports.length, 0, 'tw_wasm.wasm must have zero imports');

  // Extraction config matches tsx-tokens draft-3 / profileVersion draft-2.
  const tsxConfig = wasmLib.getExtractionConfigJson('tsx-tokens');
  assert.equal(
    tsxConfig,
    '{"contract":"traceweave-token-winnow-draft-1","profile":"tsx-tokens","profileVersion":"draft-2","channels":["exact","normalized"],"k":5,"window":4,"hash":"sha256-first8-u64be","maxInputBytes":1048576}\n',
  );
  assert.equal(tw.validate('extraction-config', tsxConfig).ok, true);

  // TSOD-14 extension routing: Fingerprint admission.
  const meta = (name, size = 64) => ({ name, size });
  for (const ext of ['.tsx', '.jsx', '.js', '.mjs', '.cjs']) {
    assert.doesNotThrow(() => fpLib.admitSources([meta(`sample${ext}`)], 'tsx-tokens'), `tsx-tokens accepts ${ext}`);
    assert.throws(() => fpLib.admitSources([meta(`sample${ext}`)], 'ts-tokens'), /select \.ts, \.mts or \.cts/, `ts-tokens rejects ${ext}`);
  }
  for (const ext of ['.ts', '.mts', '.cts']) {
    assert.doesNotThrow(() => fpLib.admitSources([meta(`sample${ext}`)], 'ts-tokens'), `ts-tokens accepts ${ext}`);
    assert.throws(() => fpLib.admitSources([meta(`sample${ext}`)], 'tsx-tokens'), /select \.tsx, \.jsx, \.js, \.mjs or \.cjs/, `tsx-tokens rejects ${ext}`);
  }
  assert.throws(() => fpLib.admitSources([meta('sample.go')], 'tsx-tokens'));

  // TSOD-14 extension routing: Catalogue comparison candidate source admission.
  const tsxCfgBytes = new TextEncoder().encode(tsxConfig);
  const tsCfgBytes = new TextEncoder().encode(wasmLib.getExtractionConfigJson('ts-tokens'));
  for (const ext of ['.tsx', '.jsx', '.js', '.mjs', '.cjs']) {
    assert.doesNotThrow(() => ccLib.admitConfiguredSources(tw, tsxCfgBytes, [meta(`cand${ext}`)]));
    assert.throws(() => ccLib.admitConfiguredSources(tw, tsCfgBytes, [meta(`cand${ext}`)]), /wrong extension/);
  }
  for (const ext of ['.ts', '.mts', '.cts']) {
    assert.doesNotThrow(() => ccLib.admitConfiguredSources(tw, tsCfgBytes, [meta(`cand${ext}`)]));
    assert.throws(() => ccLib.admitConfiguredSources(tw, tsxCfgBytes, [meta(`cand${ext}`)]), /wrong extension/);
  }

  // Build catalogues with tsx-tokens across .tsx, .jsx, .js, .mjs, .cjs (including JSX syntax).
  const enc = (s) => new TextEncoder().encode(s);
  const tsxCode = `export function Card({ title, count }: { title: string; count: number }) {\n  return <section className="card"><h2>{title}</h2><span>{count}</span></section>;\n}\n`;
  const jsxCode = `export function Panel({ heading, total }) {\n  return <section className="card"><h2>{heading}</h2><span>{total}</span></section>;\n}\n`;
  const jsCode = `export function Badge(props) { return <span className="tag">{props.label}</span>; }\n`;
  const mjsCode = `export const formatCount = (n) => n === 1 ? "1 item" : \`\${n} items\`;\n`;
  const cjsCode = `module.exports = function joinPath(a, b) { return a + "/" + b; };\n`;

  const multi = fpLib.buildFingerprint(tw, 'tsx-tokens', [
    { name: 'card.tsx', bytes: enc(tsxCode) },
    { name: 'panel.jsx', bytes: enc(jsxCode) },
    { name: 'badge.js', bytes: enc(jsCode) },
    { name: 'format.mjs', bytes: enc(mjsCode) },
    { name: 'join.cjs', bytes: enc(cjsCode) },
  ]);
  assert.equal(multi.outcomes.length, 5);
  assert(multi.outcomes.every((o) => o.code === 'ok'), `expected all ok: ${JSON.stringify(multi.outcomes)}`);
  // Deterministic repeat.
  const repeat = fpLib.buildFingerprint(tw, 'tsx-tokens', [
    { name: 'card.tsx', bytes: enc(tsxCode) },
    { name: 'panel.jsx', bytes: enc(jsxCode) },
    { name: 'badge.js', bytes: enc(jsCode) },
    { name: 'format.mjs', bytes: enc(mjsCode) },
    { name: 'join.cjs', bytes: enc(cjsCode) },
  ]);
  assert.deepEqual(repeat.bytes, multi.bytes);

  // Built-in tsx-tokens sample pair comparison produces reportable matches.
  const spec = wasmLib.COMPARE_PROFILES['tsx-tokens'];
  const sampleOut = wasmLib.compareTexts(tw, {
    profileId: 'tsx-tokens',
    referenceName: spec.sampleRefName,
    referenceText: spec.sampleRef,
    candidateName: spec.sampleCandName,
    candidateText: spec.sampleCand,
  });
  assert.equal(sampleOut.body.status, 'compared');
  const normSample = sampleOut.body.pairs?.[0]?.modes?.normalized;
  assert.equal(normSample?.outcome?.code, 'match');
  assert((normSample?.regions ?? []).some((r) => r.status === 'reportable'), 'built-in tsx sample must have reportable normalized match');

  // .jsx comparison with renamed identifiers produces reportable match on normalized channel.
  const jsxRef = `export function AlertBanner({ message, level, onDismiss }) {\n  const cls = level === "error" ? "alert-err" : "alert-info";\n  return (\n    <div role="alert" className={cls}>\n      <p className="alert-text">{message}</p>\n      <button type="button" onClick={onDismiss}>Close</button>\n    </div>\n  );\n}\n`;
  const jsxCand = `export function NoticeBar({ text, severity, onClose }) {\n  const tone = severity === "error" ? "alert-err" : "alert-info";\n  return (\n    <div role="alert" className={tone}>\n      <p className="alert-text">{text}</p>\n      <button type="button" onClick={onClose}>Dismiss</button>\n    </div>\n  );\n}\n`;
  const jsxOut = wasmLib.compareTexts(tw, {
    profileId: 'tsx-tokens',
    referenceName: 'alert_banner.jsx',
    referenceText: jsxRef,
    candidateName: 'notice_bar.jsx',
    candidateText: jsxCand,
  });
  assert.equal(jsxOut.body.status, 'compared');
  const jsxNorm = jsxOut.body.pairs?.[0]?.modes?.normalized;
  assert(['match', 'ambiguous'].includes(jsxNorm?.outcome?.code), `unexpected jsx outcome: ${jsxNorm?.outcome?.code}`);
  assert((jsxNorm?.regions ?? []).some((r) => r.status === 'reportable'), 'jsx pair must have reportable normalized match');

  // Catalogue comparison path with tsx-tokens candidate sources.
  const refCat = fpLib.buildFingerprint(tw, 'tsx-tokens', [{ name: 'alert_banner.jsx', bytes: enc(jsxRef) }]).bytes;
  const candCat = ccLib.candidateFromSources(tw, tsxCfgBytes, [{ name: 'notice_bar.jsx', bytes: enc(jsxCand) }]);
  const cmpOut = ccLib.compareCatalogues(tw, enc(wasmLib.getComparisonConfigJson('tsx-tokens')), refCat, candCat);
  assert.equal(cmpOut.status, 'compared');
  assert.equal(cmpOut.pairCount, 1);

  console.log(
    JSON.stringify(
      {
        profile: 'tsx-tokens',
        wasmImports: tw.imports.length,
        multiExtOutcomes: multi.outcomes,
        sampleBodySha256: sampleOut.bodySha256,
        jsxBodySha256: jsxOut.bodySha256,
        catalogueCompareSha256: cmpOut.bodySha256,
      },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

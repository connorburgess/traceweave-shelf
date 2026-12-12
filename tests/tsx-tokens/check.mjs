// Unit and WASM integration checks for tsx-tokens (.tsx, .jsx, .js, .mjs, .cjs)
// and TSOD-14 extension routing (.ts, .mts, .cts -> ts-tokens).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

  // Frozen tsx-tokens draft-3 files (TypeScript profile section 20), vendored byte for byte.
  const vecDir = path.join(__dirname, 'vectors');
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const FROZEN = {
    'tsx.json': 'a4c689e67144b982c94b4783f6cfccfef976b4cd1fdca69f72323e7a20dee644',
    'limits-tsx.json': '6f62b2179494c5489db8617d803fcb8ee72e4cc6a40db3a3a03244fda2d200fb',
    'config-tsx.json': 'c57ec8a61d268dca7b12c9e8e95e5b122ec8b1189dd78a28085f81a91590a810',
    'config-tsx-limit16.json': 'ef087cd7f7afa0adc289e35633451c192c968f1eaf328321bdfec8a5bf70b469',
    'config-negative-tsx.json': '66875ca27890084c0a8da6083a851cc96fcd1e22ebc21a0973b054799914d332',
  };
  const vecProvenance = JSON.parse(fs.readFileSync(path.join(vecDir, 'provenance.json'), 'utf8'));
  const frozen = {};
  for (const [name, digest] of Object.entries(FROZEN)) {
    frozen[name] = fs.readFileSync(path.join(vecDir, name));
    assert.equal(sha(frozen[name]), digest, `${name} differs from the section 20 freeze record`);
    assert.equal(vecProvenance.files[name]?.sha256, digest, `${name} provenance digest`);
  }

  // Shelf's tsx-tokens extraction config is byte-identical to the frozen config-tsx.json.
  const tsxConfig = wasmLib.getExtractionConfigJson('tsx-tokens');
  assert.equal(tsxConfig, frozen['config-tsx.json'].toString('utf8'));
  assert.equal(wasmLib.COMPARE_PROFILES['tsx-tokens'].profileVersion, 'draft-3');
  assert.equal(tw.validate('extraction-config', tsxConfig).ok, true);

  // Every frozen vector: the WASM result bytes equal the vector's result, byte for byte.
  const b64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
  const vectorCounts = {};
  for (const [file, cfgFile] of [['tsx.json', 'config-tsx.json'], ['limits-tsx.json', 'config-tsx-limit16.json']]) {
    const suite = JSON.parse(frozen[file].toString('utf8'));
    assert.equal(suite.profile, 'tsx-tokens');
    assert.equal(suite.profileVersion, 'draft-3');
    assert.equal(suite.configFile, cfgFile);
    assert.equal(suite.configSha256, FROZEN[cfgFile]);
    const cfg = new Uint8Array(frozen[cfgFile]);
    let ok = 0;
    let err = 0;
    for (const v of suite.vectors) {
      const want = `${JSON.stringify(v.result)}\n`;
      const got = new TextDecoder().decode(tw.extract(cfg, b64(v.inputBase64), { resultOnly: true }));
      assert.equal(got, want, `${file}:${v.id}`);
      if (v.result.status === 'error') err++;
      else ok++;
    }
    vectorCounts[file] = { accepted: ok, errors: err };
  }
  assert.deepEqual(vectorCounts['tsx.json'], { accepted: 54, errors: 55 });
  assert.equal(vectorCounts['limits-tsx.json'].accepted + vectorCounts['limits-tsx.json'].errors, 2);

  // Superseded (draft-2) and unknown (draft-4) tsx-tokens versions are refused.
  const negatives = JSON.parse(frozen['config-negative-tsx.json'].toString('utf8'));
  assert.equal(negatives.length, 2);
  for (const n of negatives) {
    const res = JSON.parse(new TextDecoder().decode(tw.extract(b64(n.configBase64), new Uint8Array([0x78]), { resultOnly: true })));
    assert.equal(res.status, 'error', n.why);
    assert.equal(res.error.code, 'unsupported-config', n.why);
    assert.equal(tw.validate('extraction-config', b64(n.configBase64)).ok, false, n.why);
  }

  // JSX element type arguments (profile section 5.12) lex in Shelf's own pipeline.
  const typeArgs = new TextEncoder().encode(
    'export const View = () => (\n  <Select<Option | null> value={pick} onChange={setPick}>\n    <Grid<Row[]> rows={rows} />\n  </Select>\n);\n',
  );
  const typeArgsRes = JSON.parse(new TextDecoder().decode(tw.extract(new Uint8Array(frozen['config-tsx.json']), typeArgs, { resultOnly: true })));
  assert.equal(typeArgsRes.status, 'ok', JSON.stringify(typeArgsRes.error));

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
        profileVersion: 'draft-3',
        vectorCounts,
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

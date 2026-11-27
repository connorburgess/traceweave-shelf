import { auditNative } from "../web6-core/native-audit.mjs";
/* Bounded correctness checks, not WEB.6 baseline/conformance. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
auditNative(cp,"fingerprint");
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import ts from 'typescript';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const load = createRequire(import.meta.url);
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-fingerprint-check-'));
const privateDir = path.join(tmp, 'private'); fs.mkdirSync(privateDir);
const cliEnv = {...process.env, TRACEWEAVE_PRIVATE_DIR: privateDir};
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
(async () => {
  try {
    for (const name of ['core-admission', 'core-observation', 'wasm', 'fingerprint']) {
      const code = ts.transpileModule(fs.readFileSync(path.join(root, `src/lib/${name}.ts`), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/require\("\.\/([^"]+)"\)/g, 'require("./$1.cjs")');
      fs.writeFileSync(path.join(tmp, `${name}.cjs`), code);
    }
    const api = load(path.join(tmp, 'fingerprint.cjs'));
    const wasmPath = path.join(root, 'public/wasm/tw_wasm.wasm');
    // Loader is ES module source, regardless of this repository's package type.
    fs.copyFileSync(path.join(root, 'public/wasm/tw-wasm.js'), path.join(tmp, 'loader.mjs'));
    const { loadTraceweave } = await import(pathToFileURL(path.join(tmp, 'loader.mjs')));
    const tw = await loadTraceweave(fs.readFileSync(wasmPath));
    const cli = process.env.TRACEWEAVE_CLI;
    assert(cli, 'Set TRACEWEAVE_CLI to the already provisioned stamped CLI');
    const versionPath=path.join(tmp,'version-stdout.json'), versionFd=fs.openSync(versionPath,'w');
    try { cp.execFileSync(cli,['--version-json'],{env:cliEnv,stdio:['ignore',versionFd,'pipe']}); } finally { fs.closeSync(versionFd); }
    const stamp=JSON.parse(fs.readFileSync(versionPath));
    fs.writeFileSync(path.join(tmp,'cli-version.json'),JSON.stringify(stamp));
    assert.equal(stamp.stamp, 'stamped');
    const expected = JSON.parse(fs.readFileSync(path.join(root, 'tests/fingerprint/expected.json'), 'utf8'));
    assert.deepEqual(stamp, expected.cliStamp, 'Use the pinned implementation/spec stamp');
    assert.equal(sha(fs.readFileSync(wasmPath)), expected.wasmSha256, 'Pinned WASM changed');
    const fixtures = [
      ['go-tokens', [['z.go', 'package main\nfunc Sum(a,b int) int { return a+b }\n'], ['a.go', 'package main\nfunc Twice(x int) int { return x*2 }\n']]],
      ['rs-tokens', [['x.rs', 'fn sum(a: i32, b: i32) -> i32 { a + b }\n']]],
      ['ts-tokens', [['x.ts', 'export function sum(a: number, b: number): number { return a + b; }\n']]],
      ['py-tokens', [['x.py', 'def sum_values(a, b):\n    return a + b\n']]],
      ['text-plain', [['x.txt', 'The patient archivist kept every dated note beside the carefully catalogued paper record.\r\n']]],
      ['text-plain', [['empty.txt', '']]],
      ['text-plain', [['bad.txt', Buffer.from([0xff,0xfe])]]],
      ['go-tokens', [['bad.go', 'package main\n"unterminated']]],
      ['go-tokens', [['limit.go', '/*' + ' '.repeat(api.SOURCE_LIMIT - 2 - 2 - 44) + '*/' + 'package main\nfunc Sum(a,b int)int{return a+b}\n']]],
    ];
    // Construct the exact source cap from an explicit valid Go comment envelope.
    const tail = '*/package main\nfunc Sum(a,b int)int{return a+b}\n';
    fixtures[8][1][0][1] = '/*' + ' '.repeat(api.SOURCE_LIMIT - 2 - Buffer.byteLength(tail)) + tail;
    const results = [];
    for (let index=0; index<fixtures.length; index++) {
      const [profile, rows] = fixtures[index];
      const sources = rows.map(([name, bytes]) => ({ name, bytes: new Uint8Array(Buffer.from(bytes)) }));
      const out = api.buildFingerprint(tw, profile, sources);
      const cfg = path.join(tmp, 'config.json'); fs.writeFileSync(cfg, out.config);
      const dest=path.join(tmp,'catalogue.json');
      const args = ['build-catalogue', '--config', cfg, '--out', dest];
      for (const s of sources) { const file = path.join(tmp, s.name); fs.writeFileSync(file, s.bytes); args.push('--source', `${s.name}=${file}`); }
      cp.execFileSync(cli, args, { env:cliEnv, maxBuffer: 32*1024*1024 });
      const native=fs.readFileSync(dest);
      assert.deepEqual(Buffer.from(out.bytes), native);
      assert.equal(out.catalogueSha256, sha(native));
      results.push({ profile, input: sources.map(s=>({name:s.name,bytes:s.bytes.length,sha256:sha(s.bytes)})), configSha256:out.configSha256, catalogueSha256:out.catalogueSha256, bytes:out.bytes.length, outcomes:out.outcomes });
      // Same bytes again, no reserialization or accumulated engine state.
      assert.deepEqual(api.buildFingerprint(tw, profile, sources).bytes, out.bytes);
    }
    const meta = (name='x.go', size=1) => ({name,size});
    const refused = [
      [[], 'go-tokens'], [[meta('x.go',api.SOURCE_LIMIT+1)],'go-tokens'],
      [[meta('x.txt')],'go-tokens'], [[meta(),meta()],'go-tokens'],
      [[meta('../x.go')],'go-tokens'], [[meta('x=bad.go')],'go-tokens'],
      [Array.from({length:33},(_,i)=>meta(`${i}.go`)),'go-tokens'],
      [Array.from({length:8},(_,i)=>meta(`${i}.go`,api.SOURCE_LIMIT)),'go-tokens'],
      [[meta()], 'unknown'],
    ];
    for (const [files,profile] of refused) assert.throws(()=>api.admitSources(files,profile));
    assert.doesNotThrow(()=>api.admitSources(Array.from({length:32},(_,i)=>meta(`${i}.go`)),'go-tokens'));
    assert.doesNotThrow(()=>api.admitSources([meta('x.go',api.SOURCE_LIMIT)],'go-tokens'));
    const boundary = Array.from({length:8},(_,i)=>meta(`${i}.go`,api.SOURCE_LIMIT));
    const configBytes = new TextEncoder().encode(api.admitSources([meta()],'go-tokens')).length;
    const idBytes = boundary.reduce((n,f)=>n+new TextEncoder().encode(f.name).length,0);
    boundary[7].size -= configBytes+idBytes+4+8*boundary.length; // actual source framing
    assert.doesNotThrow(()=>api.admitSources(boundary,'go-tokens'));
    boundary[7].size++;
    assert.throws(()=>api.admitSources(boundary,'go-tokens'));
    const invalidNames=['Foo.go','two words.go','é.go','--flag.go','.hidden.go','<img>.go','a'.repeat(62)+'.go','x=bad.go','x/go.go','x\\go.go','x\u007f.go'];
    for(const name of invalidNames) assert.throws(()=>api.admitSources([meta(name)],'go-tokens'),/Rename the file before selecting it/);
    const boundaryName='a'.repeat(61)+'.go';assert.equal(boundaryName.length,64);
    for(const name of ['0.go','a-b_c.d.go','a..go',boundaryName]) assert.doesNotThrow(()=>api.admitSources([meta(name)],'go-tokens'));
    const boundarySource=[{name:boundaryName,bytes:new TextEncoder().encode('package main\nfunc Sum(a,b int)int{return a+b}\n')}];
    const nameBoundary=api.buildFingerprint(tw,'go-tokens',boundarySource);
    const nameConfig=path.join(tmp,'name-config.json'),nameSource=path.join(tmp,'name-source.go'),nameOut=path.join(tmp,'name-catalogue.json');
    fs.writeFileSync(nameConfig,nameBoundary.config);fs.writeFileSync(nameSource,boundarySource[0].bytes);
    cp.execFileSync(cli,['build-catalogue','--config',nameConfig,'--source',`${boundaryName}=${nameSource}`,'--out',nameOut],{env:cliEnv});
    assert.deepEqual(Buffer.from(nameBoundary.bytes),fs.readFileSync(nameOut));
    let read=false;
    await assert.rejects(api.readSource({size:api.SOURCE_LIMIT+1,slice(){read=true;throw Error('must not read')}}));
    assert.equal(read,false);
    const payload = Buffer.alloc(api.SOURCE_LIMIT,32); let maximum=0;
    const bytes = await api.readSource({size:payload.length,slice(start,end){maximum=Math.max(maximum,end-start);return {arrayBuffer:async()=>Uint8Array.from(payload.subarray(start,end)).buffer}}});
    assert.equal(maximum,api.READ_CHUNK); assert.deepEqual(Buffer.from(bytes),payload);
    const record={cliStamp:stamp,cliSha256:sha(fs.readFileSync(cli)),wasmSha256:sha(fs.readFileSync(wasmPath)),loaderSha256:sha(fs.readFileSync(path.join(root,'public/wasm/tw-wasm.js'))),equalCatalogues:results.length,repeatEqual:results.length,refusals:refused.length,invalidIdRefusals:invalidNames.length,exact64ByteEqualSha256:nameBoundary.catalogueSha256,results};
    assert.deepEqual(record.results, expected.results);
    console.log(JSON.stringify(record,null,2));
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exitCode=1;});

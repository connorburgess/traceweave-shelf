/** scripts/worker-source.ts joins the workers when the site is built. A module it cannot join must stop the build. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';

const file = 'scripts/worker-source.ts', exports = {};
new Function('require', 'exports', ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText)(createRequire(path.resolve(file)), exports);
const { workerSource } = exports;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-worker-source-'));
fs.mkdirSync(path.join(tmp, 'src/workers'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'src/part.ts'), 'export const part: number = 2;\n');
const join = (code) => { fs.writeFileSync(path.join(tmp, 'src/workers/one.worker.ts'), code); return workerSource(tmp, false); };
try {
  new vm.Script(workerSource(process.cwd(), false)); // The real workers join and parse.
  const context = { seen: null };
  vm.runInNewContext(join('import { part } from "../part";\nasync function f() { await (null); }\nvoid f; (globalThis as unknown as { seen: number }).seen = part;\n') + 'start("one");', context);
  assert.equal(context.seen, 2, 'a joined worker runs, and await inside a function is fine');
  const refused = {
    'a syntax error': 'export const a = ;',
    'import.meta': 'import { part } from "../part";\nexport const a = [part, import.meta.url];',
    'top-level await': 'import { part } from "../part";\nawait part;\nexport {};',
    'top-level await with brackets': 'import { part } from "../part";\nawait (part);\nexport {};',
    'top-level for await': 'import { part } from "../part";\nfor await (const a of [part]) void a;\nexport {};',
    'a computed import()': 'import { part } from "../part";\nvoid import("../" + part);',
    'a package': 'import "typescript";',
    'process.env': 'export const a = process.env.OTHER;',
  };
  for (const [what, code] of Object.entries(refused)) assert.throws(() => join(code), /one\.worker\.ts/, `${what} must stop the build, naming the file`);
  console.log(`worker source: the real workers join; ${Object.keys(refused).length} kinds of unjoinable module are refused`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Joins src/workers/*.worker.ts, the modules they import and the engine loader into one script.
 * next.config.ts puts that text in the page, which starts workers from it without a request
 * (src/lib/page-load.ts). Next would give each worker its own file and fetch it for every job.
 * Each module becomes one function in a table, called on first use, as in any CommonJS bundle.
 * The result ends with a `start` function: `start("verify")` runs src/workers/verify.worker.ts.
 */
export function workerSource(root: string, testCollector: boolean): string {
  const modules = new Map<string, string>();
  const nameOf = (file: string) => path.relative(root, file).split(path.sep).join("/");
  const add = (file: string) => {
    const name = nameOf(file);
    if (modules.has(name)) return;
    modules.set(name, ""); // Marks it as seen, so an import cycle ends here.
    const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, removeComments: true, allowJs: true },
    });
    // As Next does for the page: the value goes in, and the name does not stay in the build.
    const fixed = outputText.replaceAll("process.env.SHELF_TEST_COLLECTOR", JSON.stringify(testCollector ? "1" : "0"));
    if (fixed.includes("process.env")) throw new Error(`${name} reads process.env, which a worker does not have.`);
    const code = fixed.replace(/\brequire\("([^"]+)"\)/g, (_, specifier: string) => {
      const target = path.resolve(path.dirname(file), specifier);
      const found = [target, target + ".ts"].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
      if (!specifier.startsWith(".") || !found) throw new Error(`${name} imports ${specifier}, which a worker cannot load.`);
      add(found);
      return `require(${JSON.stringify(nameOf(found))})`;
    });
    modules.set(name, code);
  };
  const workers = path.join(root, "src/workers");
  for (const file of fs.readdirSync(workers).sort()) if (file.endsWith(".worker.ts")) add(path.join(workers, file));
  const table = [...modules].map(([name, code]) => `${JSON.stringify(name)}(exports, require) {\n${code}}`).join(",\n");
  return `"use strict";
const modules = {
${table}
};
const loaded = {};
function require(name) {
  if (!loaded[name]) { loaded[name] = {}; modules[name](loaded[name], require); }
  return loaded[name];
}
function start(worker) { require("src/workers/" + worker + ".worker.ts"); }
`;
}

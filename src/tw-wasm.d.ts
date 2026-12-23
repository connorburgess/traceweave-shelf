// The engine loader is plain JavaScript, copied unchanged from the specification's build.
declare module "*/tw-wasm.js" {
  export const loadTraceweave: import("./lib/wasm").TraceweaveLoader["loadTraceweave"];
}

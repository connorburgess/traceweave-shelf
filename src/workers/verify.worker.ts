import { verifyBundle } from "../lib/wasm";
import type { OfflineVerifyInput, TraceweaveLoader } from "../lib/wasm";

// Verify registration bundle. Same engine calls as the former main-thread path;
// size limits stay in the tab and run before the job starts.
const context = globalThis as unknown as {
  onmessage: ((event: MessageEvent<OfflineVerifyInput>) => void) | null;
  postMessage: (message: unknown) => void;
};
context.onmessage = async ({ data }) => {
  try {
    const loaderUrl = "/wasm/tw-wasm.js";
    const loader = await import(/* webpackIgnore: true */ loaderUrl) as TraceweaveLoader;
    const tw = await loader.loadTraceweave("/wasm/tw_wasm.wasm");
    const result = verifyBundle(tw, {
      bundleJson: data.bundleJson,
      policyJson: data.policyJson,
      artifactBytes: data.artifactBytes,
      allowSimulated: data.allowSimulated,
    });
    context.postMessage({ result });
  } catch (error) {
    context.postMessage({ error: error instanceof Error ? error.message : "Verification failed." });
  }
};

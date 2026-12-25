import { verifyBundle } from "../lib/wasm";
import type { OfflineVerifyInput } from "../lib/wasm";
import type { CoreWorkerOptions } from "../lib/core-observation";
import { loadTraceweave } from "../../public/wasm/tw-wasm.js";

// Verify registration bundle. Same engine calls as the former main-thread path;
// size limits stay in the tab and run before the job starts.
const context = globalThis as unknown as {
  onmessage: ((event: MessageEvent<OfflineVerifyInput & CoreWorkerOptions>) => void) | null;
  postMessage: (message: unknown) => void;
};
context.onmessage = async ({ data }) => {
  try {
    const tw = await loadTraceweave(data.engine);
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

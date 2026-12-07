import { compareTexts } from "../lib/wasm";
import type { OfflineCompareInput, TraceweaveLoader } from "../lib/wasm";

// Legacy pasted-text Compare. Same engine calls as the former main-thread path;
// size limits and name checks stay in the tab and run before the job starts.
const context = globalThis as unknown as {
  onmessage: ((event: MessageEvent<OfflineCompareInput>) => void) | null;
  postMessage: (message: unknown) => void;
};
context.onmessage = async ({ data }) => {
  try {
    const loaderUrl = "/wasm/tw-wasm.js";
    const loader = await import(/* webpackIgnore: true */ loaderUrl) as TraceweaveLoader;
    const tw = await loader.loadTraceweave("/wasm/tw_wasm.wasm");
    const result = compareTexts(tw, {
      profileId: data.profileId,
      referenceName: data.referenceName,
      referenceText: data.referenceText,
      candidateName: data.candidateName,
      candidateText: data.candidateText,
    });
    context.postMessage({ result });
  } catch (error) {
    context.postMessage({ error: error instanceof Error ? error.message : "Comparison failed." });
  }
};

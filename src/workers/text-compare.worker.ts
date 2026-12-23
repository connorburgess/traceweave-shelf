import { compareTexts } from "../lib/wasm";
import type { OfflineCompareInput } from "../lib/wasm";
import type { CoreWorkerOptions } from "../lib/core-observation";
import { loadTraceweave } from "../../public/wasm/tw-wasm.js";

// Legacy pasted-text Compare. Same engine calls as the former main-thread path;
// size limits and name checks stay in the tab and run before the job starts.
const context = globalThis as unknown as {
  onmessage: ((event: MessageEvent<OfflineCompareInput & CoreWorkerOptions>) => void) | null;
  postMessage: (message: unknown) => void;
};
context.onmessage = async ({ data }) => {
  try {
    const tw = await loadTraceweave(data.engine);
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

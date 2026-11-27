import { admitSources, buildFingerprint, readSource } from "../lib/fingerprint";
import type { TraceweaveWasmInstance } from "../lib/wasm";
import type { CompareProfileId } from "../lib/types";

const context = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ files: File[]; profile: CompareProfileId }>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};
context.onmessage = async ({ data }) => {
  try {
    admitSources(data.files, data.profile);
    context.postMessage({ phase: "Loading engine assets…" });
    const loaderUrl = "/wasm/tw-wasm.js";
    const loader = await import(/* webpackIgnore: true */ loaderUrl) as {
      loadTraceweave: (url: string) => Promise<TraceweaveWasmInstance>;
    };
    const tw = await loader.loadTraceweave("/wasm/tw_wasm.wasm");
    context.postMessage({ phase: "Reading selected files…" });
    const sources = [];
    for (const file of data.files) sources.push({ name: file.name, bytes: await readSource(file) });
    context.postMessage({ phase: "Building catalogue locally…" });
    const result = buildFingerprint(tw, data.profile, sources);
    context.postMessage({ result }, [result.bytes.buffer]);
  } catch (error) {
    context.postMessage({ error: error instanceof Error ? error.message : "Fingerprinting failed; no catalogue is available." });
  }
};

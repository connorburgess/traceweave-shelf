import { workerObservation, loaderObserver } from "../lib/core-observation";
import type { CoreWorkerOptions } from "../lib/core-observation";
import { admitSources, buildFingerprint, readSource } from "../lib/fingerprint";
import { loadTraceweave } from "../../public/wasm/tw-wasm.js";
import type { CompareProfileId } from "../lib/types";

const context = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ files: File[]; profile: CompareProfileId } & CoreWorkerOptions>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};
context.onmessage = async ({ data }) => {
  const observation=workerObservation(data,message=>context.postMessage(message));
  try {
    admitSources(data.files, data.profile);
    context.postMessage({ phase: "Loading engine assets…" });
    observation.emit("assets","start");
    const tw = await loadTraceweave(data.engine,{observer:loaderObserver(observation)});
    observation.emit("assets","end");
    context.postMessage({ phase: "Reading selected files…" });
    const sources = [];
    for (const file of data.files) sources.push({ name: file.name, bytes: await readSource(file,observation) });
    context.postMessage({ phase: "Building catalogue locally…" });
    const result = buildFingerprint(tw, data.profile, sources,observation);
    observation.emit("publication","start");
    context.postMessage({ result,observationCoverage:observation.coverage }, [result.bytes.buffer]);
  } catch (error) {
    context.postMessage({ observationCoverage:observation.coverage, error: error instanceof Error ? error.message : "Fingerprinting failed; no catalogue is available." });
  }
};

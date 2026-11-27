import { admitComparison, readComparisonFile, compareCatalogues, candidateFromSources, effectiveSourceLimit, CONFIG_LIMIT, CATALOGUE_LIMIT } from "../lib/catalogue-compare";
import type { CompareFiles } from "../lib/catalogue-compare";
import type { TraceweaveWasmInstance } from "../lib/wasm";
const context = globalThis as unknown as { onmessage: ((event: MessageEvent<CompareFiles>) => void) | null; postMessage: (message: unknown, transfer?: Transferable[]) => void };
context.onmessage = async ({data}) => {
  try {
    admitComparison(data);
    context.postMessage({phase:"Loading comparison engine assets…"});
    const loaderUrl = "/wasm/tw-wasm.js";
    const loader = await import(/* webpackIgnore: true */ loaderUrl) as {loadTraceweave:(url:string)=>Promise<TraceweaveWasmInstance>};
    const tw = await loader.loadTraceweave("/wasm/tw_wasm.wasm");
    context.postMessage({phase:"Reading bounded inputs…"});
    const config = await readComparisonFile(data.comparisonConfig!, CONFIG_LIMIT);
    const reference = await readComparisonFile(data.reference!, CATALOGUE_LIMIT);
    let candidate: Uint8Array;
    if (data.mode === "catalogues") candidate = await readComparisonFile(data.candidate!, CATALOGUE_LIMIT);
    else {
      const extraction = await readComparisonFile(data.extractionConfig!, CONFIG_LIMIT);
      const cap = effectiveSourceLimit(tw, extraction);
      // Check every source's metadata before reading any source under the lower config cap.
      if (data.sources.some(f=>f.size>cap)) throw new Error(`Candidate source exceeds the selected config's ${cap} byte cap; sources were not read.`);
      const sources = [];
      for (const f of data.sources) sources.push({name:f.name,bytes:await readComparisonFile(f,cap)});
      context.postMessage({phase:"Building candidate catalogue locally…"});
      candidate = candidateFromSources(tw, extraction, sources);
    }
    context.postMessage({phase:"Comparing catalogues locally…"});
    const result = compareCatalogues(tw, config, reference, candidate);
    if (data.mode === "sources") result.candidateCatalogue = candidate;
    context.postMessage({result}, result.candidateCatalogue ? [result.bytes.buffer,result.candidateCatalogue.buffer] : [result.bytes.buffer]);
  } catch (error) { context.postMessage({error:error instanceof Error ? error.message : "Catalogue comparison failed; no output available."}); }
};

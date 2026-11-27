import { admitComparison, readComparisonFile, compareCatalogues, candidateFromSources, admitConfiguredSources, CONFIG_LIMIT, CATALOGUE_LIMIT } from "../lib/catalogue-compare";
import type { CompareFiles } from "../lib/catalogue-compare";
import type { TraceweaveLoader } from "../lib/wasm";
import { workerObservation, loaderObserver, observeCall } from "../lib/core-observation";
import type { CoreWorkerOptions } from "../lib/core-observation";
const context = globalThis as unknown as { onmessage: ((event: MessageEvent<CompareFiles & CoreWorkerOptions>) => void) | null; postMessage: (message: unknown, transfer?: Transferable[]) => void };
context.onmessage = async ({data}) => {
  const observation=workerObservation(data,message=>context.postMessage(message));
  try {
    admitComparison(data);
    // Config-dependent Q4 must precede source and unnecessary reference reads.
    const extraction=data.mode==="sources" ? await readComparisonFile(data.extractionConfig!,CONFIG_LIMIT,observation) : null;
    context.postMessage({phase:"Loading comparison engine assets…"});
    observation.emit("assets","start");
    const loaderUrl="/wasm/tw-wasm.js";
    const loader=await import(/* webpackIgnore: true */ loaderUrl) as TraceweaveLoader;
    const tw=await loader.loadTraceweave("/wasm/tw_wasm.wasm",{observer:loaderObserver(observation)});
    observation.emit("assets","end");
    const cap=extraction ? observeCall(observation,"config",()=>admitConfiguredSources(tw,extraction,data.sources)) : 0;
    context.postMessage({phase:"Reading bounded inputs…"});
    const config=await readComparisonFile(data.comparisonConfig!,CONFIG_LIMIT,observation);
    const reference=await readComparisonFile(data.reference!,CATALOGUE_LIMIT,observation);
    let candidate:Uint8Array;
    if(data.mode==="catalogues")candidate=await readComparisonFile(data.candidate!,CATALOGUE_LIMIT,observation);
    else {
      const sources=[];
      for(const f of data.sources)sources.push({name:f.name,bytes:await readComparisonFile(f,cap,observation)});
      context.postMessage({phase:"Building candidate catalogue locally…"});
      candidate=candidateFromSources(tw,extraction!,sources,observation);
    }
    context.postMessage({phase:"Comparing catalogues locally…"});
    const result=compareCatalogues(tw,config,reference,candidate,observation);
    if(data.mode==="sources")result.candidateCatalogue=candidate;
    observation.emit("publication","start");
    context.postMessage({result,observationCoverage:observation.coverage},result.candidateCatalogue?[result.bytes.buffer,result.candidateCatalogue.buffer]:[result.bytes.buffer]);
  }catch(error){context.postMessage({error:error instanceof Error?error.message:"Catalogue comparison failed; no output available.",observationCoverage:observation.coverage});}
};

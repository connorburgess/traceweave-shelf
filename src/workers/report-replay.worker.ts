import { workerObservation, loaderObserver, observeCall } from "../lib/core-observation";
import type { CoreWorkerOptions } from "../lib/core-observation";
import { admitReplay, detectReplayKind, REPORT_LIMIT, replayReport } from "../lib/report-replay";
import type { ReplayFiles } from "../lib/report-replay";
import { CATALOGUE_LIMIT, CONFIG_LIMIT, readComparisonFile } from "../lib/catalogue-compare";
import type { TraceweaveLoader } from "../lib/wasm";
const context=globalThis as unknown as {onmessage:((event:MessageEvent<ReplayFiles & CoreWorkerOptions>)=>void)|null;postMessage:(message:unknown,transfer?:Transferable[])=>void};
context.onmessage=async({data})=>{
  const observation=workerObservation(data,message=>context.postMessage(message));
  try {
    admitReplay(data);
    context.postMessage({phase:"Loading replay engine assets…"});
    observation.emit("assets","start");
    const loaderUrl="/wasm/tw-wasm.js";
    const loader=await import(/* webpackIgnore: true */ loaderUrl) as TraceweaveLoader;
    const tw=await loader.loadTraceweave("/wasm/tw_wasm.wasm",{observer:loaderObserver(observation)});
    observation.emit("assets","end");
    context.postMessage({phase:"Reading bounded replay inputs…"});
    const loaded=await readComparisonFile(data.loaded!,REPORT_LIMIT,observation);
    const config=await readComparisonFile(data.config!,CONFIG_LIMIT,observation);
    const reference=await readComparisonFile(data.reference!,CATALOGUE_LIMIT,observation);
    const candidate=await readComparisonFile(data.candidate!,CATALOGUE_LIMIT,observation);
    const suppression=data.suppression?await readComparisonFile(data.suppression,CATALOGUE_LIMIT,observation):null;
    context.postMessage({phase:"Validating loaded report/body and recomputing comparison…"});
    const kind=data.kind==="auto"?observeCall(observation,"validate",()=>detectReplayKind(tw,loaded)):data.kind;
    const result=replayReport(tw,kind,loaded,config,reference,candidate,suppression,observation);
    observation.emit("publication","start");
    context.postMessage({result,observationCoverage:observation.coverage},[result.bytes.buffer]);
  }catch(error){context.postMessage({observationCoverage:observation.coverage,error:error instanceof Error?error.message:"Replay failed; no output available."});}
};

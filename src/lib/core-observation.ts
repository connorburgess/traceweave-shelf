/** Local, opt-in numeric seams. No collector, persistence, payload strings or proof of timing. */
export type CoreStage = "assets" | "read" | "config" | "build" | "compare" | "validate" | "output" | "publication" | "cancel" | "terminate" | "ready" | "allocation" | "copy" | "linear-memory" | "framing";
export type CoreEdge = "start" | "end" | "sample";
export interface CoreObservationEvent {
  operationId: number; sequence: number; context: "main" | "worker"; stage: CoreStage; edge: CoreEdge;
  bytes?: number; timeOrigin: number | null; now: number | null;
}
export type CoreSink = (event: CoreObservationEvent) => void;
/** Called once per job when it ends, so a reader can tell a complete record from a cut-off one. */
export type CoreFinish = (operationId: number, coverage: string) => void;
/**
 * Fixed limit on records per job, for the worker and for the page. The page counts the worker's records
 * plus its own Cancel, terminate and ready. The largest allowed job (32 source files, 8 MiB in
 * 262,144-byte reads, four other documents at most) stays below 360, so its last phase and its Cancel fit.
 */
export const CORE_EVENT_LIMIT = 512;
/** Fixed in public/wasm/tw-wasm.js, which counts only its own records: 134 for the largest comparison and 136 for a replay with every document, whatever the file count. */
export const LOADER_EVENT_LIMIT = 256;
const stages: readonly string[] = ["assets","read","config","build","compare","validate","output","publication","cancel","terminate","ready","allocation","copy","linear-memory","framing"];
const edges: readonly string[] = ["start","end","sample"];
export function createObservation(operationId: number, sink: CoreSink | null = null, capacity = CORE_EVENT_LIMIT, clock = () => ({timeOrigin: performance.timeOrigin, now: performance.now()}), context: "main" | "worker" = "main", onIncomplete: () => void = () => {}) {
  const limit=Number.isSafeInteger(capacity)?Math.min(CORE_EVENT_LIMIT,Math.max(0,capacity)):CORE_EVENT_LIMIT;
  let count = 0, sending = false, disabled = false, incomplete = false;
  const fail = () => {
    if (incomplete) return;
    incomplete = true; disabled = true;
    try { onIncomplete(); } catch { /* coverage already says incomplete */ }
  };
  const deliver = (input: Omit<CoreObservationEvent, "sequence">) => {
    if (!sink || disabled) return;
    if (sending || count >= limit) { fail(); return; }
    sending = true;
    try {
      if(!Number.isSafeInteger(operationId) || operationId<0)throw new Error("Invalid operation ID");
      // Whitelist, rather than forwarding arbitrary worker/message object properties.
      const {stage,edge,bytes,timeOrigin,now,context:sourceContext} = input;
      if(sourceContext!=="main" && sourceContext!=="worker")throw new Error("Invalid context");
      if (!stages.includes(stage) || !edges.includes(edge) || (bytes !== undefined && (!Number.isSafeInteger(bytes) || bytes < 0))) throw new Error("Invalid numeric observation");
      if ((timeOrigin !== null && !Number.isFinite(timeOrigin)) || (now !== null && !Number.isFinite(now))) throw new Error("Invalid clock");
      sink({operationId,sequence:++count,context:sourceContext,stage,edge,...(bytes === undefined ? {} : {bytes}),timeOrigin,now});
    } catch { fail(); }
    finally { sending = false; }
  };
  return {
    get enabled() { return sink !== null && !disabled; },
    get coverage() { return !sink ? "disabled" : incomplete ? "incomplete" : "partial"; },
    emit(stage: CoreStage, edge: CoreEdge, bytes?: number) {
      if (!sink || disabled) return;
      try { const t=clock(); deliver({operationId,context,stage,edge,bytes,timeOrigin:t.timeOrigin,now:t.now}); }
      catch { fail(); }
    },
    markIncomplete() { fail(); },
    accept(event: CoreObservationEvent) {
      if (event.operationId !== operationId) return;
      deliver(event);
    },
  };
}
export type CoreObservation = ReturnType<typeof createObservation>;
/** `engine` is the compiled engine the page already holds (page-load.ts). */
export interface CoreWorkerOptions { engine: WebAssembly.Module; coreOperationId?: number; coreObserve?: boolean }
export function workerObservation(data: Omit<CoreWorkerOptions, "engine">, post: (message: unknown) => void) {
  // Replaced at build time (next.config.ts): in the normal build a worker never records, whatever it is sent.
  const observe = process.env.SHELF_TEST_COLLECTOR === "1" && data.coreObserve;
  // Say so at once: after a Cancel there is no result message to carry the coverage.
  return createObservation(data.coreOperationId ?? 0, observe ? event => post({observation:event}) : null, CORE_EVENT_LIMIT, undefined, "worker", () => post({observationCoverage:"incomplete"}));
}

export type LoaderObservation = {stage: "allocation" | "copy" | "linear-memory" | "framing"; edge: CoreEdge; bytes:number};
export function loaderObserver(observation: CoreObservation) {
  let count = 0;
  return observation.enabled ? (event:LoaderObservation)=>{
    observation.emit(event.stage,event.edge,event.bytes);
    // The loader stops without a message once it reaches its limit, so treat reaching it as a cut-off record.
    if (++count >= LOADER_EVENT_LIMIT) observation.markIncomplete();
  } : null;
}
export function observeCall<T>(observation: CoreObservation | undefined, stage: CoreStage, call:()=>T): T {
  observation?.emit(stage,"start");
  try { return call(); } finally { observation?.emit(stage,"end"); }
}

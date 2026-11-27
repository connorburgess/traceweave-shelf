/** Local, opt-in numeric seams. No collector, persistence, payload strings or proof of timing. */
export type CoreStage = "assets" | "read" | "config" | "build" | "compare" | "validate" | "output" | "publication" | "cancel" | "terminate" | "ready" | "allocation" | "copy" | "linear-memory" | "framing";
export type CoreEdge = "start" | "end" | "sample";
export interface CoreObservationEvent {
  operationId: number; sequence: number; context: "main" | "worker"; stage: CoreStage; edge: CoreEdge;
  bytes?: number; timeOrigin: number | null; now: number | null;
}
export type CoreSink = (event: CoreObservationEvent) => void;
const stages: readonly string[] = ["assets","read","config","build","compare","validate","output","publication","cancel","terminate","ready","allocation","copy","linear-memory","framing"];
const edges: readonly string[] = ["start","end","sample"];
export function createObservation(operationId: number, sink: CoreSink | null = null, capacity = 256, clock = () => ({timeOrigin: performance.timeOrigin, now: performance.now()}), context: "main" | "worker" = "main") {
  const limit=Number.isSafeInteger(capacity)?Math.min(256,Math.max(0,capacity)):256;
  let count = 0, sending = false, disabled = false, incomplete = false;
  const deliver = (input: Omit<CoreObservationEvent, "sequence">) => {
    if (!sink || disabled) return;
    if (sending || count >= limit) { incomplete = true; disabled = true; return; }
    sending = true;
    try {
      if(!Number.isSafeInteger(operationId) || operationId<0)throw new Error("Invalid operation ID");
      // Whitelist, rather than forwarding arbitrary worker/message object properties.
      const {stage,edge,bytes,timeOrigin,now,context:sourceContext} = input;
      if(sourceContext!=="main" && sourceContext!=="worker")throw new Error("Invalid context");
      if (!stages.includes(stage) || !edges.includes(edge) || (bytes !== undefined && (!Number.isSafeInteger(bytes) || bytes < 0))) throw new Error("Invalid numeric observation");
      if ((timeOrigin !== null && !Number.isFinite(timeOrigin)) || (now !== null && !Number.isFinite(now))) throw new Error("Invalid clock");
      sink({operationId,sequence:++count,context:sourceContext,stage,edge,...(bytes === undefined ? {} : {bytes}),timeOrigin,now});
    } catch { incomplete = true; disabled = true; }
    finally { sending = false; }
  };
  return {
    get enabled() { return sink !== null && !disabled; },
    get coverage() { return !sink ? "disabled" : incomplete ? "incomplete" : "partial"; },
    emit(stage: CoreStage, edge: CoreEdge, bytes?: number) {
      if (!sink || disabled) return;
      try { const t=clock(); deliver({operationId,context,stage,edge,bytes,timeOrigin:t.timeOrigin,now:t.now}); }
      catch { incomplete=true; disabled=true; }
    },
    markIncomplete() { incomplete=true; disabled=true; },
    accept(event: CoreObservationEvent) {
      if (event.operationId !== operationId) return;
      deliver(event);
    },
  };
}
export type CoreObservation = ReturnType<typeof createObservation>;
export interface CoreWorkerOptions { coreOperationId?: number; coreObserve?: boolean }
export function workerObservation(data: CoreWorkerOptions, post: (message: unknown) => void) {
  return createObservation(data.coreOperationId ?? 0, data.coreObserve ? event => post({observation:event}) : null, 256, undefined, "worker");
}

export type LoaderObservation = {stage: "allocation" | "copy" | "linear-memory" | "framing"; edge: CoreEdge; bytes:number};
export function loaderObserver(observation: CoreObservation) {
  return observation.enabled ? (event:LoaderObservation)=>observation.emit(event.stage,event.edge,event.bytes) : null;
}
export function observeCall<T>(observation: CoreObservation | undefined, stage: CoreStage, call:()=>T): T {
  observation?.emit(stage,"start");
  try { return call(); } finally { observation?.emit(stage,"end"); }
}

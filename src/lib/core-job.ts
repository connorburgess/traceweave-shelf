import { createObservation } from "./core-observation";
import type { CoreFinish, CoreSink, CoreObservationEvent } from "./core-observation";
export interface CoreWorker {
  terminate(): void;
  postMessage(input: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  /** Called with a line to show when the job cannot start yet, and again when it can. Not a message, so it cannot be taken for a result. */
  onwaiting?: ((status: string) => void) | null;
}
interface Callbacks<T> {
  phase: (phase: string) => void; result: (result: T) => void; error: (error: string) => void;
  /** Called once when stopRunning() ends this job from outside (the user left its tab). Not called for the job's own cancel. */
  stopped?: () => void;
}
/** One app-owned lease for F/C/V and the pasted Compare and Verify tabs. No promise of cross-tab or Register exclusion. */
export class CoreJobLease {
  private next = 0;
  private observing = false;
  // Completed downloads outlive worker ownership, leaving the tab and other tabs' jobs; cancelActive() revokes the latest.
  private revokeResult: (() => void) | null = null;
  private active: {id:number; worker:CoreWorker|null; cancel:()=>void; stop:()=>void; observation:ReturnType<typeof createObservation>} | null = null;
  constructor(private readonly sink: CoreSink | null = null, private readonly finish: CoreFinish | null = null) {}
  get busy() { return this.active !== null; }
  cancelActive() {
    if(this.observing)throw new Error("Observation callbacks cannot control jobs.");
    this.revokeResult?.();
    this.active?.cancel();
  }
  /**
   * Leaving a tab: end the running job, if any, so a hidden tab never keeps working or holds
   * the lease, and tell its owner through `stopped`. Completed results stay downloadable.
   */
  stopRunning() {
    if(this.observing)throw new Error("Observation callbacks cannot control jobs.");
    this.active?.stop();
  }
  start<T>(factory: () => CoreWorker, input: Record<string, unknown>, callbacks: Callbacks<T>) {
    if (this.observing) throw new Error("Observation callbacks cannot control jobs.");
    if (this.active) throw new Error("Another core job is active. Cancel it before starting a new one.");
    // The lease is shared by every tab, so a new start does not revoke another tab's finished
    // result. Each tab's own new start or input change revokes its result through its handle.
    let valid=true;
    this.revokeResult=()=>{valid=false;};
    const id=++this.next, observation=createObservation(id,this.sink ? event=>{this.observing=true;try{this.sink?.(event);}finally{this.observing=false;}} : null);
    const session={id,worker:null as CoreWorker|null,cancel:()=>{},stop:()=>{},observation}; this.active=session;
    const current=()=>this.active===session;
    const close=()=>{
      if (!current()) return false;
      // Invalidate BEFORE terminate/callbacks, including reentrant mocks or observers.
      this.active=null;
      try { session.worker?.terminate(); } catch { /* ownership is still released */ }
      observation.emit("terminate","end"); observation.emit("ready","end");
      if(this.finish){this.observing=true;try{this.finish(id,observation.coverage);}catch{/* recording never changes the job */}finally{this.observing=false;}}
      return true;
    };
    session.cancel=()=>{
      if(this.observing)throw new Error("Observation callbacks cannot control jobs.");
      valid=false;
      if(current()){observation.emit("cancel","start");close();}
    };
    session.stop=()=>{
      if(!current())return;
      session.cancel();
      callbacks.stopped?.();
    };
    const handle={id,get observationCoverage(){return observation.coverage;},cancel:session.cancel,isCurrent:current,isValid:()=>valid};
    try {
      session.worker=factory();
      if(!current()){session.worker.terminate();return handle;}
      session.worker.onmessage=({data}:MessageEvent<{phase?:string;result?:T;error?:string;observation?:CoreObservationEvent;observationCoverage?:string}>)=>{
        if (!current()) return;
        if (data.observationCoverage === "incomplete") observation.markIncomplete();
        if (data.observation) {observation.accept(data.observation);return;}
        if (data.error !== undefined) {if(close()){valid=false;callbacks.error(data.error);}return;}
        if (data.result !== undefined) {if(close())callbacks.result(data.result);return;}
        if (data.phase) callbacks.phase(data.phase);
      };
      session.worker.onerror=()=>{if(close()){valid=false;callbacks.error("Worker or engine assets failed; no output available. Check asset availability before retrying.");}};
      session.worker.onwaiting=status=>{if(current())callbacks.phase(status);};
      session.worker.postMessage({...input,coreOperationId:id,coreObserve:observation.enabled});
    } catch(error) { if(close()){valid=false;callbacks.error(error instanceof Error ? error.message : "Core job failed to start.");} }
    return handle;
  }
}

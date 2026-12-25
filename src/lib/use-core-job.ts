"use client";
import { useEffect, useRef, useState } from "react";
import type { CoreJobLease, CoreWorker } from "./core-job";
/** Shown when a job was stopped because the user left its tab before it finished. */
export const STOPPED_ON_LEAVE="Stopped because you left this tab before it finished. Nothing was produced; run it again.";
/** Before a control is disabled or removed: move focus on, but only if it holds focus. Anyone who has gone elsewhere stays there. */
export function moveFocus(leaving:HTMLElement|null,to:HTMLElement|null){if(leaving?.contains(document.activeElement))to?.focus();}
/** UI adapter; mocked/controller tests are not event-to-presentation measurements. */
export function useCoreJob(lease: CoreJobLease, initial: string) {
  const [busy,setBusy]=useState(false), [status,setStatus]=useState(initial), [heartbeat,setHeartbeat]=useState("");
  const handle=useRef<ReturnType<CoreJobLease["start"]>|null>(null);
  const mounted=useRef(true);
  const startButton=useRef<HTMLButtonElement>(null), cancelButton=useRef<HTMLButtonElement>(null), statusMessage=useRef<HTMLParagraphElement>(null);
  /** Start is disabled and Cancel removed while they may hold focus. Move it to the status line, but only from that button. */
  function keepFocus(leaving:HTMLButtonElement|null){moveFocus(leaving,statusMessage.current);}
  const phaseTimer=useRef<ReturnType<typeof setTimeout>|null>(null), pendingPhase=useRef("");
  function clearPhase(){if(phaseTimer.current!==null)clearTimeout(phaseTimer.current);phaseTimer.current=null;pendingPhase.current="";}

  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;clearPhase();handle.current?.cancel();handle.current=null;};},[]);
  useEffect(()=>{
    if(!busy)return;
    let seconds=0;
    const timer=setInterval(()=>{if(!mounted.current || !handle.current?.isCurrent())return;seconds++;setHeartbeat(`Job active for ${seconds} seconds. Waiting or working; this is not engine progress.`);},1000);
    return()=>clearInterval(timer);
  },[busy]);
  function invalidate(){clearPhase();handle.current?.cancel();handle.current=null;keepFocus(cancelButton.current);setBusy(false);setHeartbeat("");}
  /** Returns false when refused because another job holds the lease; `started` runs only when the job goes ahead, before it starts. */
  function run<T>(factory:()=>CoreWorker, input:Record<string,unknown>, result:(value:T)=>void, error:(message:string)=>void, started?:()=>void):boolean {
    if(handle.current?.isCurrent() || lease.busy) {error("Another core job is active. Cancel it before starting a new one.");return false;}
    started?.();
    keepFocus(startButton.current);setBusy(true);setHeartbeat("");
    // A terminal callback may run synchronously if construction/postMessage throws.
    const finish=()=>{clearPhase();if(mounted.current){keepFocus(cancelButton.current);setBusy(false);setHeartbeat("");}};
    let job:ReturnType<CoreJobLease["start"]>|null=null;
    job=lease.start<T>(factory,input,{
      phase:phase=>{
        pendingPhase.current=phase;
        if(phaseTimer.current===null)phaseTimer.current=setTimeout(()=>{
          phaseTimer.current=null;
          if(mounted.current && handle.current?.isCurrent())setStatus(old=>old===pendingPhase.current?old:pendingPhase.current);
        },250);
      },
      result:value=>{finish();if(mounted.current)result(value);},
      error:message=>{finish();if(mounted.current)error(message);},
      // Leaving the tab stopped this job: report it like a failure, then say why in the status line.
      stopped:()=>{if(job===null || handle.current!==job)return;finish();if(mounted.current){error(STOPPED_ON_LEAVE);setStatus("Stopped when you left this tab.");}},
    });
    // Retain terminal authority for download guards and unmount cleanup.
    handle.current=job;
    return true;
  }
  return {busy,startButton,cancelButton,statusMessage,status,setStatus,heartbeat,invalidate,run,canDownload:()=>mounted.current && !!handle.current?.isValid()};
}

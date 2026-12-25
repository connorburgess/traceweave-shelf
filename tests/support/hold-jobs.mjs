/**
 * Holds engine jobs in the page, so a test can act while one is running.
 * The page keeps its engine after loading, so holding a request no longer holds a job. Instead the
 * job's worker is started for real and its input is kept back until release() or fail().
 * Install HOLD_JOBS with Page.addScriptToEvaluateOnNewDocument before the page opens.
 */
export const HOLD_JOBS = `(()=>{
  const post=Worker.prototype.postMessage, waiting=[]; let mode='run';
  const broken=(worker)=>worker.dispatchEvent(new ErrorEvent('error'));
  Worker.prototype.postMessage=function(...message){
    if(mode==='hold')waiting.push({worker:this,go:()=>post.apply(this,message)});
    else if(mode==='fail')setTimeout(()=>broken(this));
    else post.apply(this,message);
  };
  window.__heldJobs={
    set(next){mode=next;}, count:()=>waiting.length,
    finish(ok){mode='run';for(const {worker,go} of waiting.splice(0))ok?go():broken(worker);},
  };
})()`;

export function jobHold(evaluate) {
  return {
    /** Jobs started from now on wait. */
    hold: () => evaluate(`__heldJobs.set('hold')`),
    /** Resolves once a job is waiting; false if none is within five seconds. */
    async held() {
      for (let i = 0; i < 100; i++) { if (await evaluate(`__heldJobs.count()`)) return true; await new Promise((r) => setTimeout(r, 50)); }
      return false;
    },
    /** Waiting jobs go on, or fail like a worker that could not run. Later jobs run normally. */
    release: (ok = true) => evaluate(`__heldJobs.finish(${ok})`),
    /** Jobs started from now on fail like a worker that could not run. */
    breakJobs: () => evaluate(`__heldJobs.set('fail')`),
  };
}

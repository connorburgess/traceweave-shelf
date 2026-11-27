import { admitTestingInput, computeTesting } from "../lib/testing-page";
import type { TestingRequest } from "../lib/testing-page";
import type { TraceweaveWasmInstance } from "../lib/wasm";
const context=globalThis as unknown as {onmessage:((event:MessageEvent<TestingRequest>)=>void)|null;postMessage:(m:unknown,t?:Transferable[])=>void};
context.onmessage=async({data})=>{
 try{
  admitTestingInput(data);
  const url="/wasm/tw-wasm.js";
  const loader=await import(/* webpackIgnore: true */ url) as {loadTraceweave:(url:string)=>Promise<TraceweaveWasmInstance>};
  const tw=await loader.loadTraceweave("/wasm/tw_wasm.wasm");
  const result=computeTesting(tw,data);context.postMessage({result},[result.bytes.buffer]);
 }catch(error){context.postMessage({error:error instanceof Error?error.message:"Live comparison failed."});}
};

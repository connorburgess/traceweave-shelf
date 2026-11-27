import { applyOperation } from "../lib/testing-operations";
import type { NamedOperation, OperationOptions } from "../lib/testing-operations";
import { admitTestingInput, computeTesting } from "../lib/testing-page";
import type { TestingRequest } from "../lib/testing-page";
import type { TraceweaveWasmInstance } from "../lib/wasm";
const context=globalThis as unknown as {onmessage:((event:MessageEvent<TestingRequest & {operation?:{kind:NamedOperation;input:string;options:OperationOptions}}>)=>void)|null;postMessage:(m:unknown,t?:Transferable[])=>void};
context.onmessage=async({data})=>{
 try{
  admitTestingInput(data);
  const url="/wasm/tw-wasm.js";
  const loader=await import(/* webpackIgnore: true */ url) as {loadTraceweave:(url:string)=>Promise<TraceweaveWasmInstance>};
  const tw=await loader.loadTraceweave("/wasm/tw_wasm.wasm");
  if(data.operation){try{const operationOutput=applyOperation(tw,data.extraction,data.operation.kind,data.operation.input,data.operation.options);context.postMessage({operationOutput});}finally{tw.clearOutput();}return;}
  const result=computeTesting(tw,data);context.postMessage({result},[result.bytes.buffer]);
 }catch(error){context.postMessage({error:error instanceof Error?error.message:"Live comparison failed."});}
};

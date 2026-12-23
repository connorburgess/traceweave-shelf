import { applyOperation } from "../lib/testing-operations";
import type { NamedOperation, OperationOptions } from "../lib/testing-operations";
import { admitTestingInput, computeTesting } from "../lib/testing-page";
import type { TestingRequest } from "../lib/testing-page";
import type { CoreWorkerOptions } from "../lib/core-observation";
import { loadTraceweave } from "../../public/wasm/tw-wasm.js";
const context=globalThis as unknown as {onmessage:((event:MessageEvent<TestingRequest & CoreWorkerOptions & {operation?:{kind:NamedOperation;input:string;options:OperationOptions}}>)=>void)|null;postMessage:(m:unknown,t?:Transferable[])=>void};
context.onmessage=async({data})=>{
 try{
  admitTestingInput(data);
  const tw=await loadTraceweave(data.engine);
  if(data.operation){try{const operationOutput=applyOperation(tw,data.extraction,data.operation.kind,data.operation.input,data.operation.options);context.postMessage({operationOutput});}finally{tw.clearOutput();}return;}
  const result=computeTesting(tw,data);context.postMessage({result},[result.bytes.buffer]);
 }catch(error){context.postMessage({error:error instanceof Error?error.message:"Live comparison failed."});}
};

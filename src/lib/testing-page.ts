import type { TraceweaveWasmInstance } from "./wasm";
export const TEST_SOURCE_LIMIT=65_536;
export interface DemoRecipe {id:string;name:string;kind:string;semantics:string;sample:string;transformed:string;sampleSha256:string;transformedSha256:string}
export interface TestingRequest {sample:Uint8Array;transformed:Uint8Array;extraction:Uint8Array;comparison:Uint8Array}
export interface TestingRegion {referenceSpan:[number,number];candidateSpan:[number,number];status:string;ambiguous:boolean}
export interface TestingMode {outcome:{class:string;code:string};containment:{candidateInReference:{numerator:number;denominator:number};referenceInCandidate:{numerator:number;denominator:number}};regions:TestingRegion[];truncatedRegions:number}
export interface TestingBody {status:string;rejection?:{code:string};pairs?:Array<{status:string;outcome?:{code:string};modes?:Record<string,TestingMode>}>}
export interface TestingResult {body:TestingBody;bytes:Uint8Array;digest:string;sampleDigest:string;transformedDigest:string}
export function admitTestingInput(r:TestingRequest){
  if(r.sample.length>TEST_SOURCE_LIMIT||r.transformed.length>TEST_SOURCE_LIMIT)throw new Error("Each editor is limited to 65,536 UTF-8 bytes. Shorten the input.");
  if(r.extraction.length>65_536||r.comparison.length>65_536)throw new Error("Configuration exceeds 65,536 bytes.");
  new TextDecoder("utf-8",{fatal:true}).decode(r.sample);new TextDecoder("utf-8",{fatal:true}).decode(r.transformed);
}
export function computeTesting(tw:TraceweaveWasmInstance,r:TestingRequest):TestingResult{
  try{
    admitTestingInput(r);
    if(!tw.validate("extraction-config",r.extraction).ok||!tw.validate("comparison-config",r.comparison).ok)throw new Error("Testing configuration is invalid.");
    const ref=tw.buildCatalogueFromSources(r.extraction,[{id:"sample.go",bytes:r.sample}]);
    const cand=tw.buildCatalogueFromSources(r.extraction,[{id:"transformed.go",bytes:r.transformed}]);
    const bytes=tw.compare(r.comparison,ref,cand);
    if(bytes.length>8_388_608)throw new Error("Body exceeds 8,388,608 bytes after construction; no result offered.");
    if(!tw.validate("body",bytes).ok)throw new Error("Engine returned invalid canonical body.");
    return {body:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)),bytes,digest:tw.sha256Hex(bytes),sampleDigest:tw.sha256Hex(r.sample),transformedDigest:tw.sha256Hex(r.transformed)};
  }finally{tw.clearOutput();}
}
// UTF-8 byte offsets belong to the engine; never use them as JS string indexes.
export function highlightedSegments(text:string,spans:Array<[number,number]>){
  const bytes=new TextEncoder().encode(text),points=new Set([0,bytes.length]);
  for(const [a,b] of spans){if(Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&a<=b&&b<=bytes.length){points.add(a);points.add(b);}}
  const ordered=[...points].sort((a,b)=>a-b),out=[];
  for(let i=0;i<ordered.length-1;i++){const a=ordered[i],b=ordered[i+1];out.push({text:new TextDecoder("utf-8",{fatal:true}).decode(bytes.slice(a,b)),marked:spans.some(([x,y])=>x<=a&&b<=y)});}
  return out;
}

import { TEST_SOURCE_LIMIT } from "./testing-page";
import type { TraceweaveWasmInstance } from "./wasm";
const keywords=new Set('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'.split(' '));
const reserved=new Set('any comparable bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr true false iota nil append cap clear close complex copy delete imag len make max min new panic print println real recover'.split(' '));
export interface OperationToken {text:string;start:number;end:number;kind:"identifier"|"keyword"|"literal"|"operator";inserted?:boolean}
export function boundOperation(text:string){
  if(new TextEncoder().encode(text).length>TEST_SOURCE_LIMIT)throw new Error("Operation input/output exceeds 65,536 UTF-8 bytes.");
  for(const c of text){const n=c.codePointAt(0)!;if(n>=0xd800&&n<=0xdfff)throw new Error("Operation refuses unpaired Unicode surrogates.");}
  return text;
}
export function scanOperation(tw:TraceweaveWasmInstance,config:Uint8Array,source:string):OperationToken[]{
  boundOperation(source);
  if(config.length>65_536||!tw.validate("extraction-config",config).ok)throw new Error("Invalid extraction config for operation.");
  const cfg=JSON.parse(new TextDecoder().decode(config));if(cfg.profile!=="go-tokens"||cfg.profileVersion!=="draft-1")throw new Error("Named operations require the pinned Go draft-1 profile.");
  // Normative engine token texts/spans, including inserted semicolons. No JS lexer.
  const record=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(tw.extract(config,source)));
  if(!["ok","insufficient-tokens"].includes(record.result.status)||!Array.isArray(record.result.tokens))throw new Error("Pinned extractor refused this lexical input; operation not applied.");
  if(record.result.tokens.length>4096)throw new Error("Operation supports at most 4,096 lexical tokens.");
  const offsets=new Map<number,number>([[0,0]]);let byte=0,index=0;
  for(const c of source){byte+=new TextEncoder().encode(c).length;index+=c.length;offsets.set(byte,index);}
  return record.result.tokens.map((t:{text:string;class:string;span:[number,number];inserted?:boolean})=>{
    const start=offsets.get(t.span[0]),end=offsets.get(t.span[1]);if(start===undefined||end===undefined)throw new Error("Extractor returned non-character token boundary.");
    return {text:t.text,start,end,inserted:t.inserted,kind:t.class==="ident"?"identifier":t.class==="keyword"?"keyword":t.class==="punct"?"operator":"literal"} as OperationToken;
  });
}
function formatGap(gap:string){
  // Engine has already validated all code/literals. Gaps contain only comments
  // and whitespace; leave comments byte-for-byte, including embedded newlines.
  let i=0,out="";
  while(i<gap.length){
    if(gap.startsWith('//',i)){let end=gap.indexOf('\n',i);if(end<0)end=gap.length;out+=gap.slice(i,end);i=end;}
    else if(gap.startsWith('/*',i)){const end=gap.indexOf('*/',i+2)+2;if(end<2)throw new Error("Unexpected comment gap.");out+=gap.slice(i,end);i=end;}
    else if(gap[i]===' '||gap[i]==='\t'){while(gap[i]===' '||gap[i]==='\t')i++;out+=' ';}
    else{out+=gap[i];i++;}
  }return out;
}
export type NamedOperation="reformat"|"rename"|"reorder"|"fragment"|"embed"|"evasion";
export const UNRELATED_HOST='type Web4Host struct {\n\tTag string\n\tPayload []byte\n}\n';
export interface OperationOptions {from?:string;to?:string;first?:number;count?:number}
export function applyOperation(tw:TraceweaveWasmInstance,config:Uint8Array,kind:NamedOperation,input:string,opts:OperationOptions={}):string{
  const tokens=scanOperation(tw,config,input);if(!tokens.length)throw new Error("Provide at least one lexical token.");
  let out:string;
  if(kind==='reformat'){let end=0;out='';for(const t of tokens.filter(t=>!t.inserted)){out+=formatGap(input.slice(end,t.start))+input.slice(t.start,t.end);end=t.end;}out+=formatGap(input.slice(end));}
  else if(kind==='rename'){
    const from=opts.from??'',to=opts.to??'';
    for(const name of [from,to])if(name.length>64||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||name==='_'||keywords.has(name)||reserved.has(name))throw new Error("Rename needs 1–64-character nonreserved ASCII identifiers (not blank, keyword or predeclared names).");
    if(from===to||tokens.some(t=>t.kind==='identifier'&&t.text===to))throw new Error("Rename target already exists or is unchanged; choose a fresh identifier.");
    const selected=tokens.filter(t=>t.kind==='identifier'&&t.text===from);if(!selected.length)throw new Error("Identifier not found in the current operation input.");
    out=input;for(const t of selected.reverse())out=out.slice(0,t.start)+to+out.slice(t.end);
  }else if(kind==='fragment'){
    const first=opts.first??1,count=opts.count??5;
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(count)||first<1||count<1||first+count-1>tokens.length)throw new Error("Fragment range must be whole lexical tokens within the current input (1-based).");
    const a=tokens[first-1],b=tokens[first+count-2];if(a.inserted||a.start===b.end)throw new Error("Fragment cannot start at an implicit semicolon/empty boundary.");out=input.slice(a.start,b.end);
  }else if(kind==='embed')out=UNRELATED_HOST+input+'\n';
  else if(kind==='evasion')out=tokens.map((t,n)=>t.text+((n+1)%4===0?' break ;':'')).join(' ')+'\n';
  else if(kind==='reorder'){
    const real=tokens.filter(t=>!t.inserted),parts:string[]=[];let n=0,end=0;
    while(n<real.length){
      const begin=real[n].start;
      if(input.slice(end,begin).trim()||real[n].text!=='func'||real[n+1]?.kind!=='identifier'||real[n+2]?.text!=='(')throw new Error("Reorder supports only bare named function declarations; no outer comments/package/imports/methods.");
      const stack:string[]=[];let body=-1;
      for(;n<real.length;n++){
        const t=real[n];if(t.kind==='literal')continue;
        if(t.text==='{'&&stack.length===0){body=n;break;}
        if(['(','['].includes(t.text))stack.push(t.text);
        if([')',']'].includes(t.text)&&stack.pop()!==({')':'(',']':'['} as Record<string,string>)[t.text])throw new Error("Unbalanced function signature.");
      }
      if(body<0||!/^(?:func)\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^(){}]*\)\s*(?:[A-Za-z_][A-Za-z0-9_]*|\[\][A-Za-z_][A-Za-z0-9_]*|\*[A-Za-z_][A-Za-z0-9_]*)?\s*$/.test(input.slice(begin,real[body].start)))throw new Error("Unsupported function signature for reorder.");
      const braces=['{'];n=body+1;
      for(;n<real.length&&braces.length;n++){
        const t=real[n];if(t.kind==='literal')continue;
        if(['{','(','['].includes(t.text))braces.push(t.text);
        else if(['}',')',']'].includes(t.text)&&braces.pop()!==({'}':'{',')':'(',']':'['} as Record<string,string>)[t.text])throw new Error("Unbalanced function body.");
      }
      if(braces.length)throw new Error("Unclosed function body.");end=real[n-1].end;parts.push(input.slice(begin,end));
      if(parts.length>32)throw new Error("Reorder supports at most 32 functions.");
    }
    if(input.slice(end).trim()||parts.length<2)throw new Error("Reorder needs at least two bare function declarations, with no trailing outer text.");out=parts.reverse().join('\n')+'\n';
  }else throw new Error("Unknown named operation.");
  return boundOperation(out);
}

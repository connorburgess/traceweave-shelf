import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
/** Every retained native call is isolated; version stdout also has an explicit file descriptor. */
export function auditNative(cp,suite) {
  for(const method of ['execFileSync','spawnSync']) {
    const original=cp[method];
    cp[method]=function(command,args,options){
      if(command!==process.env.TRACEWEAVE_CLI)return original.call(cp,command,args,options);
      assert(process.env.TRACEWEAVE_PRIVATE_DIR,'Supply an outer temporary TRACEWEAVE_PRIVATE_DIR');
      assert(options?.env?.TRACEWEAVE_PRIVATE_DIR,'Native call lacks private-dir isolation');
      const version=args.includes('--version-json'), index=args.indexOf('--out');
      assert(version ? Number.isInteger(options?.stdio?.[1]) : index>=0 && path.isAbsolute(args[index+1]),'Native output must have an explicit destination');
      const row={suite,runId:process.env.CORE_TEST_RUN_ID??"unspecified",command:args[0],privateDirSet:true,outerPrivateDirSet:true,explicitOutput:true};
      const record=()=>{if(process.env.CORE_NATIVE_AUDIT_DIR)fs.appendFileSync(path.join(process.env.CORE_NATIVE_AUDIT_DIR,suite+'.jsonl'),JSON.stringify(row)+'\n');};
      try {const value=original.call(cp,command,args,options);row.status=method==='spawnSync'?value.status:0;record();return value;}
      catch(error){row.status=error.status??'spawn-error';record();throw error;}
    };
  }
}

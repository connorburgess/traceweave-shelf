// Builds the catalogues and report bodies that the Fingerprint, Catalogue comparison
// and Replay report browser tests compare the page's downloads against.
//
// With TRACEWEAVE_CLI set to the provisioned stamped CLI, the native CLI builds them,
// so the browser output is also checked byte for byte against native output.
// Without it (as in CI, which has no CLI), the same pinned WASM runs under Node. The
// browser flow, worker, downloads and refusals are still checked; native parity is not,
// and full report documents (which only the CLI writes) are not available.
import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const STAMP_COMMIT='dcaa0d42e9de63d23aa113d9306134de9b28942c';

export async function engineOracle(root,tmp){
  const cli=process.env.TRACEWEAVE_CLI;
  if(cli){
    const privateDir=path.join(tmp,'private');fs.mkdirSync(privateDir,{recursive:true});
    const env={...process.env,TRACEWEAVE_PRIVATE_DIR:privateDir};
    const stamp=JSON.parse(cp.execFileSync(cli,['--version-json'],{env}));
    assert.equal(stamp.stamp,'stamped');assert.equal(stamp.implementation.commit,STAMP_COMMIT);
    return {
      native:true,stamp,
      buildCatalogue(config,sources,out){const args=['build-catalogue','--config',config,'--out',out];for(const [id,file] of sources)args.push('--source',`${id}=${file}`);cp.execFileSync(cli,args,{env});},
      compareBody(config,reference,candidate,out){cp.execFileSync(cli,['compare','--config',config,'--reference',reference,'--candidate',candidate,'--body-only','--out',out],{env});},
      compareReport(config,reference,candidate,out){cp.execFileSync(cli,['compare','--config',config,'--reference',reference,'--candidate',candidate,'--out',out],{env});},
    };
  }
  console.log('TRACEWEAVE_CLI is not set: using the pinned WASM under Node as the oracle; native parity is not checked.');
  const loader=path.join(tmp,'oracle-loader.mjs');fs.copyFileSync(path.join(root,'public/wasm/tw-wasm.js'),loader);
  const {loadTraceweave}=await import(pathToFileURL(loader));
  const tw=await loadTraceweave(fs.readFileSync(path.join(root,'public/wasm/tw_wasm.wasm')));
  const take=bytes=>{const copy=new Uint8Array(bytes);tw.clearOutput();return copy;};
  return {
    native:false,stamp:null,
    buildCatalogue(config,sources,out){fs.writeFileSync(out,take(tw.buildCatalogueFromSources(fs.readFileSync(config),sources.map(([id,file])=>({id,bytes:new Uint8Array(fs.readFileSync(file))})))));},
    compareBody(config,reference,candidate,out){
      const bytes=take(tw.compare(fs.readFileSync(config),new Uint8Array(fs.readFileSync(reference)),new Uint8Array(fs.readFileSync(candidate))));
      assert(tw.validate('body',bytes).ok,'oracle produced an invalid report body');fs.writeFileSync(out,bytes);
    },
    compareReport(){throw new Error('Full report documents need TRACEWEAVE_CLI.');},
  };
}

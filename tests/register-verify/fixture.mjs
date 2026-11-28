// Existing public registration fixture key recipe, never a production identity.
// spec pin 9cf78ee, test-vectors/registration/build_fixtures.py lines40–43.
import {createHash,createPrivateKey,createPublicKey} from 'node:crypto';
export const artifact=Buffer.from('Synthetic Shelf clarification regression.\n');
export const screenshotName='Screenshot 2026-11-27 at 1.07.53 PM.png';
export function publicTestKey(){
 const seed=createHash('sha256').update('traceweave registration fixture creator test key; public; never use').digest();
 const der=Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]);
 const priv=createPrivateKey({key:der,format:'der',type:'pkcs8'});
 const raw=createPublicKey(priv).export({format:'der',type:'spki'}).subarray(-32),hash=createHash('sha256').update(raw).digest('hex');
 return {keyid:hash.slice(0,16),keySha256:hash,publicKeyHex:raw.toString('hex'),privateKeyPkcs8Base64:der.toString('base64'),label:'PUBLIC SYNTHETIC TEST KEY — NEVER USE',createdAt:'2026-01-01T00:00:00Z',status:'active'};
}

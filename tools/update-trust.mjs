// Offline, deterministic generator. Never trusts an unsigned automatic download.
// Inputs are release-pinned in trust/upstream.json; change those pins in review.
import {readFileSync as read,writeFileSync as write} from 'node:fs';
import {createHash,X509Certificate} from 'node:crypto';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const [file,incident]=process.argv.slice(2);
if(!file||!incident)throw Error('Usage: node tools/update-trust.mjs /absolute/certdata.txt /absolute/impacted-intermediates.json');
const hash=(bytes,alg='sha256')=>createHash(alg).update(bytes).digest('hex').toUpperCase();
const upstream=JSON.parse(read('trust/upstream.json'));
function verified(path,key){const b=read(path);if(hash(b)!==upstream[key].sha256)throw Error('Input digest mismatch: '+key);return b.toString();}
const certdata=verified(file,'nss'),incidentList=JSON.parse(verified(incident,'incident'));
const legacy=JSON.parse(read('trust/legacy-fingerprints.json'));
const denied=new Set(),trust=new Set(),certs=[];
function cutoff(block) {
  if (/^CKA_NSS_SERVER_DISTRUST_AFTER CK_BBOOL CK_FALSE$/m.test(block)) return 0;
  const date=oct(block,'CKA_NSS_SERVER_DISTRUST_AFTER')?.toString('ascii');
  if (!/^\d{12}Z$/.test(date)) throw Error('Unknown NSS distrust-after encoding');
  const [yy,mo,d,h,m,s]=date.match(/\d\d/g).map(Number);
  const ms=Date.UTC(yy>=50?1900+yy:2000+yy,mo-1,d,h,m,s);
  if (ms<=0||new Date(ms).toISOString().replace(/\D/g,'').slice(2,14)+'Z'!==date) throw Error('Invalid distrust date');
  return ms;
}
function oct(block,key){const m=block.match(new RegExp('^'+key+' MULTILINE_OCTAL\\n((?:\\\\[0-7]{3}|\\n)+?)\\nEND$','m'));return m?Buffer.from([...m[1].matchAll(/\\([0-7]{3})/g)].map(x=>parseInt(x[1],8))):null;}
for(const block of certdata.split(/(?=^CKA_CLASS )/m)){
  if(block.startsWith('CKA_CLASS CK_OBJECT_CLASS CKO_NSS_TRUST\n')&&/^CKA_TRUST_SERVER_AUTH CK_TRUST CKT_NSS_TRUSTED_DELEGATOR$/m.test(block))trust.add(oct(block,'CKA_CERT_SHA1_HASH').toString('hex').toUpperCase());
  if(block.startsWith('CKA_CLASS CK_OBJECT_CLASS CKO_CERTIFICATE\n')){
    const b=oct(block,'CKA_VALUE'),x=new X509Certificate(b);
    const k=hash(x.publicKey.export({type:'spki',format:'der'}));
    const name=block.match(/^CKA_LABEL UTF8 "(.*)"$/m)[1];
    certs.push({b,k,h:hash(b),sha1:hash(b,'sha1'),name,block});
  }
}
for(const x of incidentList){const c=new X509Certificate(x.pem),k=hash(c.publicKey.export({type:'spki',format:'der'}));if(k!==x.spki_sha256||hash(c.raw)!==x.sha256)throw Error('Incident pins do not match DER');denied.add(k);}
const roots=certs.filter(x=>trust.has(x.sha1)).map(x=>({...x,after:cutoff(x.block)}));
if(roots.length!==trust.size||roots.length!==upstream.nss.tlsRoots||
  new Set(roots.map(r=>r.h)).size!==roots.length||roots.filter(r=>r.after).length!==upstream.nss.conditional)
  throw Error('Unexpected NSS membership or constraint count; review pinned source');
for(const l of legacy)if(!roots.some(x=>x.h===l.sha256))denied.add(l.spki);
// Preserve the earlier conservative non-server key bans, including roots
// with missing attributes. No unknown date encoding is accepted for TLS.
for(const x of certs)if(!trust.has(x.sha1)&&!/^CKA_NSS_SERVER_DISTRUST_AFTER CK_BBOOL CK_FALSE$/m.test(x.block))denied.add(x.k);
if(roots.some(x=>denied.has(x.k))||incidentList.length!==16)throw Error('Unexpected root policy result; review manually');
const outputs=new Map();
const json=(p,x)=>outputs.set(p,JSON.stringify(x,null,2)+'\n');
json('trust/roots.json',roots.map(x=>x.b.toString('base64')));
json('trust/policy.json',roots.map(r=>({name:r.name,sha256:r.h,spki:r.k,serverDistrustAfter:r.after})));
json('trust/blocked-spki.json',[...denied].sort());
const browser='packages/base/browser/main.ts',src=read(browser,'utf8'),marker=/^const BLOCKED_SPKI_HEX:string\[\]=\[.*\];$/gm;
if([...src.matchAll(marker)].length!==1)throw Error('Missing or duplicate browser policy declaration');
const cutoffs=roots.filter(r=>r.after);
let next=src;
for(const [name,type,values] of [['BLOCKED_SPKI_HEX','string',[...denied].sort()],['TLS_ROOT_SHA256','string',roots.map(r=>r.h)],['TLS_LIMIT_KEYS','string',cutoffs.map(r=>r.k)],['TLS_LIMIT_MS','f64',cutoffs.map(r=>r.after)]]){
  const re=new RegExp('^const '+name+':'+type+'\\[\\]=\\[.*\\];$','gm');
  if([...next.matchAll(re)].length!==1)throw Error('Missing or duplicate '+name);
  next=next.replace(re,()=> 'const '+name+':'+type+'[]='+JSON.stringify(values)+';');
}
outputs.set(browser,next);
for(const [p,bytes] of outputs) {
  if(process.argv.includes('--check')){if(read(p,'utf8')!==bytes)throw Error('Stale '+p);}
  else write(p,bytes);
}
console.log(upstream.nss.tag,roots.length+' TLS roots; '+cutoffs.length+' conditional; '+denied.size+' blocked SPKIs');

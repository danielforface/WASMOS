import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {X509Certificate,createHash} from 'node:crypto';
import {stripAutoSdk,withSdk} from '../sdk/source.mjs';
const text=p=>readFile(p,'utf8');
const old='// --- WASM ARCHITECT STUDIO AUTO-INJECTED STDLIB START ---\r\nclass Stale {}\r\n// --- WASM ARCHITECT STUDIO AUTO-INJECTED STDLIB END ---\r\n';
test('only a complete generated prelude at the start is replaced',()=>{
 const app='// a comment mentioning AUTO-INJECTED STDLIB must survive\nexport function appStart():void {}';
 assert.equal(stripAutoSdk('\uFEFF\r\n'+old+old+app),app);
 assert.equal(stripAutoSdk(app+'\n'+old),app+'\n'+old);
 assert.throws(()=>stripAutoSdk(old.split('\r\n')[0]+'\n'+app),/Malformed/);
 assert.throws(()=>stripAutoSdk(old.split('\r\n')[0]+'\n'+old+app),/Malformed/);
 assert.equal(withSdk(old+app,'fresh'),'fresh\n'+app);
});
const html=await text('dist/shell/index.html'),raw=await text('packages/base/browser/main.ts'),exp=await text('build/apps/browser.ts');
test('shell, CLI and imported packages use the same SDK; no browser capsule ships in the shell',()=>{
 const literal=html.match(/^const WASM_ARCHITECT_STDLIB = (".*");$/m);assert.ok(literal);
 const sdk=JSON.parse(literal[1]);
 assert.equal(withSdk(raw,sdk),exp);assert.equal(stripAutoSdk(exp).trimStart(),raw);
 assert.doesNotMatch(html,/OS_SYSTEM_BROWSER_SOURCE_B64|OS_BUILTIN_APPS|OS_CORE_SERVICES|CODE_SAMPLES/);
 assert.match(html,/source = withSdk\(source, WASM_ARCHITECT_STDLIB\)/);
 assert.match(html,/const exportCode = withSdk\(tab.content, WASM_ARCHITECT_STDLIB\)/);
 assert.match(html,/text = stripAutoSdk\(text\)/);
});
test('all catalog apps are valid Wasm with only declared host calls',async()=>{
 const abi=JSON.parse(await text('sdk/host-abi.json')),names=new Set(abi.map(x=>x.name));assert.equal(names.size,abi.length);
 for(const {slug:id,format,path} of JSON.parse(await text('packages/catalog.json')).packages.filter(p=>p.format!=='panel')){
  const binary=await readFile(format==='wasm'?path:'build/apps/'+id+'.wasm');assert.ok(WebAssembly.validate(binary),id);
  for(const imp of WebAssembly.Module.imports(new WebAssembly.Module(binary)))assert.ok(imp.module==='host'?names.has(imp.name):imp.module==='env'&&['abort','seed'].includes(imp.name),id+': '+imp.module+'.'+imp.name);
 }
});
test('NSS server delegation and conditional issuance policy match the host and guest',async()=>{
 const roots=JSON.parse(await text('trust/roots.json')),blocked=JSON.parse(await text('trust/blocked-spki.json'));
 const legacy=JSON.parse(await text('trust/legacy-fingerprints.json'));
 assert.equal(legacy.length,121);assert.equal(roots.length,113);assert.equal(new Set(roots).size,roots.length);
 assert.deepEqual(JSON.parse(raw.match(/^const BLOCKED_SPKI_HEX:string\[\]=(.*);$/m)[1]),blocked);
 const policy=JSON.parse(await text('trust/policy.json')),old=new Set(legacy.map(l=>l.sha256));
 assert.equal(policy.filter(x=>!old.has(x.sha256)).length,4);
 assert.equal(legacy.filter(l=>!policy.some(p=>p.sha256===l.sha256)).length,12);
 const limited=policy.filter(p=>p.serverDistrustAfter);
 assert.deepEqual(limited.map(p=>new Date(p.serverDistrustAfter).toISOString()).sort(),['2026-04-15T23:59:59.000Z','2026-08-06T07:01:00.000Z','2026-09-14T23:59:59.000Z','2026-11-16T23:59:59.000Z']);
 assert.deepEqual(JSON.parse(raw.match(/^const TLS_ROOT_SHA256:string\[\]=(.*);$/m)[1]),policy.map(p=>p.sha256));
 assert.deepEqual(JSON.parse(raw.match(/^const TLS_LIMIT_KEYS:string\[\]=(.*);$/m)[1]),limited.map(p=>p.spki));
 assert.deepEqual(JSON.parse(raw.match(/^const TLS_LIMIT_MS:f64\[\]=(.*);$/m)[1]),limited.map(p=>p.serverDistrustAfter));
 assert.deepEqual(JSON.parse(html.match(/^const WASM_OS_SERVER_LIMITS = Object.freeze\((.*)\);$/m)[1]),policy.map(p=>p.serverDistrustAfter));
 for(const [i,s] of roots.entries()){
   const x=new X509Certificate(Buffer.from(s,'base64'));
   assert.equal(policy[i].sha256,x.fingerprint256.replaceAll(':',''));
   const key=createHash('sha256').update(x.publicKey.export({type:'spki',format:'der'})).digest('hex').toUpperCase();
   assert.equal(policy[i].spki,key);assert.ok(!blocked.includes(key));
 }
 for(const l of legacy)if(!policy.some(p=>p.sha256===l.sha256))assert.ok(blocked.includes(l.spki));
});
test('regression tests run inside the actual compiled guest, including UTF-8 ABI forwarding',async()=>{
 const extra=`
 export function sdkProbe():i32 {return OsService.emitJson(17,"שלום","✓");}
 export function cutProbe(i:i32,d:f64):bool{return keyPermitsIssuance(TLS_LIMIT_KEYS[i],TLS_LIMIT_MS[i]+d);}
 export function blockProbe(i:i32):bool{return keyPermitsIssuance(BLOCKED_SPKI_HEX[i],1);}
 export function loadProbe():i32 {return OsService.load(9,2,3,32,1.25);}
 export function noRoots():i32 {let c=new TlsConnection();c.phase=TLS_PHASE_CHAIN_VERIFY;c.certs.push(new CertificateInfo());tlsContinueChain(c);return !c.chainTrusted && c.phase==TLS_PHASE_FAILED ? 1:0;}
 export function finishPolicy(flags:i32):bool {let c=new TlsConnection();c.phase=TLS_PHASE_SERVER_FLIGHT;c.eeSeen=(flags&1)!=0;c.chainTrusted=(flags&2)!=0;c.signatureChecked=(flags&4)!=0;c.resumed=(flags&8)!=0;c.policyUntil=(flags&16)!=0?101:99;return tlsMayFinish(c);}
 `;
 const dir=await mkdtemp(join(tmpdir(),'wasmos-test-')),src=join(dir,'probe.ts'),out=join(dir,'probe.wasm');await writeFile(src,exp+'\n'+extra);
 const r=spawnSync(process.execPath,['node_modules/assemblyscript/bin/asc.js',src,'-o',out,'--runtime','incremental'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);
 const mod=await WebAssembly.compile(await readFile(out));let instance,seen=0;
 const imports={env:{abort(){throw Error('WASM abort')}},host:{}};
 for(const imp of WebAssembly.Module.imports(mod))if(imp.module==='host')imports.host[imp.name]=()=>0;
 imports.host.epoch_ms=()=>100;
 imports.host.svc_emit=(id,t,n,p,m)=>{let b=new Uint8Array(instance.exports.memory.buffer),d=new TextDecoder();assert.deepEqual([id,n,m,d.decode(b.slice(t,t+n)),d.decode(b.slice(p,p+m))],[17,8,3,'שלום','✓']);seen++;return -7};
 imports.host.svc_set_load=(...v)=>{assert.deepEqual(v,[9,2,3,32,1.25]);seen++;return 12};
 instance=await WebAssembly.instantiate(mod,imports);const e=instance.exports;
 assert.equal(e.sdkProbe(),-7);assert.equal(e.loadProbe(),12);assert.equal(seen,2);assert.equal(e.noRoots(),1);
 for(let i=0;i<4;i++)for(const d of [-1000,0,1000])assert.equal(!!e.cutProbe(i,d),d<=0);
 for(let i=0;i<24;i++)assert.equal(e.blockProbe(i),0);
 for(let i=0;i<32;i++)assert.equal(!!e.finishPolicy(i),!!(i&1)&&!!(i&16)&&(!!(i&8)||(i&6)===6),'flags '+i);
});

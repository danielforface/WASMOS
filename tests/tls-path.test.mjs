import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createPublicKey,verify,X509Certificate,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import asc from 'assemblyscript/asc';
import {createSecureServer} from 'node:http2';
import {connect} from 'node:net';
import {runInNewContext} from 'node:vm';
import {once} from 'node:events';

// Ephemeral private PKI for .test only. No synthetic key is written to disk
// or compiled into an application build. Each chain link is really signed.
const key=()=>generateKeyPairSync('ec',{namedCurve:'P-256'});
const concat=(...xs)=>Buffer.concat(xs);
function der(tag,...values){
 const b=concat(...values),n=b.length;
 return concat(Buffer.from([tag,...(n<128?[n]:n<256?[129,n]:[130,n>>8,n&255])]),b);
}
const seq=(...a)=>der(48,...a),oid=x=>der(6,Buffer.from(x,'hex')),dn=n=>seq(der(49,seq(oid('550403'),der(12,Buffer.from(n)))));
const alg=seq(oid('2a8648ce3d040302')),yes=der(1,Buffer.of(255)),integer=n=>der(2,Buffer.of(n));
const utc=s=>der(23,Buffer.from(s)),oct=b=>der(4,b),ext=(id,b)=>seq(oid(id),oct(b));
let serial=0;
function issue(name,keys,parent,opts={}){
 const {leaf=false,expired=false,ca=!leaf,aia=false,mustStaple=false}=opts;
 const list=ca?[seq(oid('551d13'),yes,oct(seq(yes)))]:[ext('551d13',seq())];
 if(leaf)list.push(ext('551d11',seq(der(130,Buffer.from('chain.test')))));
 if(aia)list.push(ext('2b06010505070101',seq(seq(oid('2b06010505073002'),der(134,Buffer.from('http://issuer.test/issuer.der'))))));
 if(mustStaple)list.push(ext('2b06010505070118',seq(integer(5))));
 const tbs=seq(der(160,integer(2)),integer(++serial),alg,dn(parent?.name??name),
   seq(utc('250101000000Z'),utc(expired?'250701000000Z':'320101000000Z')),dn(name),
   keys.publicKey.export({type:'spki',format:'der'}),der(163,seq(...list)));
 const sig=sign('sha256',tbs,(parent?.keys??keys).privateKey);
 const bytes=seq(tbs,alg,der(3,Buffer.of(0),sig));
 assert.ok(new X509Certificate(bytes).verify((parent?.keys??keys).publicKey));
 return {name,keys,bytes};
}
const root=issue('Trusted R1',key()),legacy=issue('Retired CA',key());
const cross=issue(root.name,root.keys,legacy),expiredCross=issue(root.name,root.keys,legacy,{expired:true});
const inter=issue('Issuing CA',key(),root),bogus=issue(inter.name,key(),root);
const dead=issue(inter.name,inter.keys,legacy),notCA=issue(inter.name,inter.keys,root,{ca:false});
const leaf=issue('chain.test',key(),inter,{leaf:true});
const viaAia=issue('chain.test',key(),inter,{leaf:true,aia:true});
const stapled=issue('chain.test',key(),inter,{leaf:true,mustStaple:true});
const hex=b=>createHash('sha256').update(b).digest('hex').toUpperCase();
const exp=await readFile('build/apps/browser.ts','utf8');
const anchors=JSON.parse(await readFile('trust/roots.json','utf8')).map(b=>Buffer.from(b,'base64'));
const probe=exp.replace(/^const TLS_ROOT_SHA256:string\[\]=\[/m,x=>x+JSON.stringify(hex(root.bytes))+',')+'\n'+`
let testBuf=new Uint8Array(128*1024),conn=new TlsConnection();
export function ptr():usize{return testBuf.dataStart;}
export function connectFixture():void{
 let t=new BrowserTab();t.id=43;tabs.push(t);navigate(t,"https://chain.test/",false);
}
export function anchorProbe(n:i32):bool{
 const b=testBuf.slice(0,n),x=parseCertificate(b);
 return x.valid&&rootPermitsIssuance(b,x.spki,1,0);
}
export function begin(n:i32,badName:i32):void{
 let t=new BrowserTab();t.id=41;tabs.push(t);
 conn.tabId=t.id;conn.host=badName?"wrong.test":"chain.test";tlsConnections.push(conn);
 if(!tlsParseCertificateMessage(conn,testBuf.slice(0,n)))unreachable();
 tlsStartChainValidation(conn);
}
export function completeAIA(n:i32):void{
 let a=aiaFetches[0];a.headerEnd=0;
 let head=utf8Bytes("HTTP/1.1 200 OK\\r\\n\\r\\n");a.response.append(head,head.length);a.headerEnd=head.length;
 a.response.append(testBuf,n);aiaComplete(a,true);
}
export function outcome():i32{return conn.phase==TLS_PHASE_FAILED?-1:conn.chainTrusted&&conn.phase==TLS_PHASE_SERVER_FLIGHT&&conn.policyUntil>0?1:0;}
export function count():i32{return conn.certs.length;}
export function errorMsg():string{return tabs[0].error;}
`;
const compiled=await asc.compileString(probe,{runtime:'incremental'});
if(compiled.error)throw Error(compiled.stderr.toString());
const module=await WebAssembly.compile(compiled.binary);
const u24=n=>Buffer.from([n>>16,n>>8,n]);
function simulate(list,{badName=false,limit=0,rootBytes=root.bytes,aia=null,publicOnly=false}={}){
 const roots=publicOnly?anchors:[...anchors,rootBytes];
 let e,op=0,pending=0,result=0,requests=0,fetching=false;
 const data=(p,n)=>Buffer.from(e.memory.buffer,p,n);
 const put=(p,b)=>{data(p,b.length).set(b);return b.length;};
 const host={};
 for(const imp of WebAssembly.Module.imports(module))if(imp.module==='host')host[imp.name]=()=>0;
 Object.assign(host,{
  epoch_ms:()=>Date.UTC(2026,11,15),
  trust_anchor_count:()=>roots.length,trust_anchor_size:i=>roots[i].length,
  trust_anchor_read:(i,p,n)=>{assert.equal(n,roots[i].length);return put(p,roots[i]);},
  trust_anchor_distrust_after:()=>limit,
  tcp_connect:()=>{requests++;if(!aia)return -1;fetching=true;return 20;},
  crypto_verify_spki:(alg,p,l,q,m,r,n)=>{
   assert.equal(alg,2);assert.equal(pending,0);
   result=+verify('sha256',data(r,n),createPublicKey({key:data(p,l),format:'der',type:'spki'}),data(q,m));
   pending=++op;return op;
  },
  crypto_op_size:()=>1,crypto_op_read:(_,p)=>put(p,Buffer.of(result))
 });
 e=new WebAssembly.Instance(module,{env:{abort(){throw Error('guest abort');}},host}).exports;
 const body=concat(...list.map(({bytes})=>concat(u24(bytes.length),bytes,Buffer.of(0,0))));
 const msg=concat(Buffer.of(11),u24(body.length+4),Buffer.of(0),u24(body.length),body);
 e.begin(put(e.ptr(),msg),+badName);
 for(let steps=0;pending||fetching;steps++){
   assert.ok(steps<70,'path search bounded');
   if(pending){const id=pending;pending=0;e.cryptoEvent(id,1,1);}
   else{fetching=false;e.completeAIA(put(e.ptr(),aia));}
 }
 const status=e.outcome(),p=e.errorMsg(),why=p?data(p,data(p-4,4).readUInt32LE()).toString('utf16le'):'';
 return {status,why,requests,op,depth:e.count(),anchor:b=>e.anchorProbe(put(e.ptr(),b))};
}
test('guest reads every production root and validates an ordinary signed path',()=>{
 const r=simulate([leaf,inter]);assert.equal(r.status,1,r.why);
 for(const b of anchors)assert.equal(r.anchor(b),1);
 assert.equal(r.anchor(legacy.bytes),0);
});
test('prefer the trusted issuer to an extra cross-sign to a retired root',()=>{
 for(const chain of [[leaf,inter,cross],[leaf,expiredCross,inter],[leaf,cross,inter,legacy]]){
  const r=simulate(chain);assert.equal(r.status,1,r.why);assert.equal(r.requests,0);assert.equal(r.depth,2);assert.equal(r.op,2);
 }
});
test('same subject: backtrack over wrong keys, dead ends and non-CAs',()=>{
 for(const x of [bogus,dead,notCA]){
  const r=simulate([leaf,x,inter]);assert.equal(r.status,1,r.why);
 }
});
test('AIA is an untrusted candidate source, not a trust store',()=>{
 const r=simulate([viaAia],{aia:inter.bytes});assert.equal(r.status,1,r.why);assert.equal(r.requests,1);
 assert.equal(simulate([viaAia],{aia:bogus.bytes}).status,-1);
 const bundle=simulate([viaAia],{aia:concat(bogus.bytes,dead.bytes,inter.bytes)});
 assert.equal(bundle.status,1,bundle.why);assert.equal(bundle.requests,1);
 assert.equal(simulate([viaAia],{aia:concat(inter.bytes,root.bytes),publicOnly:true}).status,-1);
});
test('no path without allowed anchor, authentic signatures, hostname, dates and stapling policy',()=>{
 const tampered=Buffer.from(leaf.bytes);tampered[tampered.length-1]^=1;
 for(const [chain,opts] of [
  [[leaf,inter,cross],{publicOnly:true}],[[leaf,inter,cross],{limit:1}],[[leaf,inter],{limit:-1}],
  [[leaf,inter],{badName:true}],[[leaf,bogus],{}],[[leaf,notCA],{}],[[{bytes:tampered},inter,cross],{}],
  [[stapled,inter],{}],[[leaf,inter],{rootBytes:cross.bytes}]
 ])assert.equal(simulate(chain,opts).status,-1);
});

// A real TLS 1.3 server presents the longer chain. Only its underlying TCP
// bytes cross this fixture adapter. The guest sends ClientHello, verifies
// CertificateVerify/Finished, negotiates h2, and decodes the response.
test('TLS 1.3 and HTTP/2 over loopback with the Studio WebCrypto implementation',async()=>{
 const template=await readFile('host/studio.template.html','utf8');
 const primitive=template.slice(template.indexOf('const GLOBAL_CRYPTO_SUBSTRATE ='),template.indexOf('// Tauri v2 transport adapter.'));
 const abi=template.slice(template.indexOf('crypto_capabilities: () =>'),template.indexOf('ct_log_count: () =>'));
 const server=createSecureServer({
   minVersion:'TLSv1.3',maxVersion:'TLSv1.3',
   key:leaf.keys.privateKey.export({type:'pkcs8',format:'pem'}),
   cert:[leaf,inter,cross].map(x=>new X509Certificate(x.bytes).toString()).join('\n')
 });
 const sessions=new Set(),requests=[];
 server.on('session',s=>{sessions.add(s);s.once('close',()=>sessions.delete(s));s.on('error',()=>{});});
 server.on('stream',(stream,headers)=>{
   const sock=stream.session.socket;
   requests.push([headers[':authority'],sock.getProtocol(),sock.alpnProtocol]);
   stream.respond({':status':200,'content-type':'text/plain'});stream.end('verified');
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const done=Promise.withResolvers();
 let e,socket,rx=Buffer.alloc(0),state=0;
 const timer=setTimeout(()=>done.reject(Error('loopback deadline: TLS phase '+e?.browserDebugTlsPhase())),8000);
 const bytes=(p,n)=>new Uint8Array(e.memory.buffer,p,n);
 const session={running:true,trustAware:true,readBytes:bytes,
   writeBytes(p,b,n){if(b.length>n)return -1;bytes(p,b.length).set(b);return b.length;},
   safeCall(name,args){
     if(!this.running)return;
     try{
       e[name](...args);
       const p=e.browserDebugErrorPtr(),n=e.browserDebugErrorSize();
       if(n)throw Error(new TextDecoder().decode(bytes(p,n)));
       if(e.browserDebugStatusCode()===200&&e.browserDebugBodySize()===8)done.resolve();
     }catch(error){done.reject(error);}
   }
 };
 try{
   const host=Object.fromEntries(WebAssembly.Module.imports(module).filter(x=>x.module==='host').map(x=>[x.name,()=>0]));
   const store=[...anchors,root.bytes];
   const bridge=runInNewContext(primitive+'\n({'+abi+'})',{
     self:session,crypto:globalThis.crypto,textEncoder:new TextEncoder(),queueMicrotask,Uint8Array,
     WASM_OS_TRUST_ANCHORS_B64:store.map(b=>b.toString('base64')),WASM_OS_SERVER_LIMITS:store.map(()=>0),
     base64ToBytes:s=>new Uint8Array(Buffer.from(s,'base64'))
   });
   Object.assign(host,bridge,{
     epoch_ms:()=>Date.UTC(2026,11,15),net_transport_capabilities:()=>1,
     tcp_connect(p,n,port){
       assert.equal(new TextDecoder().decode(bytes(p,n)),'chain.test');assert.equal(port,443);assert.ok(!socket);
       socket=connect(server.address().port,'127.0.0.1');
       socket.on('error',done.reject);socket.on('connect',()=>{state=1;session.safeCall('tcpEvent',[1,1,0]);});
       socket.on('data',b=>{rx=concat(rx,b);session.safeCall('tcpEvent',[1,1,b.length]);});
       return 1;
     },tcp_state:()=>state,tcp_pending:()=>rx.length,
     tcp_send(id,p,n){socket.write(Buffer.from(bytes(p,n)));return n;},
     tcp_receive(id,p,n){const b=rx.subarray(0,n);rx=rx.subarray(b.length);bytes(p,b.length).set(b);return b.length;},
     tcp_close(){socket?.destroy();return 0;}
   });
   e=new WebAssembly.Instance(module,{env:{abort(){throw Error('WASM abort');}},host}).exports;
   session.safeCall('connectFixture',[]);await done.promise;
   assert.equal(e.browserDebugTlsTrusted(),1);assert.equal(e.browserDebugTlsCerts(),2);
   assert.deepEqual(requests,[['chain.test','TLSv1.3','h2']]);
 }finally{clearTimeout(timer);session.running=false;socket?.destroy();for(const s of sessions)s.destroy();server.close();}
});

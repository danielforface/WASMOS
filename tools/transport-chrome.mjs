import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const dir=new URL('../dist/',import.meta.url),server=createServer(async(req,res)=>{
 try{if(req.url==='/'){res.writeHead(200,{'content-type':'text/html'});return res.end('<title>Local worker integration</title>');}
   const allowed=/^\/(?:packet-engine\.wasm|packet-worker\/(?:[\w-]+\.mjs|wasi\/[\w-]+\.js))$/;
   if(!allowed.test(req.url))throw Error();const bytes=await readFile(new URL(req.url.slice(1),dir));
   res.writeHead(200,{'content-type':req.url.endsWith('.wasm')?'application/wasm':'text/javascript'});res.end(bytes);
 }catch{res.writeHead(404);res.end();}
});
await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));let browser;
try{browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true});
 const base='http://127.0.0.1:'+server.address().port,page=await browser.newPage(),external=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));await page.context().route(/^https?:/,route=>{if(new URL(route.request().url()).origin===base)return route.continue();external.push(route.request().url());return route.abort();});await page.goto(base);
 const result=await page.evaluate(async()=>{
   const {PacketWorkerSession:S}=await import('/packet-worker/worker-session.mjs'),mod=await WebAssembly.compileStreaming(fetch('/packet-engine.wasm'));
   const ctl=new AbortController(),opts={signal:ctl.signal},l='192.0.2.20:4300',r='192.0.2.21:4301',conf=(local,remote)=>({op:'rtc',local,remote,origin:'https://app.example'});
   const [a,b]=await Promise.all([S.open(mod,conf(l,r),opts),S.open(mod,conf(r,l),opts)]);
   let ap=[],bp=[],ac=[{op:'channel',label:'browser-worker'},{op:'offer'}],bc=[],msg='',count=0,heartbeats=0;
   const timer=setInterval(()=>heartbeats++,5),until=performance.now()+25000;
   try{while(!msg&&performance.now()<until){const [ar,br]=await Promise.all([a.pump(ap,ac),b.pump(bp,bc)]);ap=br.packets;bp=ar.packets;count+=ap.length+bp.length;ac=[];bc=[];
     for(const e of ar.events){if(e.type==='error')throw Error(e.text);if(e.type==='offer')bc.push({op:'answer',sdp:e.text});if(e.type==='channel')ac.push({op:'message',id:e.id,data:btoa('from Chromium Worker')});}
     for(const e of br.events){if(e.type==='error')throw Error(e.text);if(e.type==='answer')ac.push({op:'accept-answer',sdp:e.text});if(e.type==='message')msg=atob(e.data);}
     await new Promise(r=>setTimeout(r,3));
   }return {msg,count,heartbeats};}finally{clearInterval(timer);ctl.abort();a.close();b.close();}
 });assert.equal(result.msg,'from Chromium Worker');assert.ok(result.count>0&&result.heartbeats>0);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);console.log(result);
 // Real page objects -> permission broker -> two isolated WASI workers.
 // Only the consent UI and UDP carrier are simulated. No Internet required.
 for(const source of ['packet-session','packet-api']){
   const js=await readFile(new URL('../host/'+source+'.mjs',import.meta.url),'utf8');
   await page.addScriptTag({content:js.replace(/^export /gm,'')});
 }
 const integration=await page.evaluate(async()=>{
   const {PacketWorkerSession}=await import('/packet-worker/worker-session.mjs');
   const mod=await WebAssembly.compileStreaming(fetch('/packet-engine.wasm'));
   const token='test',q=[[],[],[]],ports=['','192.0.2.20:4300','192.0.2.21:4301'],closed=[],bound=[];
   let reject,resolve,packets=0;
   const done=new Promise((r,j)=>{resolve=r;reject=j;});
   const timer=setTimeout(()=>reject(Error('RTC profile timed out')),20000);
   const broker=new DocumentPackets({
     origin:'https://app.example',token,approve:async()=>true,
     openWorker:(cfg,signal)=>PacketWorkerSession.open(mod,cfg,{signal}),
     invoke:async(op,{id,packets:out,remote})=>{
       switch(op){
         case 'packet_open':return {local:ports[id],remote:''};
         case 'packet_bind':if(remote!==ports[3-id])throw Error('Wrong peer');bound.push(id);return;
         case 'packet_exchange':q[3-id].push(...out);packets+=out.length;return q[id].splice(0,64);
         case 'packet_close':closed.push(id);return;
         default:throw Error(op);
       }
     },
     notify(socketId,event){
       if(event.type==='error')reject(Error(event.text));
       postMessage({__wasmosPacket:token,socketId,event},location.origin);
     }
   });
   installPacketAPIs(token,(op,m)=>broker.handle(m));
   const a=new RTCPeerConnection(),b=new RTCPeerConnection(),c=a.createDataChannel('roundtrip');
   c.onopen=()=>c.send('WASM שלום');
   b.ondatachannel=({channel})=>{channel.onmessage=({data})=>channel.send(new TextEncoder().encode(data));};
   c.onmessage=({data})=>resolve(new TextDecoder().decode(data));
   async function negotiate(){
     const offer=await a.createOffer();
     if(packetCandidate(offer.sdp)!==ports[1])throw Error('Incorrect offer binding');
     await a.setLocalDescription(offer);await b.setRemoteDescription(offer);
     const answer=await b.createAnswer();await b.setLocalDescription(answer);await a.setRemoteDescription(answer);
   }
   negotiate().catch(reject);
   try{const message=await done;a.close();b.close();return {message,packets,closed:closed.sort(),bound:bound.sort()};}
   finally{broker.close();clearTimeout(timer);}
 });
 assert.equal(integration.message,'WASM שלום');assert.ok(integration.packets>0);
 assert.deepEqual(integration.bound,[1,2]);assert.deepEqual(integration.closed,[1,2]);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log(integration);
}finally{await browser?.close();server.close();}

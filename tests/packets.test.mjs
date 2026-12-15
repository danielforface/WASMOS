import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {DocumentPackets,packetCandidate} from '../host/packet-session.mjs';
import {installPacketAPIs} from '../host/packet-api.mjs';
import vm from 'node:vm';
const origin='https://example.org',token='test-document';
const sdp='m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 udp 20 192.168.1.8 4300 typ host\r\n';
test('only one direct IPv4 data peer can be authorized; two ICE components must agree',()=>{
 const companion=sdp.split('\r\n')[1].replace(' 1 udp',' 2 udp');
 assert.equal(packetCandidate(sdp+companion),'192.168.1.8:4300');
 for(const bad of [sdp+sdp,sdp+companion.replace('4300','4301'),sdp.replace('4300','53'),sdp.replace('host','relay'),sdp.replace('application','audio'),''])assert.throws(()=>packetCandidate(bad));
});
const start={op:'open',socketId:1,kind:'webtransport',url:origin+'/session'};
function stub(overrides={}){
 const log=[],error=[];
 const broker=new DocumentPackets({token,origin,notify:(_,e)=>error.push(e),approve:async()=>true,
   invoke:async(op,args)=>{log.push([op,args]);return {local:'192.0.2.1:4000',remote:'192.0.2.2:443'};},
   openWorker:async()=>{throw Error('unexpected worker');},...overrides});
 return {log,error,broker};
}
test('no native calls on denial or foreign, opaque and credentialed URLs',async()=>{
 for(const m of [{...start,url:'https://other.org'},{...start,url:'https://user@example.org'},{...start,url:'http://example.org'},{...start,url:'blob:https://example.org/xx'},{...start,url:origin+'/#x'},{...start,kind:'peer'},start]){
   const {broker,log,error}=stub({approve:async()=>m!==start});broker.handle(m);await tick();
   assert.equal(log.length,0);assert.equal(error[0]?.type,'error');assert.equal(broker.live.size,0);
 }
});
test('page cannot inject raw peer, even before async approval; revoked late opens close exactly once',async()=>{
 const h=stub();h.broker.handle({...start,kind:'rtc'});
 h.broker.handle({socketId:1,op:'command',seq:1,command:{op:'peer',remote:'192.0.2.1:443'}});
 await tick();assert.deepEqual(h.log,[]);assert.equal(h.error.length,1);
 const pending=Promise.withResolvers(),called=[];
 const x=stub({invoke:async op=>{called.push(op);if(op==='packet_open')return pending.promise;}});
 x.broker.handle(start);await tick();x.broker.close();pending.resolve({});await tick();
 assert.deepEqual(called,['packet_open','packet_close']);assert.deepEqual(x.error,[]);
});
test('page WebTransport surface: streams, asynchronous write acknowledgments, datagrams, cancellation, no native fallback',async()=>{
 const listeners={},calls=[],parent={};
 const g=vm.createContext({parent,Event,EventTarget,MessageEvent,DOMException,TextEncoder,TextDecoder,URL,Uint8Array,ArrayBuffer,atob,btoa,ReadableStream,WritableStream,
   addEventListener:(n,f)=>listeners[n]=f});
 const receive=event=>listeners.message({source:parent,data:{__wasmosPacket:token,socketId:1,event}});
 const send=(_,m)=>{calls.push(m);if(m.seq)queueMicrotask(()=>receive({type:'ack',seq:m.seq}));};
 vm.runInContext('('+installPacketAPIs.toString()+')',g)(token,send);
 assert.throws(()=>new g.RTCPeerConnection({iceServers:[{urls:'stun:example.org'}]}));
 const wt=new g.WebTransport(start.url);
 receive({type:'ready'});await wt.ready;
 const pending=wt.createBidirectionalStream();await tick();
 receive({type:'stream',text:'outgoing',id:2});
 const {readable,writable}=await pending,writer=writable.getWriter(),reader=readable.getReader();
 let resolved=false;
 const w=writer.write(Uint8Array.of(5,6)).then(()=>resolved=true);
 await tick();assert.ok(!resolved);assert.equal(calls.at(-1).command.data,'BQY=');
 receive({type:'wrote',id:2,text:'write'});await w;
 receive({type:'stream-data',id:2,data:'AQI='});assert.deepEqual([...(await reader.read()).value],[1,2]);
 receive({type:'stream-end',id:2});assert.ok((await reader.read()).done);
 const close=writer.close();await tick();receive({type:'wrote',id:2,text:'finish'});await close;
 assert.equal(calls.at(-1).command.op,'release');
 await wt.datagrams.writable.getWriter().write(Uint8Array.of(7));
 assert.equal(calls.at(-1).command.data,'Bw==');
 receive({type:'datagram',data:'CA=='});assert.deepEqual([...(await wt.datagrams.readable.getReader().read()).value],[8]);
 receive({type:'stream',id:3,text:'incoming-uni'});
 const uni=await wt.incomingUnidirectionalStreams.getReader().read();await uni.value.cancel();
 assert.equal(calls.at(-1).command.id,3);
 listeners.pagehide();await wt.closed;assert.equal(calls.at(-1).op,'close');
});

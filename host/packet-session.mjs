// Trusted document broker. The page never supplies the local route, source
// origin, IPC token, worker URL, peer command or incoming/outgoing packets.
export function packetCandidate(sdp){
  if(typeof sdp!=='string'||sdp.length>65536||sdp.includes('\0'))throw Error('Invalid SDP');
  const rows=sdp.split(/\r?\n/),media=rows.filter(x=>x.startsWith('m='));
  if(media.length!==1||!/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/i.test(media[0]))throw Error('DataChannel only');
  const candidates=rows.filter(x=>/^a=candidate:/i.test(x));
  // Pion can advertise both components even for a single multiplexed socket.
  const seen=new Set(),peers=new Set();
  for(const row of candidates){
    const m=/^a=candidate:\S+ ([12]) udp \d+ ([0-9.]+) (\d+) typ host(?: .*|)$/i.exec(row);
    if(!m||seen.has(m[1])||m[2].split('.').length!==4||m[2].split('.').some(n=>String(Number(n))!==n||+n>255)||+m[3]<1024||+m[3]>65535)throw Error('Expected IPv4 host candidate');
    seen.add(m[1]);peers.add(m[2]+':'+Number(m[3]));
  }
  if(!seen.has('1')||peers.size!==1)throw Error('Expected exactly one peer');
  return [...peers][0];
}
let packetModule;
async function openPacketWorker(config,signal){
  const base=new URL('./vendor/packets/',location.href);
  const {PacketWorkerSession}=await import(new URL('worker-session.mjs',base).href);
  packetModule??=fetch(new URL('engine.wasm',base),{redirect:'error'}).then(async r=>{
    if(!r.ok)throw Error('Missing packet engine');return WebAssembly.compile(await r.arrayBuffer());
  }).catch(e=>{packetModule=undefined;throw e;});
  return PacketWorkerSession.open(await packetModule,config,{signal});
}
export class DocumentPackets{
  constructor({origin,token,invoke,approve,notify,openWorker=openPacketWorker}){
    Object.assign(this,{origin,token,invoke,approve,notify,openWorker});
    this.live=new Map();this.dead=false;this.lastId=0;
  }
  handle(m){
    const id=m.socketId;
    if(this.dead||!Number.isSafeInteger(id)||id<=0||id>0x7fffffff)return;
    const current=this.live.get(id);
    if(m.op==='close'){if(current)this.end(current);return;}
    if(m.op==='open'){
      if(id<=this.lastId||this.live.size>=4){this.notify(id,{type:'error',text:'Duplicate or excess sessions'});return;}
      this.lastId=id;
      const s={id,kind:m.kind,ctl:new AbortController(),queue:[],out:[],lease:{token:this.token,id},seq:0};
      this.live.set(id,s);this.open(s,m).catch(e=>this.end(s,e));return;
    }
    if(!current)return;
    const s=current,c=m.command;
    try{
      if(m.op!=='command'||!c||!Number.isSafeInteger(m.seq)||m.seq!==s.seq+1||s.queue.length>=32)throw Error('Invalid command sequence or excessive queue');
      const allow=s.kind==='rtc'?['channel','offer','answer','accept-answer','channel-close','message','text']:['stream','uni','datagram','write','finish','release'];
      if(!allow.includes(c.op)||Object.keys(c).length>3||Object.values(c).some(v=>typeof v==='string'?v.length>65536:!Number.isSafeInteger(v)))throw Error('Command denied');
      s.queue.push({command:c,seq:++s.seq});
    }catch(e){this.end(s,e);}
  }
  async open(s,m){
    const rtc=s.kind==='rtc',origin=this.origin;
    if(!origin.startsWith('https://')||new URL(origin).origin!==origin||(!rtc&&s.kind!=='webtransport'))throw Error('HTTPS document required');
    if(!rtc){
      const u=new URL(m.url);
      if(u.origin!==origin||u.protocol!=='https:'||u.username||u.password||u.href.includes('#')||u.href.length>2048)throw Error('Only same-origin HTTPS WebTransport is allowed');
      s.url=u.href;
    }
    if(!await this.approve(s,'open')||s.done)throw Error('Permission denied');
    const endpoints=await this.invoke('packet_open',{...s.lease,origin,rtc});
    s.opened=true;
    if(s.done){this.drop(s);return;}
    s.bound=!rtc;
    const config={op:s.kind,origin,...endpoints,...(rtc?{}:{url:s.url})};
    const worker=await this.openWorker(config,s.ctl.signal);
    if(s.done){worker.close();return;}
    s.worker=worker;
    this.step(s);
  }
  async step(s){
    if(s.done)return;
    try{
      const commands=[],batch=s.queue.splice(0,8);
      for(const {command:c} of batch){
        if(c.op==='answer'||c.op==='accept-answer'){
          if(s.bound)throw Error('Renegotiation is unavailable');
          const remote=packetCandidate(c.sdp);
          if(!await this.approve(s,'bind',remote)||s.done)throw Error('Peer not approved');
          await this.invoke('packet_bind',{...s.lease,remote});
          if(s.done)return;
          s.bound=true;commands.push({op:'peer',remote});
        }
        commands.push(c);
      }
      // Workers feed the incoming batch before processing commands. The first
      // inbound datagrams must stay queued until the guest accepts its peer.
      const incoming=s.bound&&!commands.some(c=>c.op==='peer')?await this.invoke('packet_exchange',{...s.lease,packets:s.out.map(p=>Array.from(p))}):[];
      if(s.done)return;
      const result=await s.worker.pump(incoming.map(b=>new Uint8Array(b)),commands);
      if(s.done)return;
      s.out=result.packets;
      if(!s.bound&&s.out.length)throw Error('No peer bound');
      for(const e of result.events){
        if(e.type==='error')throw Error(e.text||'Transport failure');
        this.notify(s.id,e);
        if(e.type==='session-close'||(e.type==='rtc-state'&&['closed','failed'].includes(e.text))){this.end(s);return;}
      }
      for(const item of batch)this.notify(s.id,{type:'ack',seq:item.seq});
      s.timer=setTimeout(()=>this.step(s),s.queue.length||s.out.length||incoming.length?1:12);
    }catch(e){this.end(s,e);}
  }
  drop(s){if(s.opened){s.opened=false;this.invoke('packet_close',s.lease).catch(()=>{});}}
  end(s,e){
    if(s.done)return;
    s.done=true;clearTimeout(s.timer);this.live.delete(s.id);s.ctl.abort();s.worker?.close();this.drop(s);
    if(e&&!this.dead)this.notify(s.id,{type:'error',text:String(e.message||e).slice(0,512)});
  }
  close(){this.dead=true;for(const s of this.live.values())this.end(s);}
}
function receiveDocumentPacket(renderer,r,m){
  if(r.originMode!=='native-origin'||!r.bridgeOrigin||!r.committed)return;
  const invoke=globalThis.__TAURI__?.core?.invoke;
  if(typeof invoke!=='function')return;
  if(!r.packets){
    r.grants=new Map();
    const approve=async(s,phase,remote)=>{
      if(!r.visible||s.done)return false;
      if(phase==='open'){
        const ok=await new Promise(resolve=>{
          const finish=allowed=>{clearTimeout(timer);r.grants.delete(s.id);resolve(allowed);};
          const timer=setTimeout(()=>finish(false),5000);
          r.grants.set(s.id,finish);
          s.ctl.signal.addEventListener('abort',()=>finish(false),{once:true});
          renderer.emit(r,{type:'packet-request',requestId:s.id,method:s.kind,url:s.url||''});
        });
        if(!ok||s.done||!r.visible)return false;
      }
      const detail=remote?'Send UDP to peer '+remote+'?':s.kind==='rtc'?'Allow a direct data channel? The page will learn your local IPv4 address.':'Connect via WebTransport to this site?';
      return globalThis.confirm('WASM OS · '+r.targetOrigin+'\n'+detail);
    };
    const notify=(socketId,event)=>r.frame.contentWindow?.postMessage({__wasmosPacket:r.token,socketId,event},r.bridgeOrigin);
    r.packets=new DocumentPackets({origin:r.targetOrigin,token:r.token,invoke,notify,approve});
  }
  r.packets.handle(m);
}

// Serialized into the untrusted document. All authorization lives outside it.
export function installPacketAPIs(token,send){
  const slots=new Map(),encoder=new TextEncoder(),decoder=new TextDecoder();
  let next=0;
  const fail=msg=>new DOMException(msg,'NotSupportedError');
  function defer(){
    let resolve,reject;
    const promise=new Promise((r,j)=>{resolve=r;reject=j;});promise.catch(()=>{});
    return {promise,resolve,reject};
  }
  const bytes=value=>value instanceof ArrayBuffer?new Uint8Array(value):ArrayBuffer.isView(value)?new Uint8Array(value.buffer,value.byteOffset,value.byteLength):(()=>{throw TypeError('Expected bytes')})();
  const decode=b=>Uint8Array.from(atob(b||''),c=>c.charCodeAt(0));
  function encode(data){
    if(data.length>49152)throw RangeError('Payload limit');
    return btoa(String.fromCharCode(...data));
  }
  const fire=(target,e)=>{target.dispatchEvent(e);if(typeof target['on'+e.type]==='function')target['on'+e.type](e);};
  class Link{
    constructor(kind,url,receive,stop){
      this.id=++next;this.receive=receive;this.stop=stop;this.acks=new Map();this.seq=0;
      slots.set(this.id,this);send('packet',{op:'open',socketId:this.id,kind,url});
    }
    cmd(op,data={}){
      if(this.dead||this.acks.size>=32)throw Error('Session closed or full');
      const seq=++this.seq,d=defer();this.acks.set(seq,d);
      send('packet',{op:'command',socketId:this.id,seq,command:{op,...data}});
      return d.promise;
    }
    close(error){
      if(this.dead)return;
      this.dead=true;slots.delete(this.id);
      for(const d of this.acks.values())d.reject(error||Error('Closed'));
      this.acks.clear();send('packet',{op:'close',socketId:this.id});this.stop(error);
    }
  }
  addEventListener('message',e=>{
    if(e.source!==parent||e.data?.__wasmosPacket!==token)return;
    const link=slots.get(e.data.socketId),v=e.data.event;if(!link||!v)return;
    if(v.type==='error')return link.close(Error(v.text));
    if(v.type==='ack'){link.acks.get(v.seq)?.resolve();link.acks.delete(v.seq);return;}
    try{link.receive(v);}catch(err){link.close(err);}
  });
  addEventListener('pagehide',()=>{for(const l of slots.values())l.close();});
  const queue=(cancel,limit=32)=>{
    let ctl,done=false;
    const readable=new ReadableStream({start(c){ctl=c;},cancel(){done=true;cancel?.();}},{highWaterMark:limit});
    return {readable,put(v){if(done)return;if(ctl.desiredSize<=0)throw Error('Receive queue full');ctl.enqueue(v);},
      end(e){if(done)return;done=true;e?ctl.error(e):ctl.close();}};
  };
  class WebTransport{
    constructor(url,options={}){
      const dest=new URL(url);
      if(dest.protocol!=='https:'||dest.username||dest.password||dest.href.includes('#'))throw TypeError('HTTPS required');
      if(Object.keys(options).length)throw fail('Transport options unavailable');
      const ready=defer(),closed=defer(),streams=new Map(),pending={outgoing:[],'outgoing-uni':[]};
      const bi=queue(),uni=queue(),datagrams=queue();
      this.ready=ready.promise;this.closed=closed.promise;
      this.incomingBidirectionalStreams=bi.readable;this.incomingUnidirectionalStreams=uni.readable;
      const link=new Link('webtransport',dest.href,event,err=>{
        const why=err||Error('Closed');
        ready.reject(why);err?closed.reject(err):closed.resolve({closeCode:0,reason:''});
        for(const q of [bi,uni,datagrams])q.end(err);
        for(const a of Object.values(pending))for(const d of a)d.reject(why);
        for(const p of streams.values()){p.read?.end(err);p.op?.reject(why);}streams.clear();
      });
      this.close=(opts={})=>{if(opts.closeCode||opts.reason)throw fail('Custom close codes unavailable');link.close();};
      this.datagrams={maxDatagramSize:1000,readable:datagrams.readable,writable:new WritableStream({async write(chunk){
        const b=bytes(chunk);if(b.length>1000)throw RangeError('Datagram too large');
        await ready.promise;await link.cmd('datagram',{data:encode(b)});
      }})};
      const open=async direction=>{
        await ready.promise;
        const d=defer();link.cmd(direction==='outgoing'?'stream':'uni');pending[direction].push(d);return d.promise;
      };
      this.createBidirectionalStream=()=>open('outgoing');this.createUnidirectionalStream=()=>open('outgoing-uni');
      function attach(id,direction){
        const p={rx:direction!=='outgoing-uni',tx:direction!=='incoming-uni'};
        streams.set(id,p);
        p.release=(err)=>{
          if(!streams.delete(id))return;
          p.read?.end(err);p.op?.reject(err||Error('Released'));if(!link.dead)link.cmd('release',{id});
        };
        function write(op,extra){
          if(!streams.has(id)||p.op)throw Error('Stream closed or busy');
          const nextWrite=defer();link.cmd(op,{id,...extra});p.op=nextWrite;return nextWrite.promise;
        }
        if(p.rx)p.read=queue(()=>p.release(Error('Cancelled')));
        const readable=p.read?.readable,writable=p.tx?new WritableStream({
          async write(value){const b=bytes(value);for(let i=0;i<b.length;i+=32768)await write('write',{data:encode(b.subarray(i,i+32768))});},
          close(){return write('finish');},abort(){p.release(Error('Aborted'));}
        }):null;
        if(direction==='incoming')bi.put({readable,writable});
        else if(direction==='incoming-uni')uni.put(readable);
        else pending[direction].shift().resolve(readable?{readable,writable}:writable);
      }
      function event(v){
        if(v.type==='ready')return ready.resolve();
        if(v.type==='session-close')return link.close(Error(v.text||'Remote closed'));
        if(v.type==='datagram')return datagrams.put(decode(v.data));
        if(v.type==='stream')return attach(v.id,v.text);
        const p=streams.get(v.id);if(!p)return;
        if(v.type==='stream-error')return p.release(Error(v.text));
        if(v.type==='stream-data')p.read.put(decode(v.data));
        if(v.type==='stream-end'){p.read.end();p.rx=false;}
        if(v.type==='wrote'){p.op?.resolve();p.op=null;if(v.text==='finish')p.tx=false;}
        if(!p.rx&&!p.tx)p.release();
      }
    }
  }
  class Channel extends EventTarget{
    constructor(link,label){
      super();this.link=link;this.label=label;this.readyState='connecting';this.binaryType='arraybuffer';this.bufferedAmount=0;
    }
    send(value){
      if(this.readyState!=='open')throw new DOMException('Channel not open','InvalidStateError');
      const text=typeof value==='string',data=text?encoder.encode(value):bytes(value);
      if(this.bufferedAmount+data.length>262144)throw Error('Channel buffer limit');
      const ack=this.link.cmd(text?'text':'message',{id:this.handle,data:encode(data)});
      this.bufferedAmount+=data.length;
      const done=()=>this.bufferedAmount-=data.length;ack.then(done,done);
    }
    close(){if(this.readyState==='closed'||this.readyState==='closing')return;this.readyState='closing';if(this.handle)this.link.cmd('channel-close',{id:this.handle});}
    finish(){if(this.readyState==='closed')return;this.readyState='closed';fire(this,new Event('close'));}
  }
  class RTCPeerConnection extends EventTarget{
    constructor(options={}){
      super();
      if(Object.keys(options).some(k=>k!=='iceServers')||options.iceServers?.length)throw fail('Direct data channels only; no STUN/TURN');
      let pending=null,local=null;
      const known=new Map(),opening=[];
      this.signalingState='stable';this.connectionState=this.iceGatheringState='new';this.localDescription=this.remoteDescription=null;
      const state=s=>{this.connectionState=s;fire(this,new Event('connectionstatechange'));};
      const signal=s=>{this.signalingState=s;fire(this,new Event('signalingstatechange'));};
      const link=new Link('rtc','',e=>{
        if(e.type==='offer'||e.type==='answer'){
          this.iceGatheringState='complete';local={type:e.type,sdp:e.text};
          pending.resolve({...local});pending=null;return;
        }
        if(e.type==='rtc-state'){
          if(e.text==='failed'||e.text==='closed')link.close(e.text==='failed'?Error('Peer failed'):null);else state(e.text);
          return;
        }
        let ch=known.get(e.id);
        if(e.type==='channel-created'){
          ch=opening.shift();ch.handle=e.id;known.set(e.id,ch);
          if(ch.readyState==='closing')link.cmd('channel-close',{id:e.id});
        }else if(e.type==='channel'){
          if(!ch){
            ch=new Channel(link,e.text||'');ch.handle=e.id;known.set(e.id,ch);
            fire(this,Object.assign(new Event('datachannel'),{channel:ch}));
          }
          if(ch.readyState==='connecting'){ch.readyState='open';fire(ch,new Event('open'));}
        }else if(ch&&e.type==='channel-close'){
          known.delete(e.id);ch.finish();
        }else if(ch&&e.type==='message'){
          const b=decode(e.data);
          fire(ch,new MessageEvent('message',{data:e.text==='text'?decoder.decode(b):ch.binaryType==='blob'?new Blob([b]):b.buffer}));
        }
      },e=>{
        pending?.reject(e||Error('Closed'));
        for(const ch of [...known.values(),...opening])ch.finish();
        signal('closed');state(e?'failed':'closed');
      });
      this.createDataChannel=(label,opts={})=>{
        label=String(label);
        if(Object.keys(opts).length||encoder.encode(label).length>256)throw fail('Reliable ordered channels only');
        const ch=new Channel(link,label);link.cmd('channel',{label});opening.push(ch);return ch;
      };
      const gather=async(type,extra={})=>{
        if(pending||local||link.dead)throw fail('One negotiation per session');
        const d=defer();link.cmd(type,extra);pending=d;this.iceGatheringState='gathering';return d.promise;
      };
      this.createOffer=async(opts={})=>{
        if(Object.keys(opts).length||this.signalingState!=='stable'||(!opening.length&&!known.size))throw fail('Create a data channel before offering');
        return gather('offer');
      };
      this.createAnswer=async()=>{
        if(this.signalingState!=='have-remote-offer')throw Error('Expected remote offer');
        return gather('answer',{sdp:this.remoteDescription.sdp});
      };
      this.setLocalDescription=async(d)=>{
        d??=await (this.remoteDescription?this.createAnswer():this.createOffer());
        if(!local||link.dead||d.type!==local.type||d.sdp!==local.sdp||this.localDescription)throw fail('Only the generated SDP may be used');
        this.localDescription={...local};signal(d.type==='offer'?'have-local-offer':'stable');
        fire(this,Object.assign(new Event('icecandidate'),{candidate:null}));
      };
      this.setRemoteDescription=async d=>{
        if(link.dead||this.remoteDescription||typeof d?.sdp!=='string'||d.sdp.length>65536)throw fail('Invalid remote description');
        if(d.type==='offer'&&this.signalingState==='stable'&&!local&&!pending){
          this.remoteDescription={type:d.type,sdp:d.sdp};signal('have-remote-offer');return;
        }
        if(d.type!=='answer'||this.signalingState!=='have-local-offer')throw fail('Unexpected SDP');
        await link.cmd('accept-answer',{sdp:d.sdp});this.remoteDescription={type:d.type,sdp:d.sdp};signal('stable');
      };
      this.addIceCandidate=async c=>{if(c?.candidate)throw fail('Candidates must be included in SDP');};
      this.addTrack=this.addTransceiver=()=>{throw fail('Media capture not exposed');};
      this.close=()=>link.close();
    }
  }
  for(const [name,value] of Object.entries({WebTransport,RTCPeerConnection,webkitRTCPeerConnection:undefined})){
    Object.defineProperty(globalThis,name,{value,configurable:false,writable:false});
  }
}

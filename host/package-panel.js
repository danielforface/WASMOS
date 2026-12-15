/* This bootstrap is serialized into an opaque iframe. All privileged operations use its private port. */
function packagePanelClient(){
  let port,resolvePort,seq=0;const ready=new Promise(r=>resolvePort=r),waiting=new Map(),handlers=new Map();
  const $=s=>document.querySelector(s);
  function el(tag,cls='',label){const n=document.createElement(tag);if(cls)n.className=cls;if(label!==undefined)n.textContent=label;return n;}
  let toastTimer;
  function note(message,bad=false){
    let n=$('#toast');if(!n){n=el('div');n.id='toast';n.setAttribute('role','status');document.body.append(n);}
    n.className=bad?'bad':'';n.hidden=false;n.textContent=String(message);clearTimeout(toastTimer);toastTimer=setTimeout(()=>n.hidden=true,4600);
  }
  const run=fn=>async(...args)=>{try{return await fn(...args);}catch(e){note(e.message,true);}};
  function button(label,fn,cls=''){const b=el('button',cls,label);b.type='button';b.onclick=run(fn);return b;}
  const size=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(1)+' MiB';
  async function save(blob,name,download=false){
    const data=new Uint8Array(await blob.arrayBuffer());
    const ok=download?await api.call('export',{name,data}):await api.call('storage',{action:'write',path:'/shared/'+name,data});
    if(ok)note(download?'בקשת ההורדה נשלחה':'נשמר בתיקיית /shared');
  }
  function watch(fn,ms=3000){
    let busy=false;
    const refresh=run(async()=>{if(busy)return;busy=true;try{await fn();}finally{busy=false;}});
    refresh();setInterval(()=>{if(!document.hidden)refresh();},ms);return refresh;
  }
  const api={
    ui:Object.freeze({$,el,button,run,size,note,save,watch}),
    async call(op,value){await ready;return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{waiting.delete(id);reject(Error('Host request timed out'));},op==='invoke'?125000:op==='manage'?90000:20000);
      waiting.set(id,{resolve,reject,timer});port.postMessage({id,op,value});});},
    async provide(name,fn){handlers.set(name,fn);await api.call('publish',name);},
    ready
  };
  Object.defineProperty(globalThis,'wasmos',{value:Object.freeze(api)});
  function attach(e){if(e.source!==parent||e.data!=='wasmos.package.port/1'||e.ports.length!==1)return;
    removeEventListener('message',attach);port=e.ports[0];port.onmessage=async({data})=>{
      if(data.kind==='media'){dispatchEvent(new CustomEvent('package-media',{detail:data}));return;}
      if(data.kind==='request'){try{const fn=handlers.get(data.name);if(!fn)throw Error('service unavailable');const value=await fn(data.method,data.payload);port.postMessage({op:'respond',value:{request:data.request,status:200,body:value}});}
        catch(e){port.postMessage({op:'respond',value:{request:data.request,status:400,body:{ok:false,error:e.message}}});}return;}
      const p=waiting.get(data.id);if(!p)return;waiting.delete(data.id);clearTimeout(p.timer);if(data.error)p.reject(Error(data.error));else p.resolve(data.value);
    };port.start();resolvePort();}
  addEventListener('message',attach);
}
function openPackagePanel(r){
  const grants=new Set(r.capabilities),published=new Map(),channel=new MessageChannel(),port=channel.port1;
  const session={id:'package-panel-'+r.id,running:false,tab:{name:r.name,osAppId:r.id},safeCall(method,args){
    if(method!=='serviceRequest')return rpc.event(method,args);const q=GLOBAL_APP_SERVICE_FABRIC.requests.get(args[0]);if(!q || q.provider!==session)return;
    try{if(q.payload.length>65536)throw Error('request too large');const m=packageText(q.method);if(!r.services.find(s=>s.name===q.name)?.methods.includes(m))throw Error('unknown method');
      port.postMessage({kind:'request',name:q.name,method:m,payload:q.payload.length?JSON.parse(packageText(q.payload)):{},request:q.id});
    }catch(e){GLOBAL_APP_SERVICE_FABRIC.respond(session,q.id,400,osUtf8({ok:false,error:e.message}));}
  }};
  const rpc=panelRPC(session);
  let closed=false,loaded=false,stream=null,recorder=null,preview=null,interval=0,prompting=false,epoch=0;
  const win=new FloatingWindow('pkg:'+r.id,r.name,'<div style="height:100%;display:flex;flex-direction:column"><div data-host-controls style="display:none;align-items:center;gap:8px;padding:8px 16px;background:#111d31;color:#e4ebfd"></div><div data-frame-area style="flex:1;min-height:0"></div></div>',{width:848,height:614,onClose(){
    closed=true;session.running=false;stopMedia();GLOBAL_APP_SERVICE_FABRIC.cleanupSession(session);for(const id of published.values())OS_SERVICE_CONTRACTS.contracts.delete(id);port.close();channel.port2.close();packagePanels.delete(r.id);renderDesktopIcons();
  }});
  const controls=win.element.querySelector('[data-host-controls]');
  const sendMedia=data=>{if(!closed)port.postMessage({kind:'media',...data});};
  let stopButton,pauseButton,startButton,indicator,analyserContext;
  function mediaState(state,message=''){
    if(!startButton||closed)return;
    const active=['live','paused'].includes(state);
    startButton.disabled=active||state==='starting';stopButton.disabled=!active;
    if(pauseButton){pauseButton.disabled=!active;pauseButton.textContent=state==='paused'?'המשך':'השהה';}
    indicator.textContent=message||({live:'● פעיל',paused:'מושהה',starting:'מתחבר…',idle:'כבוי'})[state];
    indicator.style.color=active?'#6ee7b7':'#c0cce3';sendMedia({type:'state',state,message});
  }
  function stopMedia(){
    epoch++;clearInterval(interval);
    if(recorder&&recorder.state!=='inactive')recorder.stop();recorder=null;
    for(const track of stream?.getTracks()||[])track.stop();
    if(preview){preview.pause();preview.srcObject=null;}
    if(analyserContext)analyserContext.close().catch(()=>{});
    analyserContext=preview=stream=null;mediaState('idle');
  }
  async function startMedia(type){
    if(closed||prompting||stream)return;const current=++epoch;prompting=true;mediaState('starting');
    try{
      const input=await navigator.mediaDevices.getUserMedia({video:type==='camera'?{width:{ideal:1280},height:{ideal:720}}:false,audio:type==='microphone'});
      if(closed||epoch!==current){input.getTracks().forEach(t=>t.stop());return;}
      stream=input;input.getTracks().forEach(t=>t.onended=()=>{if(current===epoch)stopMedia();});
      if(type==='camera'){
        const video=document.createElement('video');preview=video;video.muted=true;video.playsInline=true;video.srcObject=input;await video.play();
        if(closed||current!==epoch)return;
        const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
        const ctx=canvas.getContext('2d');let busy=false;
        interval=setInterval(()=>{if(busy||closed||current!==epoch)return;busy=true;
          ctx.drawImage(video,0,0);canvas.toBlob(blob=>{busy=false;if(!closed&&current===epoch&&blob)sendMedia({type:'frame',blob});},'image/jpeg',0.89);},100);
      }else{
        const rec=new MediaRecorder(input),chunks=[];let total=0;recorder=rec;
        rec.ondataavailable=e=>{
          if(total+e.data.size<=panelFileLimit&&e.data.size){chunks.push(e.data);total+=e.data.size;}
          if((total>=panelFileLimit-262144||total+e.data.size>panelFileLimit)&&current===epoch)stopMedia();
        };
        rec.onstop=()=>{if(total)sendMedia({type:'audio',blob:new Blob(chunks,{type:rec.mimeType})});};
        rec.onerror=()=>{if(current===epoch){stopMedia();mediaState('error','שגיאת הקלטה');}};
        rec.start(1000);
        if(window.AudioContext){
          const ac=analyserContext=new AudioContext(),meter=ac.createAnalyser();meter.fftSize=512;
          ac.createMediaStreamSource(input).connect(meter);const samples=new Float32Array(512);
          interval=setInterval(()=>{if(current!==epoch||rec.state!=='recording')return;
            meter.getFloatTimeDomainData(samples);let sum=0;for(const v of samples)sum+=v*v;sendMedia({type:'level',rms:Math.sqrt(sum/samples.length)});
          },80);
        }
      }
      mediaState('live');
    }catch(e){if(!closed&&current===epoch){stopMedia();mediaState('error','אין גישה להתקן · '+e.name);}}finally{prompting=false;}
  }
  for(const [cap,label] of [['camera','הפעל מצלמה'],['microphone','התחל הקלטה']])if(grants.has(cap)){
    controls.style.display='flex';controls.dir='rtl';
    startButton=pkgButton(label,()=>startMedia(cap));stopButton=pkgButton('עצור',stopMedia);
    startButton.style.cssText='background:#2563eb;color:white;border-radius:8px;font-weight:600';
    controls.append(startButton);
    if(cap==='microphone'){pauseButton=pkgButton('השהה',()=>{
      if(recorder?.state==='recording'){recorder.pause();mediaState('paused');}
      else if(recorder?.state==='paused'){recorder.resume();mediaState('live');}
    });controls.append(pauseButton);}
    indicator=pkgNode('span');controls.append(stopButton,indicator);mediaState('idle');
  }
  function requireCap(c){if(!grants.has(c))throw Error('Capability not granted: '+c);}
  port.onmessage=async({data:d})=>{if(closed||!d||typeof d.op!=='string')return;
    try{let value=null;switch(d.op){
      case 'graph':{
        requireCap('graph');value=OS_SYSTEM_GRAPH.snapshot(session);
        for(const app of value.apps){const record=packageManager.records.get(app.appId);app.installed=!!record;app.declares=record?.services.map(s=>s.name)||[];app.self=app.appId===r.id;}
        break;
      }
      case 'files':requireCap('files');value=panelIndex();break;
      case 'storage':value=await panelStorageCall(d.value,requireCap,()=>!closed);break;
      case 'export':requireCap('export');value=panelExport(d.value);break;
      case 'notify':requireCap('notify');value=OS_NOTIFICATION_CENTER.post(session,r.name,String(d.value).slice(0,200));break;
      case 'prefs':{
        const key='wasmos.ui.v1:'+r.id;
        if(d.value!==undefined){const s=JSON.stringify(d.value);if(s.length>16384)throw Error('Settings too large');localStorage.setItem(key,s);}
        value=JSON.parse(localStorage.getItem(key)||'{}');break;
      }
      case 'manage':value=await panelManage(r,d.value,requireCap);break;
      case 'invoke':requireCap('invoke');value=await rpc.invoke(d.value);break;
      case 'cancel':requireCap('invoke');value=rpc.cancel(d.value||'default');break;
      case 'publish':{requireCap('service');const def=r.services.find(s=>s.name===d.value);if(!def)throw Error('Undeclared service');if(!published.has(def.name)){
        const sid=GLOBAL_APP_SERVICE_FABRIC.register(session,def.name,def.version,1);published.set(def.name,sid);const contract={schema:WASM_OS_SERVICE_CONTRACT_SCHEMA,service:def.name,version:def.version,methods:def.methods.map(name=>({name,input:{contentType:'application/json'},output:{contentType:'application/json'}}))};
        OS_SERVICE_CONTRACTS.contracts.set(sid,contract);GLOBAL_APP_SERVICE_FABRIC.setManifest(session,sid,osUtf8(contract));}value=true;break;}
      case 'respond':{requireCap('service');const v=d.value,q=GLOBAL_APP_SERVICE_FABRIC.requests.get(v?.request);if(!q||q.provider!==session)throw Error('Wrong service recipient');
        const buf=osUtf8(v.body);if(buf.length>65536)throw Error('Response too large');GLOBAL_APP_SERVICE_FABRIC.respond(session,q.id,v.status===200?200:400,buf);return;}
      default:throw Error('Unknown operation');
    }port.postMessage({id:d.id,value});}catch(e){port.postMessage({id:d.id,error:String(e.message)});}
  };
  const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');frame.referrerPolicy='no-referrer';frame.title=r.name;
  frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'");frame.style.cssText='border:0;width:100%;height:100%;background:#101925';
  const csp="default-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; connect-src 'none'; script-src 'unsafe-inline'"+(grants.has('wasm')?" 'wasm-unsafe-eval'":"")+"; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:;";
  frame.addEventListener('load',()=>{if(closed)return;if(loaded){win.close();return;}loaded=true;session.running=true;frame.contentWindow.postMessage('wasmos.package.port/1','*',[channel.port2]);renderDesktopIcons();});
  frame.srcdoc='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><meta name="viewport" content="width=device-width"><style>'+(r.group==='base'?panelTheme:'html{color-scheme:dark}body{margin:1rem;background:#101925;color:#e5edf5;font:15px system-ui}button,input,select{font:inherit;padding:.5rem;margin:.2rem}pre{white-space:pre-wrap;overflow-wrap:anywhere}img,video{max-width:100%}section{margin:1rem 0}')+'</style><script>('+packagePanelClient.toString()+')();<'+ '/script>'+packageText(r.payload);
  packagePanels.set(r.id,{window:win,session});win.element.querySelector('[data-frame-area]').append(frame);
}

// Capability-checked shared storage. The panel never receives a host file handle.
const panelFileLimit=16*1024*1024;
let panelStorage=null,panelWrites=Promise.resolve();
function panelPath(p){
  if(typeof p!=='string'||p.length>512||!p.startsWith('/shared/')||
    p.slice(8).split('/').some(s=>!s||s.length>180||s==='.'||s==='..'||/[\x00-\x1f\\:\u202a-\u202e\u2066-\u2069]/.test(s)))throw Error('נתיב לא חוקי בתיקייה המשותפת');
  return p;
}
function panelIndex(){
  return [...GLOBAL_SHARED_VFS].filter(([p])=>p==='/shared'||p.startsWith('/shared/'))
    .map(([path,n])=>({path,kind:n.kind,bytes:n.data?.length||0,mtime:n.mtime||0}));
}
function panelDB(){
  if(!panelStorage)panelStorage=new Promise((resolve,reject)=>{
    const q=indexedDB.open('wasmos.shared.v1',1);
    q.onupgradeneeded=()=>q.result.createObjectStore('entries');
    q.onerror=()=>reject(q.error);q.onsuccess=()=>resolve(q.result);
  }).catch(e=>{panelStorage=null;throw e;});
  return panelStorage;
}
async function restorePanelFiles(){
  const db=await panelDB();
  await new Promise((resolve,reject)=>{
    const tx=db.transaction('entries'),q=tx.objectStore('entries').openCursor();
    q.onsuccess=()=>{const c=q.result;if(!c)return;
      const p=panelPath(c.key),n=c.value;
      if(!GLOBAL_SHARED_VFS.has(p))GLOBAL_SHARED_VFS.set(p,n);
      c.continue();
    };tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
}
function panelStorageCall(v,requireCap,live){
  const read=v.action==='read';
  requireCap(read?'files.read':'files.write');
  if(v.action!=='write')requireCap('files');
  const path=panelPath(v.path);
  const operation=async()=>{
    const db=await panelDB(),fs=GLOBAL_SHARED_VFS,n=fs.get(path);
    if(!live())throw Error('Closed');
    if(read){
      if(n?.kind!=='file'||n.data.length>panelFileLimit)throw Error('אין קובץ זמין לקריאה עד 16 MiB');
      return {data:n.data.slice(),mtime:n.mtime};
    }
    if(v.action!=='write'&&v.action!=='mkdir'&&!n)throw Error('הפריט אינו קיים');
    if(fs.get(path.slice(0,path.lastIndexOf('/')))?.kind!=='dir')throw Error('תיקייה לא קיימת');
    const changes=new Map();
    if(v.action==='write'||v.action==='mkdir'){
      if(n){
        requireCap('files.read');
        if(n.kind!=='file'||v.action!=='write'||v.replace!==true)throw Error('השם כבר קיים');
        if(n.mtime!==v.mtime)throw Error('הקובץ השתנה מאז הפתיחה. יש לפתוח מחדש');
      }
      if(v.action==='write'&&(!(v.data instanceof Uint8Array)||v.data.length>panelFileLimit))throw Error('גודל הקובץ מוגבל ל־16 MiB');
      const mtime=Math.max(Date.now(),(n?.mtime||0)+1);
      changes.set(path,v.action==='mkdir'?{kind:'dir',mtime}:{kind:'file',data:v.data,mtime});
    }else{
      requireCap('files.read');
      if(v.mtime!==n.mtime)throw Error('הפריט השתנה. יש לרענן');
      const paths=[path,...[...fs.keys()].filter(k=>k.startsWith(path+'/'))];
      if(v.action==='delete'){
        if(paths.length>1)throw Error('ניתן למחוק רק תיקייה ריקה');
        if(!confirm('למחוק לצמיתות את '+path+'?'))return false;
        changes.set(path,null);
      }else if(v.action==='rename'){
        const dest=panelPath(v.to);
        if(dest.slice(0,dest.lastIndexOf('/'))!==path.slice(0,path.lastIndexOf('/')))throw Error('נדרש שם באותה תיקייה');
        for(const old of paths){
          const target=panelPath(dest+old.slice(path.length));if(fs.has(target))throw Error('השם כבר קיים');
          changes.set(old,null);changes.set(target,fs.get(old));
        }
      }else throw Error('Unknown storage action');
    }
    let bytes=0,items=0;
    for(const [p,obj] of fs)if(p.startsWith('/shared/')&&!changes.has(p)){bytes+=obj.data?.length||0;items++;}
    for(const obj of changes.values())if(obj){bytes+=obj.data?.length||0;items++;}
    if((v.action==='write'||v.action==='mkdir')&&(bytes>128*1024*1024||items>4096))throw Error('אין מקום פנוי (128 MiB, עד 4096 פריטים)');
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('entries','readwrite'),store=tx.objectStore('entries');
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      for(const [p,item] of changes)item?store.put(item,p):store.delete(p);
    });
    for(const [p,item] of changes)item?fs.set(p,item):fs.delete(p);
    return {mtime:changes.get(path)?.mtime||0};
  };
  const job=panelWrites.then(operation);panelWrites=job.catch(()=>{});return job;
}

function panelExport(v){
  if(!(v?.data instanceof Uint8Array)||v.data.length>panelFileLimit)throw Error('Export limit: 16 MiB');
  const name=String(v.name||'download').replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'_').slice(0,180);
  if(!confirm('לייצא את '+name+' להורדות במכשיר?'))return false;
  const a=document.createElement('a');a.download=name;
  const url=URL.createObjectURL(new Blob([v.data],{type:'application/octet-stream'}));
  a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);return true;
}
async function panelManage(r,v,requireCap){
  const {action,id}=v;
  requireCap(action==='open'||action==='extras'?'launch':'manage');
  if(action==='extras'){await browseRepoExtras();return true;}
  if(id===r.id)throw Error('לא ניתן לשנות את היישום הנוכחי');
  const record=packageManager.records.get(id),tab=fileTabs.find(t=>t.osAppId===id);
  const panel=packagePanels.get(id),runtime=tab&&sessionByTab.get(tab.id);
  const name=record?.name||tab?.name;
  if(!name)throw Error('היישום לא נמצא');
  if(action==='open'){
    if(!record)throw Error('רק יישומים מהקטלוג ניתנים להפעלה כאן');
    if(!panel&&!runtime?.running&&!confirm(r.name+' מבקש להפעיל את '+name+'. להמשיך?'))return false;
    await openRepoPackage(id);return true;
  }
  if(!runtime?.running&&!panel)throw Error('היישום אינו פועל');
  if(action==='remove'&&tab?.osManifest?.kind==='microservice'){
    if(officialTabs.has(tab.id))return removeRepoPackage(officialTabs.get(tab.id).id);
    uninstallMicroserviceWithImpact(runtime);return !fileTabs.includes(tab);
  }
  if(action!=='stop'&&action!=='restart')throw Error('פעולה לא נתמכת');
  if(action==='restart'&&!record)throw Error('הפעלה מחדש זמינה רק ליישומים מהקטלוג');
  if(!confirm((action==='restart'?'להפעיל מחדש':'לעצור')+' את '+name+' ואת השירותים שלו? שינויים שלא נשמרו יאבדו.'))return false;
  if(panel)panel.window.close();else runtime.stop('user requested stop');
  if(action==='restart')await openRepoPackage(id);
  return true;
}
function panelRPC(session){
  const pending=new Map(),fabric=GLOBAL_APP_SERVICE_FABRIC;
  function event(method,[id,code]){
    const entry=pending.get(id),q=fabric.requests.get(id);
    if(!entry||!q||q.requester!==session)return;
    if(method==='serviceChunk'){
      // These clients consume a final JSON response. Drain interim events.
      q.chunks.length=0;q.chunkBytes=0;return;
    }
    if(method!=='serviceResponse')return;
    clearTimeout(entry.timer);pending.delete(id);fabric.release(session,id);
    if(q.state!==SERVICE_STATE.COMPLETE)return entry.reject(Error('הבקשה הופסקה · '+code));
    if(q.response.length>1024*1024)return entry.reject(Error('Response exceeds 1 MiB'));
    try{
      const raw=packageText(q.response);let body=raw;try{body=JSON.parse(raw);}catch{}
      entry.resolve({status:q.statusCode,body,elapsed:Math.round(performance.now()-q.created)});
    }catch(e){entry.reject(e);}
  }
  function cancel(key){
    for(const [id,entry] of pending)if(entry.key===key)return !!fabric.cancel(session,id);
    return false;
  }

  function invoke({id,method,payload={},key='default'}){
    const provider=fabric.services.get(id);
    if(!provider?.session.running||!OS_SERVICE_CONTRACTS.authorize(session,provider))throw Error('ספק לא זמין או חסום');
    if(typeof method!=='string'||!/^[a-zA-Z][\w.-]{0,79}$/.test(method))throw Error('שם פעולה לא תקין');
    if(pending.size>=4||[...pending.values()].some(x=>x.key===key))throw Error('בקשה כבר מתבצעת');
    const body=osUtf8(JSON.stringify(payload)),name=osUtf8(method);
    if(body.length>65536)throw Error('הבקשה גדולה מ־64 KiB');
    const contract=OS_SERVICE_CONTRACTS.contractFor(id);
    if(contract?.methods?.length&&!OS_SERVICE_CONTRACTS.methodContract(provider,name))throw Error('פעולה לא מוצהרת');
    if(!OS_SERVICE_CONTRACTS.validateRequest(provider,name,body).ok)throw Error('בקשה לא תקינה');
    if(!confirm(session.tab.name+' → '+provider.session.tab.name+'\n'+provider.name+' · '+method+'\n'+body.length+' bytes\nלאשר את הקריאה לשירות?'))throw Error('הקריאה בוטלה');
    const request=fabric.requestProvider(session,id,name,body,120000);
    if(request<=0)throw Error('הספק דחה את הבקשה');
    return new Promise((resolve,reject)=>pending.set(request,{key,resolve,reject,timer:setTimeout(()=>fabric.cancel(session,request),121000)}));
  }
  return {invoke,cancel,event};
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {IDBFactory} from 'fake-indexeddb';

const source=await readFile('host/panel-ops.js','utf8');
function createStore(db=new IDBFactory()){
  const fs=new Map([['/shared',{kind:'dir'}],['/appdata/private',{kind:'file',data:Uint8Array.of(88)}]]);
  const env={GLOBAL_SHARED_VFS:fs,indexedDB:db,Uint8Array,confirm:()=>false};
  const api=runInNewContext(source+'\n;({panelIndex,panelStorageCall,restorePanelFiles})',env);
  async function call(action,path,opts={},grants=['files','files.read','files.write']){
    return api.panelStorageCall({action,path,...opts},c=>{if(!grants.includes(c))throw Error('Denied '+c);},()=>true);
  }
  return {api,db,call,env,fs};
}
test('shared panel writes: separate grants, checked names, no accidental replacement',async()=>{
  const {call,api}=createStore(),data=Uint8Array.of(1,2,3);
  for(const path of ['/shared','/shared/','/shared//x','/shared/..','/shared/./x','/shared/x\\y','/shared/\u202eexe','/shared2/test','/appdata/private']){
    await assert.rejects(call('write',path,{data}));
  }
  const p='/shared/pic.jpg';
  const {mtime}=await call('write',p,{data},['files.write']);
  await assert.rejects(call('write',p,{data,replace:true,mtime},['files.write']),/Denied/);
  await assert.rejects(call('read',p,{},['files']),/Denied/);
  await assert.rejects(call('write',p,{data}));
  await assert.rejects(call('write',p,{data,replace:true,mtime:mtime-1}));
  await assert.rejects(call('write',p,{data:new Uint8Array(16777217),replace:true,mtime}));
  assert.deepEqual((await call('read',p)).data,data);
  assert.equal(api.panelIndex().some(n=>n.path.startsWith('/appdata')),false);
});
test('shared directory rename, binary round trip, cancellation, stale writes, reload and confirmed delete',async()=>{
  const {db,call}=createStore(),dir='/shared/מסמכים',path=dir+'/test.bin',to='/shared/archive',next=to+'/test.bin',data=Uint8Array.of(0,128,255);
  const parent=await call('mkdir',dir);const file=await call('write',path,{data});
  await assert.rejects(call('delete',dir,parent));
  await call('rename',dir,{...parent,to});
  const b=createStore(db);await b.api.restorePanelFiles();
  assert.equal(b.fs.has(path),false);assert.deepEqual((await b.call('read',next)).data,data);
  assert.equal(await b.call('delete',next,file),false);
  const outcomes=await Promise.allSettled([1,2].map(n=>b.call('write',next,{data:Uint8Array.of(n),replace:true,...file})));
  assert.deepEqual(outcomes.map(o=>o.status),['fulfilled','rejected']);
  b.env.confirm=()=>true;await b.call('delete',next,outcomes[0].value);await b.call('delete',to,parent);
  const c=createStore(db);await c.api.restorePanelFiles();
  assert.equal(c.fs.has(next),false);assert.equal(c.fs.has(to),false);
});

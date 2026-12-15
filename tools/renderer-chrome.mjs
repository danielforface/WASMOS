// The probe exists only in this test's in-memory copy of the generated shell.
// Run the real preload/commit pipeline; substitute only the loopback IPC carrier.
import {chromium} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import assert from 'node:assert/strict';
const origin='http://127.0.0.1:4173',partition='http://o-test.localhost:37121';
const shell=(await readFile('dist/shell/index.html','utf8')).replace('const GLOBAL_WEB_RENDERER={','const GLOBAL_WEB_RENDERER=window.testRenderer={');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true});
try{
 for(const native of [false,true]){
  const page=await browser.newPage(),unexpected=[],errors=[],requests=[];
  page.on('pageerror',e=>errors.push(e.message));
  const files=new Map();
  await page.exposeFunction('registerFixture',({html,initialAssets,token})=>{
    const base=partition+'/__wasmos__/'+token+'/',doc=base+'document/index.html';
    files.set(doc,{contentType:'text/html',body:html.replaceAll('wasmos-asset:'+token+'/',base+'asset/')});
    initialAssets.forEach(({mime,data},i)=>files.set(base+'asset/p-'+i,{contentType:mime,body:Buffer.from(data,'base64')}));
    return doc;
  });
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(files.has(u.href)){requests.push(u.pathname);return route.fulfill(files.get(u.href));}
    if(u.origin===origin&&u.pathname==='/')return route.fulfill({contentType:'text/html',body:shell});
    if(u.origin===origin&&u.pathname.startsWith('/vendor/')){
      const file='dist/shell'+u.pathname;
      try{return route.fulfill({contentType:({'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.wasm':'application/wasm'})[extname(file)]||'application/octet-stream',body:await readFile(file)});}catch{}
    }
    unexpected.push(u.href);return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(native=>{
    if(native)globalThis.__TAURI__={core:{invoke:async(op,args)=>{
      if(op==='renderer_origin_publish')return registerFixture(args);
      if(op!=='renderer_origin_remove')throw Error('Unexpected native access: '+op);
    }}};
    const c=document.createElement('canvas');document.body.appendChild(c);
    const session={canvas:c,running:false},r=globalThis.testRenderer;
    const doc='<link rel="stylesheet" href="/app.css"><div id="demo"></div><img src="/mark.svg"><script type="module" src="/index.js"></script>';
    const id=r.create(session,1,'https://example.org/',doc,0,0,320,240,320,240);
    const asset=(path,type,content,kind)=>r.resource(session,id,path,type,new TextEncoder().encode(content),kind);
    asset('/app.css','text/css','#demo{color:rgb(16, 32, 48);display:grid}',1);
    asset('/mark.svg','image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg" width="13" height="7"><rect width="13" height="7"/></svg>',3);
    asset('/index.js','text/javascript',"import {msg} from './dep.js';document.querySelector('#demo').textContent=msg;",2);
    asset('/dep.js','text/javascript',"export const msg='מודול';",2);
    if(r.commit(session,id)!==1)throw Error('commit failed');
    globalThis.releaseFixture=()=>r.destroy(session,id);
  },native);
  const frame=page.frameLocator('iframe[aria-label="WASM-owned web renderer"]');
  await frame.locator('#demo').waitFor({state:'attached',timeout:7000});
  const result=await frame.locator('#demo').evaluate(async el=>{
    await document.querySelector('img').decode();
    let denied=false;try{void parent.document;}catch{denied=true;}
    return {text:el.textContent,color:getComputedStyle(el).color,width:document.querySelector('img').naturalWidth,denied,
      routed:RTCPeerConnection.name==='RTCPeerConnection'&&!String(RTCPeerConnection).includes('[native code]'),socket:WebSocket.name};
  });
  assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  assert.deepEqual(result,{text:'מודול',color:'rgb(16, 32, 48)',width:13,denied:true,routed:native,socket:'RoutedWebSocket'});
  if(native)assert.equal(requests.length,4);
  await page.evaluate(()=>releaseFixture());await page.close();
  console.log((native?'Loopback fixture':'Opaque fallback')+': real CSS, SVG, module import and sandbox verified');
 }
}finally{await browser.close();}

// Browser module + real Chromium. Replace the Tauri IPC and upstream
// server bytes, not the browser's event loop, scheduler, CORS or DOM APIs.
import {chromium} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import asc from 'assemblyscript/asc';
const origin='http://127.0.0.1:37121', partition='http://o-test.localhost:37121';
const shell=(await readFile('dist/shell/index.html','utf8')).replace('const GLOBAL_WEB_RENDERER={','const GLOBAL_WEB_RENDERER=window.testRenderer={');
const app=await readFile('build/apps/browser.ts','utf8');
const test=await asc.compileString(app+String.raw`
let buf=new Uint8Array(2*1024*1024);
export function ptr():usize{return buf.dataStart;}
export function renderSSR(n:i32):void{
 let t=new BrowserTab();t.id=1;t.url="https://app.test/start";tabs.push(t);
 parseHtmlDocument(t,String.UTF8.decodeUnsafe(buf.dataStart,n));t.state=PAGE_READY;
}
export function demand():string{return resourceRequests.length?resourceRequests[0].url:"";}
export function deliver(code:i32,n:i32,len:i32):void{
 let req=resourceRequests[0];req.statusCode=code;
 req.responseHeaders=String.UTF8.decodeUnsafe(buf.dataStart,n);
 req.contentType=headerValue(req.responseHeaders,"content-type");
 req.body=buf.slice(n,n+len);
 finalizeDecodedResponse(req);
}
`,{runtime:'incremental'});
if(test.error)throw Error(test.stderr.toString());
const binary=Buffer.from(test.binary).toString('base64');
const picture='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16"><rect width="32" height="16" fill="green"/></svg>').toString('base64');
const html=`<!doctype html><html><head><title>SSR</title>
<link rel="stylesheet" href="/_next/static/css/site.css?v=3">
<link rel="preload" as="script" href="/runtime.js">
<script type="importmap">{"imports":{"ui":"/ui/entry.mjs"}}</script>
<script src="/runtime.js" defer></script><script type="module">import 'ui'</script>
</head><body>
<header><img id="logo" src="${picture}"><button id="menu">Open</button><nav>links</nav></header>
<main><h1>Your Vision</h1><section id="reviews">Loading reviews…</section><custom-icons></custom-icons>
<canvas id="bitmap"></canvas><img id="responsive" srcset="/one.svg 1x, /two.svg 2x"></main>
</body></html>`;
const js=body=>['text/javascript',body];
const svg=['image/svg+xml',Buffer.from(picture.split(',')[1],'base64').toString()];
const files={
 '/_next/static/css/site.css?v=3':['text/css','@import "./base.css" layer(layout); main{background-image:url(/bg.svg)} h1{font:300 48px/1 system-ui} nav{display:none} nav.visible{display:block}'],
 '/_next/static/css/base.css':['text/css','@import url(/layout.css); main {max-width:720px;margin:auto;justify-items:center}'],
 '/layout.css':['text/css','main {display:grid}@media(max-width:540px){body main h1{font-size:28px !important}}'],
 '/bg.svg':svg,'/one.svg':svg,'/two.svg':svg,'/late.svg':svg,
 '/runtime.js':js(`
  window.beforeDOM = document.readyState !== 'complete';
  document.addEventListener('DOMContentLoaded',()=>{window.didMount=true});
  document.getElementById('menu').onclick=()=>document.querySelector('nav').classList.toggle('visible');
  const s=document.createElement('script');s.src='/chunks/lazy.js';document.head.appendChild(s);
  const style=document.createElement('link');style.rel='stylesheet';style.href='/late.css';document.head.append(style);
  const img=new Image();img.id="lazy";img.src='/late.svg';document.body.append(img);
  const w=new Worker('/worker.js');w.onmessage=e=>{window.workerValue=e.data;w.terminate()};
  document.querySelector('canvas').getContext('2d').fillRect(0,0,3,3);
 `),
 '/late.css':['text/css','#reviews{display:flex; gap:12px}'],
 '/worker.js':js('postMessage(42)'),
 '/chunks/lazy.js':js(`
   const x = new XMLHttpRequest(); x.open('GET','/api/meta'); x.responseType='json';
   x.onload=()=>window.xhr=x.response.answer+'-'+x.getResponseHeader('x-marker');
   x.send();
   fetch('/empty').then(async r=>window.empty=r.status===204&&(await r.text())==='');
   fetch('/api/reviews').then(async r=>{
     if(r.headers.has('set-cookie'))throw Error('unfiltered cookie');
     document.querySelector('#reviews').replaceChildren(...(await r.json()).map(name=>{
       const node=document.createElement('article');node.textContent=name;return node;
     }));
   });
 `),
 '/api/meta':['application/json','{"answer":42}'],
 '/api/reviews':['application/json','["א","ב","ג"]'],
 '/empty':['text/plain','',204],
 '/ui/entry.mjs':js(`import{label}from"./label.mjs";const part='icons';
    const v=await import('./'+part+'.mjs');v.install(label);`),
 '/ui/label.mjs':js('export const label="ready"'),
 '/ui/icons.mjs':js(`export function install(label){customElements.define('custom-icons',class extends HTMLElement{
  connectedCallback(){const root=this.attachShadow({mode:'open'});root.innerHTML='<span>'+label+'</span>';
   const sheet=new CSSStyleSheet();sheet.replaceSync("span{color:rgb(0,128,0)}");root.adoptedStyleSheets=[sheet]}})}`)
};
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true});
const pending=new Map(), seen=[], unexpected=[], errors=[];
let page,doc,content,seq=1;
const bridge=createServer((req,res)=>{
  if(req.headers.host==='127.0.0.1:37121' && req.url==='/'){
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end(shell);return;
  }
  if(req.url===doc) {
    res.writeHead(200,{'content-type':'text/html; charset=utf-8',
      'content-security-policy':"default-src 'none'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri http: https:",
      'referrer-policy':'no-referrer'});res.end(content);return;
  }
  const m=/^\/__wasmos__\/([^/]+)\/r\/(.+)$/.exec(req.url),destination=req.headers['sec-fetch-dest'];
  if (!m||req.headers['sec-fetch-site']!=='same-origin'||!['script','style','image','worker','font'].includes(destination)){
    unexpected.push([req.url,req.headers['sec-fetch-site'],destination]);res.writeHead(421);res.end();return;
  }
  const id=seq++;
  pending.set(id,res);
  page.evaluate(payload=>window.listener({payload}),{token:m[1],route:m[2],id,destination}).catch(e=>errors.push(e.message));
});
async function inspect(frame) {
  await frame.waitForFunction(()=>document.querySelectorAll('article').length===3 &&
    document.querySelector('custom-icons')?.shadowRoot && window.workerValue===42 && window.empty && window.xhr &&
    document.querySelector('#lazy')?.naturalWidth && getComputedStyle(document.querySelector('#reviews')).gap==='12px',null,{timeout:6500});
  const layout=await frame.evaluate(()=>{
    const h=document.querySelector('h1'), icons=document.querySelector('custom-icons').shadowRoot.firstChild;
    const r=h.getBoundingClientRect();
    const nav=document.querySelector('nav'),before=getComputedStyle(nav).display;
    document.querySelector('button').click();
    return {font:getComputedStyle(h).fontSize,weight:getComputedStyle(h).fontWeight,center:r.x+r.width/2,
      top:r.top, width:innerWidth, display:getComputedStyle(document.querySelector('main')).display,
      before,after:getComputedStyle(nav).display,logo:document.querySelector('#logo').naturalWidth,
      responsive:document.querySelector('#responsive').naturalWidth,icons:icons.textContent,
      color:getComputedStyle(icons).color, xhr:window.xhr, mounted:window.didMount&&window.beforeDOM,
      reviews:document.querySelector('section').textContent,canvas:document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[3]};
  });
  return layout;
}
try{
  const reference=page=await browser.newPage({viewport:{width:960,height:600}});
  reference.on('pageerror',e=>errors.push(e.message));
  reference.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,240))});
  await reference.route('**/*',route=>{
    const u=new URL(route.request().url()),[mime,body,status=200]=u.pathname==='/start'?['text/html',html]:files[u.pathname+u.search]||['text/plain','',404];
    if(status===404)console.log('missing',u.href);
    return route.fulfill({status,body,headers:{'content-type':mime+'; charset=utf-8','x-marker':'ok'}});
  });
  await reference.goto('https://app.test/start');
  const expected=await inspect(reference);
  await reference.setViewportSize({width:390,height:600});
  const mobile=await reference.locator('h1').evaluate(h=>[innerWidth,getComputedStyle(h).fontSize,h.getBoundingClientRect().x]);
  assert.deepEqual(mobile.slice(0,2),[390,'28px']);
  assert.ok(Math.abs(expected.center-480)<0.1);assert.equal(expected.before,'none');assert.equal(expected.mounted,true);
  await reference.close();
  bridge.listen(37121,'127.0.0.1');
  await once(bridge,'listening');
  page=await browser.newPage();
  page.on('console',m=>{if(m.type()==='error'||m.type()==='warning')console.error(m.text().slice(0,200))});
  page.on('requestfailed',r=>console.error(r.url().slice(0,150),r.failure()));
  page.on('pageerror',e=>errors.push(e.message));
  await page.exposeFunction('callNative',(op,args)=>{
    if(op==='renderer_origin_publish'){
      doc='/__wasmos__/'+args.token+'/document/index.html';
      content=args.html.replaceAll('wasmos-local:'+args.token,partition);
      return partition+doc;
    }
    if(op==='renderer_resource_reply'){
      const res=pending.get(args.id);pending.delete(args.id);
      res.writeHead(args.status,{'content-type':args.mime,'x-content-type-options':'nosniff'});
      res.end(Buffer.from(args.data,'base64'));return;
    }
    if(op!=='renderer_origin_remove')throw Error('Unsupported IPC '+op);
  });
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin===partition)return route.continue();
    if(u.origin===origin&&u.pathname==='/')return route.continue();
    if(u.origin===origin&&u.pathname.startsWith('/vendor/')){
      try{return route.fulfill({contentType:({'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.wasm':'application/wasm'})[extname(u.pathname)]||'application/octet-stream',body:await readFile('dist/shell'+u.pathname)});}catch{}
    }
    unexpected.push(u.href);return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(async ({binary,html,files})=>{
    globalThis.__TAURI__={core:{invoke:callNative},event:{listen:async(name,listener)=>{window.listener=listener;}}};
    const r=window.testRenderer,c=document.createElement('canvas');
    c.width=960;c.height=600;c.style.cssText='width:960px;height:600px';
    document.body.appendChild(c);
    let e;
    const bytes=(p,n)=>new Uint8Array(e.memory.buffer,p,n);
    const str=(p,n)=>new TextDecoder().decode(bytes(p,n));
    const enc=s=>new TextEncoder().encode(s);
    const session={canvas:c,running:true,safeCall:(name,args)=>e[name](...args),
      writeBytes(p,b){bytes(p,b.length).set(b);return b.length;}};
    window.seen=[];window.logs=[];
    const emit=r.emit.bind(r);
    r.emit=(rec,data)=>{logs.push([data.type,data.message||data.url]);return emit(rec,data);};
    const mod=await WebAssembly.compile(Uint8Array.from(atob(binary),ch=>ch.charCodeAt(0)));
    const host={};
    for(const i of WebAssembly.Module.imports(mod))if(i.module==='host')host[i.name]=()=>0;
    let seq=0;
    Object.assign(host,{
      net_transport_capabilities:()=>29,crypto_capabilities:()=>31,crypto_p256_generate:()=>++seq,
      tcp_connect:()=>++seq,now_ms:()=>performance.now(),
      web_renderer_capabilities:()=>1,
      web_renderer_create:(owner,up,ul,hp,hl)=>r.create(session,owner,str(up,ul),str(hp,hl),0,0,960,600,960,600),
      web_renderer_commit:id=>r.commit(session,id),
      web_renderer_event_size:id=>r.size(session,id),
      web_renderer_event_read:(...a)=>r.read(session,...a),
      web_renderer_request_body_size:(...a)=>r.requestBodySize(session,...a),
      web_renderer_request_body_read:(...a)=>r.requestBodyRead(session,...a),
      web_renderer_fetch_respond:(id,req,status,mp,ml,p,n)=>r.fetchRespond(session,id,req,status,str(mp,ml),bytes(p,n))
    });
    e=new WebAssembly.Instance(mod,{host,env:{abort(){throw Error('app abort');}}}).exports;
    window.liveMetrics=()=>[e.browserDebugDomNodes(),e.browserDebugCssRules(),e.browserDebugScriptCount()];
    const ptr=e.ptr(),doc=enc(html);bytes(ptr,doc.length).set(doc);e.renderSSR(doc.length);
    window.pump=setInterval(()=>{
      const p=e.demand();
      const raw=new TextDecoder('utf-16le').decode(bytes(p,new DataView(e.memory.buffer).getUint32(p-4,true)));
      if(!raw)return;
      seen.push(raw);
      const u=new URL(raw),key=u.pathname+u.search;
      const [mime,body,status=200]=files[key]||['text/plain','',404];
      const headers=enc('HTTP/2 '+status+'\r\ncontent-type: '+mime+'\r\nx-marker: ok\r\nset-cookie: test=1\r\n\r\n');
      const buf=enc(body);
      bytes(ptr,headers.length).set(headers);bytes(ptr+headers.length,buf.length).set(buf);
      e.deliver(status,headers.length,buf.length);
    },5);
  },{binary,html,files});
  await page.waitForFunction(()=>document.querySelector('iframe[aria-label="WASM-owned web renderer"]')?.src);
  const frame=await (await page.locator('iframe[aria-label="WASM-owned web renderer"]').elementHandle()).contentFrame();
  await frame.waitForURL(partition+'/start',{timeout:5000,waitUntil:'commit'});
  const actual=await inspect(frame);
  assert.deepEqual(actual,expected);
  await page.waitForFunction(()=>{const [nodes,rules,scripts]=window.liveMetrics();return nodes>=10&&rules>=2&&scripts>=3;},null,{timeout:3000});
  await page.locator('iframe[aria-label="WASM-owned web renderer"]').evaluate(el=>el.style.width='390px');
  await frame.waitForFunction(()=>innerWidth===390);
  assert.deepEqual(await frame.locator('h1').evaluate(h=>[innerWidth,getComputedStyle(h).fontSize,h.getBoundingClientRect().x]),mobile);
  const spa=await frame.evaluate(async()=>{
    history.pushState({},'', '/products/42');
    const blocked=await fetch('https://other.test/api/reviews').then(()=>false,()=>true);
    return [location.pathname,document.baseURI,blocked,typeof window.__TAURI__];
  });
  assert.deepEqual(spa,['/products/42','https://app.test/products/42',true,'undefined']);
  seen.push(...await page.evaluate(()=>{clearInterval(pump);return seen;}));
  assert.ok(seen.includes('https://app.test/bg.svg'));
  assert.ok(seen.includes('https://app.test/_next/static/css/base.css'));
  assert.equal(pending.size,0);assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
  console.log('Chromium reference and WASM renderer match:',actual,'small viewport:',mobile,'requests:',seen.length);
}catch(err){
  console.error('frames',page?.frames().map(f=>f.url()),JSON.stringify(await page?.evaluate(()=>window.logs?.slice(-32) || [])).slice(0,1800));
  console.error({errors,unexpected,logs:await page?.evaluate(()=>[window.logs?.slice(-35),window.seen?.slice(-25),document.querySelector('section')?.textContent?.slice(0,70),window.xhr,window.empty,window.workerValue,document.querySelector('custom-icons')?.shadowRoot?.textContent])});
  throw err;
}finally{
  for(const res of pending.values())res.destroy();
  bridge.close();bridge.closeAllConnections();await browser.close();
}

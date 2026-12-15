// Pure URL functions are also serialized into the isolated document. The
// routable path keeps directory structure so the JS module loader, not a
// JS regex, owns relative imports, cycles, TLA, caching and evaluation order.
export function resourcePaths(page, local, token) {
  const root = '/__wasmos__/' + token + '/r/';
  const prefix = local + root;
  const target = new URL(page);
  function upstream(input, base = page) {
    const url = new URL(input, base);
    if (url.origin !== local) return url;
    if (url.pathname.startsWith(root)) return decode(url.href.slice(prefix.length));
    return new URL(target.origin + url.pathname + url.search + url.hash);
  }
  function decode(raw) {
    const parts = /^(https?)\/([^/?#]+)(\/.*)$/.exec(raw);
    if (!parts) throw new TypeError('Bad resource path');
    const url = new URL(parts[1] + '://' + parts[2] + parts[3]);
    if (url.hostname.endsWith('.localhost') || url.origin === local || url.host !== parts[2] ||
        url.username || url.password || (target.protocol === 'https:' && url.protocol !== 'https:'))
      throw new TypeError('Blocked resource origin');
    return url;
  }
  function asset(value, base = page) {
    const raw = String(value).trim();
    if (!raw || /^(?:#|data:|blob:|about:)/i.test(raw) || raw.startsWith(prefix)) return value;
    try {
      const url = upstream(raw, base);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password) return 'about:blank';
      return prefix + url.protocol.slice(0,-1) + '/' + url.host + url.pathname + url.search + url.hash;
    } catch { return 'about:blank'; }
  }
  function srcset(value, base) {
    // A data URI contains a comma. Read non-space URL tokens before descriptors.
    return String(value).replace(/(^|,)(\s*)([^\s,]\S*?)(?=(?:,+\s|,+$|\s|$))([^,]*)/g,
      (_, sep, ws, url, descriptor) => sep + ws + asset(url, base) + descriptor);
  }
  function css(value, base) {
    // Keep comments, strings, data: bytes, SVG fragment identifiers, and
    // import layer/media qualifiers intact. Never replace CSS declarations.
    return String(value).replace(
      /\/\*[\s\S]*?\*\/|(@import\s+(?=["'])|url\(\s*)(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^'"\s)][^)]*?)(?=\s*\)))|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi,
      (full, start, double, single, bare) => {
        if (!start || (bare && start[0] === '@')) return full;
        const raw = double ?? single ?? bare;
        const rewritten = asset(raw.replace(/\\(["'() ])/g, '$1'), base);
        return rewritten === raw ? full : start + JSON.stringify(rewritten);
      });
  }
  function attr(name, key, value, base) {
    if (key === 'style') return css(value, base);
    if (key === 'srcset' || key === 'imagesrcset') return srcset(value, base);
    if ((key === 'src' && /^(?:script|img|source|input|audio|video|track)$/.test(name)) ||
        (key === 'href' && /^(?:link|image|use)$/.test(name)) ||
        (key === 'xlink:href' && /^(?:image|use)$/.test(name)) ||
        key === 'poster' || key === 'background') return asset(value, base);
    return value;
  }
  return { asset, css, attr, upstream, decode, prefix };
}

function installDocumentRuntime(paths, page, base, fixedBase, send, routedFetch) {
  const site = new URL(page);
  const original = {
    pushState: history.pushState.bind(history), replaceState: history.replaceState.bind(history)
  };
  const localPath = u => location.origin + u.pathname + u.search + u.hash;
  const logical = () => site.origin + location.pathname + location.search + location.hash;
  original.replaceState(history.state, '', localPath(site));
  function changed() {
    if (!fixedBase) {
      base = logical();
      const tag = document.querySelector('base');
      if (tag) tag.href = base;
    }
    send('history', {url: logical(), message: document.title});
  }
  for (const name of Object.keys(original)) {
    history[name] = function(state, unused, input) {
      const url = input == null ? new URL(logical()) : paths.upstream(input, base);
      if (url.origin !== site.origin) throw new DOMException('Cross-origin history change','SecurityError');
      original[name](state, unused, localPath(url));
      changed();
    };
  }
  addEventListener('popstate', changed);
  addEventListener('hashchange', changed);
  function navigate(input) {
    const url = paths.upstream(input, base);
    if (!/^https?:$/.test(url.protocol)) return;
    if (url.hash && url.href.split('#')[0] === logical().split('#')[0]) {
      location.hash = url.hash;
    } else send('navigate', {url:url.href,method:'GET'});
  }
  addEventListener('click', e => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = e.composedPath().find(el => el.matches?.('a[href],area[href]'));
    if (!a || a.hasAttribute('download')) return;
    e.preventDefault();
    navigate(a.getAttribute('href'));
  });
  addEventListener('submit', e => {
    if (e.defaultPrevented || e.target.method === 'dialog') return;
    e.preventDefault();
    const form = e.target, data = new FormData(form, e.submitter);
    const u = paths.upstream(form.getAttribute('action') || logical(), base);
    const method = form.method.toUpperCase();
    if (method === 'GET') { u.search = new URLSearchParams(data); navigate(u); return; }
    routedFetch(u.href,{method,body:form.enctype.startsWith('multipart/') ? data : new URLSearchParams(data)})
      .then(r=>form.dispatchEvent(new CustomEvent('wasmos-submit-response',{detail:r})))
      .catch(()=>form.dispatchEvent(new Event('error')));
  });
  window.open = input => { if (input) navigate(input); return null; };

  // Prepare nodes before insertion. Once a script has entered a live document
  // a mutation observer alone is too late for the native fetch algorithm.
  const set = Element.prototype.setAttribute;
  const adjust = (el,k,v) => paths.attr(el.localName,k.toLowerCase(),v,base);
  Element.prototype.setAttribute = function(name, value) {
    return set.call(this, name, adjust(this, String(name), value));
  };
  function rewrite(el) {
    if (!el || el.nodeType !== 1) return;
    if (el.localName === 'style') {
      const old = el.textContent, updated = paths.css(old, base);
      if (old !== updated) el.textContent = updated;
    }
    for (const a of Array.from(el.attributes)) {
      const value = adjust(el,a.name,a.value);
      if (value !== a.value) set.call(el,a.name,value);
    }
  }
  const selector = 'style,[src],[srcset],[imagesrcset],[poster],link[href],image,use,[style],[background]';
  function prepare(node) {
    if (!node?.querySelectorAll || node.isConnected) return;
    rewrite(node);
    node.querySelectorAll(selector).forEach(rewrite);
  }
  for (const [proto, names] of [
    [Node.prototype,['appendChild','insertBefore','replaceChild']],
    [Element.prototype,['append','prepend','replaceChildren','after','before','replaceWith']],
    [DocumentFragment.prototype,['append','prepend','replaceChildren']]
  ]) for (const name of names) {
    const native = proto[name];
    if (native) proto[name] = function(...args) {
      if (proto === Node.prototype) prepare(args[0]); else args.forEach(prepare);
      return native.apply(this,args);
    };
  }
  function setter(proto, key, map) {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    if (d?.configurable && d.set) Object.defineProperty(proto, key, {...d,
      set(value) { return d.set.call(this, map.call(this, value)); }
    });
  }
  for (const [ctr, keys] of [
    [HTMLScriptElement,['src']], [HTMLLinkElement,['href','imageSrcset']],
    [HTMLImageElement,['src','srcset']], [HTMLSourceElement,['src','srcset']],
    [HTMLMediaElement,['src']], [HTMLVideoElement,['poster']],
    [HTMLTrackElement,['src']], [HTMLInputElement,['src']]
  ]) for (const key of keys) setter(ctr.prototype,key,function(v){return adjust(this,key,v)});
  for (const k of ['cssText','background','backgroundImage','maskImage','cursor','listStyleImage']) {
    setter(CSSStyleDeclaration.prototype,k,v=>paths.css(v,base));
  }
  for (const [proto,names,index] of [
    [CSSStyleSheet.prototype,['insertRule','replaceSync','replace'],0],
    [CSSStyleDeclaration.prototype,['setProperty'],1]
  ]) for (const name of names) {
    const fn = proto[name];
    if (fn) proto[name] = function(...args) {
      if (typeof args[index] === 'string' && /url\(|@import/i.test(args[index]))
        args[index] = paths.css(args[index],base);
      return fn.apply(this,args);
    };
  }
  // Also cover parser-created descendants (innerHTML and shadow roots).
  const observer = new MutationObserver(records=>{
    for (const m of records) {
      if (m.target.localName === 'style') rewrite(m.target);
      for (const n of m.addedNodes) if (n.nodeType === 1 && n.isConnected) {
        rewrite(n);
        if (document.readyState !== 'loading') n.querySelectorAll(selector).forEach(rewrite);
      }
    }
  });
  observer.observe(document, {childList:true,subtree:true});
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function(init) {
    const root = attach.call(this,init);
    observer.observe(root,{subtree:true,childList:true});
    return root;
  };
  for (const name of ['Worker','SharedWorker']) if (globalThis[name]) {
    globalThis[name] = new Proxy(globalThis[name],{construct(C,args,target){
      const url = paths.upstream(args[0],base);
      if (url.protocol !== 'blob:') {
        if (url.origin !== site.origin) throw new DOMException('Cross-origin worker','SecurityError');
        args[0] = paths.asset(url.href);
      }
      return Reflect.construct(C,args,target);
    }});
  }
  addEventListener('error', e=>{
    const raw = e.target?.src || e.target?.href;
    if (raw && !String(raw).startsWith('data:')) {
      try { send('missing-resource',{url:paths.upstream(raw).href}); } catch {}
    }
  }, true);
  addEventListener('securitypolicyviolation',e=>send('error',{
    message:'CSP: '+e.effectiveDirective+' '+String(e.blockedURI).split('?')[0].slice(0,160)
  }));
  const metrics = type => send(type,{url:logical(),message:
    document.styleSheets.length+' stylesheets · '+document.scripts.length+' scripts · '+
    document.images.length+' images · '+Math.round(performance.now())+'ms'});
  function measure() {
    let rules=0,broken=0;
    for(const sheet of document.styleSheets)try{ rules+=sheet.cssRules.length; }catch{}
    for(const img of document.images)if(img.complete && !img.naturalWidth && img.currentSrc)broken++;
    send('render-metrics',{nodes:document.getElementsByTagName('*').length,
      sheets:document.styleSheets.length,rules,scripts:document.scripts.length,broken,
      viewport:innerWidth,elapsed:Math.round(performance.now())});
  }
  addEventListener('DOMContentLoaded',()=>{
    changed();
    if (document.head) new MutationObserver(()=> {
      if (document.title !== previousTitle) {
        previousTitle = document.title;
        send('history',{url:logical(),message:previousTitle});
      }
    }).observe(document.head,{childList:true,subtree:true,characterData:true});
    let previousTitle = document.title;
    metrics('dom-ready');
    measure();
  },{once:true});
  addEventListener('load',()=>{
    metrics('load'); measure();
    setTimeout(measure,1200); setTimeout(measure,5000);
  },{once:true});
  let resizeTimer;
  addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(measure,250)});
}

function installXHR(routedFetch) {
  class RoutedXHR extends EventTarget {
    constructor() {
      super();
      this.readyState = this.status = this.timeout = 0;
      this.responseType = this.statusText = this.responseText = this.responseURL = '';
      this.response = this.responseXML = null;
      this.withCredentials = false;
      this.upload = new EventTarget();
    }
    open(method,url,async=true) {
      if (!async) throw new DOMException('Blocking XHR is disabled','NotSupportedError');
      this._ac?.abort();
      this._method = String(method).toUpperCase();
      this._url = new URL(url,document.baseURI).href;
      this._headers = new Headers();
      this._ac = null;
      this._received = null;
      this._state(1);
    }
    _emit(name, init={}) {
      const event = new ProgressEvent(name,init);
      this.dispatchEvent(event);
      this['on'+name]?.(event);
    }
    _state(n) { this.readyState=n; this._emit('readystatechange'); }
    setRequestHeader(k,v) { this._headers.append(k,v); }
    getResponseHeader(k) { return this._received?.get(k) ?? null; }
    getAllResponseHeaders() {
      return Array.from(this._received || [],([k,v])=>k+': '+v+'\r\n').join('');
    }
    overrideMimeType(v) { this._mime=String(v); }
    abort() {
      if (this._ac) this._fail('abort');
      this.readyState=0;
    }
    _fail(name) {
      this._ac?.abort();
      this._ac=null;
      this.status=0;
      this.response=null;
      this._state(4);
      this._emit(name);
      this._emit('loadend');
    }
    send(body=null) {
      if (this.readyState!==1 || this._ac) throw new DOMException('Not opened','InvalidStateError');
      const ac = this._ac = new AbortController();
      this._emit('loadstart');
      const timer = this.timeout>0 && setTimeout(()=>{ if (ac===this._ac) this._fail('timeout'); },this.timeout);
      routedFetch(this._url,{method:this._method,headers:this._headers,body,signal:ac.signal,
          credentials:this.withCredentials?'include':'same-origin'}).then(async r=>{
        if (ac!==this._ac) return;
        this.status=r.status;
        this.statusText=r.statusText;
        this.responseURL=r.url;
        this._received=r.headers;
        this._state(2);
        const bytes=await r.arrayBuffer();
        if (ac!==this._ac) return;
        this._state(3);
        const mime=this._mime || r.headers.get('content-type') || '';
        const text=()=>new TextDecoder().decode(bytes);
        switch (this.responseType) {
          case 'blob': this.response=new Blob([bytes],{type:mime}); break;
          case 'arraybuffer': this.response=bytes; break;
          case 'json': try { this.response=JSON.parse(text()); } catch { this.response=null; } break;
          case 'document':
            this.response=this.responseXML=new DOMParser().parseFromString(text(),mime.includes('html')?'text/html':'application/xml');
            break;
          default: this.response=this.responseText=text();
        }
        const progress={loaded:bytes.byteLength,total:bytes.byteLength,lengthComputable:true};
        this._emit('progress',progress);
        if (ac!==this._ac) return;
        this._ac=null;
        this._state(4);
        this._emit('load',progress);
        this._emit('loadend',progress);
      }).catch(()=>{ if (ac===this._ac) this._fail('error'); }).finally(()=>clearTimeout(timer));
    }
  }
  for (const [n,name] of ['UNSENT','OPENED','HEADERS_RECEIVED','LOADING','DONE'].entries()) {
    RoutedXHR[name]=RoutedXHR.prototype[name]=n;
  }
  Object.defineProperty(globalThis,'XMLHttpRequest',{value:RoutedXHR});
}

function documentBoot(token, wasmosPageOrigin, cfg, resourcePaths, installDocumentRuntime, installXHR, installPacketAPIs) {
  'use strict';
  const paths = cfg && resourcePaths(cfg.page, location.origin, token);
  for (const internal of ['__TAURI__','__TAURI_INTERNALS__']) {
    try { Object.defineProperty(globalThis,internal,{value:undefined,configurable:false,writable:false}); } catch {}
  }
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const pending = new Map(), bridgePending = new Map(), resourceCache = new Map(), objectUrls = new Set();
  const internalResource = Symbol('wasmos-resource');
  let requestSeq=1;
  const send = (type,p={})=>parent.postMessage({__wasmosRenderer:token,type,...p},'*');
  const stringify=x=>{try{return typeof x==='string'?x:JSON.stringify(x)}catch{return String(x)}};
  for(const level of ['log','info','warn','error']){
    const native=console[level].bind(console);
    console[level]=(...a)=>{native(...a);send('console',{level,message:a.map(stringify).join(' ').slice(0,4096)})};
  }
  addEventListener('error',e=>send('error',{message:String(e.message||e.error||'script error'),url:String(e.filename||'')}));
  addEventListener('unhandledrejection',e=>send('error',{message:String(e.reason?.stack||e.reason||'unhandled rejection')}));
  addEventListener('message',e=>{
    if (e.source!==parent) return;
    const m=e.data||{};
    if(m.__wasmosBridgeResponse===token){
      const job=bridgePending.get(m.requestId|0);
      if(job){
        bridgePending.delete(m.requestId|0);
        m.url?job.resolve(String(m.url)):job.reject(new TypeError(String(m.error||'origin bridge publish failed')));
      }
      return;
    }
    const body=m.body instanceof ArrayBuffer?m.body:new ArrayBuffer(0);
    if(m.__wasmosResource===token){
      resourceCache.set(String(m.url||''),{mime:String(m.mime||'application/octet-stream'),body});
      dispatchEvent(new CustomEvent('wasmos-resource',{detail:{url:String(m.url||'')}}));
      return;
    }
    if(m.__wasmosFetchResponse!==token)return;
    const job=pending.get(m.requestId|0);
    if(!job)return;
    pending.delete(m.requestId|0);
    try {
      if (!m.status) throw new TypeError(m.error||'WASM network request failed');
      const headers = new Headers(m.headers || []);
      if (!headers.has('content-type') && m.mime) headers.set('content-type',m.mime);
      const empty = job.method==='HEAD' || [204,205,304].includes(m.status);
      const response = new Response(empty ? null : body,{status:m.status,headers});
      const final = m.url || job.url;
      Object.defineProperties(response,{url:{value:final},redirected:{value:final!==job.url},
        type:{value:new URL(final).origin===wasmosPageOrigin?'basic':'cors'}});
      job.resolve(response);
    } catch (e) { job.reject(e); }
  });
  async function routedFetch(input,init={}) {
    const src=input instanceof Request?input:null;
    const raw=src?src.url:String(input);
    const target=paths?paths.upstream(raw,document.baseURI):new URL(raw,document.baseURI);
    if (['data:','blob:'].includes(target.protocol)) return nativeFetch(input,init);
    if (!/^https?:$/.test(target.protocol) || target.username || target.password) throw new TypeError('Invalid URL');
    target.hash='';
    const url=target.href;
    const destination=init[internalResource]?'resource':'fetch';
    const method=String(init.method||src?.method||'GET').toUpperCase();
    const credentials=init.credentials||src?.credentials||'same-origin';
    const mode=init.mode||src?.mode||'cors';
    const signal=init.signal||src?.signal;
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted','AbortError');
    let headers=new Headers(init.headers||src?.headers);
    let body=new ArrayBuffer(0);
    if (method!=='GET'&&method!=='HEAD') {
      if(init.body!=null) {
        const normalized=new Request(url,{method,headers,body:init.body,duplex:'half'});
        headers=normalized.headers;
        body=await normalized.arrayBuffer();
      } else if(src) body=await src.arrayBuffer();
    } else if(init.body!=null) throw new TypeError('GET/HEAD body');
    if (body.byteLength>4*1024*1024) throw new TypeError('Body exceeds 4 MiB');
    const cached=resourceCache.get(url);
    if(cached&&method==='GET'&&destination==='resource')
      return new Response(cached.body.slice(0),{headers:{'Content-Type':cached.mime}});
    if(destination==='fetch'&&location.hostname.endsWith('.localhost')&&navigator.serviceWorker?.controller){
      const swHeaders=new Headers(headers);
      swHeaders.set('x-wasmos-target-url',url);
      swHeaders.set('x-wasmos-target-method',method);
      const swInit={method,headers:swHeaders,credentials:'same-origin',signal};
      if(method!=='GET'&&method!=='HEAD')swInit.body=body.slice(0);
      const intercepted=await nativeFetch(location.origin+'/__wasmos__/sw-fetch?target='+encodeURIComponent(url),swInit);
      if(intercepted.status!==421||intercepted.headers.get('x-wasmos-network-owner')!=='wasm')return intercepted;
    }
    const requestId=requestSeq++;
    const list=Array.from(headers,([k,v])=>k+': '+v+'\n').join('');
    if(list.length>64000)throw new TypeError('Request headers too large');
    return new Promise((resolve,reject)=>{
      const abort=()=>{pending.delete(requestId);reject(signal.reason||new DOMException('Aborted','AbortError'))};
      if(signal?.aborted)return abort();
      signal?.addEventListener('abort',abort,{once:true});
      const finish=fn=>value=>{signal?.removeEventListener('abort',abort);fn(value)};
      pending.set(requestId,{method,url,resolve:finish(resolve),reject:finish(reject)});
      parent.postMessage({__wasmosRenderer:token,type:'network-request',requestId,url,method,
        headers:list,mode,credentials,destination,body},'*',[body]);
    });
  }
  const resourceFetch=(input,init={})=>routedFetch(input,{mode:'same-origin',...init,[internalResource]:true});
  Object.defineProperty(globalThis,'fetch',{value:routedFetch,configurable:false,writable:false});
  installXHR(routedFetch);
  class RoutedEventSource extends EventTarget{constructor(url){super();this.url=new URL(String(url),document.baseURI).href;this.readyState=0;this.withCredentials=false;this.onopen=null;this.onmessage=null;this.onerror=null;this._closed=false;this._load()}async _load(){try{const r=await routedFetch(this.url,{headers:{Accept:'text/event-stream'}});if(this._closed)return;this.readyState=1;const open=new Event('open');this.onopen?.(open);this.dispatchEvent(open);const text=await r.text();for(const block of text.split(/\r?\n\r?\n/)){let data='',event='message',id='';for(const line of block.split(/\r?\n/)){if(line.startsWith('data:'))data+=(data?'\n':'')+line.slice(5).trimStart();else if(line.startsWith('event:'))event=line.slice(6).trim();else if(line.startsWith('id:'))id=line.slice(3).trim()}if(!data)continue;const ev=new MessageEvent(event,{data,lastEventId:id,origin:new URL(this.url).origin});if(event==='message')this.onmessage?.(ev);this.dispatchEvent(ev)}if(!this._closed)this.readyState=2}catch(_){if(this._closed)return;this.readyState=2;const ev=new Event('error');this.onerror?.(ev);this.dispatchEvent(ev)}}close(){this._closed=true;this.readyState=2}}RoutedEventSource.CONNECTING=0;RoutedEventSource.OPEN=1;RoutedEventSource.CLOSED=2;Object.defineProperty(globalThis,'EventSource',{value:RoutedEventSource,configurable:false,writable:false});const memoryStorage=()=>{const m=new Map();return{getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>m.set(String(k),String(v)),removeItem:k=>m.delete(String(k)),clear:()=>m.clear(),key:i=>Array.from(m.keys())[i]??null,get length(){return m.size}}};for(const name of ['localStorage','sessionStorage'])try{void globalThis[name]}catch(_){try{Object.defineProperty(globalThis,name,{value:memoryStorage(),configurable:false})}catch(__){}}
  if (paths) installDocumentRuntime(paths,cfg.page,cfg.base,cfg.fixedBase,send,routedFetch);
  else {
    const makeBlob=(body,mime)=>{const u=URL.createObjectURL(new Blob([body],{type:mime||'application/octet-stream'}));objectUrls.add(u);return u};const replaceAsync=async(text,re,fn)=>{let out='',last=0;for(const m of text.matchAll(re)){out+=text.slice(last,m.index)+await fn(m);last=m.index+m[0].length}return out+text.slice(last)};const materializeCss=async(text,base,depth=0)=>{if(depth>6)return text;text=await replaceAsync(String(text),/@import\s+(?:url\()?\s*(['"])([^'"]+)\1\s*\)?\s*;?/gi,async m=>{try{const u=new URL(m[2],base).href,r=await resourceFetch(u),nested=await materializeCss(await r.text(),u,depth+1);return nested}catch(_){send('missing-resource',{url:String(m[2])});return''}});return replaceAsync(text,/url\(\s*(['"]?)([^'"\)]+)\1\s*\)/gi,async m=>{const raw=m[2].trim();if(/^(?:data|blob):/i.test(raw))return m[0];try{const u=new URL(raw,base).href,r=await resourceFetch(u),blob=makeBlob(await r.arrayBuffer(),r.headers.get('content-type'));return 'url("'+blob+'")'}catch(_){send('missing-resource',{url:raw});return'url("")'}})};const hydrateStyles=async()=>{for(const n of document.querySelectorAll('style[data-wasmos-css-base],style[data-wasmos-stylesheet-url]')){if(n.dataset.wasmosDone)continue;n.dataset.wasmosDone='1';try{let base=n.dataset.wasmosCssBase||document.baseURI,text=n.textContent||'';if(n.dataset.wasmosStylesheetUrl&&!text){base=new URL(n.dataset.wasmosStylesheetUrl,document.baseURI).href;text=await(await resourceFetch(base)).text()}n.textContent=await materializeCss(text,base)}catch(e){send('error',{message:'stylesheet hydration failed: '+String(e)})}}for(const n of document.querySelectorAll('[style]')){if(n.dataset.wasmosInlineDone)continue;n.dataset.wasmosInlineDone='1';try{n.setAttribute('style',await materializeCss(n.getAttribute('style')||'',document.baseURI))}catch(_){}}};const hydrateAssets=async()=>{for(const n of document.querySelectorAll('[data-wasmos-src]')){if(n.dataset.wasmosLoading)continue;n.dataset.wasmosLoading='1';const attr=n.dataset.wasmosAttr||'src',raw=n.dataset.wasmosSrc;try{const u=new URL(raw,document.baseURI).href,r=await resourceFetch(u),blob=makeBlob(await r.arrayBuffer(),r.headers.get('content-type'));n.setAttribute(attr,blob);delete n.dataset.wasmosSrc}catch(_){send('missing-resource',{url:raw})}delete n.dataset.wasmosLoading}for(const n of document.querySelectorAll('[data-wasmos-srcset]')){if(n.dataset.wasmosSrcsetDone)continue;n.dataset.wasmosSrcsetDone='1';const out=[];for(const part of n.dataset.wasmosSrcset.split(',')){const bits=part.trim().split(/\s+/);try{const u=new URL(bits[0],document.baseURI).href,r=await resourceFetch(u),blob=makeBlob(await r.arrayBuffer(),r.headers.get('content-type'));out.push(blob+(bits.length>1?' '+bits.slice(1).join(' '):''))}catch(_){}}if(out.length)n.srcset=out.join(', ')}};const hydrateScripts=async()=>{for(const n of document.querySelectorAll('script[data-wasmos-script]')){if(n.dataset.wasmosDone)continue;n.dataset.wasmosDone='1';try{const u=new URL(n.dataset.wasmosScript,document.baseURI).href,r=await resourceFetch(u),code=await r.text(),s=document.createElement('script');if(n.dataset.wasmosType==='module'){s.type='module';s.src=makeBlob(code+'\n//# sourceURL='+u,'text/javascript')}else{s.textContent=code+'\n//# sourceURL='+u}s.async=n.dataset.wasmosAsync==='1';n.replaceWith(s)}catch(e){send('error',{message:'script hydration failed: '+String(e),url:n.dataset.wasmosScript})}}};let hydrating=false;const hydrateAll=async()=>{if(hydrating)return;hydrating=true;try{await hydrateStyles();await hydrateAssets();await hydrateScripts();send('hydrated',{url:String(document.baseURI)})}finally{hydrating=false}};addEventListener('DOMContentLoaded',()=>{send('dom-ready',{url:String(document.baseURI)});hydrateAll();new MutationObserver(()=>queueMicrotask(hydrateAll)).observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:['src','srcset','href','style']})});addEventListener('wasmos-resource',()=>hydrateAll());addEventListener('load',()=>send('load',{url:String(document.baseURI)}));addEventListener('click',e=>{const a=e.target?.closest?.('a[href]');if(!a)return;const href=a.href;if(!href||href.startsWith('blob:')||href.startsWith('data:')||href.startsWith('#'))return;e.preventDefault();send('navigate',{url:href,method:'GET'})},true);addEventListener('submit',e=>{e.preventDefault();const form=e.target,method=String(form.method||'GET').toUpperCase(),action=new URL(form.action||document.baseURI,document.baseURI);if(method==='GET'){const q=new URLSearchParams(new FormData(form));q.forEach((v,k)=>action.searchParams.append(k,v));send('navigate',{url:action.href,method:'GET'});return}routedFetch(action.href,{method,body:new FormData(form)}).then(r=>form.dispatchEvent(new CustomEvent('wasmos-submit-response',{detail:r}))).catch(()=>form.dispatchEvent(new Event('error')))},true);try{const nativeOpen=window.open;Object.defineProperty(window,'open',{value:(url)=>{send('navigate',{url:new URL(String(url||'about:blank'),document.baseURI).href,method:'GET'});return null}})}catch(_){}
  }
  const routedSockets=new Map();let routedSocketSeq=1;class RoutedWebSocket extends EventTarget{constructor(url,protocols=[]){super();this.url=new URL(String(url),document.baseURI).href;this.readyState=RoutedWebSocket.CONNECTING;this.bufferedAmount=0;this.extensions='';this.protocol='';this.binaryType='blob';this.onopen=null;this.onmessage=null;this.onerror=null;this.onclose=null;this._id=routedSocketSeq++;routedSockets.set(this._id,this);send('websocket-open',{socketId:this._id,url:this.url,protocols:Array.isArray(protocols)?protocols.join(','):String(protocols||'')})}send(data){if(this.readyState!==RoutedWebSocket.OPEN)throw new DOMException('WebSocket is not open','InvalidStateError');const publish=body=>{this.bufferedAmount+=body.byteLength;const requestId=requestSeq++;parent.postMessage({__wasmosRenderer:token,type:'websocket-send',socketId:this._id,requestId,binary:typeof data==='string'?0:1,body},'*',[body])};if(typeof data==='string')publish(new TextEncoder().encode(data).buffer);else if(data instanceof ArrayBuffer)publish(data.slice(0));else if(ArrayBuffer.isView(data))publish(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));else if(data instanceof Blob)data.arrayBuffer().then(publish);else throw new TypeError('Unsupported WebSocket payload')}close(code=1000,reason=''){if(this.readyState>=RoutedWebSocket.CLOSING)return;this.readyState=RoutedWebSocket.CLOSING;send('websocket-close',{socketId:this._id,code:Number(code)||1000,reason:String(reason).slice(0,123)})}_event(name,event){const handler=this['on'+name];handler?.call(this,event);this.dispatchEvent(event)}}RoutedWebSocket.CONNECTING=0;RoutedWebSocket.OPEN=1;RoutedWebSocket.CLOSING=2;RoutedWebSocket.CLOSED=3;addEventListener('message',e=>{const m=e.data||{};if(m.__wasmosProtocol!==token||!String(m.type||'').startsWith('websocket-'))return;const socket=routedSockets.get(m.socketId|0);if(!socket)return;if(m.type==='websocket-open'){socket.readyState=RoutedWebSocket.OPEN;socket.protocol=String(m.protocol||'');socket._event('open',new Event('open'))}else if(m.type==='websocket-message'){const body=m.body instanceof ArrayBuffer?m.body:new ArrayBuffer(0),data=(m.binary|0)?(socket.binaryType==='arraybuffer'?body:new Blob([body])):new TextDecoder().decode(body);socket._event('message',new MessageEvent('message',{data,origin:new URL(socket.url).origin}))}else if(m.type==='websocket-error')socket._event('error',new Event('error'));else if(m.type==='websocket-close'){socket.readyState=RoutedWebSocket.CLOSED;routedSockets.delete(socket._id);socket._event('close',new CloseEvent('close',{code:m.code|0||1006,reason:String(m.reason||''),wasClean:!!m.clean}))}});Object.defineProperty(globalThis,'WebSocket',{value:RoutedWebSocket,configurable:false,writable:false});const deny=name=>(...args)=>{send('blocked-network',{message:name,url:String(args[0]?.url||args[0]||'')});throw new TypeError(name+' requires a dedicated WASM packet protocol implementation')};(location.hostname.endsWith('.localhost')&&wasmosPageOrigin.startsWith('https://'))?(installPacketAPIs)(token,send):void 0;for(const name of (location.hostname.endsWith('.localhost')&&wasmosPageOrigin.startsWith('https://')?[]:['WebTransport','RTCPeerConnection','webkitRTCPeerConnection']))try{Object.defineProperty(globalThis,name,{value:deny(name),configurable:false,writable:false})}catch(_){}const bridgePublish=(body,mime)=>{const requestId=requestSeq++;return new Promise((resolve,reject)=>{bridgePending.set(requestId,{resolve,reject});parent.postMessage({__wasmosRenderer:token,type:'bridge-publish',requestId,mime,body},'*',[body]);setTimeout(()=>{const job=bridgePending.get(requestId);if(job){bridgePending.delete(requestId);reject(new TypeError('origin bridge publish timeout'))}},30000)})};if('serviceWorker' in navigator&&location.hostname.endsWith('.localhost')){try{const container=navigator.serviceWorker,nativeRegister=container.register.bind(container);Object.defineProperty(container,'register',{configurable:false,writable:false,value:async(scriptURL,options={})=>{const absolute=new URL(String(scriptURL),document.baseURI).href;if(new URL(absolute).origin!==wasmosPageOrigin||!absolute.startsWith('https://'))throw new TypeError('Same-origin HTTPS worker required');const response=await resourceFetch(absolute,{cache:'no-store'});if(!response.ok)throw new TypeError('ServiceWorker script fetch failed: HTTP '+response.status);const mime=(response.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();if(!['text/javascript','application/javascript','application/ecmascript','text/ecmascript'].includes(mime))throw new TypeError('Invalid worker MIME type');const body=await response.arrayBuffer(),localURL=await bridgePublish(body,mime);const registration=await nativeRegister(localURL,{...options,scope:'/'});send('service-worker',{message:'registered',url:absolute});return registration}})}catch(e){send('error',{message:'ServiceWorker bridge initialization failed: '+String(e)})}}send('bootstrap',{url:String(document.baseURI),message:location.hostname.endsWith('.localhost')?'native-origin':'opaque-origin'});
}

function rendererBoot(token, origin, cfg=null) {
  const params=[token,origin,cfg].map(v=>JSON.stringify(v).replaceAll('<','\\u003c'));
  return '('+documentBoot.toString()+')('+[
    ...params,resourcePaths,installDocumentRuntime,installXHR,installPacketAPIs
  ].join(',')+');';
}

function prepareRoutedDocument(rec) {
  // Parse in an inert template document, never the privileged host DOM.
  const doc=new DOMParser().parseFromString(rec.html,'text/html');
  const local='wasmos-local:'+rec.token;
  const paths=resourcePaths(rec.url,local,rec.token);
  const original=doc.querySelector('base[href]');
  let base=rec.url;
  try {
    const u=new URL(original?.getAttribute('href') || base,base);
    if (/^https?:$/.test(u.protocol)) base=u.href;
  } catch {}
  const cfg={page:rec.url,base,fixedBase:Boolean(original)};
  doc.querySelectorAll('base,meta[http-equiv="refresh" i],link[rel~="preconnect" i],link[rel~="dns-prefetch" i],link[rel~="prefetch" i],script[type="speculationrules"]').forEach(n=>n.remove());
  const builtins=Object.create(null), imports=Object.create(null), scopes=Object.create(null);
  const integrity=Object.create(null);
  const remember=url=>{
    if (/^https?:$/.test(url.protocol)) builtins[url.origin+'/']=paths.asset(url.origin+'/');
  };
  remember(new URL(rec.url)); remember(new URL(base));
  // /chunks/x.js in a routed module resolves under the synthetic origin.
  // Preserve already-routed specifiers using the longer prefix match.
  builtins[local+'/']=paths.asset(new URL(rec.url).origin+'/');
  builtins[paths.prefix]=paths.prefix;
  function merge(target, entries) {
    if (!entries || typeof entries!=='object') return;
    for (const [key,value] of Object.entries(entries)) {
      const mapped=typeof value==='string' && /^(?:\.{0,2}\/|https?:)/.test(value) ? paths.asset(value,base) : null;
      if (/^(?:\.{0,2}\/|https?:)/.test(key)) {
        const abs=new URL(key,base).href;
        if (!(abs in target)) target[abs]=target[paths.asset(abs)]=mapped;
      } else if (!(key in target)) target[key]=mapped;
    }
  }
  for (const n of doc.querySelectorAll('script[type="importmap" i]')) {
    try {
      const map=JSON.parse(n.textContent);
      merge(imports,map.imports);
      for (const [k,v] of Object.entries(map.scopes||{})) {
        const abs=new URL(k,base).href;
        const entries=scopes[abs]??=Object.create(null);
        scopes[paths.asset(abs)]=entries;
        merge(entries,v);
      }
      for (const [k,v] of Object.entries(map.integrity||{})) integrity[paths.asset(k,base)]=v;
    } catch { rec.warn('Ignored invalid import map'); }
    n.remove();
  }
  function visit(tree) {
    for(const n of tree.querySelectorAll('template')) visit(n.content);
    for (const n of tree.querySelectorAll('style,[src],[srcset],[imagesrcset],[poster],link[href],image,use,[style],[background]')) {
      if (n.localName==='style') n.textContent=paths.css(n.textContent,base);
      for (const a of Array.from(n.attributes)) {
        if ((n.localName==='link' || n.localName==='script') && ['href','src'].includes(a.name)) {
          try { remember(new URL(a.value,base)); } catch {}
        }
        const value=paths.attr(n.localName,a.name,a.value,base);
        if (value!==a.value) a.value=value;
      }
    }
  }
  visit(doc);
  const baseEl=doc.createElement('base');
  baseEl.href=base;
  const script=doc.createElement('script'), map=doc.createElement('script');
  script.textContent=rendererBoot(rec.token,rec.targetOrigin,cfg);
  map.type='importmap';
  map.textContent=JSON.stringify({imports:{...builtins,...imports},scopes,integrity}).replaceAll('<','\\u003c');
  doc.head.prepend(baseEl,script,map);
  return '<!doctype html>'+doc.documentElement.outerHTML;
}

const renderGate = {listening:null, next:1000000000};
function hasRenderGate() {
  const api=globalThis.__TAURI__;
  return typeof api?.event?.listen==='function' && typeof api?.core?.invoke==='function';
}
function renderReply(rec, id, status, mime, data) {
  return globalThis.__TAURI__.core.invoke('renderer_resource_reply',{
    token:rec.token,id,status,mime,data
  }).catch(()=>{ if(rec.jobs)rec.warn('Resource bridge reply expired'); });
}
function finishRenderJob(rec, requestId, status, info, bytes) {
  const job=rec.jobs?.get(requestId);
  if (!job) return false;
  clearTimeout(job.timer);
  rec.jobs.delete(requestId);
  rec.active.delete(job.key);
  let mime=String(info.mime||'').split(';')[0].trim().toLowerCase();
  if (!/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/.test(mime)) mime='application/octet-stream';
  let data='';
  if (status>=200 && status<300 && bytes.length<=32*1024*1024) {
    if (mime==='text/css') {
      const raw=new TextDecoder().decode(bytes);
      bytes=new TextEncoder().encode(rec.paths.css(raw,info.url||job.url));
    }
    data=bytesToBase64(bytes);
  } else {
    status=status>=400 && status<=599?status:502;
    rec.warn(job.destination+' '+status+' '+job.url.split('?')[0]);
  }
  for (const id of job.ids) renderReply(rec,id,status,mime,data);
  return true;
}
function submitRenderJob(owner, {payload}) {
  const {id,token,route,destination}=payload||{};
  const rec=owner.tokens.get(token);
  if (!rec?.jobs || !rec.committed || !Number.isInteger(id)) return;
  let url;
  try { url=rec.paths.decode(route).href; }
  catch { return renderReply(rec,id,403,'text/plain',''); }
  const key=destination+' '+url;
  const current=rec.active.get(key);
  if (current) { current.ids.push(id); return; }
  if (rec.jobs.size>=128) return renderReply(rec,id,503,'text/plain','');
  const requestId=renderGate.next++;
  if (renderGate.next>=2000000000) renderGate.next=1000000000;
  const timer=setTimeout(()=>finishRenderJob(rec,requestId,504,{},new Uint8Array()),42000);
  const job={key,url,destination,timer,ids:[id]};
  rec.jobs.set(requestId,job);
  rec.active.set(key,job);
  owner.emit(rec,{type:'network-request',requestId,url,method:'GET',headers:'',
    credentials:'same-origin',mode:'cors',destination});
}
function disposeRenderGate(rec) {
  if (!rec.jobs) return;
  for (const job of rec.jobs.values()) clearTimeout(job.timer);
  rec.jobs.clear();
  rec.jobs=null;
  rec.active.clear();
}
function startRenderGate(owner,rec) {
  rec.commitPending=true;
  rec.warn=message=>owner.emit(rec,{type:'error',message});
  const {core,event}=globalThis.__TAURI__;
  const args={targetOrigin:rec.targetOrigin,token:rec.token};
  renderGate.listening??=event.listen('wasmos-render-resource',msg=>submitRenderJob(owner,msg))
    .catch(err=>{renderGate.listening=null;throw err;});
  renderGate.listening.then(async()=>{
    if (!owner.records.has(rec.id)) return;
    const html=prepareRoutedDocument(rec);
    const address=await core.invoke('renderer_origin_publish',{...args,html,initialAssets:[]});
    if (!owner.records.has(rec.id)) return core.invoke('renderer_origin_remove',args);
    rec.bridgeOrigin=new URL(address).origin;
    rec.paths=resourcePaths(rec.url,rec.bridgeOrigin,rec.token);
    rec.jobs=new Map();
    rec.active=new Map();
    rec.frame.sandbox.add('allow-same-origin');
    rec.originMode='native-origin';
    rec.committed=true;
    rec.commitPending=false;
    rec.frame.src=address;
    rec.frame.style.display=rec.visible?'block':'none';
    owner.position(rec);
    owner.emit(rec,{type:'committed',url:rec.url,message:'native-origin · demand loading'});
  }).catch(e=>{
    if (!owner.records.has(rec.id)) return;
    rec.warn('Native renderer failed: '+String(e));
    rec.frame.sandbox.remove('allow-same-origin');
    rec.frame.srcdoc='<p>Renderer unavailable. Check the Browser console and restart the desktop host.</p>';
    rec.frame.style.display=rec.visible?'block':'none';
    rec.committed=true;
    rec.commitPending=false;
    owner.position(rec);
  });
  return 1;
}

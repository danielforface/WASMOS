// Stage a portable preview. No signing keys, credentials, publication, or source checkout.
import {readFileSync as read,writeFileSync as write,copyFileSync,cpSync,mkdirSync,readdirSync,existsSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validatePackageCatalog,verifyPackageBytes} from '../host/package-store.mjs';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const rev=process.env.WASMOS_CATALOG_REVISION,platform=process.env.WASMOS_RUST_TARGET||'x86_64-pc-windows-msvc';
if(!/^[0-9a-f]{40}$/.test(rev)||!/^x86_64-pc-windows-(gnu|msvc)$/.test(platform))throw Error('Set WASMOS_CATALOG_REVISION and a Windows x64 target');
const root='dist/delivery/'+rev.slice(0,12);
if(existsSync(root))throw Error('Refusing to overwrite '+root);
const win=root+'/WASMOS-Windows-x64',kit=root+'/WASMOS-Developer-Kit';
const output=process.argv[2]||'src-tauri/target/'+platform+'/release';
const shell=read('dist/shell/index.html','utf8');
if(!shell.includes("const PACKAGE_RELEASE_REVISION = '"+rev+"';"))throw Error('Rebuild Studio using the same pin');
const catalog=validatePackageCatalog(JSON.parse(read('packages/catalog.json')));
const sha=b=>createHash('sha256').update(b).digest('hex');
const copy=(s,d)=>{mkdirSync(dirname(d),{recursive:true});cpSync(s,d,{recursive:true});};
for(const p of catalog){
  const bytes=new Uint8Array(read(p.path));await verifyPackageBytes(p,bytes);
  if(p.format==='assemblyscript'&&!WebAssembly.validate(read('build/apps/'+p.slug+'.wasm')))throw Error(p.id);
}
if(sha(read('dist/packet-engine.wasm'))!==sha(read('dist/shell/vendor/packets/engine.wasm')))throw Error('Stale engine');
for(const name of ['wasm-os-studio.exe','WebView2Loader.dll']){
  const file=join(output,name),pe=read(file),offset=pe.readUInt32LE(60);
  if(pe.readUInt16LE(0)!==0x5a4d||pe.readUInt32LE(offset)!==0x4550||pe.readUInt16LE(offset+4)!==0x8664)throw Error('Expected Windows x64: '+file);
  if(name.endsWith('.exe')&&statSync(file).mtimeMs<statSync('dist/shell/index.html').mtimeMs)throw Error('Rebuild native executable with the pinned shell');
  copy(file,win+'/'+name);
}
for(const name of ['dist/shell','tools/serve.mjs','packages/catalog.json','sdk','docs','trust',
  'host/renderer-gateway.mjs','host/studio.template.html','src-tauri/src/main.rs','src-tauri/src/routes.rs',
  'tools/gateway-chrome.mjs','tests/gateway.test.mjs'])copy(name,kit+'/'+name);
for(const p of catalog){
  copy(p.path,kit+'/'+p.path);const manifest=dirname(p.path)+'/package.json';copy(manifest,kit+'/'+manifest);
  if(p.format==='assemblyscript')for(const ext of ['ts','wasm']){
    const name='build/apps/'+p.slug+'.'+ext;copy(name,kit+'/'+name);
  }
}
const go=process.env.WASMOS_GO||'go',cargo=process.env.WASMOS_CARGO||'cargo';
const cmd=(exe,args)=>execFileSync(exe,args,{encoding:'utf8',maxBuffer:32*1024*1024}).trim();
const notices=['WASMOS third-party notices','NSS certdata: Mozilla Public License 2.0 · https://www.mozilla.org/MPL/2.0/ · see DELTA.md for exact source.','Microsoft WebView2: https://developer.microsoft.com/microsoft-edge/webview2/'];
function licenses(label,dir){
  if(!dir||!existsSync(dir))return;
  notices.push('\n--------------------\n'+label);
  for(const n of readdirSync(dir).sort())if(/^(license|notice|copying|patents)(?:$|[-_.])/i.test(n)&&statSync(join(dir,n)).isFile())notices.push(read(join(dir,n),'utf8'));
}
for(const name of ['@bjorn3/browser_wasi_shim','@fortawesome/fontawesome-free','assemblyscript','binaryen','long','hls.js','monaco-editor','onnxruntime-web','tailwindcss']){
 const dir='node_modules/'+name,p=JSON.parse(read(dir+'/package.json'));licenses(p.name+' '+p.version+' '+p.license,dir);
}
licenses('Go standard library',cmd(go,['env','GOROOT']));
for(const line of cmd(go,['-C','transport','list','-m','-f','{{.Path}}|{{.Version}}|{{.Dir}}','all']).split(/\r?\n/)){
 const [name,v,dir]=line.split('|');if(!name.startsWith('github.com/danielforface/'))licenses(name+' '+v,dir);
}
const meta=JSON.parse(cmd(cargo,['metadata','--format-version','1','--locked','--offline','--manifest-path','src-tauri/Cargo.toml','--filter-platform',platform]));
for(const p of meta.packages)if(p.source)licenses(p.name+' '+p.version+' '+(p.license||''),dirname(p.manifest_path));
function checks(dir,prefix=''){
 const lines=[];
 for(const n of readdirSync(dir).sort()){
  const path=join(dir,n);if(statSync(path).isDirectory())lines.push(...checks(path,prefix+n+'/'));
  else lines.push(sha(read(path))+'  '+prefix+n);
 }
 return lines;
}
for(const target of [win,kit]){
  write(target+'/THIRD-PARTY-NOTICES.txt',notices.join('\n'));
  copyFileSync('SECURITY.md',target+'/SECURITY.md');
  copyFileSync('trust/DELTA.md',target+'/DELTA.md');
  write(target+'/START-HERE.txt','\uFEFFWASMOS · Developer preview · Browser 7.0.0\r\nhttps://github.com/danielforface/WASMOS/tree/'+rev+'\r\n\r\n'+
    (target===win?'חלצו את התיקייה במלואה והפעילו wasm-os-studio.exe לצד WebView2Loader.dll.\r\nWindows x64 + Microsoft Edge WebView2 Runtime. This preview is not code-signed. Do not disable OS security controls.\r\n':
    'מתוך תיקיית הערכה הריצו ב־Node.js 22 ומעלה:\r\nnode tools/serve.mjs\r\nhttp://127.0.0.1:4173\r\nThe web preview has no raw networking. Use the native build for browsing. Compiled applications: build/apps. Original install payloads: packages. Worker: dist/shell/vendor/packets.\r\n')+
    '\r\nלחצו על ״טעינת יישומי הבסיס מהריפו״, המתינו לסיום ובחרו Browser. בהתקנה קיימת טענו שוב לעדכון.\r\nלהרחבות: ״התקנת יישומים נוספים״. הטעינה הראשונית דורשת גישה ל־GitHub.\r\nזוהי גרסת בדיקות. אין להזין סיסמאות או מידע רגיש.\r\n');
  write(target+'/SHA256SUMS.txt',checks(target).join('\n')+'\n');
  console.log(resolve(target));
}

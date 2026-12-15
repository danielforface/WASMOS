import test from 'node:test';
import assert from 'node:assert/strict';
import {resourcePaths} from '../host/renderer-gateway.mjs';
const site='https://example.test/a/b/index.html';
const local='http://o-1.localhost:37121';
const path=resourcePaths(site,local,'key');
const prefix=local+'/__wasmos__/key/r/';
const route=prefix+'https/example.test/';
test('asset URLs round trip without rewriting script source or local data URLs',()=>{
  const data='data:image/png;base64,AAAB';
  assert.equal(path.asset(data),data);
  assert.equal(path.asset('#filter'),'#filter');
  assert.equal(path.asset('../x.js?v=2#start'),route+'a/x.js?v=2#start');
  assert.equal(path.upstream(local+'/api').href,'https://example.test/api');
  assert.equal(path.upstream(path.asset('/module.mjs')).href,'https://example.test/module.mjs');
  assert.equal(path.attr('img','srcset',data+' 1x, /retina.png 2x'),data+' 1x, '+route+'retina.png 2x');
  assert.equal(path.asset(path.asset('/photo.png')),path.asset('/photo.png'));
});
test('nested CSS imports and escaped URLs respect the stylesheet base',()=>{
  const raw='/* url(ignore) */ @import url(/fonts.css) layer(base); @import "./t.css" print;'+
    'p{content:"url(fake)";color:red;background:url(../a.png);filter:url(#shadow)}';
  const result=path.css(raw,'https://cdn.example.test/static/css/base.css');
  assert.equal(result,raw.replace('/fonts.css','"'+prefix+'https/cdn.example.test/fonts.css"')
    .replace('./t.css',prefix+'https/cdn.example.test/static/css/t.css')
    .replace('../a.png','"'+prefix+'https/cdn.example.test/static/a.png"'));
  assert.equal(path.css(result,site),result);
});
test('no mixed content, credentials, malformed or synthetic bridge destinations',()=>{
  for(const raw of ['http/example.test/test','https/name:pw@example.test/a',
    'https/other.localhost/a','file/etc/a','https//path','https/example.test\\@invalid/a'])
    assert.throws(()=>path.decode(raw));
});

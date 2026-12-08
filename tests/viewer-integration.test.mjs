import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const sites = require('../media-viewer/lib/site-settings.js');
const read = p => readFile(new URL('../' + p, import.meta.url), 'utf8');

test('migration accepts old settings and rejects broad or malformed host patterns', () => {
  const old = {enabledSites:[{host:'www.instagram.com',includeSubdomains:true},{host:'example.org',includeSubdomains:false}],extractDebug:true};
  const imported = sites.parseMigration(JSON.stringify(old));
  assert.deepEqual(imported.enabledSites, [{host:'instagram.com',includeSubdomains:true},{host:'example.org',includeSubdomains:false}]);
  assert.equal(imported.extractDebug,true);
  for(const host of ['*','*.example.org','https://example.org','example.org/path','example.org@evil.org','example..org','127.1']) {
    assert.throws(()=>sites.parseMigration(JSON.stringify({enabledSites:[{host,includeSubdomains:false}]})),host);
  }
  assert.throws(()=>sites.parseMigration('{"enabledSites":[],"extractDebug":"true"}'));
});

test('combined backgrounds coexist, registrations stay domain-scoped, cookie lookup stays TikTok-scoped', async () => {
  const listeners=[], registry=new Map(), cookies=[], created=[];
  let enabledSites=[{host:'example.org',includeSubdomains:false}];
  let header;
  const event=()=>({addListener(){}});
  const browser={
    runtime:{getURL:p=>'moz-extension://test/'+p,onMessage:{addListener:cb=>listeners.push(cb)},onInstalled:event(),onStartup:event()},
    storage:{local:{get:async k=>k==='enabledSites'?{enabledSites}:{},set:async()=>{}},sync:{get:async()=>({})},onChanged:event()},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},alarms:{clear:async()=>true,onAlarm:event()},
    tabs:{onRemoved:event(),create:async opts=>{created.push(opts);return {id:42}}},
    cookies:{get:async f=>{cookies.push(f);return {name:'tt_csrf_token',value:'token',domain:'.tiktok.com'}}},
    scripting:{getRegisteredContentScripts:async()=>[...registry.values()],unregisterContentScripts:async ({ids})=>{for(const id of ids)registry.delete(id)},registerContentScripts:async scripts=>{for(const s of scripts){assert.ok(!registry.has(s.id)); registry.set(s.id,s);}}},
    webRequest:{onBeforeSendHeaders:{addListener:fn=>{header=fn}}}
  };
  const ctx=vm.createContext({browser,console,URL,ArrayBuffer,setTimeout,clearTimeout});
  for(const file of ['background.js','media-viewer/lib/site-settings.js','media-viewer/background.js'])vm.runInContext(await read(file),ctx,{filename:file});
  assert.equal(listeners.length,2);
  const [toolkit,viewer]=listeners;
  assert.equal(toolkit({type:'getBlobImages'}),undefined);
  assert.equal(viewer({type:'start-job'}),undefined);
  await Promise.all([viewer({type:'blobViewerSitesChanged'}),viewer({type:'blobViewerSitesChanged'})]);
  assert.equal(registry.size,2);
  for(const s of registry.values()){
    assert.deepEqual(Array.from(s.matches),['*://example.org/*']);
    for(const f of [...s.js,...(s.css||[])]) assert.ok((await read(f)).length>0);
  }
  assert.equal(header({method:'GET',url:'https://i.instagram.com/api/v1/users/web_profile_info/'}),undefined);
  enabledSites=[{host:'instagram.com',includeSubdomains:true}];
  await viewer({type:'blobViewerSitesChanged'});
  assert.ok(header({method:'GET',url:'https://i.instagram.com/api/v1/users/web_profile_info/',requestHeaders:[]}).requestHeaders[0].value.includes('Android'));
  assert.equal(header({method:'GET',url:'https://i.instagram.com/api/v1/feed/'}),undefined);
  const denied=await toolkit({type:'tiktok-get-csrf'},{url:'https://example.org/'});
  assert.equal(denied.csrfToken,'');assert.equal(cookies.length,0);
  const granted=await toolkit({type:'tiktok-get-csrf'},{url:'https://www.tiktok.com/',frameId:0,tab:{id:5,url:'https://www.tiktok.com/',cookieStoreId:'firefox-container-1'}});
  assert.equal(granted.csrfToken,'token');assert.equal(cookies[0].url,'https://www.tiktok.com/');assert.equal(cookies[0].storeId,'firefox-container-1');
  const opening=viewer({type:'openPlainImage',srcUrl:'https://example.org/image.jpg'},{tab:{id:5}});
  await Promise.resolve();
  const u=new URL(created[0].url); assert.equal(u.pathname,'/media-viewer/viewer/viewer.html');
  assert.equal((await viewer({type:'viewerReady',requestId:u.searchParams.get('request')},{tab:{id:42}})).srcUrl,'https://example.org/image.jpg');
  assert.equal((await opening).opened,true);
  enabledSites=[]; await viewer({type:'blobViewerSitesChanged'});assert.equal(registry.size,0);
});

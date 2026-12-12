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
    storage:{local:{get:async k=>k==='enabledSites'||k.includes('enabledSites')?{enabledSites}:{},set:async()=>{}},sync:{get:async()=>({})},onChanged:event()},
    action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}},alarms:{clear:async()=>true,onAlarm:event()},
    tabs:{onRemoved:event(),create:async opts=>{created.push(opts);return {id:42}}},
    cookies:{get:async f=>{cookies.push(f);return {name:'tt_csrf_token',value:'token',domain:'.tiktok.com'}}},
    scripting:{getRegisteredContentScripts:async()=>[...registry.values()],unregisterContentScripts:async ({ids})=>{for(const id of ids)registry.delete(id)},registerContentScripts:async scripts=>{for(const s of scripts){assert.ok(!registry.has(s.id)); registry.set(s.id,s);}},updateContentScripts:async scripts=>{for(const s of scripts)registry.set(s.id,s);}},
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

test("gallery lazily navigates within one viewer tab and rejects a different requester", async () => {
  const event = { addListener() {} };
  const views = [], pulls = [];
  let receive;
  const source = {url:"https://www.instagram.com/p/example/",frameId:0,tab:{id:5}};
  const browser = {
    runtime:{getURL:p=>"moz-extension://test/"+p,onMessage:{addListener:fn=>{receive=fn;}},onInstalled:event},
    tabs:{onRemoved:event,onUpdated:event,
      create:async options=>{views.push(options.url);return {id:42};},
      update:async (id,options)=>{assert.equal(id,42);views.push(options.url);return {id};},
      sendMessage:async (id,message,options)=>{
        assert.equal(id,5);assert.equal(options.frameId,0);pulls.push(message.index);
        return receive({type:"openPlainImage",srcUrl:"https://example.test/next.png",
          gallery:{id:message.id,index:message.index}},source);
      }},
    storage:{local:{get:async()=>({})},onChanged:event},webRequest:{onBeforeSendHeaders:event}
  };
  const ctx=vm.createContext({browser,console,URL,ArrayBuffer,setTimeout,clearTimeout});
  for(const name of ["lib/platform-detect.js","media-viewer/lib/site-settings.js","media-viewer/background.js"])
    vm.runInContext(await read(name),ctx,{filename:name});
  const registered=await receive({type:"registerBlobGallery",count:2},source);
  await assert.rejects(receive({type:"openPlainImage",srcUrl:"https://example.test/one.png",
    gallery:{id:registered.id,index:0}},{...source,tab:{id:9}}), /expired/i);
  const open=receive({type:"openPlainImage",srcUrl:"https://example.test/first.png",gallery:{id:registered.id,index:0}},source);
  await Promise.resolve();
  const ready = index => {
    const url = views[index], parsed = new URL(url);
    return receive({type:"viewerReady",requestId:parsed.searchParams.get("request")},{frameId:0,url,tab:{id:42}});
  };
  const payload = await ready(0); assert.equal(payload.gallery.index,0); assert.equal(payload.platform,"instagram"); await open;
  assert.equal(pulls.length,0);
  const message={type:"navigateBlobGallery",id:registered.id,direction:1};
  assert.equal((await receive(message,{frameId:0,url:views[0],tab:{id:99}})).opened,false);
  const move=receive(message,{frameId:0,url:views[0],tab:{id:42}});
  await Promise.resolve();
  const next = await ready(1); assert.equal(next.gallery.index,1); assert.equal(next.platform,"instagram");
  assert.equal((await move).opened,true);
  assert.deepEqual(pulls,[1]);
  assert.equal(views.length,2);
});


test('viewer reconciliation preserves registrations when settings cannot be read', async () => {
  let receive, storageError;
  const event = { addListener() {} };
  const registry = new Map();
  const writes = [];
  const browser = {
    runtime: { onMessage: { addListener: fn => { receive = fn; } } },
    tabs: { onRemoved: event },
    storage: { local: { get: async keys => {
      if (storageError) throw storageError;
      const values = { viewerAllSites: true };
      return Array.isArray(keys) ? values : { [keys]: values[keys] };
    } }, onChanged: event },
    scripting: {
      getRegisteredContentScripts: async () => [...registry.values()],
      unregisterContentScripts: async ({ ids }) => { writes.push('remove'); ids.forEach(id => registry.delete(id)); },
      registerContentScripts: async scripts => { writes.push('add'); scripts.forEach(script => registry.set(script.id, script)); },
      updateContentScripts: async scripts => { writes.push('update'); scripts.forEach(script => registry.set(script.id, script)); }
    }
  };
  const ctx = vm.createContext({ browser, console: { warn() {} } });
  for (const path of ['media-viewer/lib/site-settings.js', 'media-viewer/background.js']) {
    vm.runInContext(await read(path), ctx);
  }
  const reconcile = () => receive({ type: 'blobViewerSitesChanged' });
  await reconcile();
  assert.equal(registry.size, 2);
  storageError = new Error('settings temporarily unavailable');
  await reconcile().catch(() => undefined);
  assert.equal(registry.size, 2, 'a settings read failure must not remove currently registered scripts');
  storageError = null;
  writes.length = 0;
  await reconcile();
  assert.deepEqual(writes, [], 'unchanged scripts should not be unregistered or rewritten');
  registry.clear();
  await reconcile();
  assert.equal(registry.size, 2, 'reconcile repairs missing registrations');
});

test('all-websites exclusions register as excludeMatches and block excluded hosts', async () => {
  const listeners=[], registry=new Map();
  let viewerAllSites=true, viewerExcludedSites=[{host:'example.org',includeSubdomains:false}];
  let injectedTab=null;
  const event=()=>({addListener(){}});
  const browser={
    runtime:{getURL:p=>'moz-extension://test/'+p,onMessage:{addListener:cb=>listeners.push(cb)},onInstalled:event(),onStartup:event()},
    storage:{local:{get:async k=>{const keys=Array.isArray(k)?k:[k];const out={};if(keys.includes('viewerAllSites'))out.viewerAllSites=viewerAllSites;if(keys.includes('viewerExcludedSites'))out.viewerExcludedSites=viewerExcludedSites;return out;},set:async()=>{}},sync:{get:async()=>({})},onChanged:event()},
    tabs:{onRemoved:event(),get:async id=>({id,url:'https://example.org/page'}),create:async()=>({id:7})},
    scripting:{getRegisteredContentScripts:async()=>[...registry.values()],unregisterContentScripts:async ({ids})=>{for(const id of ids)registry.delete(id)},registerContentScripts:async scripts=>{for(const s of scripts){assert.ok(!registry.has(s.id)); registry.set(s.id,s);}},updateContentScripts:async scripts=>{for(const s of scripts)registry.set(s.id,s);},executeScript:async()=>{injectedTab=true;},insertCSS:async()=>{}}
  };
  const ctx=vm.createContext({browser,console,URL,ArrayBuffer,setTimeout,clearTimeout});
  for(const file of ['media-viewer/lib/site-settings.js','media-viewer/background.js'])vm.runInContext(await read(file),ctx,{filename:file});
  const viewer=listeners.at(-1);
  await viewer({type:'blobViewerSitesChanged'});
  const isolated=registry.get('blob-viewer-isolated');
  assert.deepEqual(Array.from(isolated.matches),['*://*/*']);
  assert.deepEqual(Array.from(isolated.excludeMatches),['*://example.org/*']);
  const main=registry.get('blob-viewer-main');
  assert.ok(Array.from(main.excludeMatches).includes('*://example.org/*'));
  // Manual injection into an excluded host is refused even with all-websites on.
  await viewer({type:'blobViewerSitesChanged',tabId:5,inject:true});
  assert.equal(injectedTab,null);
  viewerExcludedSites=[];
  await viewer({type:'blobViewerSitesChanged',tabId:5,inject:true});
  assert.equal(injectedTab,true);

});

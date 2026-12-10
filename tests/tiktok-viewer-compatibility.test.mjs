import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');

test('TikTok viewer is registered but startup MAIN bridge is excluded by default; manual extraction and opt-in still work',async()=>{
  const registry=new Map(), executions=[], css=[];
  let listener, stored={enabledSites:[{host:'tiktok.com',includeSubdomains:true},{host:'instagram.com',includeSubdomains:true}]};
  const event=()=>({addListener(){}});
  const tab={id:7,url:'https://www.tiktok.com/foryou'};
  const browser={runtime:{getURL:p=>'moz-extension://test/'+p,onMessage:{addListener:fn=>listener=fn},onInstalled:event(),onStartup:event()},storage:{local:{get:async k=>Array.isArray(k)?Object.fromEntries(k.map(key=>[key,stored[key]])):({[k]:stored[k]})},onChanged:event()},tabs:{get:async()=>tab,onRemoved:event()},scripting:{getRegisteredContentScripts:async()=>[...registry.values()],unregisterContentScripts:async({ids})=>{for(const id of ids)registry.delete(id)},registerContentScripts:async scripts=>{for(const s of scripts)registry.set(s.id,s)},updateContentScripts:async scripts=>{for(const s of scripts)registry.set(s.id,s)},executeScript:async opts=>{executions.push(opts)},insertCSS:async opts=>{css.push(opts)}}};
  const ctx=vm.createContext({browser,console,URL,ArrayBuffer,setTimeout,clearTimeout});
  vm.runInContext(await read('media-viewer/lib/site-settings.js'),ctx);
  vm.runInContext(await read('media-viewer/background.js'),ctx);
  const update=opts=>listener({type:'blobViewerSitesChanged',...opts});
  const main=()=>registry.get('blob-viewer-main');
  const isolated=()=>registry.get('blob-viewer-isolated');
  await update({tabId:7,inject:true});
  assert.ok(isolated().matches.includes('*://*.tiktok.com/*'));
  assert.ok(main().matches.includes('*://*.instagram.com/*'));
  assert.ok(!main().matches.some(pattern=>pattern.includes('tiktok.com')));
  assert.deepEqual(Array.from(main().excludeMatches),['*://tiktok.com/*','*://*.tiktok.com/*']);
  assert.equal(main().runAt,'document_start');
  assert.equal(executions.length,1);
  assert.notEqual(executions[0].world,'MAIN');
  assert.equal(css.length,1);
  const request=sender=>listener({type:'blobViewerEnsureTikTokBridge'},sender);
  const sender={url:tab.url,frameId:0,tab};
  await assert.rejects(request({...sender,url:'https://not-tiktok.example/'}),/not enabled/);
  await assert.rejects(request({...sender,frameId:1}),/not enabled/);
  await assert.rejects(request({...sender,tab:{id:7,url:'https://example.org/'}}),/not enabled/);
  assert.equal(executions.length,1);
  assert.equal((await request(sender)).ok,true);
  assert.equal(executions[1].world,'MAIN');
  assert.deepEqual(Array.from(executions[1].target.frameIds),[0]);
  assert.ok(executions[1].files.includes('media-viewer/bridge/page-bridge.js'));
  assert.ok(!executions[1].files.includes('media-viewer/bridge/tiktok-early-opt-in.js'));
  stored.viewerTikTokEarlyTracing=true;
  await update({tabId:7,inject:true});
  assert.equal(main().excludeMatches.length,0);
  assert.equal(executions[2].world,'MAIN');
  assert.equal(main().js[0],'media-viewer/bridge/tiktok-early-opt-in.js');
  assert.equal(executions[2].files[0],'media-viewer/bridge/tiktok-early-opt-in.js');
  stored.viewerTikTokEarlyTracing=false;
  await update();
  assert.ok(main().excludeMatches.includes('*://*.tiktok.com/*'));
  stored.enabledSites=[{host:'www.tiktok.com',includeSubdomains:false}];
  await update();
  assert.equal(main(),undefined);
  assert.ok(isolated().matches.includes('*://www.tiktok.com/*'));
  stored.enabledSites=[{host:'instagram.com',includeSubdomains:true}];
  await assert.rejects(request(sender),/not enabled/);
});

test('TikTok bridge never wraps fetch or XHR even when early tracing is opted in; Instagram capture remains intact',async()=>{
  const source=await read('media-viewer/bridge/page-bridge.js');
  for(const [hostname,early] of [['www.tiktok.com',false],['www.tiktok.com',true],['www.instagram.com',false],['example.org',false]]){
    const listeners=new Map();
    const window={fetch:()=>Promise.resolve({}),postMessage(){},addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:type=>listeners.delete(type)};
    class XHR{open(){}send(){}}
    class FakeResponse{arrayBuffer(){return Promise.resolve(new ArrayBuffer(0));}}
    class FakeMediaSource{addSourceBuffer(){return new FakeBuffer();}}
    class FakeBuffer{appendBuffer(){}}
    class FakeURL{static createObjectURL(){return 'blob:test'}}
    window.XMLHttpRequest=XHR;
    const native=[window.fetch,XHR.prototype.open,XHR.prototype.send];
    const nativeAppend=FakeBuffer.prototype.appendBuffer;
    const nativeAdd=FakeMediaSource.prototype.addSourceBuffer, nativeCreate=FakeURL.createObjectURL,nativeArray=FakeResponse.prototype.arrayBuffer;
    const ctx=vm.createContext({window,location:{hostname},Response:FakeResponse,URL:FakeURL,MediaSource:FakeMediaSource,SourceBuffer:FakeBuffer});
    if(early)vm.runInContext(await read('media-viewer/bridge/tiktok-early-opt-in.js'),ctx);
    vm.runInContext(source,ctx);
    assert.equal(window.__blobViewerTikTokEarlyOptIn,undefined);
    const current=[window.fetch,XHR.prototype.open,XHR.prototype.send];
    if(hostname==='www.instagram.com')assert.ok(current.every((fn,i)=>fn!==native[i]));
    else assert.deepEqual(current,native);
    if(hostname==='www.tiktok.com'&&!early){
      assert.equal(FakeBuffer.prototype.appendBuffer,nativeAppend);
      assert.equal(FakeMediaSource.prototype.addSourceBuffer,nativeAdd);
      assert.equal(FakeURL.createObjectURL,nativeCreate);
      assert.equal(FakeResponse.prototype.arrayBuffer,nativeArray);
    }else assert.notEqual(FakeBuffer.prototype.appendBuffer,nativeAppend,'early MSE tracing retained');
    listeners.get('message')({source:window,data:{source:'blob-image-viewer',type:'teardown'}});
    assert.deepEqual([window.fetch,XHR.prototype.open,XHR.prototype.send],native);
    assert.equal(FakeBuffer.prototype.appendBuffer,nativeAppend);
  }
});

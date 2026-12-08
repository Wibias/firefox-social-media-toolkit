import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('page bridge teardown restores hooks, clears timers and observer, and permits reinjection',async()=>{
 const source=await read('media-viewer/bridge/page-bridge.js');
 const listeners=new Map(), activeTimers=new Set();let timer=0, disconnects=0;
 const win={fetch:async()=>({}),postMessage(){},addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:(type,fn)=>{if(listeners.get(type)===fn)listeners.delete(type);},setInterval:()=>{activeTimers.add(++timer);return timer;},clearInterval:id=>activeTimers.delete(id)};
 class FakeXHR{open(){}send(){}}
 class FakeResponse{arrayBuffer(){return Promise.resolve(new ArrayBuffer(0));}}
 class FakeMediaSource{addSourceBuffer(){return new FakeBuffer();}}
 class FakeBuffer{appendBuffer(){}}
 class FakeURL{static createObjectURL(){return 'blob:test';}}
 class FakeObserver{observe(){}disconnect(){disconnects++;}}
 win.XMLHttpRequest=FakeXHR;
 const original=[win.fetch,FakeXHR.prototype.open,FakeXHR.prototype.send,FakeResponse.prototype.arrayBuffer,FakeMediaSource.prototype.addSourceBuffer,FakeBuffer.prototype.appendBuffer,FakeURL.createObjectURL];
 const hooks=()=>[win.fetch,FakeXHR.prototype.open,FakeXHR.prototype.send,FakeResponse.prototype.arrayBuffer,FakeMediaSource.prototype.addSourceBuffer,FakeBuffer.prototype.appendBuffer,FakeURL.createObjectURL];
 const ctx=vm.createContext({window:win,location:{hostname:"www.instagram.com"},document:{querySelectorAll:()=>[]},Response:FakeResponse,URL:FakeURL,MediaSource:FakeMediaSource,SourceBuffer:FakeBuffer,PerformanceObserver:FakeObserver,performance:{getEntriesByType:()=>[],now:()=>0}});
 const teardown=()=>listeners.get('message')({source:win,data:{source:'blob-image-viewer',type:'teardown'}});
 vm.runInContext(source,ctx);assert.ok(hooks().every((hook,i)=>hook!==original[i]));assert.equal(activeTimers.size,1);
 teardown();assert.deepEqual(hooks(),original);assert.equal(activeTimers.size,0);assert.equal(disconnects,1);assert.equal(listeners.size,0);
 vm.runInContext(source,ctx);const thirdParty=()=>{};win.fetch=thirdParty;teardown();assert.equal(win.fetch,thirdParty);assert.equal(activeTimers.size,0);assert.equal(disconnects,2);
});
test('ready viewer transport is bounded and source tab closure cancels the stream',async()=>{
 const source=await read('media-viewer/background.js');let listener,removed;const messages=[];let hold;
 const event=()=>({addListener(){}});
 const browser={runtime:{getURL:p=>'moz-extension://test/'+p,onMessage:{addListener:fn=>listener=fn},onInstalled:event(),onStartup:event()},storage:{local:{get:async()=>({})},onChanged:event()},tabs:{onRemoved:{addListener:fn=>removed=fn},create:async()=>({id:42}),sendMessage:async(id,message)=>{messages.push({id,message});if(message.type==='blobMediaStreamChunk')await new Promise(r=>hold=r);}},scripting:{getRegisteredContentScripts:async()=>[],registerContentScripts:async()=>{},unregisterContentScripts:async()=>{}}};
 const ctx=vm.createContext({browser,console,URL,ArrayBuffer,setTimeout:()=>1,clearTimeout(){}});vm.runInContext(await read('media-viewer/lib/site-settings.js'),ctx);vm.runInContext(source,ctx);
 const sender={tab:{id:5}},viewer={tab:{id:42}};
 const open=()=>listener({type:'openBlobMediaStream',kind:'video',sourceRequestId:'s1'},sender);
 const {requestId}=await open();await listener({type:'viewerReady',requestId},viewer);
 const chunk=()=>listener({type:'blobMediaStreamChunk',requestId,bytes:new ArrayBuffer(9*1024*1024)},sender);
 await chunk();await assert.rejects(chunk(),/buffer is full/);hold?.();
 assert.ok(messages.some(x=>x.id===5&&x.message.type==='cancelBlobMediaStream'));assert.ok(messages.some(x=>x.id===42&&x.message.type==='blobMediaStreamError'));
 const next=await open();await listener({type:'viewerReady',requestId:next.requestId},viewer);removed(5);
 assert.ok(messages.some(x=>x.id===42&&x.message.requestId===next.requestId&&/source tab was closed/.test(x.message.error)));
});

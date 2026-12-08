import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
const valid='https://v16-webapp-prime.tiktok.com/video/tos/useast2a/test-file/?mime_type=video_mp4&signature=fixture';
async function setup(){
 let listener, removed, calls=[], enabled=true, permitted=true, response=()=>new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'video/mp4'}});
 const ev=()=>({addListener(){}});
 const browser={runtime:{onMessage:{addListener:fn=>listener=fn},onInstalled:ev(),onStartup:ev()},storage:{local:{get:async()=>({enabledSites:enabled?[{host:'tiktok.com',includeSubdomains:true}]:[]})},onChanged:ev()},tabs:{onRemoved:{addListener:fn=>removed=fn}},permissions:{contains:async()=>permitted}};
 const ctx=vm.createContext({browser,console,URL,ArrayBuffer,AbortController,Blob,setTimeout,clearTimeout,fetch:async(url,opts)=>{calls.push({url,opts});return response(opts)}});
 vm.runInContext(await read('media-viewer/lib/site-settings.js'),ctx); vm.runInContext(await read('media-viewer/background.js'),ctx);
 const sender={url:'https://www.tiktok.com/foryou',frameId:0,tab:{id:5,url:'https://www.tiktok.com/foryou'}};
 return {calls,sender,removed,enable:v=>enabled=v,permit:v=>permitted=v,respond:fn=>response=fn,run:(url=valid,from=sender)=>listener({type:'blobViewerTikTokDownload',requestId:'test',url},from)};
}
test('background download uses only existing permission, full MP4, no credentials or redirects',async()=>{
 const s=await setup(); const result=await s.run();assert.equal(result.ok,true);assert.deepEqual([...new Uint8Array(result.bytes)],[1,2,3]);assert.equal(s.calls[0].opts.credentials,'omit');assert.equal(s.calls[0].opts.redirect,'error');assert.equal(s.calls[0].url,valid);
 s.permit(false);assert.match((await s.run()).reason,/permission/);assert.equal(s.calls.length,1);
});
test('reject untrusted origins, non-video paths, wrong sender, disabled viewer',async()=>{
 const s=await setup();for(const url of [valid.replace('tiktok.com','tiktok.com.evil.example'),valid.replace('https:','http:'),valid.replace('/video/tos/','/api/'),valid.replace('mime_type=video_mp4','mime_type=text_html')])assert.equal((await s.run(url)).ok,false);
 assert.equal((await s.run(valid,{...s.sender,frameId:1})).ok,false);assert.equal((await s.run(valid,{...s.sender,url:'https://example.com/'})).ok,false);s.enable(false);assert.equal((await s.run()).ok,false);assert.equal(s.calls.length,0);
});
test('HTTP denial, partial response and HTML are rejected with reason',async()=>{
 const s=await setup();for(const [response,reason] of [[()=>new Response(null,{status:403}),/HTTP 403/],[()=>new Response(new Uint8Array([1]),{status:206}),/incomplete/],[()=>new Response('html',{headers:{'content-type':'text/html'}}),/response type/]]){s.respond(response);assert.match((await s.run()).reason,reason);}
});
test('closing source tab aborts download and frees slot',async()=>{
 const s=await setup();s.respond(opts=>new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true})));const pending=s.run();while(!s.calls.length)await new Promise(r=>setTimeout(r,0));assert.match((await s.run()).reason,/busy/);s.removed(5);assert.match((await pending).reason,/cancelled/);s.respond(()=>new Response(new Uint8Array([1]),{headers:{'content-type':'video/mp4'}}));assert.equal((await s.run()).ok,true);
});

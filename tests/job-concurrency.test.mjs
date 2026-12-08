import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
const source = await readFile(new URL('../background.js',import.meta.url),'utf8');
const tick = () => new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};}
async function setup(){
  const state={blockList:[]}, requests=[], alarms=[];
  const event=()=>({addListener(){}});
  const browser={
    storage:{local:{async get(key){await tick();if(typeof key==='string')return {[key]:structuredClone(state[key])};return {...key,...structuredClone(state)};},async set(value){await tick();Object.assign(state,structuredClone(value));}},sync:{get:async d=>d},onChanged:event()},
    alarms:{clear:async()=>true,create:async(name,info)=>{alarms.push(info.when);},onAlarm:event()},
    runtime:{onMessage:event(),onStartup:event(),onInstalled:event()},action:{setBadgeText(){},setBadgeBackgroundColor(){}}
  };
  const api=platform=>username=>{const wait=deferred();requests.push({platform,username,...wait});return wait.promise;};
  const ctx=vm.createContext({browser,crypto:webcrypto,console,URL,setTimeout:()=>1,clearTimeout(){},SocialMediaBlockApi:{blockInstagramUser:api('instagram'),blockInstagramUserManual:api('instagram-manual'),blockXUser:api('x'),blockTikTokUser:api('tiktok'),blockTwitchUser:api('twitch')}});
  vm.runInContext(source,ctx);await tick();await tick();await tick();
  const run=expr=>vm.runInContext(expr,ctx);
  const waitFor=async n=>{for(let i=0;i<100&&requests.length<n;i++)await tick();assert.equal(requests.length,n);};
  return {state,requests,alarms,run,waitFor};
}
test('stop while API call pending never resurrects job or removes queued username',async()=>{
  const e=await setup();await e.run('mutateBlockList("x","alpha","add")');await e.run('startJob("x",["alpha","beta"],1000)');
  const running=e.run('processQueue()');await e.waitFor(1);await e.run('stopJob()');
  const stopped=structuredClone(e.state.job);e.requests[0].resolve({type:'blocked',message:'late'});await running;
  assert.deepEqual(e.state.job,stopped);assert.equal(e.state.job.status,'stopped');assert.equal(e.state.blockList.length,1);
});
test('new job replaces old job while old API call pending',async()=>{
  const e=await setup();await e.run('startJob("instagram",["alpha"],1000)');const running=e.run('processQueue()');await e.waitFor(1);
  await e.run('startJob("twitch",["beta"],1000)');const nextId=e.state.job.id;e.requests[0].resolve({type:'feedbackRequired',message:'late'});await running;
  assert.equal(e.state.job.id,nextId);assert.equal(e.state.job.platform,'twitch');assert.equal(e.state.job.mode,'api');assert.equal(e.state.job.stats.total,0);
  const next=e.run('processQueue()');await e.waitFor(2);assert.equal(e.requests[1].username,'beta');e.requests[1].resolve({type:'blocked',message:'success'});await next;assert.equal(e.state.job.status,'done');
});
test('concurrent add/remove/clear preserve other platforms and reject invalid input',async()=>{
  const e=await setup();await Promise.all(Array.from({length:50},(_,i)=>e.run(`mutateBlockList("instagram","u${i}","add")`)));
  assert.equal(e.state.blockList.length,50);
  await Promise.all([e.run('mutateBlockList("x","x1","add")'),e.run('mutateBlockList("instagram","u1","remove")'),e.run('mutateBlockList("twitch","t1","add")'),e.run('mutateBlockList("instagram",null,"clear")')]);
  assert.deepEqual(e.state.blockList,[{platform:'x',username:'x1'},{platform:'twitch',username:'t1'}]);
  await assert.rejects(e.run('mutateBlockList("__proto__","u","add")'),/Invalid/);
});
test('persisted active lock re-arms a wakeup instead of stalling forever',async()=>{
 const e=await setup();await e.run('startJob("x",["alpha"],1000)');e.state.job.processingUsername='alpha';e.state.job.processingStartedAt=Date.now();
 const count=e.alarms.length;await e.run('processQueue()');assert.equal(e.requests.length,0);assert.equal(e.alarms.length,count+1);assert.ok(e.alarms.at(-1)>Date.now()+100000);
});

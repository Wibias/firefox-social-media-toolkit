import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
const source = await readFile(new URL('../background.js',import.meta.url),'utf8');
const tick = () => new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};}
async function setup(){
  const state={blockList:[]}, session={}, requests=[], alarms=[], cookieQueries=[], listeners=[];
  const event=()=>({addListener(){}});
  const authCookie={name:"auth_token",domain:".x.com",storeId:"firefox-container-1",path:"/",value:"original"};
  const browser={
    storage:{local:{async get(key){await tick();if(typeof key==='string')return {[key]:structuredClone(state[key])};return {...key,...structuredClone(state)};},async set(value){await tick();Object.assign(state,structuredClone(value));}},sync:{get:async d=>d},session:{async get(key){return {[key]:session[key]};},async set(value){Object.assign(session,value);}},onChanged:event()},
    alarms:{clear:async()=>true,create:async(name,info)=>{alarms.push(info.when);},onAlarm:event()},
    runtime:{onMessage:{addListener(fn){listeners.push(fn);}},onStartup:event(),onInstalled:event()},
    cookies:{async get(query){cookieQueries.push(query);return {value:'mock-csrf-token'};}, async getAll({domain}){return domain === 'x.com' ? [authCookie] : [];}},action:{setBadgeText(){},setBadgeBackgroundColor(){}}
  };
  const api=platform=>(username,context)=>{const wait=deferred();requests.push({platform,username,context,...wait});return wait.promise;};
  const ctx=vm.createContext({browser,crypto:webcrypto,console,URL,TextEncoder,setTimeout:(fn, delay) => delay === 200 ? setTimeout(fn, delay) : 1,clearTimeout,SocialMediaBlockApi:{prepareJobContext:async(platform,initiatingTabId)=>{if(!Number.isInteger(initiatingTabId))throw new Error('No start tab');return {tabId:initiatingTabId,cookieStoreId:'firefox-container-1',windowId:1};},blockInstagramUser:api('instagram'),blockInstagramUserManual:api('instagram-manual'),blockXUser:api('x'),blockTikTokUser:api('tiktok'),blockTwitchUser:api('twitch')}});
  vm.runInContext(source,ctx);await tick();await tick();await tick();
  const run=expr=>vm.runInContext(expr,ctx);
  const waitFor=async n=>{for(let i=0;i<100&&requests.length<n;i++)await tick();assert.equal(requests.length,n);};
  return {state,session,requests,alarms,run,waitFor,cookieQueries,receive:(message,sender)=>listeners[0](message,sender)};
}
test('stop while API call pending never resurrects job or removes queued username',async()=>{
  const e=await setup();await e.run('mutateBlockList("x","alpha","add")');await e.run('startJob("x",["alpha","beta"],1000,7)');
  const running=e.run('processQueue()');await e.waitFor(1);await e.run('stopJob()');
  const stopped=structuredClone(e.state.job);e.requests[0].resolve({type:'blocked',message:'late'});await running;
  assert.deepEqual(e.state.job,stopped);assert.equal(e.state.job.status,'stopped');assert.equal(e.state.blockList.length,1);
});
test('new job replaces old job while old API call pending',async()=>{
  const e=await setup();await e.run('startJob("instagram",["alpha"],1000,8)');const running=e.run('processQueue()');await e.waitFor(1);
  await e.run('startJob("twitch",["beta"],1000,9)');const nextId=e.state.job.id;e.requests[0].resolve({type:'feedbackRequired',message:'late'});await running;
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
 const e=await setup();await e.run('startJob("x",["alpha"],1000,7)');e.state.job.processingUsername='alpha';e.state.job.processingStartedAt=Date.now();
 const count=e.alarms.length;await e.run('processQueue()');assert.equal(e.requests.length,0);assert.equal(e.alarms.length,count+1);assert.ok(e.alarms.at(-1)>Date.now()+100000);
});

test("TikTok CSRF lookup rejects other origins, frames and unknown cookie stores",async()=>{
  const e=await setup();
  const valid={url:"https://www.tiktok.com/foryou",frameId:0,tab:{id:5,url:"https://www.tiktok.com/foryou",cookieStoreId:"firefox-container-2"}};
  const action={type:"tiktok-get-csrf"};
  for(const sender of [
    {...valid,frameId:1},
    {...valid,url:"http://www.tiktok.com/foryou",tab:{...valid.tab,url:"http://www.tiktok.com/foryou"}},
    {...valid,url:"https://www.tiktok.com.evil.test/",tab:{...valid.tab,url:"https://www.tiktok.com.evil.test/"}},
    {...valid,tab:{...valid.tab,url:"https://example.test/"}},
    {...valid,tab:{...valid.tab,cookieStoreId:null}},
    {...valid,tab:{...valid.tab,id:undefined}},
    {...valid,url:undefined},
  ]){
    const denied=await e.receive(action,sender);
    assert.equal(denied.csrfToken,"");
    assert.equal(denied.debug.denied,true);
  }
  assert.equal(e.cookieQueries.length,0);
  const allowed=await e.receive(action,valid);
  assert.equal(allowed.csrfToken,"mock-csrf-token");
  assert.equal(e.cookieQueries.length,1);
  assert.equal(e.cookieQueries[0].storeId,"firefox-container-2");
  assert.equal(e.cookieQueries[0].url,valid.url);
});

test("queued job persists its execution context across items",async()=>{
  const e=await setup();
  await e.run('startJob("x",["alpha","beta"],1000,7)');
  const binding=structuredClone(e.state.job.executionContext);
  assert.equal(binding.tabId,7);
  assert.equal(binding.cookieStoreId,"firefox-container-1");
  const first=e.run("processQueue()");await e.waitFor(1);
  assert.deepEqual(e.requests[0].context,binding);
  e.requests[0].resolve({type:"blocked",message:"ok"});await first;
  const second=e.run("processQueue()");await e.waitFor(2);
  assert.deepEqual(e.requests[1].context,binding);
  e.requests[1].resolve({type:"blocked",message:"ok"});await second;
  assert.equal(e.state.job.status,"done");
});

test("browser-session loss stops a job without dispatching or dropping its queue",async()=>{
  const e=await setup();
  await e.run('startJob("x",["alpha"],1000,7)');
  for(const key of Object.keys(e.session))delete e.session[key];
  await e.run("processQueue()");
  assert.equal(e.requests.length,0);
  assert.equal(e.state.job.status,"stopped");
  assert.deepEqual(e.state.job.queue,["alpha"]);
});

test("legacy unbound jobs stop instead of selecting another account",async()=>{
  const e=await setup();
  await e.run('startJob("x",["alpha"],1000,7)');
  delete e.state.job.executionContext;
  await e.run("processQueue()");
  assert.equal(e.requests.length,0);
  assert.equal(e.state.job.status,"stopped");
  assert.deepEqual(e.state.job.queue,["alpha"]);
});

test("relevant login-cookie change stops a job without losing pending work",async()=>{
  const e=await setup();
  await e.run('mutateBlockList("x","alpha","add")');
  await e.run('startJob("x",["alpha","beta"],1000,7)');
  const running=e.run("processQueue()");
  await e.waitFor(1);
  await e.run('onJobAuthCookieChanged({cookie:{name:"auth_token",domain:".x.com",storeId:"firefox-container-1",value:"test-secret-not-to-be-persisted"},removed:true,cause:"overwrite"})');
  assert.equal(e.state.job.status,"stopped");
  assert.deepEqual(e.state.job.queue,["alpha","beta"]);
  assert.ok(!JSON.stringify(e.state).includes("test-secret-not-to-be-persisted"));
  e.requests[0].resolve({type:"blocked",message:"late"});
  await running;
  assert.equal(e.state.job.status,"stopped");
  assert.equal(e.state.blockList.length,1);
});

test("unrelated cookies, hosts and stores do not stop the job",async()=>{
  const e=await setup();
  await e.run('startJob("x",["alpha"],1000,7)');
  for (const cookie of [
    {name:"auth_token",domain:".x.com",storeId:"firefox-default"},
    {name:"auth_token",domain:".notx.com",storeId:"firefox-container-1"},
    {name:"auth_token",domain:".x.com.evil.test",storeId:"firefox-container-1"},
    {name:"theme",domain:".x.com",storeId:"firefox-container-1"},
    {name:"auth-token",domain:".twitch.tv",storeId:"firefox-container-1"},
  ]) {
    await e.run("onJobAuthCookieChanged("+JSON.stringify({cookie})+")");
    assert.equal(e.state.job.status,"running");
  }
  await e.run('onJobAuthCookieChanged({cookie:{name:"twid",domain:".twitter.com",storeId:"firefox-container-1"}})');
  assert.equal(e.state.job.status,"stopped");
});

for (const [label, replacement, expected] of [
  ["same value", {value:"original", expirationDate:300}, "running"],
  ["different value", {value:"new-login"}, "stopped"],
  ["missing replacement", null, "stopped"],
  ["different cookie path", {value:"original",path:"/other"}, "stopped"],
  ["different partition", {value:"original",partitionKey:{topLevelSite:"https://other.example"}}, "stopped"],
]) {
  test("auth overwrite: " + label, async () => {
    const e = await setup();
    await e.run('startJob("x",["alpha"],1000,7)');
    const cookie = {name:"auth_token",domain:".x.com",storeId:"firefox-container-1",path:"/",value:"original"};
    const notify = change => e.run("onJobAuthCookieChanged(" + JSON.stringify(change) + ")");
    const overwriteCookie = replacement?.value === "new-login" ? {...cookie,value:replacement.value} : cookie;
    await new Promise(resolve => setTimeout(resolve, 5));
    const overwritten = notify({cookie:overwriteCookie,removed:true,cause:"overwrite"});
    const next = e.run("processQueue()");
    if (replacement) await notify({cookie:{...cookie,...replacement},removed:false,cause:"explicit"});
    await overwritten;
    if (expected === "running") {
      await e.waitFor(1);
      e.requests[0].resolve({type:"blocked",message:"ok"});
      await next;
      assert.equal(e.state.job.status,"done");
    } else {
      await next;
      assert.equal(e.requests.length,0);
      assert.equal(e.state.job.status,"stopped");
      assert.deepEqual(e.state.job.queue,["alpha"]);
    }
    assert.ok(!JSON.stringify([e.state,e.session]).includes('"original"'));
    assert.ok(!JSON.stringify([e.state,e.session]).includes('"new-login"'));
  });
}

test("bookmarks are opt-in and retain a normalized post link, not media", async () => {
  const e = await setup();
  const popup = {url:"moz-extension://toolkit/popup/popup.html"};
  e.run('browser.runtime.getURL = path => "moz-extension://toolkit/" + path');
  const ask = (operation,args={}) => e.receive({type:"post-bookmarks",operation,...args},popup);
  const post = {url:"https://www.instagram.com/p/ABCdEf123/?token=do-not-retain",note:"Watch later"};
  assert.equal((await ask("read")).enabled,false);
  await assert.rejects(ask("save",post),/ausgeschaltet/);
  assert.equal(e.state.postBookmarks,undefined);
  await ask("enable",{enabled:true});
  for (const url of ["blob:https://www.instagram.com/blob","https://cdn.example.test/private.jpg",
    "https://www.instagram.com.evil.test/p/ABCdEf123/"]) {
    await assert.rejects(ask("save",{url,note:"no"}),/Beitragslink/);
  }
  await ask("save",post);
  assert.deepEqual(e.state.postBookmarks,[{url:"https://www.instagram.com/p/ABCdEf123/",note:"Watch later"}]);
  await ask("enable",{enabled:false});
  await assert.rejects(ask("save",post),/ausgeschaltet/);
  await ask("remove",{url:e.state.postBookmarks[0].url});
  assert.equal(e.state.postBookmarks.length,0);
});

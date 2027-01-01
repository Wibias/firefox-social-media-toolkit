import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
const source = await readFile(new URL('../background.js',import.meta.url),'utf8');
const platforms = await readFile(new URL('../lib/platform-detect.js',import.meta.url),'utf8');
const tick = () => new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};}
async function setup(lists = {}){
  const blockList = Object.entries(lists).flatMap(([platform, names]) => names.map(username => ({ platform, username })));
  const state={blockList}, session={}, requests=[], alarms=[], cookieQueries=[], listeners=[];
  const event=()=>({addListener(){}});
  const authCookie={name:"auth_token",domain:".x.com",storeId:"firefox-container-1",path:"/",value:"original"};
  const instagramCookie={name:"sessionid",domain:".instagram.com",storeId:"firefox-container-1",path:"/",value:"ig-fixture",sameSite:"lax"};
  const browser={
    storage:{local:{async get(key){await tick();if(typeof key==='string')return {[key]:structuredClone(state[key])};return {...key,...structuredClone(state)};},async set(value){await tick();Object.assign(state,structuredClone(value));}},sync:{get:async d=>d},session:{async get(key){return {[key]:session[key]};},async set(value){Object.assign(session,value);}},onChanged:event()},
    alarms:{clear:async()=>true,create:async(name,info)=>{alarms.push(info.when);},onAlarm:event()},
    runtime:{onMessage:{addListener(fn){listeners.push(fn);}},onStartup:event(),onInstalled:event()},
    cookies:{async get(query){cookieQueries.push(query);return {value:'mock-csrf-token'};}, async getAll({domain}){return domain === 'x.com' ? [authCookie] : domain === 'instagram.com' ? [instagramCookie] : [];}},action:{setBadgeText(){},setBadgeBackgroundColor(){}}
  };
  const api=platform=>(username,context)=>{const wait=deferred();requests.push({platform,username,context,...wait});return wait.promise;};
  const ctx=vm.createContext({browser,crypto:webcrypto,console,URL,TextEncoder,setTimeout:(fn, delay) => delay === 200 ? setTimeout(fn, delay) : 1,clearTimeout,SocialMediaBlockApi:{prepareJobContext:async(platform,initiatingTabId)=>{if(!Number.isInteger(initiatingTabId))throw new Error('No start tab');return {tabId:initiatingTabId,cookieStoreId:'firefox-container-1',windowId:1};},blockInstagramUser:api('instagram'),blockInstagramUserManual:api('instagram-manual'),blockXUser:api('x'),blockTikTokUser:api('tiktok'),blockTwitchUser:api('twitch')}});
  vm.runInContext(platforms,ctx);vm.runInContext(source,ctx);await tick();await tick();await tick();
  const run=expr=>vm.runInContext(expr,ctx);
  const waitFor=async n=>{for(let i=0;i<100&&requests.length<n;i++)await tick();assert.equal(requests.length,n);};
  return {state,session,requests,alarms,run,waitFor,cookieQueries,receive:(message,sender)=>listeners[0](message,sender)};
}
test('stop while API call pending never resurrects job or removes queued username',async()=>{
  const e=await setup({x:["beta"]});await e.run('mutateBlockList("x","alpha","add")');await e.run('startJob("x",["alpha","beta"],1000,7)');
  const running=e.run('processQueue("x")');await e.waitFor(1);await e.run('stopJob("x")');
  const stopped=structuredClone(e.state["smb-job:x"]);e.requests[0].resolve({type:'blocked',message:'late'});await running;
  assert.deepEqual(e.state["smb-job:x"],stopped);assert.equal(e.state['smb-job:x'].status,'stopped');assert.deepEqual(e.state.blockList.map(row => row.username), ["beta", "alpha"]);
});
test("different platforms dispatch independently, while a second job on the same platform is rejected", async () => {
  const e=await setup({instagram:["alpha"],twitch:["beta"]});
  await Promise.all([e.run('startJob("instagram",["alpha"],1000,8)'),e.run('startJob("twitch",["beta"],1000,9)')]);
  const first=e.run('processQueue("instagram")');
  const second=e.run('processQueue("twitch")');
  await e.waitFor(2);
  assert.deepEqual(e.requests.map(row => row.platform).sort(), ["instagram","twitch"]);
  await assert.rejects(e.run('startJob("instagram",["new"],1000,8)'),/bereits/);
  await e.run('stopJob("instagram")');
  const instagram=e.requests.find(row => row.platform==="instagram");
  const twitch=e.requests.find(row => row.platform==="twitch");
  instagram.resolve({type:"blocked",message:"late"});
  twitch.resolve({type:"blocked",message:"ok"});
  await Promise.all([first,second]);
  assert.equal(e.state["smb-job:instagram"].status,"stopped");
  assert.deepEqual(e.state["smb-job:instagram"].queue,["alpha"]);
  assert.equal(e.state["smb-job:twitch"].status,"done");
});

for (const type of ["feedbackRequired", "rateLimited", "skipped", "error", "blocked"]) {
  test("Instagram queue preserves unconfirmed accounts: " + type, async () => {
    const e = await setup({ instagram: ["alpha", "beta"] });
    await e.run('startJob("instagram",["alpha","beta"],1000,8)');
    const pending = e.run('processQueue("instagram")');
    await e.waitFor(1);
    e.requests[0].resolve({ type, message: type });
    await pending;
    const job = e.state["smb-job:instagram"];
    const paused = ["feedbackRequired", "rateLimited"].includes(type);
    assert.equal(job.status, paused ? "stopped" : "running");
    assert.deepEqual(job.queue, paused ? ["alpha","beta"] : ["beta"]);
    assert.equal(job.stats.blocked, type === "blocked" ? 1 : 0);
    assert.deepEqual(e.state.blockList.map(row => row.username), type === "blocked" ? ["beta"] : ["alpha","beta"]);
    if (paused) {
      await e.run('processQueue("instagram")');
      assert.equal(e.requests.length, 1);
    }
  });
}

test("rate limit and account changes hold only the affected platform", async () => {
  const e=await setup({x:["alpha","another"],twitch:["beta","gamma"]});
  await e.run('startJob("x",["alpha","another"],1000,7)');
  await e.run('startJob("twitch",["beta","gamma"],1000,9)');
  const first=e.run('processQueue("x")');
  const second=e.run('processQueue("twitch")');
  await e.waitFor(2);
  e.requests.find(row=>row.platform==="x").resolve({type:"rateLimited",message:"wait",retryAfterMs:60000});
  e.requests.find(row=>row.platform==="twitch").resolve({type:"blocked",message:"ok"});
  await Promise.all([first,second]);
  assert.ok(e.state["smb-job:x"].retryNotBefore > Date.now());
  const noRepeat=e.run('processQueue("x")');
  const next=e.run('processQueue("twitch")');
  await e.waitFor(3);
  assert.equal(e.requests[2].username,"gamma");
  await noRepeat;
  await e.run('onJobAuthCookieChanged({cookie:{name:"auth_token",domain:".x.com",storeId:"firefox-container-1"}})');
  assert.equal(e.state["smb-job:x"].status,"stopped");
  assert.equal(e.state["smb-job:twitch"].status,"running");
  await e.run('startJob("x",["alpha","another"],1000,7)');
  await e.run('processQueue("x")');
  assert.equal(e.requests.length,3,"a restart must not clear the rate limit");
  e.requests[2].resolve({type:"blocked",message:"ok"});
  await next;
});

test("batch start uses only allowed platforms in the current window and container", async () => {
  const e=await setup();
  const tabs=[
    {id:2,windowId:1,cookieStoreId:"firefox-container-1",url:"https://x.com/"},
    {id:3,windowId:1,cookieStoreId:"firefox-container-1",url:"https://twitch.tv/"},
    {id:4,windowId:1,cookieStoreId:"firefox-container-2",url:"https://tiktok.com/"},
    {id:5,windowId:2,cookieStoreId:"firefox-container-1",url:"https://instagram.com/"},
  ];
  e.run('browser.tabs = {get:async () => ({windowId:1,cookieStoreId:"firefox-container-1"}),query:async () => '+JSON.stringify(tabs)+'}; browser.permissions={contains:async ({origins})=>!origins.some(origin=>origin.includes("twitch.tv"))};');
  for(const platform of ["x","tiktok","twitch","instagram"]) {
    await e.run('mutateBlockList('+JSON.stringify(platform)+',"fixture","add")');
  }
  const results=await e.run("startQueuedPlatforms(1000,2)");
  assert.equal(results.find(row=>row.platform==="x").status,"started");
  assert.equal(results.filter(row=>row.status==="skipped").length,3);
  assert.equal(e.state["smb-job:x"].executionContext.tabId,2);
  assert.equal(e.state["smb-job:twitch"],undefined);
  assert.equal(e.state["smb-job:tiktok"],undefined);
  assert.equal(e.state["smb-job:instagram"],undefined);
});

test("legacy running queue is kept but never dispatched on upgrade", async () => {
  const e=await setup();
  e.state.job={platform:"x",status:"running",queue:["pending"]};
  await e.run("restoreQueues()");
  assert.equal(e.requests.length,0);
  assert.equal(e.state.job,null);
  assert.equal(e.state["smb-job:x"].status,"stopped");
  assert.deepEqual(e.state["smb-job:x"].queue,["pending"]);
});

test('concurrent add/remove/clear preserve other platforms and reject invalid input',async()=>{
  const e=await setup();await Promise.all(Array.from({length:50},(_,i)=>e.run(`mutateBlockList("instagram","u${i}","add")`)));
  assert.equal(e.state.blockList.length,50);
  await Promise.all([e.run('mutateBlockList("x","x1","add")'),e.run('mutateBlockList("instagram","u1","remove")'),e.run('mutateBlockList("twitch","t1","add")'),e.run('mutateBlockList("instagram",null,"clear")')]);
  assert.deepEqual(e.state.blockList,[{platform:'x',username:'x1'},{platform:'twitch',username:'t1'}]);
  await assert.rejects(e.run('mutateBlockList("__proto__","u","add")'),/Invalid/);
});
test('persisted active lock re-arms a wakeup instead of stalling forever',async()=>{
 const e=await setup({x:["alpha"]});await e.run('startJob("x",["alpha"],1000,7)');e.state['smb-job:x'].processingUsername='alpha';e.state['smb-job:x'].processingStartedAt=Date.now();
 const count=e.alarms.length;await e.run('processQueue("x")');assert.equal(e.requests.length,0);assert.equal(e.alarms.length,count+1);assert.ok(e.alarms.at(-1)>Date.now()+100000);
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
  const e=await setup({x:["alpha","beta"]});
  await e.run('startJob("x",["alpha","beta"],1000,7)');
  const binding=structuredClone(e.state['smb-job:x'].executionContext);
  assert.equal(binding.tabId,7);
  assert.equal(binding.cookieStoreId,"firefox-container-1");
  const first=e.run('processQueue("x")');await e.waitFor(1);
  assert.deepEqual(e.requests[0].context,binding);
  e.requests[0].resolve({type:"blocked",message:"ok"});await first;
  const second=e.run('processQueue("x")');await e.waitFor(2);
  assert.deepEqual(e.requests[1].context,binding);
  e.requests[1].resolve({type:"blocked",message:"ok"});await second;
  assert.equal(e.state['smb-job:x'].status,"done");
});

test("browser-session loss stops a job without dispatching or dropping its queue",async()=>{
  const e=await setup({x:["alpha"]});
  await e.run('startJob("x",["alpha"],1000,7)');
  for(const key of Object.keys(e.session))delete e.session[key];
  await e.run('processQueue("x")');
  assert.equal(e.requests.length,0);
  assert.equal(e.state['smb-job:x'].status,"stopped");
  assert.deepEqual(e.state['smb-job:x'].queue,["alpha"]);
});

test("legacy unbound jobs stop instead of selecting another account",async()=>{
  const e=await setup({x:["alpha"]});
  await e.run('startJob("x",["alpha"],1000,7)');
  delete e.state['smb-job:x'].executionContext;
  await e.run('processQueue("x")');
  assert.equal(e.requests.length,0);
  assert.equal(e.state['smb-job:x'].status,"stopped");
  assert.deepEqual(e.state['smb-job:x'].queue,["alpha"]);
});

test("relevant login-cookie change stops a job without losing pending work",async()=>{
  const e=await setup({x:["beta"]});
  await e.run('mutateBlockList("x","alpha","add")');
  await e.run('startJob("x",["alpha","beta"],1000,7)');
  const running=e.run('processQueue("x")');
  await e.waitFor(1);
  await e.run('onJobAuthCookieChanged({cookie:{name:"auth_token",domain:".x.com",storeId:"firefox-container-1",value:"test-secret-not-to-be-persisted"},removed:true,cause:"overwrite"})');
  assert.equal(e.state['smb-job:x'].status,"stopped");
  assert.deepEqual(e.state['smb-job:x'].queue,["alpha","beta"]);
  assert.ok(!JSON.stringify(e.state).includes("test-secret-not-to-be-persisted"));
  e.requests[0].resolve({type:"blocked",message:"late"});
  await running;
  assert.equal(e.state['smb-job:x'].status,"stopped");
  assert.deepEqual(e.state.blockList.map(row => row.username), ["beta", "alpha"]);
});

test("unrelated cookies, hosts and stores do not stop the job",async()=>{
  const e=await setup({x:["alpha"]});
  await e.run('startJob("x",["alpha"],1000,7)');
  for (const cookie of [
    {name:"auth_token",domain:".x.com",storeId:"firefox-default"},
    {name:"auth_token",domain:".notx.com",storeId:"firefox-container-1"},
    {name:"auth_token",domain:".x.com.evil.test",storeId:"firefox-container-1"},
    {name:"theme",domain:".x.com",storeId:"firefox-container-1"},
    {name:"auth-token",domain:".twitch.tv",storeId:"firefox-container-1"},
  ]) {
    await e.run("onJobAuthCookieChanged("+JSON.stringify({cookie})+")");
    assert.equal(e.state['smb-job:x'].status,"running");
  }
  await e.run('onJobAuthCookieChanged({cookie:{name:"twid",domain:".twitter.com",storeId:"firefox-container-1"}})');
  assert.equal(e.state['smb-job:x'].status,"stopped");
});

for (const [label, replacement, expected] of [
  ["same value", {value:"original", expirationDate:300}, "running"],
  ["different value", {value:"new-login"}, "stopped"],
  ["missing replacement", null, "stopped"],
  ["different cookie path", {value:"original",path:"/other"}, "stopped"],
  ["different partition", {value:"original",partitionKey:{topLevelSite:"https://other.example"}}, "stopped"],
]) {
  test("auth overwrite: " + label, async () => {
    const e = await setup({x:["alpha"]});
    await e.run('startJob("x",["alpha"],1000,7)');
    const cookie = {name:"auth_token",domain:".x.com",storeId:"firefox-container-1",path:"/",value:"original"};
    const notify = change => e.run("onJobAuthCookieChanged(" + JSON.stringify(change) + ")");
    const overwriteCookie = replacement?.value === "new-login" ? {...cookie,value:replacement.value} : cookie;
    if (!replacement) e.run("browser.cookies.getAll = async () => []");
    await new Promise(resolve => setTimeout(resolve, 5));
    const overwritten = notify({cookie:overwriteCookie,removed:true,cause:"overwrite"});
    const next = e.run('processQueue("x")');
    if (replacement) await notify({cookie:{...cookie,...replacement},removed:false,cause:"explicit"});
    await overwritten;
    if (expected === "running") {
      await e.waitFor(1);
      e.requests[0].resolve({type:"blocked",message:"ok"});
      await next;
      assert.equal(e.state['smb-job:x'].status,"done");
    } else {
      await next;
      assert.equal(e.requests.length,0);
      assert.equal(e.state['smb-job:x'].status,"stopped");
      assert.deepEqual(e.state['smb-job:x'].queue,["alpha"]);
    }
    assert.ok(!JSON.stringify([e.state,e.session]).includes('"original"'));
    assert.ok(!JSON.stringify([e.state,e.session]).includes('"new-login"'));
  });
}

for (const [label, delay] of [["standalone", null], ["late", 250]]) {
  test("unchanged Instagram session continues after " + label + " cookie notification", async () => {
    const e = await setup({instagram:["fixture"]});
    await e.run('startJob("instagram",["fixture"],1000,7)');
    await new Promise(resolve => setTimeout(resolve, 5));
    const cookie = (await e.run('browser.cookies.getAll({domain:"instagram.com"})'))[0];
    const notify = (removed,cause) => e.run("onJobAuthCookieChanged("+JSON.stringify({cookie,removed,cause})+")");
    if (delay) {
      const pending = notify(true,"overwrite");
      await new Promise(resolve => setTimeout(resolve, delay));
      await pending;
    }
    await notify(false,"explicit");
    assert.equal(e.state["smb-job:instagram"].status,"running");
    const next = e.run('processQueue("instagram")');
    await e.waitFor(1);
    e.requests[0].resolve({type:"blocked",message:"ok"});
    await next;
    assert.equal(e.state["smb-job:instagram"].status,"done");
  });
}

for (const [label, token, user, expected] of [
  ["same account", "123%3Anew", "123", "running"],
  ["new account", "456%3Anew", "456", "stopped"],
  ["old user cookie during switch", "456%3Anew", "123", "stopped"],
  ["changed user cookie", "123%3Anew", "456", "stopped"],
  ["unknown format", "opaque", "123", "stopped"],
]) {
  test("Instagram session rotation: " + label, async () => {
    const e = await setup({instagram:["fixture"]});
    const base = (await e.run('browser.cookies.getAll({domain:"instagram.com"})'))[0];
    const setCookies = (session,id) => {
      const cookies = [{...base,value:session},{...base,name:"ds_user_id",value:id,httpOnly:false}];
      e.run("browser.cookies.getAll = async () => "+JSON.stringify(cookies));
      return cookies[0];
    };
    setCookies("123:old","123");
    await e.run('startJob("instagram",["fixture"],1000,7)');
    await new Promise(resolve => setTimeout(resolve,5));
    const cookie = setCookies(token,user);
    await e.run("onJobAuthCookieChanged("+JSON.stringify({cookie,removed:false,cause:"explicit"})+")");
    assert.equal(e.state["smb-job:instagram"].status,expected);
    assert.deepEqual(e.state["smb-job:instagram"].queue,["fixture"]);
    assert.ok(!JSON.stringify([e.state,e.session]).includes(token));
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

for (const [label, change, expected] of [
  ["foreign top-level partition", {partitionKey:{topLevelSite:"https://example.test"},value:"third-party"}, "running"],
  ["same-site partition", {partitionKey:{topLevelSite:"https://www.instagram.com"},value:"other"}, "stopped"],
  ["SameSite metadata only", {sameSite:"no_restriction"}, "running"],
  ["changed token and metadata", {sameSite:"no_restriction",value:"other"}, "stopped"],
  ["logout", null, "stopped"],
]) {
  test("Instagram auth: " + label, async () => {
    const e = await setup({instagram:["fixture"]});
    await e.run('startJob("instagram",["fixture"],1000,7)');
    const cookie = {name:"sessionid",domain:".instagram.com",storeId:"firefox-container-1",
      path:"/",value:"ig-fixture",sameSite:"lax"};
    const notify = event => e.run("onJobAuthCookieChanged(" + JSON.stringify(event) + ")");
    await new Promise(resolve => setTimeout(resolve, 5));
    if (change?.partitionKey) {
      await notify({cookie:{...cookie,...change},removed:false,cause:"explicit"});
    } else if (change) {
      const replacement = {...cookie,...change};
      const overwrite = notify({cookie:replacement,removed:true,cause:"overwrite"});
      await notify({cookie:replacement,removed:false,cause:"explicit"});
      await overwrite;
    } else {
      await notify({cookie,removed:true,cause:"explicit"});
    }
    assert.equal(e.state["smb-job:instagram"].status,expected);
    assert.deepEqual(e.state["smb-job:instagram"].queue,["fixture"]);
    assert.equal(e.requests.length,0);
    assert.ok(!JSON.stringify([e.state,e.session]).includes("ig-fixture"));
  });
}

const igSender = {
  frameId: 0, url: "https://www.instagram.com/p/demo/",
  tab: { id: 8, cookieStoreId: "firefox-default", url: "https://www.instagram.com/p/demo/" }
};
const collect = (e, ...usernames) => e.receive({
  type: "block-list-add-many", platform: "instagram", usernames
}, igSender);

test("Instagram batches require live opt-in while manual additions still work", async () => {
  const e = await setup();
  await e.receive({ type: "block-list-mutate", operation: "add", platform: "instagram", username: "manual" }, igSender);
  assert.deepEqual(await collect(e, "default_off"), [{ platform: "instagram", username: "manual" }]);
  e.state.instagramLikesAutoMark = true;
  await collect(e, "allowed", "Allowed");
  e.state.instagramLikesAutoMark = false;
  await collect(e, "late");
  assert.deepEqual(e.state.blockList.map(row => row.username), ["manual", "allowed"]);
  assert.equal(e.requests.length, 0);
});

test("disabling Instagram collection drops a pending batch even across a quick re-enable", async () => {
  const e = await setup();
  e.run('browser.runtime.getURL = path => "moz-extension://test/" + path');
  const popup = { url: "moz-extension://test/popup/popup.html" };
  const toggle = enabled => e.receive({ type: "set-likes-auto-mark", enabled }, popup);
  e.state.instagramLikesAutoMark = true;
  const waiting = collect(e, "outdated");
  const off = toggle(false);
  const on = toggle(true);
  await Promise.all([waiting, off, on]);
  assert.deepEqual(e.state.blockList, []);
  await collect(e, "current");
  assert.deepEqual(e.state.blockList.map(row => row.username), ["current"]);
  await toggle(false);
  assert.equal(e.state.instagramLikesAutoMark, false);
  assert.equal(e.receive({ type: "set-likes-auto-mark", enabled: true }, igSender), undefined);
  assert.equal(e.state.instagramLikesAutoMark, false);
});

test("removing a pending name while another request runs survives its delayed result", async () => {
  const e = await setup();
  e.state.blockList = ["first", "removed", "last"].map(username => ({ platform: "x", username }));
  await e.run('startJob("x", ["first","removed","last"], 1000, 7)');
  const pending = e.run('processQueue("x")');
  await e.waitFor(1);
  await e.receive({ type: "block-list-mutate", platform: "x", username: "removed", operation: "remove" });
  e.requests[0].resolve({type:"blocked", message:"ok"});
  await pending;
  assert.deepEqual(e.state["smb-job:x"].queue, ["last"]);
  assert.equal(e.state["smb-job:x"].currentUsername, "last");
  const final = e.run('processQueue("x")');
  await e.waitFor(2);
  assert.equal(e.requests[1].username, "last");
  e.requests[1].resolve({type:"blocked", message:"ok"});
  await final;
  assert.equal(e.state["smb-job:x"].stats.total, 2);
});

test("clearing a platform cancels its job and late responses cannot consume a new entry", async () => {
  const e = await setup();
  e.state.blockList = [{ platform: "x", username: "same" }, { platform: "twitch", username: "same" }];
  await e.run('startJob("x", ["same"], 1000, 7)');
  await e.run('startJob("twitch", ["same"], 1000, 9)');
  const pending = e.run('processQueue("x")');
  await e.waitFor(1);
  await e.receive({ type: "block-list-mutate", platform: "x", operation: "clear" });
  await e.receive({ type: "block-list-mutate", platform: "x", operation: "add", username: "same" });
  e.requests[0].resolve({type:"blocked", message:"late"});
  await pending;
  assert.equal(e.state["smb-job:x"].status, "stopped");
  assert.deepEqual(e.state["smb-job:x"].queue, []);
  assert.equal(e.state["smb-job:twitch"].status, "running");
  assert.equal(e.state.blockList.length, 2);
  await e.run('processQueue("x")');
  assert.equal(e.requests.length, 1);
});

test("a stale popup list cannot dispatch a removed account", async () => {
  const e = await setup();
  e.run('browser.runtime.getURL = path => "moz-extension://test/" + path');
  e.state.blockList = [{platform:"x", username:"keep"}];
  await assert.rejects(e.receive({
    type:"start-job", platform:"x", usernames:["keep", "removed"], delayMs:1000, initiatingTabId:7
  }, {url:"moz-extension://test/popup/popup.html"}), /[Ll]iste/);
  assert.equal(e.state["smb-job:x"], undefined);
  assert.equal(e.requests.length, 0);
});

test("normal start rechecks additions while explicit retry still targets exactly one listed failure", async () => {
  const e = await setup({x:["reviewed","new"]});
  e.run('browser.runtime.getURL = path => "moz-extension://test/" + path');
  const popup = {url:"moz-extension://test/popup/popup.html"};
  const options = {platform:"x", delayMs:1000, initiatingTabId:7};
  await assert.rejects(e.receive({type:"start-job", ...options, usernames:["reviewed"]},popup), /[Ll]iste/);
  assert.equal(e.state["smb-job:x"], undefined);
  e.state["smb-job:x"] = {platform:"x",status:"done",results:[{type:"error",username:"reviewed"}]};
  const retry = await e.receive({type:"retry-job-account", ...options, username:"reviewed"},popup);
  assert.deepEqual([...retry.queue],["reviewed"]);
  assert.equal(e.requests.length, 0);
});

test("removing a request in flight stops further dispatch while retaining the other names", async () => {
  const e = await setup({instagram:["current","later"]});
  await e.run('startJob("instagram", ["current","later"], 1000, 7)');
  const pending = e.run('processQueue("instagram")');
  await e.waitFor(1);
  await e.receive({ type:"block-list-mutate", platform:"instagram", operation:"remove", username:"current" });
  e.requests[0].resolve({type:"rateLimited",message:"wait",retryAfterMs:60000});
  await pending;
  const job = e.state["smb-job:instagram"];
  assert.equal(job.status, "stopped");
  assert.ok(job.retryNotBefore > Date.now());
  assert.deepEqual(job.queue, ["later"]);
  assert.deepEqual(e.state.blockList, [{platform:"instagram", username:"later"}]);
  await e.run('processQueue("instagram")');
  assert.equal(e.requests.length, 1);
});

test("confirmed Instagram results persist queue and list in one storage update", async () => {
  const e = await setup({ instagram: ["alpha", "beta"], x: ["alpha"] });
  await e.run('startJob("instagram",["alpha","beta"],1000,7)');
  const running = e.run('processQueue("instagram")');
  await e.waitFor(1);
  const storage = e.run("browser.storage.local");
  const save = storage.set;
  const writes = [];
  storage.set = data => {
    writes.push(structuredClone(data));
    return save(data);
  };
  e.requests[0].resolve({ type: "blocked", message: "ok" });
  await running;
  const update = writes.find(data => data.blockList);
  assert.deepEqual(update["smb-job:instagram"]?.queue, ["beta"]);
  assert.deepEqual(e.state.blockList, [{platform:"instagram",username:"beta"}, {platform:"x",username:"alpha"}]);
});

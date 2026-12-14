import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import vm from "node:vm";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");
const origin = "https://www.instagram.com";
const endpoint = origin + "/api/v1/media/example/info/";
const source = "blob-image-viewer";

async function captureHarness() {
  const timers = [];
  let listener, payload = "", reply;
  const nativeFetch = async () => ({clone: () => ({text: async () => payload})});
  const window = {
    fetch: nativeFetch,
    setTimeout: fn => timers.push(fn),
    addEventListener: (type, fn) => { if (type === "message") listener = fn; },
    removeEventListener: (type, fn) => { if (type === "message" && listener === fn) listener = null; },
    postMessage: message => { reply = message; },
  };
  const ctx = vm.createContext({window, location: new URL(endpoint), URL, performance});
  const versions = await read("media-viewer/lib/instagram-media-versions.js");
  const bridge = await read("media-viewer/bridge/page-bridge.js");
  vm.runInContext(versions, ctx);
  const install = () => vm.runInContext(bridge, ctx);
  install();
  const message = (type, args) => {
    listener({source:window,data:{source,type,requestId:"test", ...args}});
    const result = reply;
    reply = undefined;
    return result;
  };
  return {
    message,
    install,
    restored: () => window.fetch === nativeFetch && !listener,
    async capture(json) {
      payload = JSON.stringify(json);
      await window.fetch(endpoint);
      await Promise.resolve();
      while (timers.length) timers.shift()();
    },
  };
}

function rendition(batch, width) {
  return {
    width, height: width,
    url: `https://scontent.cdninstagram.com/v/photo-${width}.jpg?signature=${batch}-${"a".repeat(220)}`,
  };
}

test("Instagram capture bounds long-lived repeated signed renditions without losing the latest carousel", async t => {
  const h = await captureHarness();
  const sample = () => {
    const payloads = h.message("read-media-payloads").payloads.filter(e => e.shortcode === "ProofCode");
    return {payloads, count:payloads.reduce((sum,e) => sum + e.images.length, 0), wireBytes:Buffer.byteLength(JSON.stringify(payloads))};
  };
  const snapshots = [];
  for (let i=0; i<1024; i++) {
    await h.capture({code:"ProofCode",pk:"42",carousel_media:[
      {pk:"421",image_versions2:{candidates:[rendition(i,720),rendition(i,1080)]}},
      {pk:"422",image_versions2:{candidates:[rendition(i,640),rendition(i,1440)]}},
    ]});
    if ([63,255,511,1023].includes(i)) {
      const {count,wireBytes} = sample();
      snapshots.push({responses:i+1,count,wireBytes});
    }
  }
  t.diagnostic(JSON.stringify(snapshots));
  const ending = sample();
  assert.equal(ending.payloads.length, 1);
  assert.ok(ending.count <= 256, `one media entry retained ${ending.count} images`);
  assert.equal(snapshots.at(-1).count,snapshots.at(-2).count);
  assert.equal(ending.payloads[0].images.filter(v=>v.url.includes("=1023-")).length,4);
  const picked = h.message("resolve-image-candidates",{shortcode:"ProofCode",displayedUrl:rendition(1023,1440).url}).urls;
  assert.ok(picked.includes(rendition(1023,1440).url));
  h.message("teardown");
  assert.ok(h.restored());
  h.install();
  assert.equal(sample().count,0);
});

test("completed blob viewer actions release orphaned controls and their media", async t => {
  const timers = new Map(), mounted = new Set(), listeners = new Map();
  let detached, inspectOrphans, nextTimer = 0, pendingRead, opened = true;
  class ObservedMap extends Map {
    set(key,value) {
      if (typeof key === "string" && key.startsWith("blob:")) inspectOrphans = this;
      return super.set(key,value);
    }
  }
  class FakeObserver {
    constructor(fn) { detached = fn; }
    observe() {}
  }
  function createElement() {
    return {
      dataset: {}, style:{setProperty() {}}, children:[], events:{}, isConnected:true,
      setAttribute() {}, contains() { return false; },
      append(...nodes) { this.children.push(...nodes); },
      addEventListener(type, fn) { this.events[type]=fn; },
      querySelector(selector) { return this.children.find(node => node.className === selector.slice(1)); },
      remove() { this.isConnected=false; mounted.delete(this); },
    };
  }
  const document = {
    documentElement: {append: node => mounted.add(node)},
    createElement, createElementNS: () => createElement(),
    querySelectorAll: () => [],
    addEventListener() {}, dispatchEvent() {},
  };
  const setTimeout = (fn, delay) => { timers.set(++nextTimer,{fn,delay}); return nextTimer; };
  const clearTimeout = id => timers.delete(id);
  const emit = data => listeners.get("message")({source:window,data:{source,...data}});
  const window = {
    setTimeout, clearTimeout,
    addEventListener: (type,fn) => listeners.set(type,fn),
    postMessage(data) {
      if (data.type === "ping") emit({type:"ready"});
      if (data.type === "read-blob") pendingRead = data;
    },
  };
  const browser = {
    runtime:{onMessage:{addListener(){}},sendMessage:async () => ({opened,error:opened ? undefined : "fixture failure"})},
    storage:{local:{get:async () => ({})}},
  };
  const ctx=vm.createContext({
    Map:ObservedMap, window, document, browser, location:new URL("https://example.test/"), Event, Node:{ELEMENT_NODE:1},
    MutationObserver:FakeObserver, ArrayBuffer, setTimeout, clearTimeout,
    BlobImageViewerUtils:{ getBlobMediaUrl:node=>node.src, toBlobUrl:url=>url, withTimeout:promise=>promise },
  });
  vm.runInContext(await read("media-viewer/content/content.js"),ctx);
  const cycle = async (id, shouldOpen) => {
    opened = shouldOpen;
    const image = {
      tagName:"IMG", nodeType:1, src:`blob:https://example.test/${id}`, isConnected:true,
      matches:selector=>selector==="img, video", querySelector:()=>null, querySelectorAll:()=>[],
    };
    detached([{type:"childList",addedNodes:[image],removedNodes:[]}]);
    const [button] = mounted;
    assert.ok(button,"media control mounted");
    button.events.click({preventDefault(){},stopPropagation(){}});
    assert.equal(button.dataset.busy,"1");
    image.isConnected=false;
    detached([{type:"childList",addedNodes:[],removedNodes:[image]}]);
    assert.ok(inspectOrphans?.has(image.src),"busy button remains reclaimable until it settles");
    await new Promise(setImmediate);
    assert.ok(pendingRead);
    emit({type:"read-blob-result",requestId:pendingRead.requestId,ok:true,bytes:new ArrayBuffer(16)});
    pendingRead = null;
    await new Promise(setImmediate);
    for (const [id,{fn,delay}] of timers) {
      if (delay === 1600 || delay === 8000) { timers.delete(id); fn(); }
    }
    assert.equal(mounted.size,0,"settled orphan must leave the DOM");
  };
  const retained = [];
  for (let i=0; i<40; i++) {
    await cycle(i,i%2 === 0);
    if ((i+1)%10===0) retained.push({completed:i+1,retained:inspectOrphans.size});
  }
  t.diagnostic(JSON.stringify(retained));
  assert.equal(inspectOrphans.size,0,"settled orphans must also leave the strong map");
});

test("passive media association scores visible video only once per resource batch", async t => {
  let observeResources, selectCalls=0, rectReads=0;
  class Observer {
    constructor(fn) { observeResources=fn; }
    observe() {}
  }
  class Video {
    constructor(i) {
      this.currentSrc=i===0 ? "blob:https://example.test/active" : "";
      this.paused=i!==0;
    }
    getBoundingClientRect() {rectReads++;return {left:0,top:0,right:240,bottom:120,width:240,height:120};}
  }
  const videos = Array.from({length:50},(_,i)=>new Video(i));
  const document={querySelectorAll: selector => {assert.equal(selector,"video");selectCalls++;return videos;}};
  let message, reply;
  const window={innerWidth:1280,innerHeight:720,addEventListener:(_type,fn)=>{message=fn;},postMessage:data=>{reply=data;}};
  vm.runInNewContext(await read("media-viewer/bridge/page-bridge.js"),{
    document,window,URL,location:new URL("https://example.test/"),PerformanceObserver:Observer,
    HTMLVideoElement:Video,performance:{now:()=>2000,getEntriesByType:()=>[]}
  });
  selectCalls=rectReads=0;
  assert.equal(window.fetch,undefined);
  assert.equal(window.XMLHttpRequest,undefined);
  const entries=Array.from({length:128},(_,i)=>({name:`https://scontent.cdninstagram.com/a/${i}.mp4`,responseEnd:i+1}));
  observeResources({getEntries:()=>entries});
  t.diagnostic(JSON.stringify({videoCount:videos.length,resourceCount:entries.length,selectCalls,rectReads}));
  message({source:window,data:{source,type:"read-media-payloads",requestId:"test",summary:true}});
  assert.equal(reply.traced.videos,1);
  assert.equal(rectReads,50,"selection must be reused within the callback");
  assert.equal(selectCalls,2,"one selection pass and one blob association scan");

  selectCalls=rectReads=0;
  observeResources({getEntries:()=>[{name:"https://example.test/stylesheet.css",responseEnd:200}]});
  assert.equal(rectReads,0,"non-media entries never measure video geometry");
  assert.equal(selectCalls,1,"existing blob association scan remains active");

  selectCalls=rectReads=0;
  videos[0].paused=true;
  videos[1].paused=false;
  videos[1].currentSrc="blob:https://example.test/next";
  observeResources({getEntries:()=>[{name:"https://scontent.cdninstagram.com/a/next.mp4",responseEnd:300}]});
  message({source:window,data:{source,type:"read-media-payloads",requestId:"test",summary:true}});
  assert.equal(rectReads,50,"selection updated in the next batch");
  assert.equal(reply.traced.videos,2,"new active video also associated");
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = readFileSync(new URL("../background.js", import.meta.url), "utf8");

async function environment(initialConsent) {
  let consent = initialConsent;
  const local = {}, synced = {enabled: true, delaySeconds: 7};
  let syncWrites = 0, syncReads = 0, permissionQueries = 0, listener;
  const event = {addListener() {}};
  const browser = {
    storage: {
      local: {get: async key => ({[key]: local[key]}), set: async value => Object.assign(local,value)},
      sync: {
        get: async defaults => {syncReads++;return {...defaults,...synced};},
        set: async value => {syncWrites++;Object.assign(synced,value);}
      },
      onChanged:event,
    },
    permissions: {contains: async request => {
      if (request.data_collection?.includes("technicalAndInteraction")) permissionQueries++;
      return consent;
    },onAdded:event,onRemoved:event},
    runtime: {getURL: path => "moz-extension://test/" + path,
      onMessage:{addListener:fn=>{listener=fn;}},onInstalled:event,onStartup:event},
    alarms:{clear:async()=>true,onAlarm:event},
    action:{setBadgeText(){},setBadgeBackgroundColor(){}},
    tabs:{query:async()=>[],sendMessage:async()=>{}}
  };
  const ctx=vm.createContext({browser,console,URL,setTimeout,clearTimeout});
  vm.runInContext(source,ctx);
  await vm.runInContext("getLikerSettings()",ctx);
  return {local,synced,get:()=>vm.runInContext("getLikerSettings()",ctx),
    save:settings=>listener({type:"set-liker-settings",settings},{url:browser.runtime.getURL("popup/popup.html")}),
    foreign:settings=>listener({type:"set-liker-settings",settings},{url:"https://www.tiktok.com/"}),
    counts:()=>({reads:syncReads,writes:syncWrites,permissionQueries}),allow:value=>{consent=value;}};
}

test("no consent migrates existing settings once and never writes to sync",async()=>{
  const e=await environment(false);
  assert.deepEqual(JSON.parse(JSON.stringify(await e.get())),{enabled:true,delaySeconds:7});
  assert.equal(e.counts().reads,1);
  await e.save({enabled:false,delaySeconds:12});
  assert.equal((await e.get()).delaySeconds,12);
  assert.equal((await e.get()).enabled,false);
  assert.equal(e.counts().writes,0);
  assert.equal(e.counts().reads,1);
  assert.equal(e.synced.enabled,true);
});

test("former consent cannot trigger sync or override local preferences",async()=>{
  const e=await environment(true);
  await e.save({enabled:false,delaySeconds:8});
  assert.equal(e.counts().writes,0);
  assert.equal(e.synced.delaySeconds,7);
  assert.equal((await e.get()).delaySeconds,8);
  e.allow(false);
  await e.save({delaySeconds:15});
  assert.equal(e.counts().writes,0);
  assert.equal((await e.get()).delaySeconds,15);
  assert.equal(e.synced.delaySeconds,7);
  assert.equal(e.counts().reads,1);
  assert.equal(e.counts().permissionQueries,0);
});

test("website sender cannot modify liker preferences",async()=>{
  const e=await environment(false);
  assert.equal(await e.foreign({enabled:false}),undefined);
  assert.equal((await e.get()).enabled,true);
  assert.equal(e.counts().writes,0);
});

test("manifest does not request technical-and-interaction data",()=>{
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const declared = manifest.browser_specific_settings.gecko.data_collection_permissions;
  assert.ok(![...(declared.required || []), ...(declared.optional || [])].includes("technicalAndInteraction"));
});

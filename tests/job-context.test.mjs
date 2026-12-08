import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = readFileSync(new URL("../lib/block-api.js", import.meta.url), "utf8");

function environment(initialTabs) {
  const tabs = new Map(initialTabs.map(tab => [tab.id, { status: "complete", ...tab }]));
  const created = [], sent = [], reloaded = [], queries = [];
  const browser = {
    tabs: {
      get: async id => { if (!tabs.has(id)) throw new Error("Missing tab"); return tabs.get(id); },
      query: async query => { queries.push(query); return [...tabs.values()].filter(tab => !query.windowId || tab.windowId === query.windowId); },
      create: async options => {
        created.push(options);
        const tab = { ...options, id: 100 + created.length, status: "complete" };
        tabs.set(tab.id, tab);
        return tab;
      },
      sendMessage: async (id, message) => { sent.push({ id, message }); return { type: "blocked" }; },
      reload: async id => { reloaded.push(id); },
    },
  };
  const ctx = vm.createContext({ browser, URL, URLSearchParams, setTimeout, clearTimeout, AbortController, console });
  vm.runInContext(source, ctx);
  return { api: ctx.SocialMediaBlockApi, tabs, created, sent, reloaded, queries };
}
const container = (id, url, extra = {}) => ({ id, url, cookieStoreId: "firefox-container-1", windowId: 10, ...extra });

test("initiating platform tab wins over all other matching tabs", async () => {
  const e = environment([container(1, "https://x.com/"), container(2, "https://x.com/home", { cookieStoreId:"firefox-default" }), container(3, "https://x.com/home")]);
  const context = await e.api.prepareJobContext("x", 3);
  assert.equal(context.tabId, 3);
  assert.equal(context.cookieStoreId, "firefox-container-1");
  assert.equal(context.windowId, 10);
  assert.equal(e.queries.length, 0);
});

test("background tab is created only in the initiating window and store", async () => {
  const e = environment([container(1,"https://example.test/"), container(2,"https://x.com/home",{cookieStoreId:"firefox-default"}), container(3,"https://x.com/home",{windowId:20})]);
  const context = await e.api.prepareJobContext("x",1);
  assert.equal(context.tabId,101);
  assert.equal(e.created.length,1);
  assert.equal(e.created[0].cookieStoreId,"firefox-container-1");
  assert.equal(e.created[0].windowId,10);
  assert.equal(e.created[0].active,false);
});

test("job reuses an existing platform tab only from its own context", async () => {
  const e = environment([container(1,"https://example.test/"),container(2,"https://x.com/home",{cookieStoreId:"firefox-default"}),container(3,"https://x.com/home")]);
  const context = await e.api.prepareJobContext("x",1);
  assert.equal(context.tabId,3);
  assert.equal(e.created.length,0);
  const response = await e.api.blockXUser("test_user",context);
  assert.equal(response.type,"blocked");
  assert.equal(e.sent[0].id,3);
});

test("all bound moderation paths fail closed without selecting a new tab", async () => {
  const methods = [["instagram","blockInstagramUser","https://www.instagram.com/"],["instagram","blockInstagramUserManual","https://www.instagram.com/"],["x","blockXUser","https://x.com/home"],["tiktok","blockTikTokUser","https://www.tiktok.com/"],["twitch","blockTwitchUser","https://www.twitch.tv/"]];
  for (const [platform,method,url] of methods) {
    for (const change of ["closed","navigated","store","window"]) {
      const e = environment([container(1,url),container(2,url,{cookieStoreId:"firefox-default"})]);
      const context = await e.api.prepareJobContext(platform,1);
      if (change === "closed") e.tabs.delete(1);
      else if (change === "navigated") e.tabs.get(1).url = "https://example.test/";
      else if (change === "store") e.tabs.get(1).cookieStoreId = "firefox-default";
      else e.tabs.get(1).windowId = 20;
      const response = await e.api[method]("test_user",context);
      assert.equal(response.type,"login",platform + ":" + change);
      assert.equal(e.sent.length,0);
      assert.equal(e.created.length,0);
      assert.equal(e.reloaded.length,0);
    }
  }
});

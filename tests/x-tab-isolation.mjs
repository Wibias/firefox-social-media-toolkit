import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../lib/block-api.js", import.meta.url));

function setup(initialTabs, sendHandler = async () => ({ type: "blocked" })) {
  const tabs = initialTabs.map((tab) => ({ status: "complete", ...tab }));
  const created = [];
  const reloaded = [];
  const sent = [];
  const browser = {
    tabs: {
      query: async () => tabs,
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id);
        if (!tab) throw new Error("Unknown tab");
        return tab;
      },
      create: async ({ url, active }) => {
        const tab = { id: 1000 + created.length, url, active, status: "complete" };
        created.push(tab);
        tabs.push(tab);
        return tab;
      },
      reload: async (id) => { reloaded.push(id); },
      sendMessage: async (id, message) => {
        sent.push({ id, message });
        return sendHandler(id, message, tabs);
      },
    },
  };
  const ctx = {
    browser,
    URL,
    URLSearchParams,
    setTimeout: (callback) => { queueMicrotask(callback); return 1; },
    clearTimeout: () => {},
    console,
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(file, "utf8"), ctx, { filename: file });
  return { ctx, tabs, created, reloaded, sent };
}

test("X tab matcher rejects netflix.com, crafted hosts, and URL path bait", async () => {
  const { ctx } = setup([]);
  const accepted = [
    "https://x.com/home", "https://www.x.com/", "https://mobile.x.com/a",
    "https://twitter.com/home", "https://mobile.twitter.com/", "http://x.com/home",
  ];
  const rejected = [
    "https://www.netflix.com/", "https://netflix.com/watch/12345",
    "https://fox.com/", "https://evilx.com/", "https://x.com.evil.org/",
    "https://netflix.com/?redirect=https://x.com/home", "https://netflix.com/x.com/home",
    "https://twitter.com.evil.net/", "https://www.not-twitter.com/",
    "about:blank", "file:///tmp/x.com/", "data:text/html,x.com/", "not a URL",
  ];
  for (const url of accepted) assert.equal(ctx.matchesSiteHostname(url, ["x.com", "twitter.com"]), true, url);
  for (const url of rejected) assert.equal(ctx.matchesSiteHostname(url, ["x.com", "twitter.com"]), false, url);
});

test("Find existing X tab never chooses Netflix, even if it appears first", async () => {
  const { ctx } = setup([
    { id: 4, url: "https://www.netflix.com/browse" },
    { id: 5, url: "https://x.com/home" },
  ]);
  assert.equal((await ctx.findOpenSiteTab(["x.com", "twitter.com"]))?.id, 5);
  assert.equal((await ctx.ensureXTab())?.id, 5);
});

test("Starting X job with only Netflix open creates an X tab, never touches Netflix", async () => {
  const env = setup([{ id: 7, url: "https://www.netflix.com/browse" }]);
  const response = await env.ctx.callXTabApi("block", "example_user", null);
  assert.equal(response.type, "blocked");
  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].url, "https://x.com/home");
  assert.deepEqual(env.sent.map(({ id }) => id), [1000]);
  assert.deepEqual(env.reloaded, []);
  assert.equal(env.tabs[0].url, "https://www.netflix.com/browse");
});

test("Missing X content script can reload X, but never Netflix", async () => {
  const env = setup([
    { id: 71, url: "https://www.netflix.com/watch/123" },
    { id: 72, url: "https://x.com/home" },
  ], async () => { throw new Error("Could not establish connection. Receiving end does not exist."); });
  const response = await env.ctx.callXTabApi("block", "example_user", null);
  assert.equal(response.type, "error");
  assert.deepEqual(env.reloaded, [72]);
  assert.equal(env.sent.length, 8);
  assert.ok(env.sent.every((entry) => entry.id === 72));
});

test("Navigation away from X during retry prevents reload", async () => {
  const env = setup([{ id: 72, url: "https://x.com/home" }], async (_id, _message, tabs) => {
    tabs[0].url = "https://www.netflix.com/browse";
    throw new Error("Receiving end does not exist");
  });
  const response = await env.ctx.callXTabApi("block", "example_user", null);
  assert.equal(response.type, "error");
  assert.match(response.message, /Reload abgebrochen/);
  assert.deepEqual(env.reloaded, []);
  assert.equal(env.sent.length, 1);
});

test("X tab navigated before request is neither messaged nor reloaded", async () => {
  const env = setup([{ id: 72, url: "https://x.com/home" }]);
  const oldEnsureXTab = env.ctx.ensureXTab;
  env.ctx.ensureXTab = async () => {
    const tab = await oldEnsureXTab();
    env.tabs[0].url = "https://www.netflix.com/browse";
    return tab;
  };
  const response = await env.ctx.callXTabApi("block", "example_user", null);
  assert.equal(response.type, "error");
  assert.deepEqual(env.reloaded, []);
  assert.deepEqual(env.sent, []);
});

test("TikTok discovery also rejects lookalike domains", async () => {
  const { ctx } = setup([
    { id: 1, url: "https://bad-tiktok.com/" },
    { id: 2, url: "https://www.tiktok.com/" },
  ]);
  assert.equal((await ctx.findOpenSiteTab(["tiktok.com"]))?.id, 2);
});

test("X login failure cannot trigger a background request using another account", async () => {
  const env = setup([{ id: 72, url: "https://x.com/home", cookieStoreId: "firefox-container-1" }],
    async () => ({ type: "login", message: "Selected account is signed out" }));
  let outsideCalls = 0;
  env.ctx.browser.cookies = {
    getAll: async () => { outsideCalls++; return []; },
    getAllCookieStores: async () => { outsideCalls++; return [{ id: "firefox-default" }]; },
  };
  env.ctx.fetch = async () => { outsideCalls++; throw new Error("Unexpected background request"); };
  const response = await env.ctx.SocialMediaBlockApi.blockXUser("example_user");
  assert.equal(response.type, "login");
  assert.equal(outsideCalls, 0);
});

test("X tab errors do not fall back to another browsing context", async () => {
  const env = setup([{ id: 72, url: "https://x.com/home", cookieStoreId: "firefox-container-1" }],
    async () => ({ type: "error", message: "Tab action failed" }));
  let outsideCalls = 0;
  env.ctx.browser.cookies = { getAll: async () => { outsideCalls++; return []; } };
  env.ctx.fetch = async () => { outsideCalls++; throw new Error("Unexpected background request"); };
  const response = await env.ctx.SocialMediaBlockApi.blockXUser("example_user");
  assert.equal(response.type, "error");
  assert.equal(outsideCalls, 0);
});

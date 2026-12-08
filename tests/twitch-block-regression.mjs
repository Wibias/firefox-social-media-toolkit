import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../lib/block-api.js", import.meta.url));

function jsonResponse(json, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    url: "https://gql.twitch.tv/gql",
    text: async () => (json === undefined ? "" : JSON.stringify(json)),
  };
}

function setup(options = {}) {
  const tabs = (options.tabs || []).map((tab) => ({ status: "complete", cookieStoreId: "firefox-default", ...tab }));
  const created = [];
  const calls = [];
  const cookieQueries = [];
  const cookies = options.cookies || [
    { name: "auth-token", value: options.token === undefined ? "token-1" : options.token, domain: ".twitch.tv", path: "/" },
  ];

  const browser = {
    tabs: {
      query: async () => tabs,
      get: async (id) => {
        const tab = tabs.find((entry) => entry.id === id);
        if (!tab) throw new Error("Unknown tab");
        return tab;
      },
      create: async ({ url, active }) => {
        const tab = { id: 1000 + created.length, url, active, status: "complete", cookieStoreId: "firefox-default" };
        created.push(tab);
        tabs.push(tab);
        return tab;
      },
    },
    cookies: {
      getAll: async (query) => {
        cookieQueries.push(query);
        if (options.cookiesByStore) return options.cookiesByStore[query.storeId] || [];
        return options.noCookies ? [] : cookies;
      },
      getAllCookieStores: async () => [{ id: "firefox-default" }, { id: "firefox-container-1" }],
    },
  };

  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const body = JSON.parse(init.body || "{}");
    if (options.fetch) {
      const custom = await options.fetch(body, init, calls);
      if (custom) return custom;
    }
    const query = String(body.query || "");
    if (query.includes("SMBTwitchUser")) {
      const login = body.variables?.login;
      if (options.missingUser) return jsonResponse({ data: { user: null } });
      return jsonResponse({ data: { user: { id: "42", login, displayName: login } } });
    }
    if (query.includes("currentUser")) {
      return jsonResponse({
        data: {
          currentUser: {
            id: "1",
            blockedUsers: (options.blockedUsers || []).map((id) => ({ id })),
          },
        },
      });
    }
    if (query.includes("SMBTwitchBlock")) {
      return jsonResponse({ data: { blockUser: { targetUser: { id: "42", login: body.variables?.id } } } });
    }
    return jsonResponse({ errors: [{ message: "unexpected query" }] }, 400);
  };

  const context = {
    browser,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };
  context.globalThis = context;
  vm.runInNewContext(readFileSync(file, "utf8"), context, { filename: file });
  return { api: context.SocialMediaBlockApi, tabs, created, calls, cookieQueries };
}

test("Twitch opens a background tab and blocks through GQL", async () => {
  const env = setup({ tabs: [{ id: 1, url: "https://www.netflix.com/browse" }] });
  const response = await env.api.blockTwitchUser("Some_User");

  assert.equal(response.type, "blocked");
  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].url, "https://www.twitch.tv/");
  assert.equal(env.created[0].active, false);
  assert.equal(env.tabs[0].url, "https://www.netflix.com/browse");

  const blockCall = env.calls.find((call) => String(JSON.parse(call.init.body).query).includes("SMBTwitchBlock"));
  assert.ok(blockCall, "block mutation was sent");
  assert.equal(blockCall.init.headers["Client-ID"], "kimne78kx3ncx6brgo4mv6wki5h1ko");
  assert.equal(blockCall.init.headers.Authorization, "OAuth token-1");
  assert.equal(JSON.parse(blockCall.init.body).variables.id, "42");
});

test("Twitch reports already blocked users without a second mutation", async () => {
  const env = setup({ tabs: [{ id: 5, url: "https://www.twitch.tv/" }], blockedUsers: ["42"] });
  const response = await env.api.blockTwitchUser("some_user");

  assert.equal(response.type, "alreadyBlocked");
  assert.equal(env.calls.filter((call) => String(JSON.parse(call.init.body).query).includes("SMBTwitchBlock")).length, 0);
  assert.equal(env.created.length, 0, "an open Twitch tab is reused");
});

test("Twitch missing accounts are skipped", async () => {
  const env = setup({ tabs: [{ id: 5, url: "https://www.twitch.tv/" }], missingUser: true });
  const response = await env.api.blockTwitchUser("does_not_exist");
  assert.equal(response.type, "skipped");
});

test("Twitch without a session asks for a login instead of calling the API", async () => {
  const env = setup({ tabs: [{ id: 5, url: "https://www.twitch.tv/" }], noCookies: true });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "login");
  assert.equal(env.calls.length, 0);
});

test("Twitch tab discovery rejects lookalike hosts and keeps Netflix untouched", async () => {
  const env = setup({
    tabs: [
      { id: 1, url: "https://notwitch.tv/" },
      { id: 2, url: "https://twitch.tv.evil.com/" },
      { id: 3, url: "https://www.netflix.com/watch/1?next=https://twitch.tv/" },
      { id: 4, url: "https://www.twitch.tv/directory" },
    ],
  });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "blocked");
  assert.equal(env.created.length, 0);
});

test("Twitch infrastructure tabs do not count as an open site", async () => {
  const env = setup({
    tabs: [
      { id: 1, url: "https://passport.twitch.tv/login" },
      { id: 2, url: "https://gql.twitch.tv/gql" },
      { id: 3, url: "https://api.twitch.tv/helix/users" },
    ],
  });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "blocked");
  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].url, "https://www.twitch.tv/");
});

test("An open Twitch site tab wins over infrastructure tabs", async () => {
  const env = setup({
    tabs: [
      { id: 1, url: "https://passport.twitch.tv/login" },
      { id: 2, url: "https://dashboard.twitch.tv/u/streamer" },
    ],
  });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "blocked");
  assert.equal(env.created.length, 0);
});

test("URL-encoded Twitch tokens are normalized before use", async () => {
  const env = setup({
    tabs: [{ id: 5, url: "https://www.twitch.tv/" }],
    token: "%22oauth%3Atoken-9%22",
  });
  await env.api.blockTwitchUser("some_user");
  const lookup = env.calls[0];
  assert.equal(lookup.init.headers.Authorization, "OAuth token-9");
});

test("Twitch never borrows a login from another cookie store", async () => {
  const env = setup({
    tabs: [{ id: 5, url: "https://www.twitch.tv/", cookieStoreId: "firefox-container-1" }],
    cookiesByStore: {
      "firefox-default": [{ name: "auth-token", value: "other-account", domain: ".twitch.tv", path: "/" }],
      "firefox-container-1": [],
    },
  });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "login");
  assert.equal(env.calls.length, 0);
  assert.equal(env.cookieQueries.length, 1);
  assert.equal(env.cookieQueries[0].storeId, "firefox-container-1");
});

test("Twitch uses the selected container account when it is signed in", async () => {
  const env = setup({
    tabs: [{ id: 5, url: "https://www.twitch.tv/", cookieStoreId: "firefox-container-1" }],
    cookiesByStore: {
      "firefox-default": [{ name: "auth-token", value: "other-account", domain: ".twitch.tv", path: "/" }],
      "firefox-container-1": [{ name: "auth-token", value: "selected-account", domain: ".twitch.tv", path: "/" }],
    },
  });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "blocked");
  assert.ok(env.calls.every(call => call.init.headers.Authorization === "OAuth selected-account"));
  assert.equal(env.cookieQueries.length, 1);
  assert.equal(env.cookieQueries[0].storeId, "firefox-container-1");
});

test("Twitch fails closed when tab cookie store is unknown", async () => {
  const env = setup({ tabs: [{ id: 5, url: "https://www.twitch.tv/", cookieStoreId: null }] });
  const response = await env.api.blockTwitchUser("some_user");
  assert.equal(response.type, "login");
  assert.equal(env.calls.length, 0);
  assert.equal(env.cookieQueries.length, 0);
});

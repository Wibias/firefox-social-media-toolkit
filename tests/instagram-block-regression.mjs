import { webcrypto } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function load(sourcePath, context) {
  const source = fs.readFileSync(sourcePath, "utf8");
  vm.runInNewContext(source, context, { filename: sourcePath });
}

function profilePage(username, id, blocked = false) {
  return new Response(
    `<html>"username":"${username}","blocked_by_viewer":${blocked},"id":"${id}"</html>`,
    { status: 200, headers: { "content-type": "text/html" } }
  );
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function testBackgroundUsesInstagramTab() {
  const messages = [];
  const browser = {
    tabs: {
      query: async () => [{ id: 42, url: "https://www.instagram.com/p/example/" }],
      sendMessage: async (tabId, message) => {
        messages.push({ tabId, message });
        return { type: "blocked", message: "@target blockiert" };
      },
    },
    cookies: {
      getAll: async () => [
        { name: "sessionid", value: "session" },
        { name: "csrftoken", value: "csrf" },
      ],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };
  const context = {
    browser,
    fetch: async () => {
      throw new Error("background Instagram fetch must not be used");
    },
    Response,
    URLSearchParams,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };

  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockInstagramUser("target");

  assert.equal(outcome.type, "blocked");
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
    {
      tabId: 42,
      message: {
        type: "instagram-api-action-v2",
        action: "block",
        username: "target",
        userId: null,
      },
    },
  ]);
}

async function loadInstagramBridge(fetchImpl) {
  const listeners = [];
  const browser = {
    storage: {
      local: {
        get: async () => ({ blockList: [] }),
        set: async () => {},
      },
      onChanged: { addListener: () => {} },
    },
    runtime: {
      onMessage: { addListener: (listener) => listeners.push(listener) },
    },
  };
  const document = {
    body: {},
    documentElement: { innerHTML: "" },
    cookie: "csrftoken=page-csrf; x-ig-www-claim=0",
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  const context = {
    browser,
    document,
    Element: class Element {},
    MutationObserver: class MutationObserver {
      observe() {}
    },
    requestAnimationFrame: () => {},
    setInterval: () => 0,
    fetch: fetchImpl,
    Response,
    URLSearchParams,
    URL,
    location: { href: "https://www.instagram.com/p/example/" },
    console,
  };

  load(`${root}/content/blocker.js`, context);
  assert.equal(listeners.length, 1, "Instagram content bridge did not register");
  const listener = listeners[0];
  listener.context = context;
  return listener;
}

async function testContentBridgeBlocksInTabContext() {
  const calls = [];
  const listener = await loadInstagramBridge(async (url, options) => {
    calls.push({ url, options });
    if (url === "/target/" || url === "/target") {
      return profilePage("target", "123", false);
    }
    if (url === "/api/v1/web/friendships/123/block/") {
      return jsonResponse({ status: "ok", friendship_status: { blocking: true } });
    }
    throw new Error(`unexpected request: ${url}`);
  });

  const probe = await listener({ type: "smb-content-script-probe", platform: "instagram" });
  assert.deepEqual(JSON.parse(JSON.stringify(probe)), { ok: true, platform: "instagram" });

  const outcome = await listener({
    type: "instagram-api-action-v2",
    action: "block",
    username: "target",
    userId: null,
  });

  assert.equal(outcome.type, "blocked");
  assert.deepEqual(calls.map((call) => call.url), [
    "/target/",
    "/api/v1/web/friendships/123/block/",
  ]);
  assert.equal(calls[1].options.credentials, "include");
  assert.equal(calls[1].options.redirect, "follow");
  assert.equal(calls[1].options.method, "POST");
  assert.equal(calls[1].options.headers["X-CSRFToken"], "page-csrf");
  assert.equal(calls[1].options.headers["X-IG-WWW-Claim"], "0");
  assert.ok(calls.every((call) => !call.url.includes("i.instagram.com")));
}

async function testStoryRingAvatarLinksResolveToUsername() {
  const listener = await loadInstagramBridge(async () => new Response("", { status: 200 }));
  const helpers = listener.context.__SMB_IG_TEST_HELPERS__;
  assert.equal(helpers.usernameFromHref("/alice/"), "alice");
  assert.equal(helpers.usernameFromHref("/stories/alice/123456789/"), "alice");
  assert.equal(helpers.usernameFromHref("/stories/alice/"), "alice");
  assert.equal(helpers.usernameFromHref("/stories/highlights/123456789/"), null);

  const button = {
    style: {},
    getBoundingClientRect: () => ({ left: 112, top: 102, width: 18, height: 18 })
  };
  const avatarLink = {
    getAttribute: () => "/stories/alice/123456789/",
    querySelectorAll: () => {
      const media = {
        getBoundingClientRect: () => ({ left: 110, top: 60, width: 40, height: 40, bottom: 100 })
      };
      media.parentElement = avatarLink.parentElement;
      return [media];
    },
    querySelector: () => ({
      getBoundingClientRect: () => ({ left: 110, top: 60, width: 40, height: 40, bottom: 100 })
    }),
    parentElement: {
      getBoundingClientRect: () => ({ left: 110, top: 60, width: 40, height: 40, bottom: 100 })
    }
  };
  const commentItem = {
    getBoundingClientRect: () => ({ left: 100, top: 50 })
  };
  assert.equal(
    helpers.positionButtonUnderAvatar(commentItem, avatarLink, button), false,
    "an unattached badge must not be positioned without a verified owner/avatar relationship"
  );
}

async function testContentBridgeTreatsRedirectAsSuccessAfterRecheck() {
  const calls = [];
  const listener = await loadInstagramBridge(async (url, options) => {
    calls.push({ url, options });
    if (url === "/target/" || url === "/target") {
      const blocked = calls.some((call) => String(call.url).includes("/block/"));
      return profilePage("target", "123", blocked);
    }
    if (url === "/api/v1/web/friendships/123/block/") {
      return new Response("", {
        status: 302,
        headers: { location: "https://www.instagram.com/" },
      });
    }
    throw new Error(`unexpected request: ${url}`);
  });

  const outcome = await listener({
    type: "instagram-api-action",
    action: "block",
    username: "target",
    userId: null,
  });

  assert.equal(outcome.type, "blocked");
  assert.equal(calls.length, 3);
  assert.equal(calls[1].options.redirect, "follow");
}

async function testContentBridgeDoesNotTreatOpaqueAsRateLimit() {
  const calls = [];
  const listener = await loadInstagramBridge(async (url, options) => {
    calls.push({ url, options });
    if (url === "/target/" || url === "/target") {
      const blocked = calls.some((call) => String(call.url).includes("/block/"));
      return profilePage("target", "123", blocked);
    }
    if (url === "/api/v1/web/friendships/123/block/") {
      return {
        status: 0,
        type: "opaqueredirect",
        ok: false,
        url: "https://www.instagram.com/",
        headers: { get: () => "" },
        text: async () => "",
      };
    }
    throw new Error(`unexpected request: ${url}`);
  });

  const outcome = await listener({
    type: "instagram-api-action",
    action: "block",
    username: "target",
    userId: null,
  });

  assert.equal(outcome.type, "blocked");
  assert.notEqual(outcome.type, "rateLimited");
}

async function testContentBridgeDoesNotStallOnFeedbackRequired() {
  const listener = await loadInstagramBridge(async (url) => {
    if (url === "/target/" || url === "/target") {
      return profilePage("target", "123", false);
    }
    return jsonResponse({ message: "feedback_required" }, 400);
  });

  const outcome = await listener({
    type: "instagram-api-action-v2",
    action: "block",
    username: "target",
    userId: null,
  });

  assert.equal(outcome.type, "feedbackRequired");
  assert.match(outcome.message, /feedback_required/);
  assert.match(outcome.message, /gestoppt|Stunden/i);
  assert.notEqual(outcome.type, "rateLimited");
  assert.notEqual(outcome.type, "error");
}

async function testFeedbackRequiredStopsWithoutAnotherRequest() {
  const calls = [];
  const listener = await loadInstagramBridge(async (url) => {
    calls.push(String(url));
    if (url === "/target/" || url === "/target") {
      const blocked = calls.some((call) => call.includes("/block/"));
      return profilePage("target", "123", blocked);
    }
    if (url === "/api/v1/web/friendships/123/block/") {
      return jsonResponse({ message: "feedback_required" }, 400);
    }
    throw new Error("unexpected " + url);
  });

  const outcome = await listener({
    type: "instagram-api-action-v2",
    action: "block",
    username: "target",
    userId: null,
  });

  assert.equal(outcome.type, "feedbackRequired", outcome.message);
  assert.equal(calls.length, 2);
}

async function testBlockResponse(payload, status, expected) {
  const listener = await loadInstagramBridge(async url =>
    url.includes("/block/") ? jsonResponse(payload, status) : profilePage("target", "123", false));
  const outcome = await listener({ type: "instagram-api-action-v2", action: "block", username: "target" });
  assert.equal(outcome.type, expected, JSON.stringify(payload));
}

async function testLookupStopsAtLimit() {
  for (const limitAt of [1, 2, 4]) {
    let calls = 0;
    const listener = await loadInstagramBridge(async () =>
      ++calls === limitAt ? jsonResponse({}, 429) : jsonResponse({ users: [] }));
    const outcome = await listener({ type: "instagram-api-action-v2", action: "block", username: "target" });
    assert.equal(outcome.type, "rateLimited");
    assert.equal(calls, limitAt);
  }
}

async function testNeighbourIsNotTheTarget() {
  const listener = await loadInstagramBridge(async url => {
    if (url === "/target/") return new Response('{"username":"target"},{"username":"other","id":"456","blocking":true}');
    if (url.includes("/block/")) return jsonResponse({ blocking: true });
    return jsonResponse({ users: [] });
  });
  const outcome = await listener({ type: "instagram-api-action-v2", action: "block", username: "target" });
  assert.equal(outcome.type, "error");
}

async function testLookupUsesEscapedProfileHtml() {
  const listener = await loadInstagramBridge(async (url) => {
    if (url === "/frank195223/" || url === "/frank195223") {
      return new Response(
        '<html>\\u0022username\\u0022:\\u0022frank195223\\u0022,\\u0022pk\\u0022:\\u0022888777666\\u0022</html>',
        { status: 200, headers: { "content-type": "text/html" } }
      );
    }
    if (url === "/api/v1/web/friendships/888777666/block/") {
      return jsonResponse({ status: "ok", friendship_status: { blocking: true } });
    }
    throw new Error("unexpected " + url);
  });

  const outcome = await listener({
    type: "instagram-api-action-v2",
    action: "block",
    username: "frank195223",
    userId: null,
  });

  assert.equal(outcome.type, "blocked", outcome.message);
}

async function testLookupFallsBackToSearchWhenProfileApiIsBlocked() {
  const calls = [];
  const listener = await loadInstagramBridge(async (url) => {
    calls.push(String(url));
    if (url === "/frank195223/" || url === "/frank195223") {
      return new Response("<html>spa shell</html>", { status: 200 });
    }
    if (String(url).includes("/web/search/topsearch/")) {
      return jsonResponse({
        users: [{ user: { username: "frank195223", pk: "888777666" } }],
      });
    }
    if (url === "/api/v1/web/friendships/888777666/block/") {
      return jsonResponse({ status: "ok", friendship_status: { blocking: true } });
    }
    if (String(url).includes("web_profile_info")) {
      return jsonResponse({ message: "feedback_required" }, 400);
    }
    throw new Error("unexpected " + url);
  });

  const outcome = await listener({
    type: "instagram-api-action-v2",
    action: "block",
    username: "frank195223",
    userId: null,
  });

  assert.equal(outcome.type, "blocked", outcome.message);
  assert.ok(calls.some((url) => url.includes("/web/search/topsearch/")));
  assert.equal(calls.some((url) => url.includes("web_profile_info")), false);
}

function makeClock() {
  return { now: 0, timers: [], nextId: 1 };
}

function clockContext(clock) {
  return {
    setTimeout: (fn, ms) => {
      const id = clock.nextId;
      clock.nextId += 1;
      clock.timers.push({ id, fn, at: clock.now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout: (id) => {
      clock.timers = clock.timers.filter((timer) => timer.id !== id);
    },
  };
}

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function advance(clock, ms) {
  const target = clock.now + ms;
  for (let guard = 0; guard < 300; guard += 1) {
    const due = clock.timers
      .filter((timer) => timer.at <= target)
      .sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!due) break;
    clock.timers = clock.timers.filter((timer) => timer !== due);
    clock.now = due.at;
    due.fn();
    await flush();
  }
  clock.now = target;
  await flush();
}

function instagramTabBrowser(tabState, apiListener) {
  const events = { api: [], manual: [], updated: [], created: [], injected: [] };
  const status = () => tabState.status || "complete";
  const binding = { cookieStoreId: "firefox-default", windowId: 1 };
  const manualTab = { id: 6, url: "", discarded: false, ...binding, active: false };
  const viewerTab = { id: 5, url: tabState.url || "", discarded: false, ...binding, active: true };
  const browser = {
    tabs: {
      query: async () =>
        tabState.url
          ? [{ ...viewerTab, url: tabState.url, status: status(), active: true }]
          : [],
      get: async (id) => {
        if (id === 6) {
          return { ...manualTab, url: manualTab.url, status: status(), discarded: false };
        }
        return { ...viewerTab, id, url: tabState.url, status: status(), discarded: false };
      },
      update: async (id, info) => {
        if (info?.url) {
          events.updated.push(info.url);
          if (id === 6) manualTab.url = info.url;
          else tabState.url = info.url;
        }
        if (info?.active) tabState.active = true;
        return { ...(id === 6 ? manualTab : viewerTab), id, url: info?.url || tabState.url, status: "complete", discarded: false };
      },
      create: async (info) => {
        events.created.push(info);
        manualTab.url = info.url;
        return { ...manualTab, url: info.url, status: status(), discarded: false };
      },
      reload: async () => {},
      sendMessage: async (id, message) => {
        if (message.type === "instagram-api-action-v2") {
          events.api.push({ tabId: id, message });
          if (apiListener) return apiListener(message);
          return {
            type: "feedbackRequired",
            message:
              "@" + message.username + ": Instagram feedback_required — Job gestoppt.",
          };
        }
        events.manual.push({ tabId: id, message });
        return { type: "blocked", message: "@" + message.username + " blockiert" };
      },
    },
    scripting: {
      executeScript: async (options) => {
        events.injected.push(options.files.slice());
        return [{ result: undefined }];
      },
    },
    cookies: {
      getAll: async () => [],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };
  return { browser, events };
}

function blockApiContext(browser, clock) {
  return {
    crypto: webcrypto,
    browser,
    fetch: async () => {
      throw new Error("background fetch must not be used");
    },
    Response,
    URLSearchParams,
    URL,
    AbortController,
    console,
    ...(clock ? clockContext(clock) : { setTimeout, clearTimeout }),
  };
}

async function testManualPathOpensProfileAndClicksMenu() {
  const tabState = { url: "https://www.instagram.com/p/example/" };
  const { browser, events } = instagramTabBrowser(tabState);
  const context = blockApiContext(browser, makeClock());

  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockInstagramUserManual("target");

  assert.equal(outcome.type, "blocked", outcome.message);
  // A browsing tab must stay untouched; the job gets a fresh hidden tab instead.
  assert.equal(tabState.url, "https://www.instagram.com/p/example/");
  assert.deepEqual(JSON.parse(JSON.stringify(events.created)), [
    { url: "https://www.instagram.com/target/", active: false },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(events.manual)), [
    { tabId: 6, message: { type: "instagram-manual-action", action: "block", username: "target" } },
  ]);
  assert.ok(
    events.injected.some((files) => files.includes("content/ig-manual-block.js")),
    "manual content script was not injected"
  );
  assert.equal(events.updated.length, 0, "an existing browsing tab must not be navigated");
}

async function testManualRateLimitOverridesVisibleSuccess() {
  const { browser } = instagramTabBrowser({ url: "https://www.instagram.com/" });
  let handler;
  browser.webRequest = { onHeadersReceived: {
    addListener(fn) { handler = fn; },
    removeListener(fn) { assert.equal(handler, fn); handler = null; },
  }};
  browser.tabs.sendMessage = async tabId => {
    handler?.({ tabId, statusCode: 429 });
    return { type: "blocked" };
  };
  const context = blockApiContext(browser, makeClock());
  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockInstagramUserManual("target");
  assert.equal(outcome.type, "rateLimited");
  assert.equal(handler, null);
}

async function testManualPathCreatesInstagramTabWhenNoneIsOpen() {
  const tabState = { url: "", status: "loading" };
  const { browser, events } = instagramTabBrowser(tabState);
  const context = blockApiContext(browser, makeClock());

  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockInstagramUserManual("target");

  assert.equal(outcome.type, "blocked", outcome.message);
  assert.deepEqual(JSON.parse(JSON.stringify(events.created)), [
    { url: "https://www.instagram.com/target/", active: false },
  ]);
  assert.equal(tabState.url, "");
  assert.equal(events.updated.length, 0, "a fresh tab already sits on the profile URL");
}

async function testBackgroundSwitchesToManual(apiListener) {
  const clock = makeClock();
  const tabState = { url: "https://www.instagram.com/" };
  const { browser, events } = instagramTabBrowser(tabState, apiListener);
  const store = {};
  store["smb-job:instagram"] = {
    platform: "instagram",
    executionContext: { tabId: 5, cookieStoreId: "firefox-default", windowId: 1, sessionId: "test-session" },
    status: "running",
    mode: "api",
    delayMs: 0,
    queue: ["alpha", "beta"],
    stats: { total: 0, blocked: 0, alreadyBlocked: 0, errors: 0, skipped: 0 },
    currentUsername: "alpha",
    lastMessage: "Starte Hintergrund-Blockierung…",
    debugLog: [],
    processingUsername: null,
    processingStartedAt: null,
    updatedAt: 0,
  };

  browser.storage = {
    local: {
      get: async (keys) => {
        if (typeof keys === "string") return { [keys]: store[keys] };
        const out = {};
        for (const [key, fallback] of Object.entries(keys || {})) {
          out[key] = key in store ? store[key] : fallback;
        }
        return out;
      },
      set: async (items) => {
        Object.assign(store, items);
      },
    },
    session: { get: async (key) => ({ [key]: "test-session" }) },
    sync: { get: async (defaults) => ({ ...(defaults || {}) }) },
    onChanged: { addListener: () => {} },
  };
  browser.alarms = {
    create: async () => {},
    clear: async () => true,
    onAlarm: { addListener: () => {} },
  };
  browser.action = { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} };
  browser.runtime = {
    onMessage: { addListener: () => {} },
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
    sendMessage: async () => ({ type: "user-processed" }),
    id: "test-extension",
  };

  const context = blockApiContext(browser, clock);
  load(`${root}/lib/block-api.js`, context);
  load(`${root}/background.js`, context);

  await flush();
  assert.equal(events.api.length, 1, "first attempt must use the session API");
  assert.equal(store["smb-job:instagram"].status, "running");
  assert.equal(store["smb-job:instagram"].mode, "manual", "job must switch to the manual path");
  assert.match(store["smb-job:instagram"].lastMessage, /manuellen Modus/i);
  assert.equal(store["smb-job:instagram"].stats.total, 0);

  await advance(clock, 600);
  assert.equal(events.manual.length, 1, "alpha must be retried through the profile menu");
  assert.equal(events.manual[0].message.username, "alpha");
  assert.equal(store["smb-job:instagram"].stats.blocked, 1);
  assert.equal(tabState.url, "https://www.instagram.com/", "the browsing tab must not be navigated");

  // Fast mode + the 0.75s manual floor: the next profile starts ~1.25s later.
  await advance(clock, 600);
  assert.equal(events.manual.length, 1, "the next profile must keep the manual floor");
  await advance(clock, 650);
  assert.equal(events.manual.length, 2, "the rest of the queue must run manually");
  assert.equal(events.manual[1].message.username, "beta");
  assert.equal(store["smb-job:instagram"].status, "done", store["smb-job:instagram"].lastMessage);
  assert.equal(store["smb-job:instagram"].stats.blocked, 2);
  assert.equal(store["smb-job:instagram"].stats.errors, 0);
  assert.equal(events.api.length, 1, "the session API must not be used again after the switch");
}

await testBackgroundUsesInstagramTab();
await testStoryRingAvatarLinksResolveToUsername();
await testContentBridgeBlocksInTabContext();
await testContentBridgeTreatsRedirectAsSuccessAfterRecheck();
await testContentBridgeDoesNotTreatOpaqueAsRateLimit();
await testContentBridgeDoesNotStallOnFeedbackRequired();
await testBlockResponse({ status: "ok", friendship_status: { blocking: false } }, 200, "error");
await testBlockResponse({ status: "ok" }, 200, "error");
await testBlockResponse({ message: "Too many requests" }, 429, "rateLimited");
await testFeedbackRequiredStopsWithoutAnotherRequest();
await testLookupStopsAtLimit();
await testNeighbourIsNotTheTarget();
await testLookupUsesEscapedProfileHtml();
await testLookupFallsBackToSearchWhenProfileApiIsBlocked();
await testManualPathOpensProfileAndClicksMenu();
await testManualRateLimitOverridesVisibleSuccess();
await testManualPathCreatesInstagramTabWhenNoneIsOpen();
await testBackgroundSwitchesToManual(await loadInstagramBridge(async (url) => {
  if (url.includes("web_profile_info")) return jsonResponse({}, 404);
  return jsonResponse({ users: [] }, 200);
}));
console.log("Instagram block regression: PASS");

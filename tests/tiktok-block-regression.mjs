import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function load(sourcePath, context) {
  const source = fs.readFileSync(sourcePath, "utf8");
  vm.runInNewContext(source, context, { filename: sourcePath });
}

async function testBackgroundUsesTikTokTabNotProfileFetch() {
  const messages = [];
  const fetchCalls = [];
  const browser = {
    tabs: {
      query: async () => [{ id: 7, url: "https://www.tiktok.com/foryou" }],
      sendMessage: async (tabId, message) => {
        messages.push({ tabId, message });
        return { type: "blocked", message: "@i2jew blockiert" };
      },
    },
    scripting: {
      executeScript: async () => [{ result: undefined }],
    },
    cookies: {
      getAll: async () => [],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };
  const context = {
    browser,
    fetch: async (url) => {
      fetchCalls.push(String(url));
      throw new Error("NetworkError when attempting to fetch resource.");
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
  const outcome = await context.SocialMediaBlockApi.blockTikTokUser("i2jew");

  assert.equal(outcome.type, "blocked");
  assert.equal(fetchCalls.length, 0, "background must not fetch TikTok profile HTML");
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
    {
      tabId: 7,
      message: {
        type: "tiktok-api-action",
        action: "block",
        username: "i2jew",
      },
    },
  ]);
}

function profileHtml(user) {
  const payload = {
    __DEFAULT_SCOPE__: {
      "webapp.user-detail": {
        statusCode: 0,
        userInfo: { user },
      },
    },
  };
  return `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(payload)}</script></html>`;
}

function testParseProfileUser() {
  const context = {
    fetch: async () => {
      throw new Error("unused");
    },
    URLSearchParams,
  };
  context.globalThis = context;
  load(`${root}/content/tiktok-block-core.js`, context);
  const parsed = context.__SMB_TIKTOK_CORE__.parseProfileUser(
    profileHtml({ uniqueId: "i2jew", secUid: "SEC123", id: "99", relation: 1 }),
    "i2jew"
  );
  assert.equal(parsed.type, "ok");
  assert.equal(parsed.secUid, "SEC123");
  assert.equal(parsed.userId, "99");
}

async function testLookupUsesProfileHtmlNotUnsignedDetail() {
  const calls = [];
  const context = {
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).startsWith("/@")) {
        return {
          text: async () =>
            profileHtml({ uniqueId: "i2jew", secUid: "SEC123", id: "99", relation: 1 }),
        };
      }
      throw new Error("unexpected " + url);
    },
    URLSearchParams,
    location: { origin: "https://www.tiktok.com", href: "https://www.tiktok.com/foryou" },
  };
  context.globalThis = context;
  load(`${root}/content/tiktok-block-core.js`, context);
  const found = await context.__SMB_TIKTOK_CORE__.lookup("i2jew", "csrf");
  assert.equal(found.type, "ok");
  assert.equal(found.secUid, "SEC123");
  assert.equal(calls[0], "/@i2jew");
}

async function testBlockAfterHtmlLookup() {
  const context = {
    fetch: async (url, options) => {
      if (String(url).startsWith("/@")) {
        return {
          text: async () =>
            profileHtml({ uniqueId: "i2jew", secUid: "SEC123", id: "99", relation: 1 }),
        };
      }
      if (String(url).includes("/api/user/block/") && options?.method === "POST") {
        assert.match(String(url), /sec_user_id=SEC123/);
        return { status: 200, text: async () => JSON.stringify({ status_code: 0 }) };
      }
      throw new Error("unexpected " + url);
    },
    URLSearchParams,
    location: { origin: "https://www.tiktok.com", href: "https://www.tiktok.com/foryou" },
  };
  context.globalThis = context;
  load(`${root}/content/tiktok-block-core.js`, context);
  const outcome = await context.__SMB_TIKTOK_CORE__.block("i2jew", "csrf");
  assert.equal(outcome.type, "blocked");
}

async function testBlockSendsPageContextParams() {
  const calls = [];
  const context = {
    fetch: async (url) => {
      if (String(url).startsWith("/@")) {
        return {
          text: async () =>
            profileHtml({ uniqueId: "i2jew", secUid: "SEC123", id: "99", relation: 1 }),
        };
      }
      if (String(url).includes("/api/user/block/")) {
        calls.push(String(url));
        return { status: 200, text: async () => JSON.stringify({ status_code: 0 }) };
      }
      throw new Error("unexpected " + url);
    },
    URLSearchParams,
    location: { origin: "https://www.tiktok.com", href: "https://www.tiktok.com/foryou" },
    document: {
      cookie: "s_v_web_id=verify_test; other=1",
      referrer: "https://www.tiktok.com/foryou",
      hidden: false,
      hasFocus: () => true,
      getElementById: (id) =>
        id === "__UNIVERSAL_DATA_FOR_REHYDRATION__"
          ? {
              textContent: JSON.stringify({
                __DEFAULT_SCOPE__: {
                  "webapp.app-context": {
                    wid: "7710200476692973089",
                    odinId: "6925839137422132229",
                    webIdCreatedTime: 1787291299,
                    region: "DE",
                    language: "de",
                    user: { region: "DE" },
                  },
                },
              }),
            }
          : null,
    },
    navigator: {
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      platform: "Win32",
      language: "de-DE",
      appCodeName: "Mozilla",
      appVersion: "5.0 (Windows)",
      cookieEnabled: true,
      onLine: true,
    },
    screen: { width: 1920, height: 1080 },
    history: { length: 3 },
    sessionStorage: { getItem: () => "https://www.tiktok.com/foryou" },
    matchMedia: () => ({ matches: false }),
  };
  context.globalThis = context;
  load(`${root}/content/tiktok-block-core.js`, context);

  const outcome = await context.__SMB_TIKTOK_CORE__.block("i2jew", "csrf");
  assert.equal(outcome.type, "blocked");
  assert.equal(calls.length, 1);

  const query = new URL(calls[0], "https://www.tiktok.com").searchParams;
  assert.equal(query.get("sec_user_id"), "SEC123");
  assert.equal(query.get("block_type"), "1");
  assert.equal(query.get("source"), "3");
  assert.equal(query.get("aid"), "1988");
  assert.equal(query.get("device_id"), "7710200476692973089");
  assert.equal(query.get("region"), "DE");
  assert.equal(query.get("user_is_login"), "true");
  assert.equal(query.get("verifyFp"), "verify_test");
  assert.equal(query.get("os"), "windows");
  assert.equal(query.get("device_platform"), "web_pc");
}

async function testInjectsIsolatedBridgeWhenTabHasNoListener() {
  const injected = [];
  let messages = 0;
  const browser = {
    tabs: {
      query: async () => [{ id: 7, url: "https://www.tiktok.com/foryou", discarded: false }],
      get: async () => ({ id: 7, url: "https://www.tiktok.com/foryou", status: "complete" }),
      reload: async () => {},
      sendMessage: async () => {
        messages += 1;
        if (messages === 1) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return { type: "blocked", message: "@stevenj_87 blockiert" };
      },
    },
    scripting: {
      executeScript: async (options) => {
        injected.push(options.files.slice());
        return [{ result: undefined }];
      },
    },
    cookies: {
      getAll: async () => [],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };
  const context = {
    browser,
    fetch: async () => {
      throw new Error("background fetch must not be used");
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
  const outcome = await context.SocialMediaBlockApi.blockTikTokUser("stevenj_87");

  assert.equal(outcome.type, "blocked");
  assert.ok(injected.some((files) => files.includes("content/tiktok-bridge.js")));
}

function blockApiContext(browser) {
  return {
    browser,
    fetch: async () => {
      throw new Error("background fetch must not be used");
    },
    Response,
    URLSearchParams,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    console,
  };
}

async function testDoesNotReloadWhenInjectSucceeds() {
  let reloads = 0;
  let messages = 0;
  const browser = {
    tabs: {
      query: async () => [{ id: 7, url: "https://www.tiktok.com/foryou", discarded: false }],
      get: async () => ({ id: 7, url: "https://www.tiktok.com/foryou", status: "complete", discarded: false }),
      reload: async () => {
        reloads += 1;
      },
      sendMessage: async () => {
        messages += 1;
        if (messages === 1) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return { type: "blocked", message: "@i2jew blockiert" };
      },
    },
    scripting: {
      executeScript: async () => [{ result: undefined }],
    },
    cookies: {
      getAll: async () => [],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };

  const context = blockApiContext(browser);
  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockTikTokUser("i2jew");

  assert.equal(outcome.type, "blocked");
  assert.equal(reloads, 0, "reload wipes a successful inject and races about:blank");
}

async function testRestoresDiscardedTikTokTabInsteadOfCreating() {
  let discarded = true;
  let created = 0;
  let reloads = 0;
  const browser = {
    tabs: {
      query: async () => [{ id: 7, url: "https://www.tiktok.com/foryou", discarded: true }],
      get: async () => ({
        id: 7,
        url: "https://www.tiktok.com/foryou",
        status: "complete",
        discarded,
      }),
      create: async () => {
        created += 1;
        return { id: 8, url: "about:blank", status: "complete" };
      },
      reload: async () => {
        reloads += 1;
        discarded = false;
      },
      sendMessage: async (tabId) => {
        assert.equal(tabId, 7);
        return { type: "blocked", message: "@i2jew blockiert" };
      },
    },
    scripting: {
      executeScript: async () => [{ result: undefined }],
    },
    cookies: {
      getAll: async () => [],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };

  const context = blockApiContext(browser);
  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockTikTokUser("i2jew");

  assert.equal(outcome.type, "blocked");
  assert.equal(created, 0, "must reuse the discarded TikTok tab");
  assert.ok(reloads > 0, "must restore the discarded TikTok tab");
}

async function testForcesLoadWhenNewTabStaysOnAboutBlank() {
  const tabState = {
    id: 9,
    url: "about:blank",
    status: "complete",
    discarded: false,
  };
  const browser = {
    tabs: {
      query: async () => [],
      create: async () => ({ ...tabState }),
      get: async () => ({ ...tabState }),
      reload: async () => {},
      warmup: async () => {
        tabState.url = "https://www.tiktok.com/";
      },
      update: async (_id, info) => {
        if (info?.active) tabState.url = "https://www.tiktok.com/";
        return { ...tabState };
      },
      sendMessage: async () => {
        if (!String(tabState.url).includes("tiktok.com")) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return { type: "blocked", message: "@i2jew blockiert" };
      },
    },
    scripting: {
      executeScript: async () => {
        if (!String(tabState.url).includes("tiktok.com")) {
          throw new Error("Missing host permission for the tab");
        }
        return [{ result: undefined }];
      },
    },
    cookies: {
      getAll: async () => [],
      getAllCookieStores: async () => [{ id: "firefox-default" }],
    },
  };

  const context = blockApiContext(browser);
  load(`${root}/lib/block-api.js`, context);
  const outcome = await context.SocialMediaBlockApi.blockTikTokUser("i2jew");

  assert.equal(outcome.type, "blocked");
  assert.match(String(tabState.url), /tiktok\.com/);
}

testParseProfileUser();
await testBackgroundUsesTikTokTabNotProfileFetch();
await testInjectsIsolatedBridgeWhenTabHasNoListener();
await testDoesNotReloadWhenInjectSucceeds();
await testRestoresDiscardedTikTokTabInsteadOfCreating();
await testForcesLoadWhenNewTabStaysOnAboutBlank();
await testLookupUsesProfileHtmlNotUnsignedDetail();
await testBlockAfterHtmlLookup();
await testBlockSendsPageContextParams();
console.log("TikTok block regression: PASS");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function createDom() {
  const attributes = new Map();
  const document = {
    documentElement: {
      setAttribute: (name, value) => {
        attributes.set(String(name), String(value));
      },
      getAttribute: (name) =>
        attributes.has(String(name)) ? attributes.get(String(name)) : null,
      removeAttribute: (name) => {
        attributes.delete(String(name));
      },
    },
    body: { click() {} },
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    createElement: (tag) => ({
      tagName: tag,
      classList: { add() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      appendChild() {},
      addEventListener() {},
    }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
  };
  return { document, attributes };
}

function loadTikTokBlocker(dom, stats = { intervals: 0, observers: 0 }) {
  const listeners = [];
  const browser = {
    storage: {
      local: {
        get: async (defaults) => ({ ...(defaults || {}) }),
        set: async () => {},
      },
      sync: {
        get: async (defaults) => ({ ...(defaults || {}) }),
        set: async () => {},
      },
      onChanged: { addListener: () => {} },
    },
    runtime: {
      sendMessage: async () => ({}),
      onMessage: { addListener: (listener) => listeners.push(listener) },
    },
  };
  const context = {
    browser,
    document: dom.document,
    window: {
      addEventListener: () => {},
      removeEventListener: () => {},
      postMessage: () => {},
    },
    location: { href: "https://www.tiktok.com/foryou", origin: "https://www.tiktok.com" },
    MutationObserver: class MutationObserver {
      observe() {
        stats.observers += 1;
      }
      disconnect() {}
    },
    setInterval: () => {
      stats.intervals += 1;
      return 0;
    },
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
    console: { log() {}, warn() {}, error() {} },
    Element: class Element {},
    KeyboardEvent: class KeyboardEvent {},
    PointerEvent: class PointerEvent {},
    MouseEvent: class MouseEvent {},
    URL,
    URLSearchParams,
    fetch: async () => {
      throw new Error("unused");
    },
  };
  context.globalThis = context;
  const source = fs.readFileSync(`${root}/content/tiktok-blocker.js`, "utf8");
  vm.runInNewContext(source, context, { filename: "content/tiktok-blocker.js" });
  // Re-run in the same context: that is what repair-content-scripts does to an open tab.
  const reinject = () =>
    vm.runInNewContext(source, context, { filename: "content/tiktok-blocker.js" });
  return { listeners, context, reinject };
}


function loadBackground(dom, executeScript) {
  let messageListener = null;
  const browser = {
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      sync: { get: async (defaults) => ({ ...(defaults || {}) }) },
      onChanged: { addListener() {} },
    },
    alarms: { create: async () => {}, clear: async () => true, onAlarm: { addListener() {} } },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    tabs: {
      query: async () => [{ id: 5, url: "https://www.tiktok.com/foryou" }],
      get: async () => ({ id: 5, url: "https://www.tiktok.com/foryou" }),
      sendMessage: async () => ({}),
      reload: async () => {},
    },
    scripting: { executeScript },
    runtime: {
      id: "test-extension",
      onMessage: {
        addListener: (listener) => {
          messageListener = listener;
        },
      },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      sendMessage: async () => ({}),
    },
    cookies: { getAll: async () => [] },
  };
  const context = {
    browser,
    document: dom.document,
    console,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    AbortController,
    Response,
    Element: class Element {},
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(`${root}/background.js`, "utf8"), context, {
    filename: "background.js",
  });
  return { getListener: () => messageListener };
}

// The popup only reports "TikTok-Script ließ sich nicht aktivieren" when the background
// probe finds no responsive tab. An idle TikTok tab (feed, no comment list open) has no
// .ttbb-add-btn, so the readiness marker is the only signal that the script is running.
async function testBackgroundProbeSeesActiveTikTokScript() {
  const dom = createDom();
  loadTikTokBlocker(dom);
  assert.ok(
    dom.attributes.get("data-smb-tiktok-ready"),
    "TikTok content script must publish its readiness marker"
  );

  const { getListener } = loadBackground(dom, async ({ func, args }) => [
    { result: func(...args) },
  ]);
  const outcome = await getListener()({
    type: "probe-content-scripts",
    platform: "tiktok",
  });

  assert.equal(outcome.supported, true);
  assert.equal(outcome.tabCount, 1);
  assert.equal(
    outcome.responsive,
    1,
    "an idle TikTok tab with a loaded content script must count as responsive"
  );
}

async function testTikTokContentScriptAnswersProbeMessage() {
  const dom = createDom();
  const { listeners } = loadTikTokBlocker(dom);
  assert.ok(listeners.length > 0, "TikTok content script registered no message listener");

  const responses = await Promise.all(
    listeners.map((listener) =>
      listener({ type: "smb-content-script-probe", platform: "tiktok" })
    )
  );
  assert.ok(
    responses.some((response) => response?.ok === true && response?.platform === "tiktok"),
    "TikTok content script must answer the content script probe"
  );
}

// Repair re-injects the content scripts into open tabs; doing that must not stack a second
// scan interval/observer on the user's TikTok tab.
async function testReinjectionDoesNotStackWatchers() {
  const dom = createDom();
  const stats = { intervals: 0, observers: 0 };
  const { reinject } = loadTikTokBlocker(dom, stats);
  reinject();
  reinject();

  assert.equal(stats.intervals, 1);
  assert.equal(stats.observers, 1);
  assert.ok(dom.attributes.get("data-smb-tiktok-ready"));
}

await testBackgroundProbeSeesActiveTikTokScript();
await testTikTokContentScriptAnswersProbeMessage();
await testReinjectionDoesNotStackWatchers();
console.log("TikTok content readiness regression: PASS");

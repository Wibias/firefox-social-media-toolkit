import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function loadBackground(browser) {
  const context = {
    browser,
    console,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    AbortController,
    Response,
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(`${root}/background.js`, "utf8"), context, {
    filename: "background.js",
  });
  return context;
}

function baseBrowser(overrides = {}) {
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
      query: async () => [{ id: 11 }],
      get: async (id) => ({ id, url: "https://www.instagram.com/p/example/" }),
      update: async () => {},
      create: async () => ({ id: 11 }),
      sendMessage: async () => ({}),
      reload: async () => {},
    },
    scripting: { executeScript: async () => [{ result: undefined }] },
    runtime: {
      id: "test-extension",
      onMessage: { addListener: (listener) => { messageListener = listener; } },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      sendMessage: async () => ({}),
    },
    ...overrides,
  };
  return { browser, getListener: () => messageListener };
}

async function testBackgroundInjectsInstagramScriptsAtExtensionRoot() {
  const injected = [];
  const { browser, getListener } = baseBrowser({
    scripting: {
      executeScript: async (options) => {
        injected.push(options);
        return [{ result: undefined }];
      },
    },
  });
  loadBackground(browser);
  const outcome = await getListener()({ type: "repair-content-scripts", platform: "instagram" });
  assert.deepEqual(JSON.parse(JSON.stringify(outcome)), { injected: 1, errors: [] });
  assert.equal(injected[0].target.tabId, 11);
  assert.deepEqual(Array.from(injected[0].files), ["lib/comment-moderation.js", "content/blocker.js", "lib/grid-sort.js", "content/media-sorter.js"]);
  assert.deepEqual(Array.from(injected[1].files), ["content/ig-manual-block.js"]);
}

async function testBackgroundReportsInjectionError() {
  const { browser, getListener } = baseBrowser({
    scripting: {
      executeScript: async () => {
        throw new Error("Injection denied by host");
      },
    },
  });
  loadBackground(browser);
  const outcome = await getListener()({ type: "repair-content-scripts", platform: "instagram" });
  assert.equal(outcome.injected, 0);
  assert.match(outcome.errors[0], /Injection denied by host/);
}

async function testBackgroundDoesNotUseRemovedTabsExecuteScript() {
  const fallbackFiles = [];
  const { browser, getListener } = baseBrowser({
    scripting: {
      executeScript: async () => {
        throw new Error("scripting returned no effect");
      },
    },
  });
  browser.tabs.executeScript = async (tabId, { file }) => {
    assert.equal(tabId, 11);
    fallbackFiles.push(file);
    return [];
  };
  loadBackground(browser);
  const outcome = await getListener()({ type: "repair-content-scripts", platform: "instagram" });
  assert.equal(outcome.injected, 0);
  assert.deepEqual(fallbackFiles, []);
  assert.match(outcome.errors[0], /scripting returned no effect/);
}

async function testBackgroundProbesRenderedContentScriptMarker() {
  const { browser, getListener } = baseBrowser({
    scripting: {
      executeScript: async ({ func, args }) => {
        assert.equal(typeof func, "function");
        assert.deepEqual(Array.from(args), ["instagram"]);
        return [{ result: { ready: "5", sorterReady: true, buttons: 3 } }];
      },
    },
  });
  loadBackground(browser);
  const outcome = await getListener()({ type: "probe-content-scripts", platform: "instagram" });
  assert.equal(outcome.supported, true);
  assert.equal(outcome.tabCount, 1);
  assert.equal(outcome.responsive, 1);
  assert.equal(outcome.diagnostics[0].buttons, 3);
}

async function testBackgroundProbeCountsCommentBadgesWithoutProcessedAncestor() {
  const { browser, getListener } = baseBrowser({
    scripting: {
      executeScript: async ({ func, args }) => {
        assert.equal(typeof func, "function");
        assert.deepEqual(Array.from(args), ["instagram"]);
        const source = func.toString();
        assert.match(source, /igbb-comment-floating/, "probe counts the row-local comment badges");
        assert.doesNotMatch(source, /data-igbb-processed/, "probe must not require the removed processed ancestor");
        return [{ result: { ready: "73", sorterReady: true, buttons: 6, comments: 24 } }];
      },
    },
  });
  loadBackground(browser);
  const outcome = await getListener()({ type: "probe-content-scripts", platform: "instagram" });
  assert.equal(outcome.supported, true);
  assert.equal(outcome.responsive, 1, "ready plus sorter plus comment badges counts as responsive");
  assert.equal(outcome.diagnostics[0].buttons, 6);
}

await testBackgroundInjectsInstagramScriptsAtExtensionRoot();
await testBackgroundReportsInjectionError();
await testBackgroundDoesNotUseRemovedTabsExecuteScript();
await testBackgroundProbesRenderedContentScriptMarker();
await testBackgroundProbeCountsCommentBadgesWithoutProcessedAncestor();
console.log("Background content repair regression: PASS");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function loadPermissions(browser) {
  const context = { browser, console, setTimeout, clearTimeout };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(`${root}/lib/platform-permissions.js`, "utf8"), context, {
    filename: "lib/platform-permissions.js",
  });
  return context.SocialMediaPermissions;
}

async function testRequestsInstagramAccessAndReloadsMatchingTabs() {
  const granted = new Set();
  const requests = [];
  const reloaded = [];
  let queriedPatterns = null;
  const browser = {
    permissions: {
      contains: async ({ origins }) => origins.every((origin) => granted.has(origin)),
      request: async ({ origins }) => {
        requests.push(origins);
        origins.forEach((origin) => granted.add(origin));
        return true;
      },
    },
    tabs: {
      query: async ({ url }) => {
        queriedPatterns = url;
        return [{ id: 7 }, { id: 9 }];
      },
      reload: async (id) => reloaded.push(id),
      sendMessage: async (id) => ({ ok: id === 7 }),
    },
  };

  const api = loadPermissions(browser);
  assert.equal(await api.isGranted("instagram"), false);
  assert.equal(await api.requestAccess("instagram"), true);
  assert.deepEqual(Array.from(requests[0]), ["*://*.instagram.com/*", "*://instagram.com/*"]);
  assert.deepEqual(Array.from(queriedPatterns), ["*://*.instagram.com/*", "*://instagram.com/*"]);
  assert.deepEqual(reloaded, [7, 9]);
  assert.equal(await api.isGranted("instagram"), true);

  const probe = await api.probeOpenTabs("instagram");
  assert.deepEqual(JSON.parse(JSON.stringify(probe)), { supported: true, tabCount: 2, responsive: 1 });

  await api.grantAndReload("instagram");
  assert.equal(requests.length, 2, "request runs in the click turn; Firefox grants existing origins silently");
  assert.deepEqual(reloaded, [7, 9, 7, 9], "banner repair must reload open tabs when the script is inactive");
}

async function testMissingPermissionsApiFailsClosed() {
  const api = loadPermissions({});
  assert.equal(await api.isGranted("x"), false);
  assert.equal(await api.requestAccess("x"), false);
  assert.match(api.getLastRequestError(), /nicht verfügbar/);
  assert.equal(await api.isGranted("__proto__"), false);
  assert.equal(await api.requestAccess("__proto__"), false);
  assert.deepEqual(JSON.parse(JSON.stringify(await api.probeOpenTabs("x"))), {
    supported: false,
    tabCount: 0,
    responsive: 0,
  });
}

async function testDeniedTabQueryStillSurfacesAsMissingAccess() {
  const browser = {
    permissions: { contains: async () => false, request: async () => true },
    tabs: {
      query: async () => {
        throw new Error("Missing host permission");
      },
      sendMessage: async () => {},
      reload: async () => {},
    },
  };
  const api = loadPermissions(browser);
  assert.deepEqual(JSON.parse(JSON.stringify(await api.probeOpenTabs("instagram"))), {
    supported: true,
    tabCount: 0,
    responsive: 0,
  });
  assert.equal(await api.reloadOpenTabs("instagram"), 0);
}

async function testRepairInjectsWithoutReloadWhenProbeStartsAnswering() {
  let injected = false;
  let reloadCount = 0;
  const browser = {
    permissions: { contains: async () => true, request: async () => true },
    tabs: {
      query: async () => [{ id: 11 }],
      reload: async () => { reloadCount += 1; },
      sendMessage: async () => (injected ? { ok: true } : null),
    },
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "repair-content-scripts") {
          assert.equal(message.platform, "instagram");
          injected = true;
          return { injected: 1, errors: [] };
        }
        if (message.type === "probe-content-scripts") {
          return { supported: true, tabCount: 1, responsive: injected ? 1 : 0 };
        }
        throw new Error("unexpected message");
      },
    },
  };
  const api = loadPermissions(browser);
  const probe = await api.repairOpenTabs("instagram");
  assert.equal(probe.responsive, 1);
  assert.equal(reloadCount, 0, "live injection should avoid a tab reload");
}

async function testRepairSurfacesBackgroundInjectionFailure() {
  const browser = {
    permissions: { contains: async () => true, request: async () => true },
    tabs: {
      query: async () => [{ id: 11 }],
      reload: async () => {},
      sendMessage: async () => null,
    },
    runtime: {
      sendMessage: async () => { throw new Error("Background injection denied"); },
    },
  };
  const api = loadPermissions(browser);
  const probe = await api.repairOpenTabs("instagram", 50);
  assert.equal(probe.responsive, 0);
  assert.equal(probe.injected, 0);
  assert.match(probe.error, /Background injection denied/);
}

async function testRequestHostAccessStartsInTheClickTurn() {
  let requestStarted = false;
  const browser = {
    permissions: {
      contains: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return false;
      },
      request: async () => {
        requestStarted = true;
        return true;
      },
    },
    tabs: {
      query: async () => [{ id: 1 }],
      reload: async () => {},
      sendMessage: async () => ({ ok: true }),
    },
  };
  const api = loadPermissions(browser);
  for (const method of ["requestHostAccess", "requestAccess", "grantAndReload"]) {
    requestStarted = false;
    const pending = api[method]("twitch");
    assert.equal(requestStarted, true, method + " must start before any awaited probe");
    assert.equal(await pending, true);
  }
}

async function testDeniedRequestSurfacesTheReason() {
  const browser = {
    permissions: {
      contains: async () => false,
      request: async () => {
        throw new Error("origin not declared in optional_host_permissions");
      },
    },
    tabs: {
      query: async () => [],
      reload: async () => {},
    },
  };
  const api = loadPermissions(browser);
  assert.equal(await api.requestHostAccess("twitch"), false);
  assert.match(api.getLastRequestError(), /optional_host_permissions/);
}

async function testRepairWaitsForContentScriptsAfterReload() {
  let readyAt = Number.POSITIVE_INFINITY;
  let reloadCount = 0;
  const browser = {
    permissions: { contains: async () => true, request: async () => true },
    tabs: {
      query: async () => [{ id: 1 }, { id: 2 }, { id: 3 }],
      reload: async () => {
        reloadCount += 1;
        readyAt = Date.now() + 250;
      },
      sendMessage: async () => (Date.now() >= readyAt ? { ok: true } : null),
    },
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "repair-content-scripts") {
          return { injected: 0, errors: ["An unexpected error occurred"] };
        }
        if (message.type === "probe-content-scripts") {
          return { supported: true, tabCount: 3, responsive: 0 };
        }
        throw new Error("unexpected message");
      },
    },
  };
  const api = loadPermissions(browser);
  const probe = await api.repairOpenTabs("tiktok", 1500);
  assert.equal(probe.responsive, 3);
  assert.equal(reloadCount, 3);
  assert.match(probe.error, /unexpected error/);
}

await testRequestsInstagramAccessAndReloadsMatchingTabs();
await testMissingPermissionsApiFailsClosed();
await testDeniedTabQueryStillSurfacesAsMissingAccess();
await testRepairInjectsWithoutReloadWhenProbeStartsAnswering();
await testRepairSurfacesBackgroundInjectionFailure();
await testRequestHostAccessStartsInTheClickTurn();
await testDeniedRequestSurfacesTheReason();
await testRepairWaitsForContentScriptsAfterReload();
console.log("Platform permissions regression: PASS");

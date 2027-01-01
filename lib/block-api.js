"use strict";

// Client-ID of Twitch's own web client. The web session token in the
// auth-token cookie is issued for this client and works for GQL blockUser.
const TWITCH_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const TWITCH_GQL_URL = "https://gql.twitch.tv/gql";
const TWITCH_BLOCKED_CACHE_MS = 60000;

// Der manuelle Instagram-Modus bekommt seinen eigenen, unsichtbaren Tab. Er darf
// niemals den aktiven Tab kapern, in dem der Nutzer gerade Kommentare liest.
let manualInstagramTabId = null;

function result(type, message, extra) {
  return Object.assign({ type, message }, extra || {});
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cookieMap(cookies) {
  const map = Object.create(null);
  for (const cookie of cookies) map[cookie.name] = cookie.value;
  return map;
}

function preferDomainCookies(cookies, hostHint) {
  const preferred = [];
  const seen = new Set();
  const host = String(hostHint || "").toLowerCase();

  const sorted = cookies.slice().sort((a, b) => {
    const aScore = String(a.domain || "").toLowerCase().includes(host) ? 0 : 1;
    const bScore = String(b.domain || "").toLowerCase().includes(host) ? 0 : 1;
    return aScore - bScore;
  });

  for (const cookie of sorted) {
    if (seen.has(cookie.name)) continue;
    seen.add(cookie.name);
    preferred.push(cookie);
  }
  return preferred;
}

async function parseJsonSafe(response) {
  const text = await response.text();
  if (!text) return { json: null, text: "" };
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: null, text };
  }
}

async function request(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

// Never use URL substring matching for a site. For example, netflix.com ends
// in "x.com", which would cause X job retries to reload an unrelated tab.
function matchesSiteHostname(url, allowedDomains) {
  try {
    const parsed = new URL(String(url || ""));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return allowedDomains.some((domain) =>
      hostname === domain || hostname.endsWith("." + domain)
    );
  } catch {
    return false;
  }
}

const BLOCK_JOB_HOMES = Object.freeze({
  instagram: "https://www.instagram.com/",
  x: "https://x.com/home",
  tiktok: "https://www.tiktok.com/",
  twitch: "https://www.twitch.tv/",
});

function isJobPlatformUrl(platform, url) {
  try {
    if (new URL(url).protocol !== "https:") return false;
    if (platform === "instagram") return isInstagramHttpUrl(url);
    if (platform === "x") return matchesSiteHostname(url, ["x.com", "twitter.com"]);
    if (platform === "tiktok") return isTikTokHttpUrl(url);
    if (platform === "twitch") return isTwitchSiteHostname(new URL(url).hostname);
  } catch {}
  return false;
}

async function resolveJobTab(platform, context) {
  if (!Number.isInteger(context?.tabId) || !Number.isInteger(context.windowId) ||
      typeof context.cookieStoreId !== "string" || !context.cookieStoreId) return null;
  try {
    const tab = await browser.tabs.get(context.tabId);
    if (tab?.id !== context.tabId || tab.cookieStoreId !== context.cookieStoreId ||
        tab.windowId !== context.windowId || !isJobPlatformUrl(platform, tab.url)) return null;
    return tab;
  } catch {
    return null;
  }
}

// Choose the execution tab once, in the initiating tab's own cookie store.
// Never select a tab from another container, window or private browsing context.
async function prepareJobContext(platform, initiatingTabId, existingOnly = false) {
  if (!Object.hasOwn(BLOCK_JOB_HOMES, platform) || !Number.isInteger(initiatingTabId)) {
    throw new Error("Kein gültiger Start-Tab für die Blockierung.");
  }
  const source = await browser.tabs.get(initiatingTabId);
  if (!Number.isInteger(source?.windowId) || typeof source.cookieStoreId !== "string" ||
      !source.cookieStoreId) throw new Error("Firefox-Container des Start-Tabs unbekannt.");
  const sameContext = tab => tab?.windowId === source.windowId &&
    tab.cookieStoreId === source.cookieStoreId;
  let target = isJobPlatformUrl(platform, source.url) ? source : null;
  if (existingOnly && !target) throw new Error("Der gewählte Plattform-Tab ist nicht mehr verfügbar.");
  if (!target) {
    const candidates = (await browser.tabs.query({ windowId: source.windowId }))
      .filter(tab => sameContext(tab) && isJobPlatformUrl(platform, tab.url));
    target = candidates.find(tab => !tab.discarded) || candidates[0] || null;
  }
  if (!target) {
    target = await browser.tabs.create({
      url: BLOCK_JOB_HOMES[platform], active: false,
      windowId: source.windowId, cookieStoreId: source.cookieStoreId,
    });
  }
  if (!Number.isInteger(target?.id)) throw new Error("Kein Ausführungstab verfügbar.");
  const context = { tabId: target.id, cookieStoreId: source.cookieStoreId, windowId: source.windowId };
  // A new background tab may still be committing its first navigation.
  const deadline = Date.now() + 15000;
  do {
    const tab = await resolveJobTab(platform, context);
    if (tab) return context;
    let pending;
    try { pending = await browser.tabs.get(context.tabId); } catch { break; }
    if (!sameContext(pending) || (pending.status === "complete" && !isJobPlatformUrl(platform, pending.url))) break;
    await sleep(250);
  } while (Date.now() < deadline);
  throw new Error("Ausführungstab nicht im ausgewählten Firefox-Container verfügbar.");
}

function missingJobTab() {
  return result("login", "Ausführungstab oder Firefox-Container hat sich geändert. Blockierung gestoppt; bitte neu starten.");
}

async function findOpenSiteTab(allowedDomains) {
  try {
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      if (matchesSiteHostname(tab.url, allowedDomains)) return tab;
    }
  } catch {}
  return null;
}

async function isCurrentXTab(tabId) {
  try {
    const tab = await browser.tabs.get(tabId);
    return matchesSiteHostname(tab?.url, ["x.com", "twitter.com"]);
  } catch {
    return false;
  }
}

async function findOpenInstagramTab() {
  try {
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      const url = String(tab.url || "");
      if (!url.startsWith("http") || tab.discarded) continue;
      const hostname = new URL(url).hostname.toLowerCase();
      if (hostname === "www.instagram.com" || hostname === "instagram.com") return tab;
    }
  } catch {}
  return null;
}

// A background Instagram tab is the login/session source for the API path.
// Opening it here keeps "Blockierung starten" working without a visible tab.
async function ensureInstagramApiTab() {
  const existing = await findOpenInstagramTab();
  if (existing?.id) return existing;

  const created = await browser.tabs.create({
    url: "https://www.instagram.com/",
    active: false,
  });

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const current = await browser.tabs.get(created.id);
      if (isInstagramHttpUrl(current?.url) && current.status === "complete" && !current.discarded) {
        return current;
      }
    } catch {
      break;
    }
    await sleep(250);
  }
  return created;
}

async function injectInstagramTabScripts(tabId) {
  if (!tabId || !browser.scripting?.executeScript) return "";
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ["content/blocker.js"],
    });
    return "";
  } catch (error) {
    return error.message || String(error);
  }
}

async function callInstagramTabApi(action, username, userId, context = null) {
  const tab = context ? await resolveJobTab("instagram", context) : await ensureInstagramApiTab();
  if (context && !tab) return missingJobTab();
  if (!tab?.id) {
    return result("login", "Kein Instagram-Tab verfuegbar. Instagram eingeloggt oeffnen und Tab neu laden.");
  }

  await injectInstagramTabScripts(tab.id);

  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (context && !await resolveJobTab("instagram", context)) return missingJobTab();
    try {
      const response = await browser.tabs.sendMessage(tab.id, {
        type: "instagram-api-action-v2",
        action,
        username,
        userId: userId || null,
      });
      if (response && response.type) return response;
      lastError = "leere Antwort";
    } catch (error) {
      lastError = error.message || String(error);
      if (context && !await resolveJobTab("instagram", context)) return missingJobTab();
      await injectInstagramTabScripts(tab.id);
      await sleep(250);
    }
  }

  return result("error", "Instagram-Tab API nicht erreichbar: " + lastError);
}

function isInstagramHttpUrl(url) {
  const value = String(url || "");
  if (!value.startsWith("http")) return false;
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "www.instagram.com" || hostname === "instagram.com";
  } catch {
    return false;
  }
}

function profileUrlMatches(url, handle) {
  if (!isInstagramHttpUrl(url)) return false;
  try {
    const path = new URL(url).pathname.replace(/\/+$/, "").toLowerCase();
    return path === "/" + String(handle || "").toLowerCase();
  } catch {
    return false;
  }
}

// Waits for the navigation commit, not for a fully loaded page: the content script
// polls the DOM itself, so waiting on "complete" only burns seconds per profile.
async function waitForInstagramTabUrl(tabId, handle, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let current = null;
    try {
      current = await browser.tabs.get(tabId);
    } catch {
      return null;
    }
    if (profileUrlMatches(current?.url, handle)) return current;
    await sleep(100);
  }
  return null;
}

async function ensureInstagramTab(handle, context = null) {
  if (context && !await resolveJobTab("instagram", context)) return null;
  if (manualInstagramTabId) {
    try {
      const existing = await browser.tabs.get(manualInstagramTabId);
      if (existing && (!context || (existing.cookieStoreId === context.cookieStoreId &&
          existing.windowId === context.windowId && existing.id !== context.tabId && !existing.active &&
          isJobPlatformUrl("instagram", existing.url)))) return existing;
    } catch {
      manualInstagramTabId = null;
    }
  }

  const created = await browser.tabs.create({
    url: instagramProfileUrl(handle),
    active: false,
    ...(context ? { windowId: context.windowId, cookieStoreId: context.cookieStoreId } : {}),
  });
  manualInstagramTabId = created.id;
  const ready = await waitForInstagramTabUrl(created.id, handle, 12000);
  const tab = ready || created;
  if (context && (tab.cookieStoreId !== context.cookieStoreId || !isJobPlatformUrl("instagram", tab.url))) return null;
  return tab;
}

async function injectInstagramManualScripts(tabId) {
  if (!tabId || !browser.scripting?.executeScript) return "";
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ["content/ig-manual-block.js"],
    });
    return "";
  } catch (error) {
    return error.message || String(error);
  }
}

function instagramProfileUrl(handle) {
  return "https://www.instagram.com/" + encodeURIComponent(handle) + "/";
}

async function openInstagramProfileTab(tab, handle) {
  if (!tab?.id) return { tab, error: "" };

  if (!profileUrlMatches(tab.url, handle)) {
    try {
      await browser.tabs.update(tab.id, { url: instagramProfileUrl(handle) });
    } catch (error) {
      return { tab, error: error.message || String(error) };
    }
  }

  return { tab: (await waitForInstagramTabUrl(tab.id, handle)) || tab, error: "" };
}

// Manual fallback: drive the profile page menu (Options -> Block -> confirm) in an
// Instagram tab after a profile lookup 404.
async function blockInstagramUserManual(username, context = null) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");

  // Instagram can reject a menu action without displaying a warning.
  const limitedTabs = new Set();
  const headers = browser.webRequest?.onHeadersReceived;
  const onHeaders = ({ tabId, statusCode }) => {
    if (statusCode === 429) limitedTabs.add(tabId);
  };
  headers?.addListener(onHeaders, {
    urls: ["*://*.instagram.com/*"],
    types: ["main_frame", "xmlhttprequest"],
  });
  try {
    const tab = await ensureInstagramTab(handle, context);
    const limited = () => limitedTabs.has(tab?.id);
    const outcome = await runManualBlock(tab, handle, context, limited);
    return limited() ? result("rateLimited", "Instagram HTTP 429 im manuellen Modus") : outcome;
  } finally {
    headers?.removeListener(onHeaders);
  }
}

async function runManualBlock(tab, handle, context, limited) {
  if (context && !tab) return missingJobTab();
  if (!tab?.id) {
    return result(
      "login",
      "Kein Instagram-Tab verfuegbar. Instagram eingeloggt oeffnen und Tab neu laden."
    );
  }

  const manualContext = context ? { ...context, tabId: tab.id } : null;
  const validManualTab = async () => !context || Boolean(await resolveJobTab("instagram", context) && await resolveJobTab("instagram", manualContext));
  if (!await validManualTab()) return missingJobTab();
  const opened = await openInstagramProfileTab(tab, handle);
  tab = opened.tab;
  if (!tab?.id) {
    return result("error", "@" + handle + ": Instagram-Tab nicht nutzbar (manueller Modus)");
  }

  if (!await validManualTab()) return missingJobTab();
  let injectError = await injectInstagramManualScripts(tab.id);
  let lastError = opened.error || injectError || null;
  let reloaded = false;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (!await validManualTab()) return missingJobTab();
    if (limited()) return result("rateLimited", "Instagram HTTP 429 im manuellen Modus");
    try {
      const response = await browser.tabs.sendMessage(tab.id, {
        type: "instagram-manual-action",
        action: "block",
        username: handle,
      });
      if (response && response.type) {
        if (response.type === "missing") {
          return result("skipped", response.message || "@" + handle + " nicht gefunden");
        }
        // The tab is still on the previous profile; the navigation has not committed yet.
        if (response.type === "notReady") {
          await sleep(120);
          continue;
        }
        return response;
      }
      lastError = "leere Antwort";
    } catch (error) {
      lastError = error.message || String(error);
      if (!await validManualTab()) return missingJobTab();
      injectError = await injectInstagramManualScripts(tab.id);
      if (missingHostPermission(injectError)) {
        tab = (await waitForInstagramTabUrl(tab.id, handle)) || tab;
        if (!await validManualTab()) return missingJobTab();
        injectError = await injectInstagramManualScripts(tab.id);
      }
      if (!injectError && noReceivingEnd(lastError)) {
        await sleep(120);
        continue;
      }
      if (!reloaded && noReceivingEnd(lastError)) {
        reloaded = true;
        try {
          if (!await validManualTab()) return missingJobTab();
          await browser.tabs.reload(tab.id);
          tab = (await waitForInstagramTabUrl(tab.id, handle)) || tab;
        } catch {}
      }
      await sleep(250);
    }
  }

  return result("error", "@" + handle + ": Instagram-Manuell-Modus nicht erreichbar: " + lastError);
}

async function ensureXTab() {
  let tab = await findOpenSiteTab(["x.com", "twitter.com"]);
  if (tab?.id) return tab;

  tab = await browser.tabs.create({
    url: "https://x.com/home",
    active: false,
  });

  for (let attempt = 0; attempt < 40; attempt += 1) {
    await sleep(500);
    try {
      const current = await browser.tabs.get(tab.id);
      if (current?.status === "complete") return current;
    } catch {
      break;
    }
  }
  return tab;
}

async function callXTabApi(action, username, userId, context = null) {
  const tab = context ? await resolveJobTab("x", context) : await ensureXTab();
  if (context && !tab) return missingJobTab();
  if (!tab?.id) return result("login", "Kein X-Tab verfuegbar");

  let lastError = null;
  let reloaded = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    // The user can navigate an existing X tab while a batch is running.
    // Never send actions to or reload a tab once it has left X/Twitter.
    if (context && !await resolveJobTab("x", context)) return missingJobTab();
    if (!(await isCurrentXTab(tab.id))) {
      return result("error", "X-Tab ist nicht mehr auf x.com oder twitter.com; kein Reload ausgefuehrt.");
    }
    try {
      const response = await browser.tabs.sendMessage(tab.id, {
        type: "x-api-action",
        action,
        username,
        userId,
      });
      if (response && response.type) return response;
      lastError = "leere Antwort";
    } catch (error) {
      lastError = error.message || String(error);
      if (!reloaded && /Receiving end does not exist|Could not establish connection/.test(lastError)) {
        reloaded = true;
        try {
          if (context && !await resolveJobTab("x", context)) return missingJobTab();
          if (!(await isCurrentXTab(tab.id))) {
            return result("error", "X-Tab wurde inzwischen verlassen; Reload abgebrochen.");
          }
          await browser.tabs.reload(tab.id);
          for (let wait = 0; wait < 40; wait += 1) {
            await sleep(250);
            try {
              const current = await browser.tabs.get(tab.id);
              if (current?.status === "complete") break;
            } catch {}
          }
        } catch {}
      }
      await sleep(500);
    }
  }

  return result("error", "X-Tab API nicht erreichbar: " + lastError);
}

function isTikTokHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "www.tiktok.com" || host === "m.tiktok.com" || host === "tiktok.com";
}

function isTikTokHttpUrl(url) {
  const value = String(url || "");
  if (!value.startsWith("http")) return false;
  try {
    return isTikTokHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

function noReceivingEnd(error) {
  return /Receiving end does not exist|Could not establish connection/i.test(String(error || ""));
}

function missingHostPermission(error) {
  return /Missing host permission for the tab/i.test(String(error || ""));
}

async function findOpenTikTokTab() {
  try {
    const tabs = await browser.tabs.query({});
    const livePreferred = [];
    const liveOther = [];
    const discarded = [];
    for (const tab of tabs) {
      const url = String(tab.url || "");
      if (!url.startsWith("http")) continue;
      let hostname = "";
      try {
        hostname = new URL(url).hostname.toLowerCase();
      } catch {
        continue;
      }
      if (!isTikTokHostname(hostname)) continue;
      if (tab.discarded) {
        discarded.push(tab);
        continue;
      }
      if (hostname === "www.tiktok.com" || hostname === "m.tiktok.com" || tab.active) {
        livePreferred.unshift(tab);
      } else {
        liveOther.push(tab);
      }
    }
    return livePreferred[0] || liveOther[0] || discarded[0] || null;
  } catch {}
  return null;
}

async function forceTikTokTabLoad(tabId, current) {
  try {
    if (typeof browser.tabs.warmup === "function") {
      await browser.tabs.warmup(tabId);
    }
  } catch {}
  if (current?.discarded) {
    try {
      await browser.tabs.reload(tabId);
    } catch {}
  }
}

async function waitForTikTokTabReady(tabId, context = null) {
  let forcedActive = false;
  for (let wait = 0; wait < 80; wait += 1) {
    let current = null;
    try {
      current = await browser.tabs.get(tabId);
    } catch {
      return null;
    }
    if (context && (current?.cookieStoreId !== context.cookieStoreId || !isJobPlatformUrl("tiktok", current?.url))) return null;
    const url = String(current?.url || "");
    if (isTikTokHttpUrl(url) && current.status === "complete" && !current.discarded) {
      return current;
    }
    if (wait === 0 || wait === 4) {
      await forceTikTokTabLoad(tabId, current);
    }
    if (!context && !forcedActive && wait >= 8 && !isTikTokHttpUrl(url)) {
      forcedActive = true;
      try {
        await browser.tabs.update(tabId, { active: true });
      } catch {}
    }
    await sleep(250);
  }
  try {
    return context ? await resolveJobTab("tiktok", context) : await browser.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function restoreTikTokTab(tab, context = null) {
  if (!tab?.id) return tab;
  if (!tab.discarded) return tab;
  await forceTikTokTabLoad(tab.id, tab);
  return (await waitForTikTokTabReady(tab.id, context)) || (context ? null : tab);
}

async function ensureTikTokTab() {
  let tab = await findOpenTikTokTab();
  if (tab?.id) return restoreTikTokTab(tab);

  tab = await browser.tabs.create({
    url: "https://www.tiktok.com/",
    active: false,
  });
  return (await waitForTikTokTabReady(tab.id)) || tab;
}

async function injectTikTokTabScripts(tabId) {
  if (!tabId || !browser.scripting?.executeScript) {
    return "";
  }

  let isolatedError = "";
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ["content/tiktok-block-core.js", "content/tiktok-bridge.js"],
    });
  } catch (error) {
    isolatedError = error.message || String(error);
  }

  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ["content/tiktok-block-core.js", "content/tiktok-api-main.js"],
      world: "MAIN",
    });
  } catch {}

  return isolatedError;
}

async function callTikTokTabApi(username, context = null) {
  let tab = context ? await resolveJobTab("tiktok", context) : await ensureTikTokTab();
  if (context && tab?.discarded) tab = await restoreTikTokTab(tab, context);
  if (context && !tab) return missingJobTab();
  if (!tab?.id) {
    return result("login", "Kein TikTok-Tab verfuegbar. TikTok eingeloggt oeffnen und Tab neu laden.");
  }

  if (context && !await resolveJobTab("tiktok", context)) return missingJobTab();
  let injectError = await injectTikTokTabScripts(tab.id);
  if (missingHostPermission(injectError)) {
    tab = (await waitForTikTokTabReady(tab.id, context)) || (context ? null : tab);
        if (!tab) return missingJobTab();
    injectError = await injectTikTokTabScripts(tab.id);
  }

  let lastError = injectError || null;
  let reloaded = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (context && !await resolveJobTab("tiktok", context)) return missingJobTab();
    try {
      const response = await browser.tabs.sendMessage(tab.id, {
        type: "tiktok-api-action",
        action: "block",
        username,
      });
      if (response && response.type) {
        if (response.type === "missing") {
          return result("skipped", response.message || ("@" + username + " nicht gefunden"));
        }
        return response;
      }
      lastError = "leere Antwort";
    } catch (error) {
      lastError = error.message || String(error);
      if (context && !await resolveJobTab("tiktok", context)) return missingJobTab();
      injectError = await injectTikTokTabScripts(tab.id);
      if (!injectError && noReceivingEnd(lastError)) {
        await sleep(250);
        continue;
      }
      if (injectError) lastError = lastError + " | Inject: " + injectError;
      if (missingHostPermission(injectError)) {
        tab = (await waitForTikTokTabReady(tab.id, context)) || (context ? null : tab);
        if (!tab) return missingJobTab();
        injectError = await injectTikTokTabScripts(tab.id);
        if (!injectError) {
          await sleep(250);
          continue;
        }
        lastError = lastError.replace(/ \| Inject: .*$/, "") + " | Inject: " + injectError;
      }
      if (!reloaded && noReceivingEnd(lastError)) {
        reloaded = true;
        try {
          if (context && !await resolveJobTab("tiktok", context)) return missingJobTab();
          await browser.tabs.reload(tab.id);
          tab = (await waitForTikTokTabReady(tab.id, context)) || (context ? null : tab);
        if (!tab) return missingJobTab();
          injectError = await injectTikTokTabScripts(tab.id);
          if (injectError) lastError = lastError + " | Inject: " + injectError;
        } catch {}
      }
      await sleep(500);
    }
  }

  return result("error", "@" + username + ": TikTok-Tab API nicht erreichbar: " + lastError);
}

async function blockInstagramUser(username, context = null) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");

  return callInstagramTabApi("block", handle, null, context);
}

async function blockXUser(username, context = null) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");

  // Execute in the chosen X tab's own browsing context. Background fetch
  // with credentials: include cannot guarantee that Firefox uses that tab's
  // cookie store or partition. Do not retry under an unrelated account.
  return callXTabApi("block", handle, null, context);
}

async function blockTikTokUser(username, context = null) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");
  return callTikTokTabApi(handle, context);
}

function normalizeTwitchToken(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  try {
    value = decodeURIComponent(value);
  } catch {}
  value = value.replace(/^"|"$/g, "").trim();
  if (/^oauth:/i.test(value)) value = value.slice(6);
  return value;
}

async function findTwitchSession(tab) {
  // Never borrow credentials from another Firefox container/private window.
  // An absent or logged-out selected tab must require a login instead.
  const storeId = tab?.cookieStoreId;
  if (typeof storeId !== "string" || !storeId) return null;
  try {
    const cookies = await browser.cookies.getAll({
      url: "https://www.twitch.tv/",
      storeId
    });
    const token = normalizeTwitchToken(cookieMap(preferDomainCookies(cookies, "twitch.tv"))["auth-token"]);
    return token ? { token, storeId } : null;
  } catch {
    return null;
  }
}

function isTwitchSiteHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return (
    host === "twitch.tv" ||
    host === "www.twitch.tv" ||
    host === "m.twitch.tv" ||
    host === "mobile.twitch.tv" ||
    host === "clips.twitch.tv" ||
    host === "dashboard.twitch.tv"
  );
}

// passport/gql/api tabs are Twitch infrastructure, not a usable site tab.
async function findOpenTwitchSiteTab() {
  try {
    const tabs = await browser.tabs.query({});
    for (const tab of tabs) {
      const url = String(tab.url || "");
      if (!url.startsWith("http")) continue;
      try {
        if (isTwitchSiteHostname(new URL(url).hostname)) return tab;
      } catch {}
    }
  } catch {}
  return null;
}

async function ensureTwitchTab() {
  const existing = await findOpenTwitchSiteTab();
  if (existing?.id) {
    if (existing.discarded) {
      try {
        await browser.tabs.reload(existing.id);
      } catch {}
    }
    return existing;
  }
  return browser.tabs.create({
    url: "https://www.twitch.tv/",
    active: false,
  });
}

async function twitchGql(token, query, variables) {
  const response = await request(TWITCH_GQL_URL, {
    method: "POST",
    credentials: "omit",
    headers: {
      "Client-ID": TWITCH_CLIENT_ID,
      Authorization: "OAuth " + token,
      "Content-Type": "application/json",
      Accept: "*/*",
    },
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
  const parsed = await parseJsonSafe(response);
  return { response, json: parsed.json };
}

function twitchGqlError(json) {
  return json?.errors?.[0] || null;
}

function twitchGqlErrorCode(json) {
  return String(twitchGqlError(json)?.extensions?.code || "");
}

function twitchGqlErrorMessage(json) {
  return String(twitchGqlError(json)?.message || "");
}

async function twitchLookupUser(session, handle) {
  const { response, json } = await twitchGql(
    session.token,
    "query SMBTwitchUser($login: String!) { user(login: $login) { id login displayName } }",
    { login: handle }
  );

  if (
    response.status === 401 ||
    response.status === 403 ||
    twitchGqlErrorCode(json) === "Unauthenticated"
  ) {
    return result("login", "Twitch-Login erforderlich (Session abgelaufen oder nicht eingeloggt)");
  }
  if (response.status === 429) {
    return result("rateLimited", "Twitch Rate-Limit", { retryAfterMs: 45000 });
  }

  const user = json?.data?.user;
  if (!user?.id) return result("skipped", "@" + handle + " nicht gefunden");
  return result("ok", "Profil geladen", {
    userId: String(user.id),
    login: String(user.login || handle),
  });
}

let twitchBlockedCache = { token: "", ids: null, at: 0 };

async function twitchBlockedIds(session) {
  const now = Date.now();
  if (
    twitchBlockedCache.ids &&
    twitchBlockedCache.token === session.token &&
    now - twitchBlockedCache.at < TWITCH_BLOCKED_CACHE_MS
  ) {
    return twitchBlockedCache.ids;
  }

  try {
    const { response, json } = await twitchGql(
      session.token,
      "query { currentUser { id blockedUsers { id } } }"
    );
    const current = json?.data?.currentUser;
    if (response.status < 200 || response.status >= 300 || !current) return null;
    const ids = new Set(
      (current.blockedUsers || []).map((user) => String(user?.id || "")).filter(Boolean)
    );
    twitchBlockedCache = { token: session.token, ids, at: Date.now() };
    return ids;
  } catch {
    return null;
  }
}

async function blockTwitchUser(username, context = null) {
  const handle = String(username || "").replace(/^@+/, "").trim().toLowerCase();
  if (!handle || !/^[a-z0-9_]{1,25}$/.test(handle)) {
    return result("skipped", "Ungueltiger Twitch-Name: " + String(username || ""));
  }

  // Keep the page available in the background even when only the GQL session
  // is needed; this also matches the other platforms' tab fallback.
  let tab;
  try {
    tab = context ? await resolveJobTab("twitch", context) : await ensureTwitchTab();
    if (context && !tab) return missingJobTab();
  } catch (error) {
    return result(
      "error",
      "@" + handle + ": Twitch-Tab konnte nicht geoeffnet werden: " + (error?.message || String(error))
    );
  }

  const session = await findTwitchSession(tab);
  if (!session) {
    return result("login", "Keine Twitch-Session. Auf twitch.tv einloggen und erneut starten.");
  }

  try {
    const lookup = await twitchLookupUser(session, handle);
    if (lookup.type !== "ok") return lookup;

    const blockedIds = await twitchBlockedIds(session);
    if (blockedIds?.has(String(lookup.userId))) {
      return result("alreadyBlocked", "@" + handle + " war bereits blockiert");
    }

    const { response, json } = await twitchGql(
      session.token,
      "mutation SMBTwitchBlock($id: ID!) { blockUser(input: {targetUserID: $id}) { targetUser { id login displayName } } }",
      { id: String(lookup.userId) }
    );
    const code = twitchGqlErrorCode(json);
    const message = twitchGqlErrorMessage(json);

    if (response.status === 401 || response.status === 403 || code === "Unauthenticated") {
      return result("login", "Twitch-Login erforderlich (HTTP " + response.status + ")");
    }
    if (response.status === 429 || /rate.?limit|too many/i.test(message)) {
      return result("rateLimited", "Twitch Rate-Limit", { retryAfterMs: 45000 });
    }
    if (json?.data?.blockUser) {
      blockedIds?.add(String(lookup.userId));
      return result("blocked", "@" + handle + " blockiert");
    }
    if (/already|bereits/i.test(message)) {
      return result("alreadyBlocked", "@" + handle + " war bereits blockiert");
    }
    return result(
      "error",
      "@" + handle + ": Twitch " + (message || "Block-Request fehlgeschlagen")
    );
  } catch (error) {
    return result("error", "@" + handle + ": " + (error?.message || String(error)));
  }
}

globalThis.SocialMediaBlockApi = {
  prepareJobContext,
  resolveJobTab,
  blockInstagramUser,
  blockInstagramUserManual,
  blockXUser,
  blockTikTokUser,
  blockTwitchUser,
};

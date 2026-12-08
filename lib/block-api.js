"use strict";

const IG_APP_ID = "936619743392459";
const X_BEARER =
  "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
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

function cookieHeader(cookies) {
  return cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; ");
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

async function cookiesForUrl(url, storeId) {
  const variants = [
    { url },
    { url, firstPartyDomain: null },
    { url, firstPartyDomain: "" },
  ];
  const collected = [];
  const seen = new Set();

  for (const query of variants) {
    try {
      const list = await browser.cookies.getAll({
        ...query,
        ...(storeId ? { storeId } : {}),
      });
      for (const cookie of list) {
        const key = cookie.name + "@" + cookie.domain + cookie.path;
        if (seen.has(key)) continue;
        seen.add(key);
        collected.push(cookie);
      }
    } catch {}
  }

  return collected;
}

async function findCookiesAcrossStores(url) {
  const stores = await browser.cookies.getAllCookieStores();
  const byStore = new Map();
  for (const store of stores) {
    const cookies = await cookiesForUrl(url, store.id);
    if (cookies.length) byStore.set(store.id, cookies);
  }
  return byStore;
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

function looksLikeLogin(url, json) {
  const lowerUrl = String(url || "").toLowerCase();
  if (
    lowerUrl.includes("/accounts/login") ||
    lowerUrl.includes("/i/flow/login") ||
    lowerUrl.includes("/login?") ||
    lowerUrl.endsWith("/login")
  ) {
    return true;
  }
  const message = String(json?.message || json?.error || "").toLowerCase();
  return message === "login_required" || message.includes("not authenticated");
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

async function callInstagramTabApi(action, username, userId) {
  const tab = await ensureInstagramApiTab();
  if (!tab?.id) {
    return result("login", "Kein Instagram-Tab verfuegbar. Instagram eingeloggt oeffnen und Tab neu laden.");
  }

  await injectInstagramTabScripts(tab.id);

  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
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

async function ensureInstagramTab(handle) {
  if (manualInstagramTabId) {
    try {
      const existing = await browser.tabs.get(manualInstagramTabId);
      if (existing) return existing;
    } catch {
      manualInstagramTabId = null;
    }
  }

  const created = await browser.tabs.create({
    url: instagramProfileUrl(handle),
    active: false,
  });
  manualInstagramTabId = created.id;
  const ready = await waitForInstagramTabUrl(created.id, handle, 12000);
  return ready || created;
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
// Instagram tab. Used when the session API answers feedback_required.
async function blockInstagramUserManual(username) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");

  let tab = await ensureInstagramTab(handle);
  if (!tab?.id) {
    return result(
      "login",
      "Kein Instagram-Tab verfuegbar. Instagram eingeloggt oeffnen und Tab neu laden."
    );
  }

  const opened = await openInstagramProfileTab(tab, handle);
  tab = opened.tab;
  if (!tab?.id) {
    return result("error", "@" + handle + ": Instagram-Tab nicht nutzbar (manueller Modus)");
  }

  let injectError = await injectInstagramManualScripts(tab.id);
  let lastError = opened.error || injectError || null;
  let reloaded = false;

  for (let attempt = 0; attempt < 12; attempt += 1) {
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
      injectError = await injectInstagramManualScripts(tab.id);
      if (missingHostPermission(injectError)) {
        tab = (await waitForInstagramTabUrl(tab.id, handle)) || tab;
        injectError = await injectInstagramManualScripts(tab.id);
      }
      if (!injectError && noReceivingEnd(lastError)) {
        await sleep(120);
        continue;
      }
      if (!reloaded && noReceivingEnd(lastError)) {
        reloaded = true;
        try {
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

async function callXTabApi(action, username, userId) {
  const tab = await ensureXTab();
  if (!tab?.id) return result("login", "Kein X-Tab verfuegbar");

  let lastError = null;
  let reloaded = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    // The user can navigate an existing X tab while a batch is running.
    // Never send actions to or reload a tab once it has left X/Twitter.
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

async function waitForTikTokTabReady(tabId) {
  let forcedActive = false;
  for (let wait = 0; wait < 80; wait += 1) {
    let current = null;
    try {
      current = await browser.tabs.get(tabId);
    } catch {
      return null;
    }
    const url = String(current?.url || "");
    if (isTikTokHttpUrl(url) && current.status === "complete" && !current.discarded) {
      return current;
    }
    if (wait === 0 || wait === 4) {
      await forceTikTokTabLoad(tabId, current);
    }
    if (!forcedActive && wait >= 8 && !isTikTokHttpUrl(url)) {
      forcedActive = true;
      try {
        await browser.tabs.update(tabId, { active: true });
      } catch {}
    }
    await sleep(250);
  }
  try {
    return await browser.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function restoreTikTokTab(tab) {
  if (!tab?.id) return tab;
  if (!tab.discarded) return tab;
  await forceTikTokTabLoad(tab.id, tab);
  return (await waitForTikTokTabReady(tab.id)) || tab;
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

async function callTikTokTabApi(username) {
  let tab = await ensureTikTokTab();
  if (!tab?.id) {
    return result("login", "Kein TikTok-Tab verfuegbar. TikTok eingeloggt oeffnen und Tab neu laden.");
  }

  let injectError = await injectTikTokTabScripts(tab.id);
  if (missingHostPermission(injectError)) {
    tab = (await waitForTikTokTabReady(tab.id)) || tab;
    injectError = await injectTikTokTabScripts(tab.id);
  }

  let lastError = injectError || null;
  let reloaded = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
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
      injectError = await injectTikTokTabScripts(tab.id);
      if (!injectError && noReceivingEnd(lastError)) {
        await sleep(250);
        continue;
      }
      if (injectError) lastError = lastError + " | Inject: " + injectError;
      if (missingHostPermission(injectError)) {
        tab = (await waitForTikTokTabReady(tab.id)) || tab;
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
          await browser.tabs.reload(tab.id);
          tab = (await waitForTikTokTabReady(tab.id)) || tab;
          injectError = await injectTikTokTabScripts(tab.id);
          if (injectError) lastError = lastError + " | Inject: " + injectError;
        } catch {}
      }
      await sleep(500);
    }
  }

  return result("error", "@" + username + ": TikTok-Tab API nicht erreichbar: " + lastError);
}

async function blockInstagramUser(username) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");

  return callInstagramTabApi("block", handle, null);
}

async function findXSessionFallback() {
  const tab = await findOpenSiteTab(["x.com", "twitter.com"]);
  const storeId = tab?.cookieStoreId || null;
  const origins = ["https://x.com/", "https://twitter.com/"];

  for (const origin of origins) {
    const host = origin.includes("twitter") ? "twitter.com" : "x.com";
    if (storeId) {
      const cookies = preferDomainCookies(await cookiesForUrl(origin, storeId), host);
      const map = cookieMap(cookies);
      if (map.ct0 && map.auth_token) {
        return { cookies, map, header: cookieHeader(cookies), origin: origin.replace(/\/$/, ""), storeId };
      }
    }

    const byStore = await findCookiesAcrossStores(origin);
    for (const [id, cookiesRaw] of byStore.entries()) {
      const cookies = preferDomainCookies(cookiesRaw, host);
      const map = cookieMap(cookies);
      if (map.ct0 && map.auth_token) {
        return { cookies, map, header: cookieHeader(cookies), origin: origin.replace(/\/$/, ""), storeId: id };
      }
    }
  }
  return null;
}

function xHeaders(session) {
  return {
    authorization: X_BEARER,
    "x-csrf-token": session.map.ct0,
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-active-user": "yes",
    "x-twitter-client-language": "en",
    Accept: "*/*",
    "Content-Type": "application/x-www-form-urlencoded",
    Origin: session.origin,
    Referer: session.origin + "/",
  };
}

function xErrorCode(parsed) {
  return Number(parsed?.json?.errors?.[0]?.code || 0);
}

async function xUserShowFallback(session, username) {
  const endpoints = [
    session.origin + "/i/api/1.1/users/show.json?screen_name=" + encodeURIComponent(username),
    "https://api.x.com/1.1/users/show.json?screen_name=" + encodeURIComponent(username),
    "https://api.twitter.com/1.1/users/show.json?screen_name=" + encodeURIComponent(username),
  ];

  let last = null;
  for (const endpoint of endpoints) {
    const headers = xHeaders(session);
    delete headers["Content-Type"];
    const response = await request(endpoint, {
      method: "GET",
      credentials: "include",
      headers,
    });
    const parsed = await parseJsonSafe(response);
    last = { response, parsed };

    const code = xErrorCode(parsed);
    if (response.status === 401 || code === 32 || code === 89) {
      return result("login", "X-Login erforderlich (HTTP " + response.status + "/code " + code + ")");
    }
    if (response.status === 429 || code === 88) {
      return result("rateLimited", "X Rate-Limit", { retryAfterMs: 45000 });
    }
    if (response.status === 404 || code === 50 || code === 63) {
      return result("missing", "Account nicht gefunden");
    }
    if (response.ok && (parsed.json?.id_str || parsed.json?.id)) {
      return result("ok", "Profil geladen", {
        userId: String(parsed.json.id_str || parsed.json.id),
        alreadyBlocked: Boolean(parsed.json.blocking),
      });
    }
  }

  if (last && looksLikeLogin(last.response.url, last.parsed.json)) {
    return result("login", "X-Login erforderlich");
  }
  return result("missing", "Account nicht gefunden");
}

async function xBlockFallback(session, username, userId) {
  const endpoints = [
    session.origin + "/i/api/1.1/blocks/create.json",
    "https://api.x.com/1.1/blocks/create.json",
    "https://api.twitter.com/1.1/blocks/create.json",
  ];
  const body = new URLSearchParams();
  if (userId) body.set("user_id", userId);
  else body.set("screen_name", username);

  let lastFailure = null;
  for (const endpoint of endpoints) {
    const response = await request(endpoint, {
      method: "POST",
      credentials: "include",
      headers: xHeaders(session),
      body: body.toString(),
    });
    const parsed = await parseJsonSafe(response);
    const code = xErrorCode(parsed);

    if (response.status === 429 || code === 88) {
      return result("rateLimited", "X Rate-Limit", { retryAfterMs: 45000 });
    }
    if (response.status === 401 || code === 32 || code === 89) {
      return result("login", "X-Login erforderlich (HTTP " + response.status + "/code " + code + ")");
    }
    if (response.status === 404 || code === 50 || code === 63) {
      return result("skipped", "@" + username + " nicht gefunden");
    }
    if (response.ok) {
      return result("blocked", "@" + username + " blockiert");
    }
    lastFailure = parsed.json?.errors?.[0]?.message || ("HTTP " + response.status);
  }

  return result("error", lastFailure || "Block-Request fehlgeschlagen");
}

async function blockXUser(username) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");

  // Prefer page-context auth from an open/inactive X tab.
  // Do not rely on users/show.json first: X often 404s that lookup even for
  // real accounts, which previously produced "Nutzer nicht gefunden".
  const tabBlocked = await callXTabApi("block", handle, null);
  if (tabBlocked.type === "rateLimited" || tabBlocked.type === "skipped" || tabBlocked.type === "blocked") {
    return tabBlocked;
  }
  if (tabBlocked.type === "login") {
    // Continue to cookie fallback.
  } else if (tabBlocked.type === "error") {
    // Continue to cookie fallback with the tab error as extra context later.
  }

  const session = await findXSessionFallback();
  if (!session) {
    return result(
      "login",
      tabBlocked.message || "X-Session abgelaufen. Einmal x.com oeffnen und eingeloggt lassen, dann erneut starten."
    );
  }

  const blocked = await xBlockFallback(session, handle, null);
  if (blocked.type === "login") return blocked;
  if (blocked.type === "rateLimited" || blocked.type === "skipped" || blocked.type === "blocked") {
    return blocked;
  }
  if (tabBlocked.type === "error") {
    return result("error", "@" + handle + ": " + blocked.message + " | Tab: " + tabBlocked.message);
  }
  return result("error", "@" + handle + ": " + blocked.message);
}

async function findTikTokSession() {
  const tab = await findOpenSiteTab(["tiktok.com"]);
  const storeId = tab?.cookieStoreId || null;
  const origin = "https://www.tiktok.com/";
  const origins = [
    "https://www.tiktok.com/",
    "https://tiktok.com/",
    "https://www.tiktok.com",
    "https://tiktok.com",
  ];

  for (const candidate of origins) {
    if (storeId) {
      const cookies = preferDomainCookies(await cookiesForUrl(candidate, storeId), "tiktok.com");
      const map = cookieMap(cookies);
      if (map.tt_csrf_token) {
        return { cookies, map, header: cookieHeader(cookies), origin: candidate, storeId, tabId: tab.id };
      }
    }
  }

  const byStore = await findCookiesAcrossStores(origin);
  for (const [id, cookiesRaw] of byStore.entries()) {
    const cookies = preferDomainCookies(cookiesRaw, "tiktok.com");
    const map = cookieMap(cookies);
    if (map.tt_csrf_token) {
      return { cookies, map, header: cookieHeader(cookies), origin, storeId: id };
    }
  }
  return null;
}

function tiktokCsrf(session) {
  return session.map.tt_csrf_token || session.map.passport_csrf_token || "";
}

function tiktokHeaders(session, referer) {
  return {
    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    Accept: "application/json, text/plain, */*",
    Origin: "https://www.tiktok.com",
    Referer: referer || "https://www.tiktok.com/",
    "tt-csrf-token": tiktokCsrf(session),
  };
}

async function tiktokLookup(session, username) {
  const referer = "https://www.tiktok.com/@" + encodeURIComponent(username) + "/";
  const query = new URLSearchParams({
    uniqueId: username,
    aid: "1988",
  }).toString();
  const response = await request(
    "https://www.tiktok.com/api/user/detail/?" + query,
    { method: "GET", credentials: "include", headers: tiktokHeaders(session, referer) }
  );
  const parsed = await parseJsonSafe(response);
  const user = parsed.json?.userInfo?.user;
  const status = Number(parsed.json?.statusCode ?? parsed.json?.status_code ?? -1);

  if (response.status === 401 || response.status === 403) {
    return result("login", "TikTok-Login erforderlich (HTTP " + response.status + ")");
  }
  if (response.status === 429 || status === 10010) {
    return result("rateLimited", "TikTok Rate-Limit", { retryAfterMs: 45000 });
  }
  if (!user || !user.secUid) {
    if (status === 10202) return result("missing", "Account nicht gefunden");
    return result("missing", "Account nicht gefunden");
  }

  return result("ok", "Profil geladen", {
    userId: String(user.id || ""),
    secUid: String(user.secUid),
    alreadyBlocked: Boolean(
      user.relation === 4 ||
      user.relation_status === 4 ||
      user.relations?.status === 4 ||
      user.user_relation?.status === 4
    ),
  });
}

async function tiktokBlockById(session, username, userId, secUid) {
  const referer = "https://www.tiktok.com/@" + encodeURIComponent(username) + "/";
  const query = new URLSearchParams({
    sec_user_id: String(secUid || userId || ""),
    block_type: "1",
    source: "3",
    tt_csrf_token: tiktokCsrf(session),
  }).toString();

  const response = await request(
    "https://www.tiktok.com/api/user/block/?" + query,
    {
      method: "POST",
      credentials: "include",
      headers: tiktokHeaders(session, referer),
    }
  );
  const parsed = await parseJsonSafe(response);
  const status = Number(parsed.json?.status_code ?? parsed.json?.statusCode ?? -1);

  if (status === 10402 || status === 10004) {
    return result("login", "TikTok-Session abgelaufen (CSRF ungültig)");
  }
  if (status === 10200 || status === 10010 || response.status === 429) {
    return result("rateLimited", "TikTok Rate-Limit", { retryAfterMs: 45000 });
  }
  if (status === 10202) {
    return result("skipped", "@" + username + " nicht gefunden");
  }
  if (status === 0) {
    return result("blocked", "@" + username + " blockiert");
  }

  return result(
    "error",
    "@" + username + ": TikTok " + status + (parsed.json?.status_msg ? " " + parsed.json.status_msg : "")
  );
}

async function blockTikTokUser(username) {
  const handle = String(username || "").replace(/^@+/, "").trim();
  if (!handle) return result("skipped", "Leerer Username");
  return callTikTokTabApi(handle);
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
  const origin = "https://www.twitch.tv/";
  const storeId = tab?.cookieStoreId || null;

  if (storeId) {
    const cookies = preferDomainCookies(await cookiesForUrl(origin, storeId), "twitch.tv");
    const token = normalizeTwitchToken(cookieMap(cookies)["auth-token"]);
    if (token) return { token, storeId };
  }

  const byStore = await findCookiesAcrossStores(origin);
  for (const [id, cookiesRaw] of byStore.entries()) {
    const cookies = preferDomainCookies(cookiesRaw, "twitch.tv");
    const token = normalizeTwitchToken(cookieMap(cookies)["auth-token"]);
    if (token) return { token, storeId: id };
  }
  return null;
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

async function blockTwitchUser(username) {
  const handle = String(username || "").replace(/^@+/, "").trim().toLowerCase();
  if (!handle || !/^[a-z0-9_]{1,25}$/.test(handle)) {
    return result("skipped", "Ungueltiger Twitch-Name: " + String(username || ""));
  }

  // Keep the page available in the background even when only the GQL session
  // is needed; this also matches the other platforms' tab fallback.
  let tab;
  try {
    tab = await ensureTwitchTab();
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
  blockInstagramUser,
  blockInstagramUserManual,
  blockXUser,
  blockTikTokUser,
  blockTwitchUser,
};

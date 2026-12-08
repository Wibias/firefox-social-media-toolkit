"use strict";

const STORAGE_KEY = "job";
const BLOCK_LIST_KEY = "blockList";
const FAST_MODE_KEY = "blockerFastMode";
const ALARM_NAME = "smb-job-tick";
const JOB_SESSION_KEY = "smbJobSessionId";
// Manual Instagram blocking walks a real profile page, which can take a while.
const LOCK_TTL_MS = 180000;
const MANUAL_SWITCH_DELAY_MS = 600;

const ORCHESTRATION_TIMING = {
  normal: {
    afterSuccess: 2000,
    afterError: 8000,
  },
  fast: {
    afterSuccess: 400,
    afterError: 4000,
  },
  // Instagram feedback_required is account-bound; keep pace human-ish even in "fast".
  instagramNormal: {
    afterSuccess: 5000,
    afterError: 15000,
  },
  instagramFast: {
    afterSuccess: 2500,
    afterError: 10000,
  },
  // UI clicks stay slower on purpose: a held account should not be hammered further.
  instagramManualFast: {
    afterSuccess: 500,
    afterError: 10000,
  },
  instagramManualNormal: {
    afterSuccess: 3500,
    afterError: 15000,
  },
};

const INSTAGRAM_MIN_DELAY_MS = 3000;
const INSTAGRAM_MANUAL_MIN_DELAY_MS = 750;

const CONTENT_SCRIPT_FILES = {
  instagram: {
    required: ["content/blocker.js", "lib/grid-sort.js", "content/media-sorter.js"],
    optional: ["content/ig-manual-block.js"],
    css: ["lib/comments.css", "content/media-sorter.css"],
  },
  x: { required: ["content/x-blocker.js"], optional: [] },
  tiktok: {
    required: [
      "content/tiktok-block-core.js",
      "content/tiktok-bridge.js",
      "content/tiktok-liker.js",
      "content/tiktok-blocker.js",
    ],
    optional: [],
  },
  twitch: {
    required: ["content/twitch-blocker.js"],
    optional: [],
    css: ["lib/twitch-blocker.css"],
  },
};

const CONTENT_SCRIPT_TABS = {
  instagram: ["*://*.instagram.com/*", "*://instagram.com/*"],
  x: ["*://*.x.com/*", "*://x.com/*", "*://*.twitter.com/*", "*://twitter.com/*"],
  tiktok: ["*://*.tiktok.com/*", "*://tiktok.com/*"],
  twitch: ["*://*.twitch.tv/*", "*://twitch.tv/*"],
};

let loopRunning = false;
let wakeTimer = null;
let jobMutationQueue = Promise.resolve();
let listMutationQueue = Promise.resolve();
function serializeJob(operation) {
  const result = jobMutationQueue.then(operation);
  jobMutationQueue = result.catch(() => {});
  return result;
}
function mutateBlockList(platform, username, operation) {
  if (!Object.hasOwn(CONTENT_SCRIPT_FILES, platform) ||
      !["add", "remove", "clear"].includes(operation) ||
      (operation !== "clear" && (typeof username !== "string" || !username || username.length > 256))) {
    return Promise.reject(new Error("Invalid block list mutation"));
  }
  const result = listMutationQueue.then(async () => {
    const entries = await getAllBlockEntries();
    const matches = (entry) => entry?.platform === platform && entry.username === username;
    let next = entries;
    if (operation === "clear") next = entries.filter(entry => entry?.platform !== platform);
    else if (operation === "remove") next = entries.filter(entry => !matches(entry));
    else if (!entries.some(matches)) next = [...entries, { platform, username }];
    if (next !== entries) await browser.storage.local.set({ [BLOCK_LIST_KEY]: next });
    return next;
  });
  listMutationQueue = result.catch(() => {});
  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getOrchestrationTiming(platform, manual) {
  const stored = await browser.storage.local.get({ [FAST_MODE_KEY]: true });
  const fast = stored[FAST_MODE_KEY] !== false;
  if (platform === "instagram") {
    if (manual) {
      return ORCHESTRATION_TIMING[fast ? "instagramManualFast" : "instagramManualNormal"];
    }
    return ORCHESTRATION_TIMING[fast ? "instagramFast" : "instagramNormal"];
  }
  return ORCHESTRATION_TIMING[fast ? "fast" : "normal"];
}

function pushDebugLog(job, message) {
  if (!Array.isArray(job.debugLog)) job.debugLog = [];
  job.debugLog.push(message);
  if (job.debugLog.length > 12) job.debugLog = job.debugLog.slice(-12);
}

async function getJob() {
  const stored = await browser.storage.local.get(STORAGE_KEY);
  return stored[STORAGE_KEY] || null;
}

async function saveJob(job) {
  await browser.storage.local.set({ [STORAGE_KEY]: job });
}

async function getAllBlockEntries() {
  const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
  return stored[BLOCK_LIST_KEY] || [];
}

async function removeUsernameFromBlockList(platform, username) {
  return mutateBlockList(platform, username, "remove");
}

// Auto-liker preferences are local unless the user grants Firefox's optional
// technical/settings data permission. Legacy sync values are read once to
// preserve existing settings; without consent no new sync writes are made.
const LIKER_LOCAL_KEY = "smbLikerLocal";
const LIKER_DEFAULTS = { enabled: false, delaySeconds: 3 };
let likerSettingsQueue = Promise.resolve();

function serializeLikerSettings(operation) {
  const result = likerSettingsQueue.then(operation);
  likerSettingsQueue = result.catch(() => {});
  return result;
}

function normalizeLikerSettings(value) {
  const delay = value?.delaySeconds;
  return {
    enabled: value?.enabled === true,
    delaySeconds: typeof delay === "number" && Number.isFinite(delay) && delay >= 1 && delay <= 30
      ? delay : LIKER_DEFAULTS.delaySeconds,
  };
}

async function hasLikerSyncConsent() {
  try {
    return await browser.permissions.contains({ data_collection: ["technicalAndInteraction"] }) === true;
  } catch {
    return false;
  }
}

async function readLikerSettingsLocked() {
  const local = (await browser.storage.local.get(LIKER_LOCAL_KEY))[LIKER_LOCAL_KEY];
  const maySync = await hasLikerSyncConsent();
  let current = normalizeLikerSettings(local);
  if (maySync || local === undefined || local === null) {
    try {
      current = normalizeLikerSettings(await browser.storage.sync.get(current));
    } catch {}
  }
  if (!local || local.enabled !== current.enabled || local.delaySeconds !== current.delaySeconds) {
    await browser.storage.local.set({ [LIKER_LOCAL_KEY]: current });
  }
  return current;
}

function getLikerSettings() {
  return serializeLikerSettings(readLikerSettingsLocked);
}

function saveLikerSettings(partial) {
  return serializeLikerSettings(async () => {
    const current = await readLikerSettingsLocked();
    if (typeof partial?.enabled === "boolean") current.enabled = partial.enabled;
    if (typeof partial?.delaySeconds === "number" && Number.isFinite(partial.delaySeconds)
        && partial.delaySeconds >= 1 && partial.delaySeconds <= 30) {
      current.delaySeconds = partial.delaySeconds;
    }
    if (await hasLikerSyncConsent()) {
      await browser.storage.sync.set(current);
    }
    await browser.storage.local.set({ [LIKER_LOCAL_KEY]: current });
    return current;
  });
}

function notifyLikerSettingsChanged() {
  updateBadge().catch(() => {});
  browser.tabs.query({ url: "*://*.tiktok.com/*" }).then(tabs => {
    for (const tab of tabs) {
      browser.tabs.sendMessage(tab.id, { type: "settings-updated" }).catch(() => {});
    }
  }).catch(() => {});
}

for (const event of [browser.permissions?.onAdded, browser.permissions?.onRemoved]) {
  event?.addListener(change => {
    if (change.data_collection?.includes("technicalAndInteraction")) {
      notifyLikerSettingsChanged();
    }
  });
}

async function updateBadge() {
  const entries = await getAllBlockEntries();
  if (entries.length > 0) {
    browser.action.setBadgeText({ text: String(entries.length) });
    browser.action.setBadgeBackgroundColor({ color: "#1d9bf0" });
    return;
  }
  const liker = await getLikerSettings();
  if (liker.enabled) {
    browser.action.setBadgeText({ text: "L" });
    browser.action.setBadgeBackgroundColor({ color: "#25d366" });
    return;
  }
  browser.action.setBadgeText({ text: "" });
}

async function clearJobAlarm() {
  try {
    await browser.alarms.clear(ALARM_NAME);
  } catch {}
  if (wakeTimer) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
  }
}

async function scheduleNext(delayMs) {
  const wait = Math.max(250, Math.round(delayMs || 250));
  await clearJobAlarm();
  try {
    await browser.alarms.create(ALARM_NAME, { when: Date.now() + wait });
  } catch {}
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    processQueue().catch(() => {});
  }, wait);
}

async function applyResult(job, username, outcome) {
  const type = outcome.type;
  job.stats.total += 1;
  if (type === "blocked") job.stats.blocked += 1;
  else if (type === "alreadyBlocked") job.stats.alreadyBlocked += 1;
  else if (type === "skipped") job.stats.skipped += 1;
  else job.stats.errors += 1;

  job.lastMessage = outcome.message;
  if (!Array.isArray(job.debugLog)) job.debugLog = [];
  job.debugLog.push(outcome.message);
  if (job.debugLog.length > 12) job.debugLog = job.debugLog.slice(-12);

  if (type === "blocked" || type === "alreadyBlocked" || type === "skipped") {
    await removeUsernameFromBlockList(job.platform, username);
  }

  job.queue.shift();
  if (job.queue.length === 0) {
    job.status = "done";
    job.currentUsername = null;
    job.lastMessage =
      "Fertig." +
      (outcome.type === "error" && outcome.message ? " Letzter Fehler: " + outcome.message : "");
  } else {
    job.currentUsername = job.queue[0];
  }

  job.processingUsername = null;
  job.processingStartedAt = null;
  job.updatedAt = Date.now();
  await saveJob(job);
  return job;
}

// Session storage survives non-persistent background-script restarts, but
// cannot silently authenticate a persisted job after browser/extension restart.
async function currentJobSession(create = false) {
  try {
    const stored = await browser.storage.session.get(JOB_SESSION_KEY);
    if (typeof stored[JOB_SESSION_KEY] === "string" && stored[JOB_SESSION_KEY]) return stored[JOB_SESSION_KEY];
    if (!create) return null;
    const id = crypto.randomUUID();
    await browser.storage.session.set({ [JOB_SESSION_KEY]: id });
    return id;
  } catch {
    return null;
  }
}

async function processOne(job, username) {
  const context = job.executionContext;
  if (!context) return { type: "login", message: "Ausführungskontext fehlt. Bitte Blockierung neu starten." };
  if (job.platform === "instagram") {
    if (job.mode === "manual") {
      return SocialMediaBlockApi.blockInstagramUserManual(username, context);
    }
    return SocialMediaBlockApi.blockInstagramUser(username, context);
  }
  if (job.platform === "x") return SocialMediaBlockApi.blockXUser(username, context);
  if (job.platform === "tiktok") return SocialMediaBlockApi.blockTikTokUser(username, context);
  if (job.platform === "twitch") return SocialMediaBlockApi.blockTwitchUser(username, context);
  return { type: "error", message: "Unbekannte Plattform: " + String(job.platform || "") };
}

async function processQueue() {
  if (loopRunning) return;
  loopRunning = true;

  try {
    const claimed = await serializeJob(async () => {
      const job = await getJob();
      if (!job || job.status !== "running") {
        await clearJobAlarm();
        return null;
      }
      const sessionId = await currentJobSession();
      if (!sessionId || !job.executionContext || job.executionContext.sessionId !== sessionId) {
        job.status = "stopped";
        job.lastMessage = "Browser-Sitzung oder Ausführungskontext geändert. Bitte Blockierung erneut starten.";
        job.processingUsername = null;
        job.processingStartedAt = null;
        job.updatedAt = Date.now();
        await saveJob(job);
        await clearJobAlarm();
        return null;
      }
      if (job.processingUsername && job.processingStartedAt &&
          Date.now() - job.processingStartedAt < LOCK_TTL_MS) {
        await scheduleNext(LOCK_TTL_MS - (Date.now() - job.processingStartedAt));
        return null;
      }
      const username = job.queue[0];
      if (!username) {
        job.status = "done";
        job.currentUsername = null;
        job.lastMessage = job.lastMessage || "Fertig.";
        job.updatedAt = Date.now();
        await saveJob(job);
        await clearJobAlarm();
        return null;
      }
      job.id ||= crypto.randomUUID();
      const timing = await getOrchestrationTiming(job.platform, job.mode === "manual");
      job.currentUsername = username;
      job.lastMessage = "Blockiere @" + username + "…";
      job.processingUsername = username;
      job.processingStartedAt = Date.now();
      job.updatedAt = Date.now();
      await saveJob(job);
      return { job, username, timing };
    });
    if (!claimed) return;
    const { job, username, timing } = claimed;
    let outcome;
    try {
      outcome = await processOne(job, username);
    } catch (error) {
      outcome = {
        type: "error",
        message: "@" + username + ": " + (error.message || String(error)),
      };
    }

    await serializeJob(async () => {
      const current = await getJob();
      if (!current || current.id !== job.id || current.status !== "running" ||
          current.processingUsername !== username) {
        // An already dispatched request cannot be undone. Never commit its stale job state.
        if (current?.status === "running") await scheduleNext(250);
        return;
      }
      // Instagram holds the whole account on feedback_required. The session API is dead
      // for now, so keep the queue alive by clicking through the profile menu instead.
      if (
        outcome.type === "feedbackRequired" &&
        job.platform === "instagram" &&
        job.mode !== "manual"
      ) {
        job.mode = "manual";
        job.modeSwitchedAt = Date.now();
        job.lastMessage =
          outcome.message +
          " Wechsle in den manuellen Modus: blockiert weiter per Menü-Klicks im Instagram-Tab.";
        pushDebugLog(job, "Manueller Modus aktiviert: " + outcome.message);
        job.processingUsername = null;
        job.processingStartedAt = null;
        job.updatedAt = Date.now();
        await saveJob(job);
        await scheduleNext(MANUAL_SWITCH_DELAY_MS);
        return;
      }

      if (outcome.type === "login" || outcome.type === "feedbackRequired") {
        job.status = "stopped";
        job.lastMessage = outcome.message;
        job.processingUsername = null;
        job.processingStartedAt = null;
        job.updatedAt = Date.now();
        await saveJob(job);
        await clearJobAlarm();
        return;
      }

      if (outcome.type === "rateLimited" || outcome.type === "rate_limited") {
        job.lastMessage = outcome.message;
        job.processingUsername = null;
        job.processingStartedAt = null;
        job.updatedAt = Date.now();
        await saveJob(job);
        await scheduleNext(outcome.retryAfterMs || 45000);
        return;
      }

      const updated = await applyResult(job, username, outcome);
      if (updated.status !== "running") {
        await clearJobAlarm();
        return;
      }

      let baseDelay = Number(updated.delayMs) || 0;
      if (updated.platform === "instagram") {
        const floor = updated.mode === "manual" ? INSTAGRAM_MANUAL_MIN_DELAY_MS : INSTAGRAM_MIN_DELAY_MS;
        baseDelay = Math.max(baseDelay, floor);
      }
      const extra =
        outcome.type === "error" ? timing.afterError : timing.afterSuccess;
      await scheduleNext(baseDelay + extra);
    });
  } finally {
    loopRunning = false;
  }
}

async function stopRunningJobForHandoff() {
  const existing = await getJob();
  if (!existing || existing.status !== "running") return;
  existing.status = "stopped";
  existing.lastMessage = "Neuer Job gestartet.";
  existing.updatedAt = Date.now();
  await saveJob(existing);
  await clearJobAlarm();
}

function startJob(platform, usernames, delayMs, initiatingTabId) {
  return serializeJob(() => startJobLocked(platform, usernames, delayMs, initiatingTabId));
}
async function startJobLocked(platform, usernames, delayMs, initiatingTabId) {
  if (!Object.hasOwn(CONTENT_SCRIPT_FILES, platform)) throw new Error("Unbekannte Plattform.");
  if (!Array.isArray(usernames) || !usernames.length ||
      usernames.some(name => typeof name !== "string" || !name.trim() || name.length > 256)) {
    throw new Error("Blockliste ist leer oder ungültig.");
  }
  if (!Number.isFinite(delayMs) || delayMs < 500 || delayMs > 10000) throw new Error("Ungültige Wartezeit.");
  const sessionId = await currentJobSession(true);
  if (!sessionId) throw new Error("Firefox-Sitzung kann nicht sicher gebunden werden.");
  const context = await SocialMediaBlockApi.prepareJobContext(platform, initiatingTabId);

  await stopRunningJobForHandoff();

  const job = {
    id: crypto.randomUUID(),
    platform,
    executionContext: { ...context, sessionId },
    status: "running",
    mode: "api",
    modeSwitchedAt: null,
    delayMs,
    queue: usernames.slice(),
    stats: { total: 0, blocked: 0, alreadyBlocked: 0, errors: 0, skipped: 0 },
    currentUsername: usernames[0],
    lastMessage: "Starte Hintergrund-Blockierung…",
    updatedAt: Date.now(),
    debugLog: [],
    processingUsername: null,
    processingStartedAt: null,
  };
  await saveJob(job);
  await scheduleNext(250);
  return job;
}

function stopJob() {
  return serializeJob(stopJobLocked);
}
async function stopJobLocked() {
  const job = await getJob();
  if (!job) return;
  job.status = "stopped";
  job.lastMessage = "Vom Nutzer gestoppt.";
  job.processingUsername = null;
  job.processingStartedAt = null;
  job.updatedAt = Date.now();
  await saveJob(job);
  await clearJobAlarm();
}

async function repairContentScripts(platform) {
  const files = CONTENT_SCRIPT_FILES[platform];
  const patterns = CONTENT_SCRIPT_TABS[platform] || [];
  if (!files?.required?.length || !patterns.length) return { injected: 0, errors: ["Unknown platform"] };
  if (!browser.scripting?.executeScript) {
    return { injected: 0, errors: ["scripting.executeScript unavailable"] };
  }

  let tabs;
  try {
    tabs = await browser.tabs.query({ url: patterns });
  } catch (error) {
    return { injected: 0, errors: [error?.message || String(error)] };
  }

  let injected = 0;
  const errors = [];
  for (const tab of tabs) {
    let loaded = false;
    try {
      await browser.scripting.executeScript({ target: { tabId: tab.id }, files: files.required });
      loaded = true;
    } catch (error) {
      errors.push(error?.message || String(error));
    }

    if (loaded) injected += 1;

    // Static content CSS is not always applied to tabs opened before an update.
    if (loaded && files.css?.length && browser.scripting?.insertCSS) {
      try {
        await browser.scripting.insertCSS({ target: { tabId: tab.id }, files: files.css });
      } catch (error) {
        errors.push("css: " + (error?.message || String(error)));
      }
    }

    if (loaded && files.optional.length) {
      try {
        await browser.scripting.executeScript({ target: { tabId: tab.id }, files: files.optional });
      } catch (error) {
        errors.push("optional: " + (error?.message || String(error)));
      }
    }
    await forceScanContentScripts(platform);
  }
  return { injected, errors };
}

async function forceScanContentScripts(platform) {
  if (platform !== "instagram" || !browser.scripting?.executeScript) return;
  let tabs;
  try {
    tabs = await browser.tabs.query({ url: CONTENT_SCRIPT_TABS.instagram });
  } catch {
    return;
  }
  for (const tab of tabs) {
    try {
      await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          globalThis.__SMB_IG_FORCE_SCAN__?.();
        },
      });
    } catch {}
  }
}

async function probeContentScripts(platform) {
  const patterns = CONTENT_SCRIPT_TABS[platform] || [];
  if (!patterns.length) return { supported: false, tabCount: 0, responsive: 0 };
  if (!browser.scripting?.executeScript) {
    return { supported: false, tabCount: 0, responsive: 0 };
  }

  let tabs;
  try {
    tabs = await browser.tabs.query({ url: patterns });
  } catch {
    return { supported: true, tabCount: 0, responsive: 0 };
  }

  let responsive = 0;
  const diagnostics = [];
  for (const tab of tabs) {
    try {
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: (platformName) => {
          const selector = {
            instagram: ".igbb-add-btn",
            x: ".smb-x-add-btn",
            tiktok: ".ttbb-add-btn",
            twitch: "[data-smb-twitch-btn]",
          }[platformName];
          const readyAttr = {
            instagram: "data-smb-ig-ready",
            x: "data-smb-x-ready",
            tiktok: "data-smb-tiktok-ready",
            twitch: "data-smb-twitch-ready",
          }[platformName];
          const isReply = (el) => {
            const label = String(el.textContent || "").trim().toLowerCase();
            return label === "reply" || label === "antworten";
          };
          const buttons = Array.from(document.querySelectorAll(selector)).filter((button) => {
            if (platformName !== "instagram") return true;
            const row = button.closest('[data-igbb-processed]');
            if (!row) return false;
            return (
              row.querySelector('a[href*="/c/"]') ||
              Array.from(row.querySelectorAll('[role="button"], button, span, a')).some(isReply)
            );
          }).length;
          const permalinks = document.querySelectorAll('a[href*="/c/"]').length;
          const replies = platformName === "instagram"
            ? Array.from(document.querySelectorAll('[role="button"], button, span, a')).filter(isReply).length
            : 0;
          return {
            ready: document.documentElement?.getAttribute(readyAttr) || "",
            sorterReady: platformName !== "instagram" ||
              document.documentElement?.getAttribute("data-smb-media-sorter-ready") === "1",
            buttons,
            comments: permalinks + replies,
          };
        },
        args: [platform],
      });
      const data = results?.[0]?.result;
      diagnostics.push({
        tabId: tab.id,
        ready: data?.ready || "",
        buttons: data?.buttons || 0,
        comments: data?.comments || 0,
      });
      const buttons = Number(data?.buttons) || 0;
      const comments = Number(data?.comments) || 0;
      // Both Instagram features must actually be present, not only the blocker.
      const featuresReady = platform !== "instagram" || data?.sorterReady === true;
      if (featuresReady && (buttons > 0 || (data?.ready && comments === 0))) responsive += 1;
    } catch (error) {
      diagnostics.push({ tabId: tab.id, error: error?.message || String(error) });
    }
  }

  return { supported: true, tabCount: tabs.length, responsive, diagnostics };
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "get-liker-settings") return getLikerSettings();
  if (message?.type === "set-liker-settings") {
    if (sender?.url !== browser.runtime.getURL("popup/popup.html")) return undefined;
    return saveLikerSettings(message.settings);
  }
  if (message.type === "repair-content-scripts") {
    return repairContentScripts(message.platform);
  }
  if (message.type === "probe-content-scripts") {
    return probeContentScripts(message.platform);
  }
  if (message.type === "tiktok-get-csrf") {
    return (async () => {
      // Only a top-level TikTok document may access its own cookie store.
      // Never fall back to the extension's default store.
      const denied = { csrfToken: "", debug: { denied: true } };
      let url, tabUrl;
      try {
        url = new URL(sender?.url);
        tabUrl = new URL(sender?.tab?.url);
      } catch { return denied; }
      const storeId = sender?.tab?.cookieStoreId;
      if (sender?.frameId !== 0 ||
          !Number.isInteger(sender?.tab?.id) ||
          typeof storeId !== "string" || !storeId ||
          url.protocol !== "https:" || url.origin !== tabUrl.origin ||
          !(url.hostname === "tiktok.com" || url.hostname.endsWith(".tiktok.com"))) {
        return denied;
      }
      try {
        const cookie = await browser.cookies.get({
          url: url.href,
          name: "tt_csrf_token",
          storeId,
        });
        return { csrfToken: cookie?.value || "", debug: { found: Boolean(cookie?.value) } };
      } catch {
        return { csrfToken: "", debug: { found: false } };
      }
    })();
  }
  if (message.type === "block-list-mutate") {
    return mutateBlockList(message.platform, message.username, message.operation);
  }
  if (message.type === "start-job") {
    return startJob(message.platform, message.usernames, message.delayMs, message.initiatingTabId);
  }
  if (message.type === "stop-job") return stopJob();
  if (message.type === "badge-update") {
    updateBadge().catch(() => {});
  }
  return undefined;
});

// A cookie-store binding alone cannot distinguish logins in that store.
// Stop conservatively on observed changes to known authentication cookies.
// Only cookie metadata is used; values are not copied, logged or persisted.
const JOB_AUTH_COOKIES = Object.freeze({
  instagram: { domains: ["instagram.com"], names: ["sessionid", "ds_user_id"] },
  x: { domains: ["x.com", "twitter.com"], names: ["auth_token", "twid"] },
  tiktok: { domains: ["tiktok.com"], names: ["sessionid", "sessionid_ss", "sid_tt", "uid_tt", "uid_tt_ss"] },
  twitch: { domains: ["twitch.tv"], names: ["auth-token"] },
});

function onJobAuthCookieChanged(change) {
  const { name, domain, storeId } = change?.cookie || {};
  if (typeof name !== "string" || typeof domain !== "string" || typeof storeId !== "string") return;
  const host = domain.toLowerCase().replace(/^\./, "");
  const platforms = Object.keys(JOB_AUTH_COOKIES).filter(platform => {
    const rule = JOB_AUTH_COOKIES[platform];
    return rule.names.includes(name) &&
      rule.domains.some(root => host === root || host.endsWith("." + root));
  });
  if (!platforms.length) return;
  return serializeJob(async () => {
    const job = await getJob();
    if (job?.status !== "running" || !platforms.includes(job.platform) ||
        job.executionContext?.cookieStoreId !== storeId) return;
    job.status = "stopped";
    job.lastMessage = "Anmeldesitzung hat sich geändert. Bitte Konto prüfen und Blockierung erneut starten.";
    job.processingUsername = null;
    job.processingStartedAt = null;
    job.updatedAt = Date.now();
    await saveJob(job);
    await clearJobAlarm();
  });
}

browser.cookies?.onChanged?.addListener(change => {
  Promise.resolve(onJobAuthCookieChanged(change)).catch(() => {});
});

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  processQueue().catch(() => {});
});

browser.runtime.onStartup.addListener(() => {
  processQueue().catch(() => {});
});

browser.runtime.onInstalled.addListener(() => {
  processQueue().catch(() => {});
});

browser.storage.onChanged.addListener((changes, area) => {
  if ((area === "sync" && (changes.enabled || changes.delaySeconds)) ||
      (area === "local" && changes[LIKER_LOCAL_KEY])) {
    notifyLikerSettingsChanged();
  }
  if (area !== "local") return;
  if (changes[BLOCK_LIST_KEY]) updateBadge().catch(() => {});
});

updateBadge().catch(() => {});
processQueue().catch(() => {});

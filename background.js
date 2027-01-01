"use strict";

const JOB_KEY_PREFIX = "smb-job:";
const BLOCK_LIST_KEY = "blockList";
const LIKES_AUTO_MARK_KEY = "instagramLikesAutoMark";
const FAST_MODE_KEY = "blockerFastMode";
const ALARM_NAME = "smb-job-tick";
const JOB_SESSION_KEY = "smbJobSessionId";
const JOB_AUTH_BASELINE_KEY = "smbJobAuthBaseline";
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
    required: ["lib/comment-moderation.js", "content/blocker.js", "lib/grid-sort.js", "content/media-sorter.js"],
    optional: ["content/ig-manual-block.js"],
    css: ["lib/comment-moderation.css", "lib/comments.css", "content/media-sorter.css"],
  },
  x: { required: ["lib/comment-moderation.js", "content/x-blocker.js"], optional: [], css: ["lib/comment-moderation.css", "lib/x-blocker.css"] },
  tiktok: {
    required: [
      "content/tiktok-block-core.js",
      "content/tiktok-bridge.js",
      "content/tiktok-liker.js",
      "lib/comment-moderation.js",
      "content/tiktok-blocker.js",
    ],
    optional: [],
    css: ["lib/comment-moderation.css", "lib/tiktok-comments.css"],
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

const PLATFORM_KEYS = Object.keys(CONTENT_SCRIPT_FILES);
const queueStates = new Map(PLATFORM_KEYS.map(platform => [platform, {
  running: false, timer: null, mutations: Promise.resolve()
}]));
let listMutationQueue = Promise.resolve();
let sessionCreation;
function serializeJob(platform, operation) {
  const state = queueStates.get(platform);
  if (!state) return Promise.reject(new Error("Unbekannte Plattform."));
  const result = state.mutations.then(operation);
  state.mutations = result.catch(() => {});
  return result;
}
function serializeList(operation) {
  const result = listMutationQueue.then(operation);
  listMutationQueue = result.catch(() => {});
  return result;
}

// Acquire the platform lock before the shared list lock, as applyResult does.
function editBlockList(platform, username, operation) {
  return serializeJob(platform, async () => {
    const job = operation === "add" ? null : await getJob(platform);
    let changedJob = null;
    if (job?.status === "running" && (operation === "clear" || job.queue.includes(username))) {
      job.queue = operation === "clear" ? [] : job.queue.filter(name => name !== username);
      job.currentUsername = job.queue[0] ?? null;
      job.updatedAt = Date.now();
      if (!job.queue.length || job.processingUsername === username) {
        job.status = "stopped";
        job.lastMessage = job.processingUsername
          ? "Gestoppt. Eine bereits gesendete Anfrage kann noch abgeschlossen werden."
          : "Keine weiteren Accounts vorgemerkt.";
        job.processingUsername = null;
        job.processingStartedAt = null;
      }
      changedJob = job;
    }
    const next = await mutateBlockList(platform, username, operation, changedJob);
    if (changedJob?.status === "stopped") await clearJobAlarm(platform);
    return next;
  });
}

function mutateBlockList(platform, username, operation, changedJob = null) {
  if (!Object.hasOwn(CONTENT_SCRIPT_FILES, platform) ||
      !["add", "remove", "clear"].includes(operation) ||
      (operation !== "clear" && (typeof username !== "string" || !username || username.length > 256))) {
    return Promise.reject(new Error("Invalid block list mutation"));
  }
  return serializeList(async () => {
    const entries = await getAllBlockEntries();
    const matches = (entry) => entry?.platform === platform && entry.username === username;
    let next = entries;
    if (operation === "clear") next = entries.filter(entry => entry?.platform !== platform);
    else if (operation === "remove") next = entries.filter(entry => !matches(entry));
    else if (!entries.some(matches)) next = [...entries, { platform, username }];
    if (next !== entries || changedJob) {
      const changes = { [BLOCK_LIST_KEY]: next };
      if (changedJob) changes[JOB_KEY_PREFIX + platform] = changedJob;
      await browser.storage.local.set(changes);
    }
    return next;
  });
}

const BLOCK_LIST_ADD_MANY_LIMIT = 50;
const BLOCK_LIST_USERNAME_PATTERN = /^[a-zA-Z0-9._]{1,30}$/;

function normalizeBlockListUsernames(usernames) {
  if (!Array.isArray(usernames)) return null;
  const seen = new Set();
  const normalized = [];
  for (const raw of usernames) {
    if (typeof raw !== "string") return null;
    const username = raw.trim().replace(/^@+/, "").toLowerCase();
    if (!BLOCK_LIST_USERNAME_PATTERN.test(username) || username === "p" || username === "reel" || username === "stories" || username === "explore") return null;
    if (!seen.has(username)) {
      seen.add(username);
      normalized.push(username);
    }
    if (normalized.length > BLOCK_LIST_ADD_MANY_LIMIT) return null;
  }
  return normalized;
}

let collectionGeneration = 0;
function setLikesAutoMark(enabled) {
  // Cancel pending batches synchronously, including a quick off/on sequence.
  if (!enabled) collectionGeneration++;
  return serializeList(() => browser.storage.local.set({ [LIKES_AUTO_MARK_KEY]: enabled }));
}

function addManyToBlockList(platform, usernames) {
  if (platform !== "instagram") return Promise.reject(new Error("Invalid block list batch"));
  const normalized = normalizeBlockListUsernames(usernames);
  if (!normalized) return Promise.reject(new Error("Invalid block list batch"));
  const generation = collectionGeneration;
  return serializeList(async () => {
    const stored = await browser.storage.local.get([BLOCK_LIST_KEY, LIKES_AUTO_MARK_KEY]);
    const entries = stored[BLOCK_LIST_KEY] || [];
    if (generation !== collectionGeneration || stored[LIKES_AUTO_MARK_KEY] !== true) return entries;
    const existing = new Set(entries.filter((entry) => entry?.platform === platform).map((entry) => String(entry.username || "").toLowerCase()));
    const additions = normalized.filter((username) => !existing.has(username)).map((username) => ({ platform, username }));
    const next = additions.length ? [...entries, ...additions] : entries;
    if (next !== entries) await browser.storage.local.set({ [BLOCK_LIST_KEY]: next });
    return next;
  });
}

function isInstagramContentSender(sender) {
  try {
    const url = new URL(sender?.url);
    const tabUrl = new URL(sender?.tab?.url);
    const host = url.hostname.toLowerCase();
    return sender?.frameId === 0 &&
      Number.isInteger(sender?.tab?.id) &&
      typeof sender?.tab?.cookieStoreId === "string" &&
      Boolean(sender.tab.cookieStoreId) &&
      url.protocol === "https:" &&
      url.origin === tabUrl.origin &&
      (host === "instagram.com" || host.endsWith(".instagram.com"));
  } catch {
    return false;
  }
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

async function getJob(platform) {
  const key = JOB_KEY_PREFIX + platform;
  const stored = await browser.storage.local.get(key);
  return stored[key]?.platform === platform ? stored[key] : null;
}

async function saveJob(job) {
  await browser.storage.local.set({ [JOB_KEY_PREFIX + job.platform]: job });
}

async function getAllBlockEntries() {
  const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
  return stored[BLOCK_LIST_KEY] || [];
}

// Migrate legacy Sync preferences once; current preferences are local only.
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

async function readLikerSettingsLocked() {
  const local = (await browser.storage.local.get(LIKER_LOCAL_KEY))[LIKER_LOCAL_KEY];
  let current = normalizeLikerSettings(local);
  if (local === undefined || local === null) {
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

async function clearJobAlarm(platform) {
  const state = queueStates.get(platform);
  if (state.timer !== null) clearTimeout(state.timer);
  state.timer = null;
  try {
    await browser.alarms.clear(ALARM_NAME + ":" + platform);
  } catch {}
}

async function scheduleNext(platform, delayMs) {
  const wait = Math.max(250, Math.round(delayMs || 250));
  const state = queueStates.get(platform);
  await clearJobAlarm(platform);
  try {
    await browser.alarms.create(ALARM_NAME + ":" + platform, { when: Date.now() + wait });
  } catch {}
  state.timer = setTimeout(() => {
    state.timer = null;
    processQueue(platform).catch(() => {});
  }, wait);
}

function moderationResultReason(outcome) {
  const message = String(outcome.message || "");
  if (outcome.type === "alreadyBlocked") return "already-blocked";
  if (outcome.type === "blocked") return "confirmed";
  if (/nicht gefunden|not found|\b404\b/i.test(message)) return "not-found";
  if (/ung[üu]ltig|ungueltig|leerer username|invalid/i.test(message)) return "invalid";
  if (/timeout|timed out|zeitlimit|zeitüberschreitung/i.test(message)) return "timeout";
  if (/\b40[13]\b|forbidden|zugriff verweigert/i.test(message)) return "access";
  return outcome.type === "skipped" ? "skipped" : "not-confirmed";
}

async function applyResult(job, username, outcome) {
  const type = outcome.type;
  job.stats.total += 1;
  job.results = [...(Array.isArray(job.results) ? job.results : []), {
    username, type: ["blocked", "alreadyBlocked", "skipped"].includes(type) ? type : "error",
    reason: moderationResultReason(outcome)
  }].slice(-250);
  if (type === "blocked") job.stats.blocked += 1;
  else if (type === "alreadyBlocked") job.stats.alreadyBlocked += 1;
  else if (type === "skipped") job.stats.skipped += 1;
  else job.stats.errors += 1;

  job.lastMessage = outcome.message;
  if (!Array.isArray(job.debugLog)) job.debugLog = [];
  job.debugLog.push(outcome.message);
  if (job.debugLog.length > 12) job.debugLog = job.debugLog.slice(-12);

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
  // Persist the advanced queue with its list edit, even if the background
  // script is suspended immediately after this storage operation.
  if (type === "blocked" || type === "alreadyBlocked" ||
      (type === "skipped" && job.platform !== "instagram")) {
    await mutateBlockList(job.platform, username, "remove", job);
  } else {
    await saveJob(job);
  }
  return job;
}

// Session storage survives non-persistent background-script restarts, but
// cannot silently authenticate a persisted job after browser/extension restart.
function ensureJobSession() {
  if (!sessionCreation) {
    sessionCreation = currentJobSession(true).finally(() => { sessionCreation = undefined; });
  }
  return sessionCreation;
}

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

function rateLimitDeadline(outcome) {
  const wait = Number(outcome.retryAfterMs);
  return Date.now() + (Number.isFinite(wait) && wait > 0 ? Math.max(250, wait) : 45000);
}

async function processQueue(platform) {
  const state = queueStates.get(platform);
  if (!state || state.running) return;
  state.running = true;

  try {
    const claimed = await serializeJob(platform, async () => {
      const job = await getJob(platform);
      if (!job || job.status !== "running") {
        await clearJobAlarm(platform);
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
        await clearJobAlarm(platform);
        return null;
      }
      if (job.retryNotBefore > Date.now()) {
        await scheduleNext(platform, job.retryNotBefore - Date.now());
        return null;
      }
      if (job.processingUsername && job.processingStartedAt &&
          Date.now() - job.processingStartedAt < LOCK_TTL_MS) {
        await scheduleNext(platform, LOCK_TTL_MS - (Date.now() - job.processingStartedAt));
        return null;
      }
      const username = job.queue[0];
      if (!username) {
        job.status = "done";
        job.currentUsername = null;
        job.lastMessage = job.lastMessage || "Fertig.";
        job.updatedAt = Date.now();
        await saveJob(job);
        await clearJobAlarm(platform);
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

    await serializeJob(platform, async () => {
      const current = await getJob(platform);
      const rateLimited = outcome.type === "rateLimited" || outcome.type === "rate_limited";
      if (current?.id === job.id && rateLimited && current.status === "stopped") {
        current.retryNotBefore = Math.max(current.retryNotBefore || 0, rateLimitDeadline(outcome));
        await saveJob(current);
      }
      if (!current || current.id !== job.id || current.status !== "running" ||
          current.processingUsername !== username) {
        // An already dispatched request cannot be undone. Never commit its stale job state.
        if (current?.status === "running") await scheduleNext(platform, Math.max(250, (current.retryNotBefore ?? 0) - Date.now()));
        return;
      }
      // A user may have removed later entries while this request was in flight.
      job.queue = current.queue;
      // A profile API 404 ("missing") can still resolve in the Instagram tab.
      // Retry the same queue entry through the menu before recording a result.
      if (
        outcome.type === "missing" &&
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
        await scheduleNext(platform, MANUAL_SWITCH_DELAY_MS);
        return;
      }

      const instagramHold = platform === "instagram" && (rateLimited || outcome.type === "feedbackRequired");
      if (outcome.type === "login" || outcome.type === "feedbackRequired" || instagramHold) {
        job.status = "stopped";
        job.lastMessage = instagramHold
          ? "Instagram-Limit erkannt. Pausiert bei @" + username + ". Bitte später erneut starten."
          : outcome.message;
        if (instagramHold) pushDebugLog(job, outcome.message);
        job.processingUsername = null;
        job.processingStartedAt = null;
        job.updatedAt = Date.now();
        await saveJob(job);
        await clearJobAlarm(platform);
        return;
      }

      if (rateLimited) {
        job.lastMessage = outcome.message;
        job.processingUsername = null;
        job.processingStartedAt = null;
        job.updatedAt = Date.now();
        job.retryNotBefore = rateLimitDeadline(outcome);
        await saveJob(job);
        await scheduleNext(platform, job.retryNotBefore - Date.now());
        return;
      }

      const updated = await applyResult(job, username, outcome);
      if (updated.status !== "running") {
        await clearJobAlarm(platform);
        return;
      }

      let baseDelay = Number(updated.delayMs) || 0;
      if (updated.platform === "instagram") {
        const floor = updated.mode === "manual" ? INSTAGRAM_MANUAL_MIN_DELAY_MS : INSTAGRAM_MIN_DELAY_MS;
        baseDelay = Math.max(baseDelay, floor);
      }
      const extra =
        outcome.type === "error" ? timing.afterError : timing.afterSuccess;
      await scheduleNext(platform, baseDelay + extra);
    });
  } finally {
    state.running = false;
  }
}

function startJob(platform, usernames, delayMs, initiatingTabId, existingOnly = false) {
  return serializeJob(platform, () => startJobLocked(platform, usernames, delayMs, initiatingTabId, { existingOnly }));
}
async function startJobLocked(platform, usernames, delayMs, initiatingTabId, { existingOnly, retry = false } = {}) {
  if (!Object.hasOwn(CONTENT_SCRIPT_FILES, platform)) throw new Error("Unbekannte Plattform.");
  if (!Array.isArray(usernames) || !usernames.length ||
      usernames.some(name => typeof name !== "string" || !name.trim() || name.length > 256)) {
    throw new Error("Blockliste ist leer oder ungültig.");
  }
  if (!Number.isFinite(delayMs) || delayMs < 500 || delayMs > 10000) throw new Error("Ungültige Wartezeit.");
  const existing = await getJob(platform);
  if (existing?.status === "running" || queueStates.get(platform).running) {
    throw new Error("Auf dieser Plattform läuft bereits ein Job.");
  }
  const entries = await getAllBlockEntries();
  const listed = new Set(entries.filter(entry => entry?.platform === platform).map(entry => entry.username));
  const queue = [...new Set(usernames)];
  if ((!retry && queue.length !== listed.size) || queue.some(name => !listed.has(name))) {
    throw new Error("Die Blockliste hat sich geändert. Bitte prüfen und erneut starten.");
  }
  const sessionId = await ensureJobSession();
  if (!sessionId) throw new Error("Firefox-Sitzung kann nicht sicher gebunden werden.");
  const context = await SocialMediaBlockApi.prepareJobContext(platform, initiatingTabId, Boolean(existingOnly));
  if (existingOnly && (context.windowId !== existingOnly.windowId || context.cookieStoreId !== existingOnly.cookieStoreId)) {
    throw new Error("Fenster oder Container hat sich beim Start geändert.");
  }

  const job = {
    id: crypto.randomUUID(),
    platform,
    executionContext: { ...context, sessionId },
    status: "running",
    mode: "api",
    modeSwitchedAt: null,
    delayMs,
    queue,
    retryNotBefore: existing?.retryNotBefore ?? 0,
    stats: { total: 0, blocked: 0, alreadyBlocked: 0, errors: 0, skipped: 0 },
    currentUsername: usernames[0],
    lastMessage: "Starte Hintergrund-Blockierung…",
    updatedAt: Date.now(),
    debugLog: [],
    processingUsername: null,
    processingStartedAt: null,
  };
  await captureJobAuthBaseline(job);
  await saveJob(job);
  await scheduleNext(platform, 250);
  return job;
}

function stopJob(platform) {
  return serializeJob(platform, () => stopJobLocked(platform));
}
async function stopJobLocked(platform) {
  const job = await getJob(platform);
  if (job?.status !== "running") return;
  job.status = "stopped";
  job.lastMessage = "Vom Nutzer gestoppt.";
  job.processingUsername = null;
  job.processingStartedAt = null;
  job.updatedAt = Date.now();
  await saveJob(job);
  await clearJobAlarm(platform);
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
            if (!button.classList?.contains("igbb-comment-floating")) return false;
            const row = button.parentElement;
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

function bookmarkPostUrl(input) {
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname;
  if (host === "instagram.com" && /^\/(?:p|reel|tv)\/[\w-]+\/?$/.test(path)) {
    return "https://www.instagram.com" + path.replace(/\/?$/, "/");
  }
  if ((host === "x.com" || host === "twitter.com") && /^\/[\w]+\/status\/\d+\/?$/.test(path)) {
    return "https://x.com" + path.replace(/\/$/, "");
  }
  if (host === "tiktok.com" && /^\/@[\w.-]+\/(?:video|photo)\/\d+\/?$/.test(path)) {
    return "https://www.tiktok.com" + path.replace(/\/$/, "");
  }
  if (host === "twitch.tv" && /^\/(?:videos\/\d+|[\w]+\/clip\/[\w-]+)\/?$/.test(path) ||
      host === "clips.twitch.tv" && /^\/[\w-]+\/?$/.test(path)) {
    return "https://" + url.hostname + path.replace(/\/$/, "");
  }
  return null;
}

let bookmarkWrites = Promise.resolve();
function handleBookmarks(message) {
  const operation = bookmarkWrites.catch(() => {}).then(async () => {
    const { bookmarksEnabled, postBookmarks } = await browser.storage.local.get(["bookmarksEnabled", "postBookmarks"]);
    const stored = Array.isArray(postBookmarks) ? postBookmarks.filter(entry =>
      typeof entry?.url === "string" && bookmarkPostUrl(entry.url) === entry.url &&
      typeof entry?.note === "string" && entry.note.length <= 240
    ).slice(0,100) : [];
    if (message.operation === "read") return { enabled: bookmarksEnabled === true, links: stored };
    if (message.operation === "enable" && typeof message.enabled === "boolean") {
      await browser.storage.local.set({bookmarksEnabled:message.enabled});
      return {enabled:message.enabled,links:stored};
    }
    const url = bookmarkPostUrl(message.url);
    if (!url) throw new Error("Kein unterstützter Beitragslink.");
    let links = stored;
    if (message.operation === "save") {
      if (bookmarksEnabled !== true) throw new Error("Merkliste ist ausgeschaltet.");
      if (typeof message.note !== "string" || message.note.length > 240) throw new Error("Notiz zu lang.");
      if (stored.length >= 100 && !stored.some(entry => entry.url === url)) throw new Error("Merkliste ist voll (100 Einträge).");
      links = [{url,note:message.note.trim()}, ...stored.filter(entry => entry.url !== url)];
    } else if (message.operation === "remove") {
      links = stored.filter(entry => entry.url !== url);
    } else {
      throw new Error("Unbekannte Aktion.");
    }
    await browser.storage.local.set({postBookmarks:links});
    return {enabled:bookmarksEnabled === true,links};
  });
  bookmarkWrites = operation;
  return operation;
}

async function startQueuedPlatforms(delayMs, anchorId) {
  if (!Number.isInteger(anchorId)) throw new Error("Kein aktiver Start-Tab verfügbar.");
  const anchor = await browser.tabs.get(anchorId);
  if (!Number.isInteger(anchor?.windowId) || !anchor.cookieStoreId) {
    throw new Error("Firefox-Container des Start-Tabs unbekannt.");
  }
  const tabs = await browser.tabs.query({ windowId: anchor.windowId });
  const queued = await getAllBlockEntries();
  return Promise.all(PLATFORM_KEYS.filter(platform => queued.some(entry => entry.platform === platform)).map(async platform => {
    const users = queued.filter(entry => entry.platform === platform).map(entry => entry.username);
    try {
      if ((await getJob(platform))?.status === "running") return { platform, status: "running" };
      if (!(await browser.permissions.contains({ origins: CONTENT_SCRIPT_TABS[platform] }))) {
        throw new Error("Plattformzugriff fehlt.");
      }
      const target = tabs.find(tab => !tab.discarded && tab.windowId === anchor.windowId &&
        tab.cookieStoreId === anchor.cookieStoreId && SocialMediaPlatforms.forUrl(tab.url) === platform);
      if (!Number.isInteger(target?.id)) throw new Error("Kein passender Tab in diesem Fenster und Container.");
      await startJob(platform, users, delayMs, target.id, { windowId: anchor.windowId, cookieStoreId: anchor.cookieStoreId });
      return { platform, status: "started" };
    } catch (error) {
      return { platform, status: "skipped", reason: error.message || "Start fehlgeschlagen." };
    }
  }));
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "post-bookmarks") {
    if (sender?.url !== browser.runtime.getURL("popup/popup.html")) return undefined;
    return handleBookmarks(message);
  }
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
  if (message.type === "set-likes-auto-mark") {
    if (sender?.url !== browser.runtime.getURL("popup/popup.html") || typeof message.enabled !== "boolean") return undefined;
    return setLikesAutoMark(message.enabled);
  }
  if (message.type === "block-list-mutate") {
    return editBlockList(message.platform, message.username, message.operation);
  }
  if (message.type === "block-list-add-many") {
    if (message.platform !== "instagram" || !isInstagramContentSender(sender)) return undefined;
    return addManyToBlockList(message.platform, message.usernames);
  }
  if (message.type === "retry-job-account") {
    if (sender?.url !== browser.runtime.getURL("popup/popup.html")) return undefined;
    return serializeJob(message.platform, async () => {
      const job = await getJob(message.platform);
      if (job?.status === "running") throw new Error("Ein Job läuft bereits.");
      if (job?.platform !== message.platform || !job.results?.some(row => row.type === "error" && row.username === message.username)) {
        throw new Error("Kein fehlgeschlagener Eintrag für diesen Account.");
      }
      return startJobLocked(message.platform, [message.username], message.delayMs, message.initiatingTabId, { retry: true });
    });
  }
  if (["start-job", "start-all-jobs", "stop-job"].includes(message.type)) {
    if (sender?.url !== browser.runtime.getURL("popup/popup.html")) return undefined;
    if (message.type === "start-all-jobs") return startQueuedPlatforms(message.delayMs, message.initiatingTabId);
    if (message.type === "stop-job") return stopJob(message.platform);
    return startJob(message.platform, message.usernames, message.delayMs, message.initiatingTabId);
  }
  if (message.type === "badge-update") {
    updateBadge().catch(() => {});
  }
  return undefined;
});

// A cookie-store binding alone cannot distinguish logins in that store.
// Firefox may expose the replacement value on both events. Compare with the
// start-of-job baseline; the browser-session record only holds salted digests.
const JOB_AUTH_COOKIES = Object.freeze({
  instagram: { domains: ["instagram.com"], names: ["sessionid", "ds_user_id"] },
  x: { domains: ["x.com", "twitter.com"], names: ["auth_token", "twid"] },
  tiktok: { domains: ["tiktok.com"], names: ["sessionid", "sessionid_ss", "sid_tt", "uid_tt", "uid_tt_ss"] },
  twitch: { domains: ["twitch.tv"], names: ["auth-token"] },
});

const pendingAuthOverwrites = new Map();

function isInstagramAuthHost(host) {
  return host === "instagram.com" || host.endsWith(".instagram.com");
}

function isForeignInstagramPartition(cookie) {
  const topLevelSite = cookie.partitionKey?.topLevelSite;
  if (!topLevelSite) return false;
  try {
    const site = new URL(topLevelSite);
    return (site.protocol === "https:" || site.protocol === "http:") &&
      !isInstagramAuthHost(site.hostname);
  } catch {
    return false;
  }
}

function authCookieIdentity(cookie) {
  const instagram = isInstagramAuthHost(cookie.domain.toLowerCase().replace(/^\./, ""));
  return JSON.stringify([cookie.storeId, cookie.name, cookie.domain, cookie.path,
    cookie.hostOnly, cookie.httpOnly, cookie.secure, instagram ? null : cookie.sameSite, cookie.session,
    cookie.firstPartyDomain, cookie.partitionKey?.topLevelSite,
    cookie.partitionKey?.hasCrossSiteAncestor]);
}

async function authCookieDigest(salt, value) {
  const bytes = new TextEncoder().encode(JSON.stringify([salt,value]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
}

async function jobAuthCookies(job) {
  const rows = await Promise.all(JOB_AUTH_COOKIES[job.platform].domains.map(domain =>
    browser.cookies.getAll({domain,storeId:job.executionContext.cookieStoreId})));
  return rows.flat();
}

// Either cookie can briefly belong to the previous account during a switch.
function instagramAccountCookie(cookies, session) {
  if (session?.name !== "sessionid") return;
  const id = /^([1-9]\d*)(?::|%3a).+/i.exec(session.value)?.[1];
  if (!id) return;
  const matches = cookies.filter(cookie => cookie.name === "ds_user_id" &&
    cookie.storeId === session.storeId && cookie.domain === session.domain &&
    cookie.path === session.path && cookie.firstPartyDomain === session.firstPartyDomain &&
    cookie.partitionKey?.topLevelSite === session.partitionKey?.topLevelSite &&
    cookie.partitionKey?.hasCrossSiteAncestor === session.partitionKey?.hasCrossSiteAncestor);
  if (matches.length === 1 && matches[0].value === id) return matches[0];
}

async function captureJobAuthBaseline(job) {
  const rule = JOB_AUTH_COOKIES[job.platform];
  if (!rule || !browser.cookies?.getAll || !browser.storage.session) return;
  try {
    const salt = crypto.randomUUID();
    const cookies = await jobAuthCookies(job);
    const digests = Object.create(null);
    const accountKeys = Object.create(null);
    for (const cookie of cookies) {
      if (rule.names.includes(cookie.name) && typeof cookie.value === "string" && cookie.value) {
        const key = authCookieIdentity(cookie);
        digests[key] = await authCookieDigest(salt,cookie.value);
        const account = job.platform === "instagram" && instagramAccountCookie(cookies,cookie);
        if (account) accountKeys[key] = authCookieIdentity(account);
      }
    }
    await browser.storage.session.set({[JOB_AUTH_BASELINE_KEY + ":" + job.platform]:{jobId:job.id,capturedAt:Date.now(),salt,digests,accountKeys}});
  } catch {
  }
}

async function isConfirmedAuthRefresh(job, key, replacement, receivedAt) {
  try {
    const baselineKey = JOB_AUTH_BASELINE_KEY + ":" + job.platform;
    const stored = await browser.storage.session.get(baselineKey);
    const baseline = stored[baselineKey];
    if (baseline?.jobId !== job.id || baseline.capturedAt >= receivedAt || !baseline.digests[key]) return false;
    const matches = async value => typeof value === "string" && Boolean(value) &&
      baseline.digests[key] === await authCookieDigest(baseline.salt,value);
    if (await matches(replacement)) return true;
    // A delayed or missing second event is inconclusive. Check the actual store.
    const accountKey = baseline.accountKeys?.[key];
    if (replacement !== false && (!accountKey || !replacement)) return false;
    const cookies = await jobAuthCookies(job);
    const current = cookies.find(cookie => authCookieIdentity(cookie) === key);
    if (!current || (replacement !== false && current.value !== replacement)) return false;
    if (replacement === false && await matches(current.value)) return true;
    const account = accountKey && instagramAccountCookie(cookies,current);
    return Boolean(account) && authCookieIdentity(account) === accountKey &&
      baseline.digests[accountKey] === await authCookieDigest(baseline.salt,account.value);
  } catch {
    return false;
  }
}

function waitForAuthReplacement(key,identity) {
  return new Promise(resolve => {
    const finish = same => {
      clearTimeout(timer);
      if (pendingAuthOverwrites.get(key)?.complete === complete) pendingAuthOverwrites.delete(key);
      resolve(same);
    };
    const timer = setTimeout(() => finish(false), 200);
    const complete = candidate => finish(typeof candidate === "string" ? candidate : null);
    pendingAuthOverwrites.set(key, {identity,complete});
  });
}

function onJobAuthCookieChanged(change) {
  const { name, domain, storeId } = change?.cookie || {};
  if (typeof name !== "string" || typeof domain !== "string" || typeof storeId !== "string") return;
  const host = domain.toLowerCase().replace(/^\./, "");
  const platforms = Object.keys(JOB_AUTH_COOKIES).filter(platform => {
    const rule = JOB_AUTH_COOKIES[platform];
    return rule.names.includes(name) &&
      rule.domains.some(root => host === root || host.endsWith("." + root));
  });
  if (!platforms.length || (isInstagramAuthHost(host) && isForeignInstagramPartition(change.cookie))) return;
  const { cookie, cause, removed } = change;
  const receivedAt = Date.now();
  const key = authCookieIdentity(cookie);
  const pendingKey = JSON.stringify([platforms,storeId,name]);
  const pending = pendingAuthOverwrites.get(pendingKey);
  if (pending && removed === false && cause === "explicit") {
    pending.complete(pending.identity === key ? cookie.value : null);
    return;
  }
  if (pending) pending.complete(null);
  const unchanged = removed === true && cause === "overwrite" &&
    typeof cookie.value === "string" && cookie.value.length > 0 &&
    typeof cookie.path === "string"
    ? waitForAuthReplacement(pendingKey,key) : null;
  return Promise.all(platforms.map(platform => serializeJob(platform, async () => {
    const job = await getJob(platform);
    if (job?.status !== "running" ||
        job.executionContext?.cookieStoreId !== storeId) return;
    const explicit = removed === false && cause === "explicit";
    if ((unchanged || explicit) &&
        await isConfirmedAuthRefresh(job,key,explicit ? cookie.value : await unchanged,receivedAt)) return;
    job.status = "stopped";
    job.lastMessage = "Anmeldesitzung hat sich geändert. Bitte Konto prüfen und Blockierung erneut starten.";
    job.processingUsername = null;
    job.processingStartedAt = null;
    job.updatedAt = Date.now();
    await saveJob(job);
    await clearJobAlarm(platform);
  })));
}

browser.cookies?.onChanged?.addListener(change => {
  Promise.resolve(onJobAuthCookieChanged(change)).catch(() => {});
});

async function restoreQueues() {
  const legacy = (await browser.storage.local.get("job")).job;
  if (legacy && queueStates.has(legacy.platform)) {
    await serializeJob(legacy.platform, async () => {
      if (!(await getJob(legacy.platform))) {
        await saveJob(legacy.status === "running" ? {
          ...legacy, status: "stopped", processingUsername: null, processingStartedAt: null,
          lastMessage: "Blockierung nach Update bitte erneut starten."
        } : legacy);
      }
      await browser.storage.local.set({ job: null });
    });
  }
  await browser.alarms.clear(ALARM_NAME).catch(() => {});
  await Promise.all(PLATFORM_KEYS.map(platform => processQueue(platform)));
}

browser.alarms.onAlarm.addListener(alarm => {
  if (!alarm.name.startsWith(ALARM_NAME + ":")) return;
  processQueue(alarm.name.slice(ALARM_NAME.length + 1)).catch(() => {});
});

browser.runtime.onStartup.addListener(() => { restoreQueues().catch(() => {}); });
browser.runtime.onInstalled.addListener(() => { restoreQueues().catch(() => {}); });

browser.storage.onChanged.addListener((changes, area) => {
  if ((area === "sync" && (changes.enabled || changes.delaySeconds)) ||
      (area === "local" && changes[LIKER_LOCAL_KEY])) {
    notifyLikerSettingsChanged();
  }
  if (area !== "local") return;
  if (changes[BLOCK_LIST_KEY]) updateBadge().catch(() => {});
});

updateBadge().catch(() => {});
restoreQueues().catch(() => {});

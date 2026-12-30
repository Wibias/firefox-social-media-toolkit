"use strict";

const JOB_KEY_PREFIX = "smb-job:";
const BLOCK_LIST_KEY = "blockList";
const FAST_MODE_KEY = "blockerFastMode";
const COMMENT_MODERATION_KEY = "commentModerationSettings";
const LIKES_AUTO_MARK_KEY = "instagramLikesAutoMark";
const POPUP_PLATFORM_KEY = "popupLastPlatform";
const AUTO_REPAIR_KEY = "smb-auto-repair-attempts";
const BLOCKER_DEFAULTS = { [FAST_MODE_KEY]: true };
const LIKER_DEFAULTS = { enabled: false, delaySeconds: 3 };

const EMPTY_LIST_COPY = {
  instagram: "Füge Konten über das + an Instagram-Kommentaren hinzu.",
  x: "Füge Konten über das + an X-Tweets hinzu.",
  tiktok: "Nutze „+ Block“ an TikTok-Kommentaren.",
  twitch: "Füge Konten über das + an Twitch-Chatnachrichten hinzu.",
};

const FOOTER_COPY = {
  instagram:
    "Läuft im Hintergrund über Session-APIs und nutzt bei Bedarf einen Instagram-Tab. Nach Extension-Updates Extension und Tab neu laden.",
  x: "Läuft im Hintergrund über Session-APIs. Ein X-Tab darf geöffnet bleiben. Nach Extension-Updates Extension und Tab neu laden.",
  tiktok: "Läuft im Hintergrund über die TikTok-Session-API. Nach Extension-Updates Extension und Tab neu laden.",
  twitch:
    "Läuft im Hintergrund über die Twitch-GQL-Session und öffnet bei Bedarf einen Twitch-Tab. Nach Extension-Updates Extension und Tab neu laden.",
};

const FAST_MODE_HINT = {
  instagram:
    "Mindestens ca. 3 s Pause. Bei Rate-Limits greift automatisch der manuelle Modus.",
  x: "Kürzere Pausen zwischen API-Calls. Bei Rate-Limits deaktivieren.",
  tiktok: "Kürzere Pausen zwischen API-Calls. Bei Rate-Limits deaktivieren.",
  twitch: "Kürzere Pausen zwischen API-Calls. Bei Rate-Limits deaktivieren.",
};

const PLATFORM_LABELS = {
  instagram: "Instagram",
  x: "X",
  tiktok: "TikTok",
  twitch: "Twitch",
};

const PLATFORM_HOSTS = {
  instagram: "instagram.com",
  x: "x.com",
  tiktok: "tiktok.com",
  twitch: "twitch.tv",
};

const instagramSubmenusEl = document.getElementById("instagram-submenus");
const panelMediaSorterEl = document.getElementById("panel-media-sorter");
const tiktokSubmenusEl = document.getElementById("tiktok-submenus");
const permissionBannerEl = document.getElementById("permission-banner");
const permissionCopyEl = document.getElementById("permission-copy");
const permissionBtn = document.getElementById("permission-btn");
const panelLikerEl = document.getElementById("panel-liker");
const panelBlockerEl = document.getElementById("panel-blocker");
const footerNoteEl = document.getElementById("footer-note");
const fastModeHintEl = document.querySelector("#panel-blocker .hint");

const blockListEl = document.getElementById("block-list");
const emptyListEl = document.getElementById("empty-list");
const emptyListHintEl = document.getElementById("empty-list-hint");
const listCountEl = document.getElementById("list-count");
const clearBtn = document.getElementById("clear-btn");
const blockerFastModeEl = document.getElementById("blocker-fast-mode");
const blockerDelayEl = document.getElementById("blocker-delay");
const blockerDelayValueEl = document.getElementById("blocker-delay-value");
const commentModerationEnabledEl = document.getElementById("comment-moderation-enabled");
const commentModerationTermsEl = document.getElementById("comment-moderation-terms");
const commentModerationTermsInputEl = document.getElementById("comment-moderation-terms-input");
const commentModerationTermsStatusEl = document.getElementById("comment-moderation-terms-status");
const commentModerationSaveBtn = document.getElementById("comment-moderation-save");
const likesAutoMarkSettingEl = document.getElementById("likes-auto-mark-setting");
const likesAutoMarkEnabledEl = document.getElementById("likes-auto-mark-enabled");
const startBtn = document.getElementById("start-btn");
const stopBtn = document.getElementById("stop-btn");
const startAllBtn = document.getElementById("start-all-btn");
const batchStatus = document.getElementById("batch-status");
const batchResults = document.getElementById("batch-results");
const platformJobs = document.getElementById("platform-jobs");
const blockerDot = document.getElementById("blocker-dot");
const blockerStatus = document.getElementById("blocker-status");
const blockerModeEl = document.getElementById("blocker-mode");
const progressTextEl = document.getElementById("progress-text");
const statsPanelEl = document.getElementById("stats-panel");
const statBlockedEl = document.getElementById("stat-blocked");
const statAlreadyEl = document.getElementById("stat-already");
const statErrorsEl = document.getElementById("stat-errors");
const statSkippedEl = document.getElementById("stat-skipped");

const enabledEl = document.getElementById("enabled");
const delayEl = document.getElementById("delay");
const delayValueEl = document.getElementById("delay-value");
const hintSecondsEl = document.getElementById("hint-seconds");
const likerDot = document.getElementById("liker-dot");
const likerStatus = document.getElementById("liker-status");

let activePlatform = "instagram";
let instagramTab = "blocker";
let tiktokTab = "blocker";
let permissionCheckId = 0;
let permissionAction = "grant";
const autoRepairAttempts = new Set();
let autoRepairAttemptsLoaded = null;

function loadAutoRepairAttempts() {
  if (!autoRepairAttemptsLoaded) {
    autoRepairAttemptsLoaded = browser.storage.local.get({ [AUTO_REPAIR_KEY]: [] })
      .then((stored) => {
        const list = Array.isArray(stored?.[AUTO_REPAIR_KEY]) ? stored[AUTO_REPAIR_KEY] : [];
        for (const platform of list) {
          if (typeof platform === "string" && platform) autoRepairAttempts.add(platform);
        }
        return autoRepairAttempts;
      })
      .catch(() => autoRepairAttempts);
  }
  return autoRepairAttemptsLoaded;
}

function rememberAutoRepairAttempt(platform) {
  autoRepairAttempts.add(platform);
  browser.storage.local.set({ [AUTO_REPAIR_KEY]: Array.from(autoRepairAttempts) }).catch(() => {});
}

async function getBlockList() {
  const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
  return stored[BLOCK_LIST_KEY] || [];
}

function platformUsernames(entries, platform) {
  return (entries || []).filter((entry) => entry?.platform === platform).map((entry) => entry.username);
}

async function getPlatformBlockList(platform) {
  return platformUsernames(await getBlockList(), platform || activePlatform);
}

async function removeFromBlockList(username) {
  return browser.runtime.sendMessage({ type: "block-list-mutate", platform: activePlatform, username, operation: "remove" });
}
async function clearBlockList() {
  return browser.runtime.sendMessage({ type: "block-list-mutate", platform: activePlatform, operation: "clear" });
}

function updateBlockerDelay(seconds) {
  const f = Number.isInteger(seconds) ? seconds : seconds.toFixed(1);
  blockerDelayValueEl.textContent = f + " s";
}

function setRunningUi(isRunning) {
  document.body.classList.toggle("job-running", isRunning);
  startBtn.disabled = isRunning;
  stopBtn.disabled = !isRunning;
  blockerDelayEl.disabled = isRunning;
  blockerFastModeEl.disabled = isRunning;
  if (commentModerationEnabledEl) commentModerationEnabledEl.disabled = isRunning;
  if (commentModerationTermsInputEl) commentModerationTermsInputEl.disabled = isRunning;
  if (commentModerationSaveBtn) commentModerationSaveBtn.disabled = isRunning;
  clearBtn.disabled = isRunning;
  blockListEl.querySelectorAll("button").forEach((b) => { b.disabled = isRunning; });
}

// Keep the full scroll range, but mount only the visible rows and a buffer.
// Reuse overlapping rows so scrolling by keyboard preserves the focused button.
const BLOCK_ROW_HEIGHT = 45;
const BLOCK_BUFFER = 8;
const BLOCK_VISIBLE_ROWS = 4; // 150px list viewport
let blockNames = [];
let blockPlatform = null;
let blockStart = -1;

function renderBlockList(list) {
  if (blockPlatform !== activePlatform) {
    blockListEl.scrollTop = 0;
    blockPlatform = activePlatform;
    blockListEl.replaceChildren();
  }
  blockNames = list;
  emptyListEl.hidden = list.length > 0;
  clearBtn.hidden = list.length === 0;
  listCountEl.textContent = list.length + " Account" + (list.length === 1 ? "" : "s");
  blockStart = -1;
  renderBlockWindow();
}

function renderBlockWindow() {
  const platform = blockPlatform;
  const total = blockNames.length;
  const first = Math.min(Math.floor(blockListEl.scrollTop / BLOCK_ROW_HEIGHT), total - BLOCK_VISIBLE_ROWS);
  const start = Math.max(0, first - BLOCK_BUFFER);
  if (start === blockStart) return;
  blockStart = start;
  const end = Math.min(total, start + BLOCK_VISIBLE_ROWS + 1 + 2 * BLOCK_BUFFER);
  const visible = new Set(blockNames.slice(start, end));
  for (const item of Array.from(blockListEl.children)) {
    if (!visible.has(item.dataset.username)) item.remove();
  }
  let cursor = blockListEl.firstElementChild;
  for (let index = start; index < end; index++) {
    const username = blockNames[index];
    const item = cursor?.dataset.username === username ? cursor : createBlockRow(platform, username);
    item.setAttribute("aria-posinset", index + 1);
    item.setAttribute("aria-setsize", total);
    item.style.marginTop = index === start ? start * BLOCK_ROW_HEIGHT + "px" : "";
    item.style.marginBottom = index === end - 1 ? (total - end) * BLOCK_ROW_HEIGHT + "px" : "";
    if (item !== cursor) blockListEl.insertBefore(item, cursor);
    cursor = item.nextElementSibling;
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
}

blockListEl.addEventListener("scroll", renderBlockWindow, { passive: true });

function createBlockRow(platform, username) {
  const item = document.createElement("li");
  item.className = "block-list-item";
  item.dataset.username = username;
  item.style.height = BLOCK_ROW_HEIGHT + "px";
  const name = document.createElement("span");
  name.textContent = "@" + username;
  name.title = name.textContent;
  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "remove-btn";
  removeBtn.textContent = "\u00D7";
  removeBtn.title = "Entfernen";
  removeBtn.disabled = clearBtn.disabled;
  removeBtn.setAttribute("aria-label", "@" + username + " entfernen");
  removeBtn.addEventListener("click", async () => {
    if (platform !== activePlatform) return;
    await removeFromBlockList(username);
  });
  item.append(name, removeBtn);
  return item;
}

function renderJob(job) {
  const panel = document.getElementById("block-results");
  const list = document.getElementById("block-results-list");
  if (panel && list) {
    const rows = job?.results || [];
    const labels = {blocked:"Blockiert", alreadyBlocked:"Bereits blockiert", skipped:"Übersprungen", error:"Fehlgeschlagen"};
    panel.hidden = !rows.length;
    list.replaceChildren(...rows.map(row => {
      const item = document.createElement("li");
      const reasons = {"not-found":"Account nicht gefunden",invalid:"Name ungültig",
        timeout:"Zeitüberschreitung",access:"Zugriff verweigert","not-confirmed":"Keine Bestätigung der Plattform"};
      const reason = reasons[row.reason];
      item.textContent = "@" + row.username + " · " + (labels[row.type] || "Unbekannt") +
        (reason ? " · " + reason : "");
      if (row.type === "error" && job.status !== "running") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "Erneut versuchen";
        retry.setAttribute("aria-label","Blockierung für @" + row.username + " erneut versuchen");
        retry.addEventListener("click", () => void startModerationFromPopup(row.username));
        item.append(" ",retry);
      }
      return item;
    }));
  }
  if (!job) {
    blockerDot.className = "status-dot idle";
    blockerStatus.textContent = "Bereit";
    progressTextEl.textContent = "";
    statsPanelEl.hidden = true;
    blockerModeEl.hidden = true;
    setRunningUi(false);
    return;
  }
  blockerModeEl.hidden = job.mode !== "manual";
  statsPanelEl.hidden = false;
  statBlockedEl.textContent = String(job.stats.blocked);
  statAlreadyEl.textContent = String(job.stats.alreadyBlocked);
  statErrorsEl.textContent = String(job.stats.errors);
  statSkippedEl.textContent = String(job.stats.skipped);
  const remaining = job.queue.length;
  const processed = job.stats.total;
  if (job.status === "running") {
    blockerDot.className = "status-dot running";
    blockerStatus.textContent = job.lastMessage || "Blockierung läuft…";
    progressTextEl.textContent = "@" + (job.currentUsername || "?") + " · " + processed + " erledigt · " + remaining + " übrig";
    setRunningUi(true);
    return;
  }
  if (job.status === "done") {
    blockerDot.className = "status-dot done";
    blockerStatus.textContent = job.lastMessage || "Fertig";
    progressTextEl.textContent = processed + " Accounts verarbeitet";
    setRunningUi(false);
    return;
  }
  if (job.status === "stopped") {
    blockerDot.className = "status-dot stopped";
    blockerStatus.textContent = job.lastMessage || "Gestoppt";
    progressTextEl.textContent = processed + " Accounts verarbeitet";
    setRunningUi(false);
    return;
  }
  blockerDot.className = "status-dot idle";
  blockerStatus.textContent = "Bereit";
  progressTextEl.textContent = "";
  setRunningUi(false);
}

let listRead = 0;
async function refreshBlockList() {
  const readId = ++listRead;
  const platform = activePlatform;
  const list = await getPlatformBlockList(platform);
  if (readId === listRead && platform === activePlatform) renderBlockList(list);
}

let jobRead = 0;
async function refreshBlockerJob() {
  const readId = ++jobRead;
  const keys = Object.keys(PLATFORM_LABELS);
  const stored = await browser.storage.local.get(keys.map(platform => JOB_KEY_PREFIX + platform));
  if (readId !== jobRead) return;
  const job = stored[JOB_KEY_PREFIX + activePlatform];
  renderJob(job?.platform === activePlatform ? job : null);
  const running = keys.filter(platform => stored[JOB_KEY_PREFIX + platform]?.status === "running");
  platformJobs.hidden = running.length === 0;
  platformJobs.textContent = running.length ? "Aktiv: " + running.map(platform => PLATFORM_LABELS[platform]).join(", ") : "";
}

function updateLikerStatus(enabled) {
  likerDot.classList.toggle("on", enabled);
  likerDot.classList.toggle("off", !enabled);
  likerStatus.textContent = enabled ? "Aktiv auf TikTok" : "Deaktiviert";
}

function updateLikerDelay(seconds) {
  const f = Number.isInteger(seconds) ? seconds : seconds.toFixed(1);
  delayValueEl.textContent = f + " s";
  hintSecondsEl.textContent = f;
}

async function loadLikerSettings() {
  const stored = { ...LIKER_DEFAULTS, ...await browser.runtime.sendMessage({ type: "get-liker-settings" }) };
  enabledEl.checked = stored.enabled;
  delayEl.value = stored.delaySeconds;
  updateLikerDelay(stored.delaySeconds);
  updateLikerStatus(stored.enabled);
}

function saveLikerSettings(partial) {
  return browser.runtime.sendMessage({ type: "set-liker-settings", settings: partial });
}

function notifyLikerTabs() {
  browser.tabs.query({ url: "*://*.tiktok.com/*" }).then((tabs) => {
    for (const tab of tabs) {
      browser.tabs.sendMessage(tab.id, { type: "settings-updated" }).catch(() => {});
    }
  });
}

function syncPlatformUi() {
  document.body.dataset.platform = activePlatform;
  const isTikTok = activePlatform === "tiktok";
  const isInstagram = activePlatform === "instagram";
  instagramSubmenusEl.hidden = !isInstagram;
  tiktokSubmenusEl.hidden = !isTikTok;
  const showLiker = isTikTok && tiktokTab === "liker";
  const showMediaSorter = isInstagram && instagramTab === "media-sorter";
  panelLikerEl.hidden = !showLiker;
  panelMediaSorterEl.hidden = !showMediaSorter;
  panelBlockerEl.hidden = showLiker || showMediaSorter;
  if (likesAutoMarkSettingEl) likesAutoMarkSettingEl.hidden = !isInstagram;
  emptyListHintEl.textContent = EMPTY_LIST_COPY[activePlatform];
  footerNoteEl.textContent = showMediaSorter
    ? "Sortiert Profile lokal im Browser. Nach einem Update Instagram-Tabs neu laden."
    : FOOTER_COPY[activePlatform];
  if (fastModeHintEl) fastModeHintEl.textContent = FAST_MODE_HINT[activePlatform];
  refreshPermissionBanner();
}

async function refreshPermissionBanner() {
  const checkId = ++permissionCheckId;
  const platform = activePlatform;
  const [granted, probe] = await Promise.all([
    SocialMediaPermissions.isGranted(platform).catch(() => false),
    SocialMediaPermissions.probeOpenTabs(platform).catch(() => ({
      supported: false,
      tabCount: 0,
      responsive: 0,
    })),
  ]);
  if (checkId !== permissionCheckId || platform !== activePlatform) return;

  if (!granted) {
    permissionAction = "grant";
    permissionBannerEl.hidden = false;
    permissionCopyEl.textContent =
      PLATFORM_LABELS[platform] + "-Zugriff fehlt. Ohne Freigabe erscheinen die +-Buttons nicht.";
    permissionBtn.textContent = "Zugriff erlauben";
    return;
  }

  if (probe.supported && probe.tabCount > 0 && probe.responsive === 0) {
    await loadAutoRepairAttempts();
    if (checkId !== permissionCheckId || platform !== activePlatform) return;
    if (!autoRepairAttempts.has(platform)) {
      rememberAutoRepairAttempt(platform);
      await repairInactivePlatform(platform);
      return;
    }
    permissionAction = "reload";
    permissionBannerEl.hidden = false;
    permissionCopyEl.textContent =
      PLATFORM_LABELS[platform] + "-Script ist noch nicht aktiv. Repariere den offenen Tab.";
    permissionBtn.textContent = "Tab reparieren";
    return;
  }

  if (autoRepairAttempts.has(platform)) {
    autoRepairAttempts.delete(platform);
    browser.storage.local.set({ [AUTO_REPAIR_KEY]: Array.from(autoRepairAttempts) }).catch(() => {});
  }
  permissionBannerEl.hidden = true;
}

async function repairInactivePlatform(platform) {
  permissionAction = "reload";
  permissionBannerEl.hidden = false;
  permissionCopyEl.textContent = PLATFORM_LABELS[platform] + "-Script wird repariert…";
  permissionBtn.textContent = "Reparatur läuft";
  permissionBtn.disabled = true;

  try {
    const repaired = await SocialMediaPermissions.repairOpenTabs(platform);
    if (platform !== activePlatform) return false;
    if (repaired.tabCount === 0 || repaired.responsive > 0) {
      permissionBannerEl.hidden = true;
      return true;
    }

    if (repaired.error) {
      console.warn("[Social Media Toolkit] Content-script repair failed:", {
        error: repaired.error,
        injected: repaired.injected,
        tabCount: repaired.tabCount,
        responsive: repaired.responsive,
      });
    }
    permissionCopyEl.textContent =
      PLATFORM_LABELS[platform] +
      "-Script ist nach dem Neuladen noch nicht aktiv. Lade die " +
      PLATFORM_LABELS[platform] +
      "-Tabs einmal neu oder starte den Browser neu.";
    permissionBtn.textContent = "Erneut versuchen";
    return false;
  } finally {
    permissionBtn.disabled = false;
  }
}

permissionBtn.addEventListener("click", async () => {
  permissionBtn.disabled = true;
  try {
    if (permissionAction === "reload") {
      await repairInactivePlatform(activePlatform);
      return;
    }
    const granted = await SocialMediaPermissions.requestHostAccess(activePlatform);
    if (!granted) {
      const detail = SocialMediaPermissions.getLastRequestError?.() || "";
      if (detail) console.warn("[Social Media Toolkit] Permission request failed:", detail);
      permissionAction = "grant";
      permissionBannerEl.hidden = false;
      permissionCopyEl.textContent =
        PLATFORM_LABELS[activePlatform] +
        "-Zugriff wurde nicht erteilt. Öffne about:addons → Social Media Toolkit → Berechtigungen und erlaube " +
        PLATFORM_HOSTS[activePlatform] + ".";
      permissionBtn.textContent = "Erneut versuchen";
      return;
    }
    await refreshPermissionBanner();
  } catch (error) {
    console.warn("[Social Media Toolkit] Permission request failed:", error);
    permissionAction = "grant";
    permissionBannerEl.hidden = false;
    permissionCopyEl.textContent =
      PLATFORM_LABELS[activePlatform] +
      "-Freigabe konnte nicht angefordert werden. Öffne about:addons → Social Media Toolkit → Berechtigungen.";
    permissionBtn.textContent = "Erneut versuchen";
  } finally {
    permissionBtn.disabled = false;
  }
});

blockerDelayEl.addEventListener("input", () => {
  updateBlockerDelay(parseFloat(blockerDelayEl.value));
});

blockerFastModeEl.addEventListener("change", async () => {
  await browser.storage.local.set({ [FAST_MODE_KEY]: blockerFastModeEl.checked });
});

function syncCommentModerationUi() {
  if (!commentModerationEnabledEl || !commentModerationTermsEl) return;
  commentModerationTermsEl.hidden = !commentModerationEnabledEl.checked;
}

async function saveCommentModerationTerms() {
  if (!commentModerationTermsInputEl || !commentModerationTermsStatusEl) return;
  const raw = commentModerationTermsInputEl.value || "";
  const moderate = globalThis.SocialMediaCommentModeration;
  const terms = moderate?.parseTerms ? moderate.parseTerms(raw) : [];
  const current = await browser.storage.local.get({
    [COMMENT_MODERATION_KEY]: { enabled: commentModerationEnabledEl.checked, terms: [] },
  });
  const previous = current[COMMENT_MODERATION_KEY] || {};
  await browser.storage.local.set({
    [COMMENT_MODERATION_KEY]: { enabled: commentModerationEnabledEl.checked, terms },
  });
  void previous;
  commentModerationTermsStatusEl.textContent = terms.length
    ? terms.length + " eigene Wörter gespeichert."
    : "Gespeichert. Nur die eingebauten Regeln sind aktiv.";
}

async function saveCommentModerationEnabled() {
  const enabled = commentModerationEnabledEl.checked;
  syncCommentModerationUi();
  await browser.storage.local.set({
    [COMMENT_MODERATION_KEY]: {
      enabled,
      terms: commentModerationTermsInputEl ? commentModerationTermsInputEl.value.split(/\n/) : [],
    },
  });
}

commentModerationEnabledEl?.addEventListener("change", () => {
  void saveCommentModerationEnabled();
});
commentModerationSaveBtn?.addEventListener("click", () => {
  void saveCommentModerationTerms();
});
likesAutoMarkEnabledEl?.addEventListener("change", async () => {
  try {
    await browser.runtime.sendMessage({ type: "set-likes-auto-mark", enabled: likesAutoMarkEnabledEl.checked });
  } catch {
    await loadLikesAutoMarkSetting();
    blockerStatus.textContent = "Likes-Einstellung konnte nicht gespeichert werden.";
  }
});

clearBtn.addEventListener("click", async () => {
  await clearBlockList();
});

async function startModerationFromPopup(retryUsername = null) {
  const platform = activePlatform;
  const initiatingTab = browser.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0] || null).catch(() => null);

  const usernames = await getPlatformBlockList(platform);
  if (platform !== activePlatform) return;
  if (!usernames.length) {
    blockerDot.className = "status-dot stopped";
    blockerStatus.textContent = "Blockliste ist leer.";
    progressTextEl.textContent = "";
    return;
  }

  // Starting a job never asks for new access. Only the dedicated
  // permission button can request access, from its own user gesture.
  const granted = await SocialMediaPermissions.isGranted(platform);
  if (platform !== activePlatform) return;
  if (!granted) {
    blockerDot.className = "status-dot stopped";
    blockerStatus.textContent = "Kein Zugriff auf " + PLATFORM_HOSTS[platform] + ".";
    progressTextEl.textContent = "";
    await refreshPermissionBanner();
    return;
  }

  const delayMs = Math.round(parseFloat(blockerDelayEl.value) * 1000);
  try {
    const source = await initiatingTab;
    if (platform !== activePlatform) return;
    if (!Number.isInteger(source?.id)) throw new Error("Kein aktiver Start-Tab verfügbar.");
    const message = typeof retryUsername === "string"
      ? {type:"retry-job-account",platform,username:retryUsername,delayMs,initiatingTabId:source.id}
      : {type:"start-job",platform,usernames,delayMs,initiatingTabId:source.id};
    await browser.runtime.sendMessage(message);
    await refreshBlockerJob();
  } catch (error) {
    blockerDot.className = "status-dot stopped";
    blockerStatus.textContent = error.message || "Start fehlgeschlagen";
  }
}

startBtn.addEventListener("click", startModerationFromPopup);

stopBtn.addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "stop-job", platform: activePlatform });
  await refreshBlockerJob();
});

startAllBtn.addEventListener("click", async () => {
  startAllBtn.disabled = true;
  batchStatus.textContent = "";
  batchResults.replaceChildren();
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    const results = await browser.runtime.sendMessage({
      type: "start-all-jobs",
      initiatingTabId: tab?.id,
      delayMs: Math.round(parseFloat(blockerDelayEl.value) * 1000)
    });
    batchStatus.textContent = results.length ? "Start je Plattform:" : "Alle Blocklisten sind leer.";
    for (const result of results) {
      const row = document.createElement("li");
      const status = result.status === "started" ? "gestartet" :
        result.status === "running" ? "läuft bereits" : result.reason;
      row.textContent = PLATFORM_LABELS[result.platform] + ": " + status;
      batchResults.append(row);
    }
    await refreshBlockerJob();
  } catch (error) {
    batchStatus.textContent = error.message || "Start fehlgeschlagen.";
  } finally {
    startAllBtn.disabled = false;
  }
});

enabledEl.addEventListener("change", async () => {
  const enabled = enabledEl.checked;
  await saveLikerSettings({ enabled });
  updateLikerStatus(enabled);
  notifyLikerTabs();
});

delayEl.addEventListener("input", () => {
  updateLikerDelay(parseFloat(delayEl.value));
});

delayEl.addEventListener("change", async () => {
  const delaySeconds = parseFloat(delayEl.value);
  await saveLikerSettings({ delaySeconds });
  notifyLikerTabs();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[BLOCK_LIST_KEY]) {
    listRead++;
    renderBlockList(platformUsernames(changes[BLOCK_LIST_KEY].newValue, activePlatform));
  }
  if (changes[LIKES_AUTO_MARK_KEY] && likesAutoMarkEnabledEl) {
    likesAutoMarkEnabledEl.checked = changes[LIKES_AUTO_MARK_KEY].newValue === true;
  }
  if (Object.keys(changes).some(key => key.startsWith(JOB_KEY_PREFIX))) {
    void refreshBlockerJob();
  }
});

function setActivePlatform(platform, options = {}) {
  const next = PLATFORM_LABELS[platform] ? platform : "instagram";
  const persist = options.persist !== false;
  activePlatform = next;
  document.querySelectorAll(".platform-btn").forEach((button) => {
    const isActive = button.dataset.platform === next;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
  syncPlatformUi();
  const listReady = refreshBlockList();
  const jobReady = refreshBlockerJob();
  if (persist) {
    browser.storage.local.set({ [POPUP_PLATFORM_KEY]: next }).catch(() => {});
  }
  return Promise.all([listReady, jobReady]);
}

document.querySelectorAll(".platform-btn").forEach((btn) => {
  btn.addEventListener("click", () => setActivePlatform(btn.dataset.platform));
});

document.querySelectorAll(".instagram-submenu-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    instagramTab = btn.dataset.tab;
    document.querySelectorAll(".instagram-submenu-btn").forEach((item) => {
      item.classList.toggle("active", item === btn);
      item.setAttribute("aria-pressed", String(item === btn));
    });
    syncPlatformUi();
  });
});

document.querySelectorAll("#tiktok-submenus .submenu-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    tiktokTab = btn.dataset.tab;
    document.querySelectorAll(".submenu-btn").forEach((b) => b.classList.toggle("active", b === btn));
    syncPlatformUi();
  });
});

async function loadBlockerSettings() {
  const stored = await browser.storage.local.get(BLOCKER_DEFAULTS);
  blockerFastModeEl.checked = stored[FAST_MODE_KEY] !== false;
  return stored;
}

async function loadCommentModerationSettings() {
  const stored = await browser.storage.local.get({
    [COMMENT_MODERATION_KEY]: { enabled: false, terms: [] },
  });
  const raw = stored[COMMENT_MODERATION_KEY] || {};
  const moderate = globalThis.SocialMediaCommentModeration;
  const settings = moderate?.parseSettings
    ? moderate.parseSettings(raw)
    : { enabled: raw.enabled === true, terms: Array.isArray(raw.terms) ? raw.terms : [] };
  if (commentModerationEnabledEl) commentModerationEnabledEl.checked = settings.enabled === true;
  if (commentModerationTermsInputEl) {
    commentModerationTermsInputEl.value = (settings.terms || []).join("\n");
  }
  if (commentModerationTermsStatusEl) {
    commentModerationTermsStatusEl.textContent = settings.terms?.length
      ? settings.terms.length + " eigene Wörter gespeichert."
      : "Bis zu 200 Wörter. Leer lassen für nur die eingebauten Regeln.";
  }
  syncCommentModerationUi();
  return settings;
}

async function loadLikesAutoMarkSetting() {
  const stored = await browser.storage.local.get({ [LIKES_AUTO_MARK_KEY]: false });
  if (likesAutoMarkEnabledEl) likesAutoMarkEnabledEl.checked = stored[LIKES_AUTO_MARK_KEY] === true;
  return likesAutoMarkEnabledEl?.checked === true;
}

function detectCurrentTabPlatform() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 700);
    try {
      browser.tabs
        .query({ active: true, currentWindow: true })
        .then((tabs) => {
          const url = tabs && tabs[0] ? tabs[0].url : "";
          finish(globalThis.SocialMediaPlatforms?.forUrl(url) || null);
        })
        .catch(() => finish(null));
    } catch {
      finish(null);
    }
  });
}

function withPopupTimeout(promise, timeoutMs, fallback) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), timeoutMs)),
  ]);
}

// The popup follows the visible tab when it belongs to a supported site.
// Otherwise it restores the last platform the user looked at.
async function initializePlatform() {
  try {
    let stored = {};
    try {
      stored = await withPopupTimeout(
        browser.storage.local.get(POPUP_PLATFORM_KEY).catch(() => ({})),
        600,
        {}
      );
    } catch {}
    const remembered = PLATFORM_LABELS[stored[POPUP_PLATFORM_KEY]]
      ? stored[POPUP_PLATFORM_KEY]
      : "instagram";
    const detected = await detectCurrentTabPlatform();
    await setActivePlatform(detected || remembered, { persist: Boolean(detected) });
  } finally {
    document.body.classList.add("ui-ready");
  }
}

syncPlatformUi();
updateBlockerDelay(parseFloat(blockerDelayEl.value));
loadLikerSettings();
loadBlockerSettings();
loadCommentModerationSettings();
loadLikesAutoMarkSetting();
initializePlatform();


// Instagram Media Sorter settings share this extension's local storage after
// the merge. The old standalone extension has a separate storage namespace.
const MEDIA_SORTER_KEY = "instagramMediaSorterSettings";
const MEDIA_SORTER_DEFAULTS = { enabled: true, filter: "all", sort: "newest" };
const mediaSorterEnabled = document.getElementById("media-sorter-enabled");
const mediaSorterFilter = document.getElementById("media-sorter-filter");
const mediaSorterSort = document.getElementById("media-sorter-sort");
const mediaSorterReset = document.getElementById("media-sorter-reset");
const mediaSorterImport = document.getElementById("media-sorter-import");
const mediaSorterImportJson = document.getElementById("media-sorter-import-json");
const mediaSorterImportStatus = document.getElementById("media-sorter-import-status");

function normalizeMediaSorterSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  return {
    enabled: source.enabled !== false,
    filter: source.filter === "carousel" ? "photo" :
      (["all", "photo", "video"].includes(source.filter) ? source.filter : "all"),
    sort: ["newest", "oldest", "likes", "comments", "views"].includes(source.sort) ? source.sort : "newest"
  };
}

function parseLegacyMediaSorterSettings(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Ungültiges JSON. Bitte den vollständigen Einstellungswert kopieren.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Die Einstellungen müssen ein JSON-Objekt sein.");
  }
  const raw = Object.prototype.hasOwnProperty.call(parsed, MEDIA_SORTER_KEY)
    ? parsed[MEDIA_SORTER_KEY] : parsed;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Keine gültigen Sorter-Einstellungen gefunden.");
  }
  const present = ["enabled", "filter", "sort"].filter((key) =>
    Object.prototype.hasOwnProperty.call(raw, key));
  if (present.length === 0) {
    throw new Error("Keine Sorter-Einstellungen gefunden (enabled, filter, sort).");
  }
  if (present.includes("enabled") && typeof raw.enabled !== "boolean") {
    throw new Error("enabled muss true oder false sein.");
  }
  if (present.includes("filter") && !["all", "photo", "video", "carousel"].includes(raw.filter)) {
    throw new Error("Unbekannter Medientyp: nur all, photo, video oder carousel.");
  }
  if (present.includes("sort") && !["newest", "oldest", "likes", "comments", "views"].includes(raw.sort)) {
    throw new Error("Unbekannte Sortierung: newest, oldest, likes, comments oder views.");
  }
  // Only whitelisted fields are persisted. Arbitrary imported JSON is ignored.
  return normalizeMediaSorterSettings(raw);
}

function renderMediaSorterSettings(settings) {
  mediaSorterEnabled.checked = settings.enabled;
  mediaSorterFilter.value = settings.filter;
  mediaSorterSort.value = settings.sort;
}

async function loadMediaSorterSettings() {
  const stored = await browser.storage.local.get(MEDIA_SORTER_KEY);
  renderMediaSorterSettings(normalizeMediaSorterSettings(stored[MEDIA_SORTER_KEY]));
}

// Serialize edits so rapid changes to filter and sort do not overwrite each other.
let mediaSorterWrite = Promise.resolve();
function updateMediaSorterSettings(field, value) {
  mediaSorterWrite = mediaSorterWrite.catch(() => {}).then(async () => {
    const stored = await browser.storage.local.get(MEDIA_SORTER_KEY);
    const next = normalizeMediaSorterSettings(stored[MEDIA_SORTER_KEY]);
    next[field] = value;
    await browser.storage.local.set({ [MEDIA_SORTER_KEY]: next });
  });
  return mediaSorterWrite;
}

mediaSorterEnabled.addEventListener("change", () =>
  updateMediaSorterSettings("enabled", mediaSorterEnabled.checked));
mediaSorterFilter.addEventListener("change", () =>
  updateMediaSorterSettings("filter", mediaSorterFilter.value));
mediaSorterSort.addEventListener("change", () =>
  updateMediaSorterSettings("sort", mediaSorterSort.value));
mediaSorterReset.addEventListener("click", () => {
  mediaSorterWrite = mediaSorterWrite.catch(() => {}).then(async () => {
    await browser.storage.local.remove(MEDIA_SORTER_KEY);
    renderMediaSorterSettings({ ...MEDIA_SORTER_DEFAULTS });
    mediaSorterImportStatus.textContent = "Sortierer auf Standardwerte zurückgesetzt.";
  }).catch(() => {
    mediaSorterImportStatus.textContent = "Zurücksetzen fehlgeschlagen.";
  });
});
mediaSorterImport.addEventListener("click", () => {
  let imported;
  try {
    imported = parseLegacyMediaSorterSettings(mediaSorterImportJson.value.trim());
  } catch (error) {
    mediaSorterImportStatus.textContent = error.message;
    return;
  }
  mediaSorterImport.disabled = true;
  mediaSorterImportStatus.textContent = "Importiere Einstellungen …";
  mediaSorterWrite = mediaSorterWrite.catch(() => {}).then(async () => {
    await browser.storage.local.set({ [MEDIA_SORTER_KEY]: imported });
    renderMediaSorterSettings(imported);
    mediaSorterImportStatus.textContent = "Einstellungen erfolgreich übernommen.";
    mediaSorterImportJson.value = "";
  }).catch(() => {
    mediaSorterImportStatus.textContent = "Import fehlgeschlagen. Bitte erneut versuchen.";
  }).finally(() => {
    mediaSorterImport.disabled = false;
  });
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[MEDIA_SORTER_KEY]) {
    renderMediaSorterSettings(normalizeMediaSorterSettings(changes[MEDIA_SORTER_KEY].newValue));
  }
});
loadMediaSorterSettings().catch(console.error);

{
  const area = document.getElementById("post-bookmarks");
  const enabled = document.getElementById("bookmarks-enabled");
  const form = document.getElementById("bookmark-form");
  const note = document.getElementById("bookmark-note");
  const list = document.getElementById("bookmark-list");
  const status = document.getElementById("bookmark-status");
  const send = (operation, rest = {}) => browser.runtime.sendMessage({type:"post-bookmarks",operation,...rest});
  function render(state) {
    enabled.checked = state.enabled;
    form.hidden = !state.enabled;
    list.replaceChildren(...state.links.map(entry => {
      const row = document.createElement("li");
      const link = document.createElement("a");
      link.href = entry.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = entry.note || entry.url;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Entfernen";
      remove.addEventListener("click", () => void run(() => send("remove",{url:entry.url})));
      row.append(link, " ", remove);
      return row;
    }));
  }
  async function run(action) {
    status.textContent = "";
    try { render(await action()); }
    catch (error) { status.textContent = error.message || "Merkliste nicht verfügbar."; }
  }
  area?.addEventListener("toggle", () => { if (area.open) void run(() => send("read")); });
  enabled?.addEventListener("change", () => void run(() => send("enable",{enabled:enabled.checked})));
  form?.addEventListener("submit", event => {
    event.preventDefault();
    void run(async () => {
      const [tab] = await browser.tabs.query({active:true,currentWindow:true});
      const result = await send("save",{url:tab?.url,note:note.value});
      note.value = "";
      status.textContent = "Beitrag gemerkt.";
      return result;
    });
  });
}

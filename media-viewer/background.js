"use strict";
(() => {
"use strict";

const VIEWER_PATH = "media-viewer/viewer/viewer.html";
const REQUEST_TIMEOUT_MS = 15000;
const STREAM_BUFFER_LIMIT_BYTES = 16 * 1024 * 1024;
// Instagram's mobile profile endpoints reject desktop User-Agents. Rewrite
// only these small profile-info requests; ordinary page/media traffic stays
// untouched.
const INSTAGRAM_MOBILE_PROFILE_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 316.0.0.0.0 Android";
const INSTAGRAM_PROFILE_REQUEST_PATTERN =
  /^https:\/\/(?:i\.)?instagram\.com\/api\/v1\/users\/(?:web_profile_info|\d+\/info)\//i;

let headerSites = [];
if (browser.webRequest?.onBeforeSendHeaders) {
  browser.webRequest.onBeforeSendHeaders.addListener((details) => {
    if (details.method !== "GET" || !INSTAGRAM_PROFILE_REQUEST_PATTERN.test(details.url) ||
        !headerSites.some(site => site.host === "instagram.com" || site.host.endsWith(".instagram.com"))) {
      return undefined;
    }

    const requestHeaders = details.requestHeaders || [];
    const userAgent = requestHeaders.find((header) => header.name.toLowerCase() === "user-agent");
    if (userAgent) {
      userAgent.value = INSTAGRAM_MOBILE_PROFILE_UA;
    } else {
      requestHeaders.push({ name: "User-Agent", value: INSTAGRAM_MOBILE_PROFILE_UA });
    }
    return { requestHeaders };
  }, {
    urls: ["https://instagram.com/api/v1/users/*", "https://i.instagram.com/api/v1/users/*"]
  }, ["blocking", "requestHeaders"]);
}
const pendingRequests = new Map();
let requestSequence = 0;

function normalizeBytes(value) {
  if (value instanceof ArrayBuffer
    || Object.prototype.toString.call(value) === "[object ArrayBuffer]") {
    return value;
  }

  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }

  return null;
}

function createRequestId() {
  requestSequence += 1;
  return `${Date.now().toString(36)}-${requestSequence.toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function forgetRequest(requestId) {
  const request = pendingRequests.get(requestId);
  if (!request) {
    return;
  }

  clearTimeout(request.timer);
  request.queuedMessages?.splice(0);
  request.queuedBytes = 0;
  pendingRequests.delete(requestId);
}

function cancelSourceStream(request, error) {
  if (request.mode !== "stream" || typeof request.sourceTabId !== "number") {
    return;
  }

  void browser.tabs.sendMessage(request.sourceTabId, {
    type: "cancelBlobMediaStream",
    sourceRequestId: request.sourceRequestId,
    error: error instanceof Error ? error.message : "The viewer could not receive the video"
  }).catch(() => undefined);
}

function failRequest(requestId, error) {
  const request = pendingRequests.get(requestId);
  if (!request) {
    return;
  }

  if (request.mode === "stream") {
    request.failed = true;
    forgetRequest(requestId);
    if (request.viewerReady && typeof request.tabId === "number") {
      void browser.tabs.sendMessage(request.tabId, {
        type: "blobMediaStreamError", requestId,
        error: error instanceof Error ? error.message : "The video stream failed"
      }).catch(() => {});
    }
    cancelSourceStream(request, error);
    return;
  }

  forgetRequest(requestId);
  request.rejectReady(error);
}

function viewerUrl(requestId) {
  return `${browser.runtime.getURL(VIEWER_PATH)}?request=${encodeURIComponent(requestId)}`;
}

const galleries = new Map();

function registerGallery(message, sender) {
  if (!Number.isInteger(sender.tab?.id) || !Number.isInteger(sender.frameId) ||
      !Number.isInteger(message.count) || message.count < 1 || message.count > 100) return undefined;
  for (const [id, entry] of galleries) {
    if (entry.source === sender.tab.id && entry.frame === sender.frameId) galleries.delete(id);
  }
  if (galleries.size >= 24) galleries.delete(galleries.keys().next().value);
  const id = createRequestId();
  galleries.set(id, {id, source:sender.tab.id, frame:sender.frameId, sourceUrl:sender.url,
    count:message.count, viewer:null, index:0, expected:0});
  return Promise.resolve({id});
}

function navigateGallery(message, sender) {
  const entry = galleries.get(message.id);
  if (!entry || entry.viewer !== sender.tab?.id || sender.frameId !== 0 ||
      !sender.url?.startsWith(browser.runtime.getURL(VIEWER_PATH) + "?") ||
      entry.expected !== null || ![-1,1].includes(message.direction)) {
    return Promise.resolve({opened:false,error:"Gallery navigation is unavailable."});
  }
  const index = entry.index + message.direction;
  if (index < 0 || index >= entry.count) return Promise.resolve({opened:false,error:"No more items."});
  entry.expected = index;
  return browser.tabs.sendMessage(entry.source,{type:"readGalleryItem",id:entry.id,index},{frameId:entry.frame})
    .catch(() => ({opened:false,error:"The source is no longer available."}))
    .finally(() => { if (entry.expected === index) entry.expected = null; });
}

function openViewer(message, sender) {
  const gallery = message.gallery ? galleries.get(message.gallery.id) : null;
  if (message.gallery && (!gallery || gallery.source !== sender.tab?.id ||
      gallery.frame !== sender.frameId || gallery.sourceUrl !== sender.url ||
      gallery.expected !== message.gallery.index)) {
    return Promise.reject(new Error("Gallery request expired"));
  }
  const bytes = normalizeBytes(message.bytes);
  const srcUrl = typeof message.srcUrl === "string" ? message.srcUrl.trim() : "";
  const srcUrls = Array.isArray(message.srcUrls)
    ? message.srcUrls.filter((url) => typeof url === "string" && url)
    : [];
  const urlMode = !bytes && srcUrl !== "";
  if ((!bytes && !urlMode) || typeof sender.tab?.id !== "number") {
    return Promise.reject(new Error("Invalid blob media payload"));
  }

  const requestId = createRequestId();
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const request = {
    mode: urlMode ? "url" : "buffer",
    bytes: urlMode ? null : bytes,
    srcUrl,
    srcUrls,
    kind: message.kind === "video" ? "video" : "image",
    mimeType: typeof message.mimeType === "string" ? message.mimeType : "",
    audioBytes: normalizeBytes(message.audioBytes),
    audioMimeType: typeof message.audioMimeType === "string" ? message.audioMimeType : "",
    sourceTabId: sender.tab.id,
    platform: globalThis.SocialMediaPlatforms?.forUrl(sender.url ?? sender.tab.url) ?? null,
    gallery: gallery ? {id:gallery.id,index:message.gallery.index,count:gallery.count} : null,
    tabId: gallery?.viewer ?? null,
    timer: setTimeout(() => failRequest(requestId, new Error("Viewer request timed out")), REQUEST_TIMEOUT_MS),
    readyPromise,
    rejectReady,
    resolveReady
  };
  pendingRequests.set(requestId, request);

  const tabPromise = request.tabId === null
    ? browser.tabs.create({active:true,openerTabId:sender.tab.id,url:viewerUrl(requestId)})
    : browser.tabs.update(request.tabId,{url:viewerUrl(requestId)});
  return tabPromise.then((tab) => {
    request.tabId = tab?.id ?? null;
    if (gallery) gallery.viewer = request.tabId;
    return request.readyPromise.then(() => ({ opened: true, requestId }));
  }, (error) => {
    failRequest(requestId, error);
    throw error;
  });
}

function openStreamViewer(message, sender) {
  if (message.kind !== "video"
    || typeof message.sourceRequestId !== "string"
    || typeof sender.tab?.id !== "number") {
    return Promise.reject(new Error("Invalid blob media stream payload"));
  }

  const requestId = createRequestId();
  const request = {
    requestId,
    mode: "stream",
    kind: "video",
    mimeType: typeof message.mimeType === "string" ? message.mimeType : "",
    sourceTabId: sender.tab.id,
    platform: globalThis.SocialMediaPlatforms?.forUrl(sender.url ?? sender.tab.url) ?? null,
    sourceRequestId: message.sourceRequestId,
    tabId: null,
    timer: setTimeout(() => failRequest(requestId, new Error("Streaming viewer request timed out")), REQUEST_TIMEOUT_MS),
    viewerReady: false,
    queuedMessages: [],
    queuedBytes: 0,
    deliveryBytes: 0,
    delivery: Promise.resolve(),
    ended: false,
    failed: false
  };
  pendingRequests.set(requestId, request);

  return browser.tabs.create({
    active: true,
    openerTabId: sender.tab.id,
    url: viewerUrl(requestId)
  }).then((tab) => {
    request.tabId = tab?.id ?? null;
    return { opened: true, requestId };
  }, (error) => {
    failRequest(requestId, error);
    throw error;
  });
}

function isExpectedViewerTab(request, sender) {
  return typeof request.tabId !== "number" || request.tabId === sender.tab?.id;
}

function isExpectedSourceTab(request, sender) {
  return request.sourceTabId === sender.tab?.id;
}

function scheduleStreamCleanup(request) {
  if (!request.ended || !request.viewerReady || request.failed) {
    return;
  }

  void request.delivery.then(() => {
    if (pendingRequests.get(request.requestId) === request && !request.failed) {
      forgetRequest(request.requestId);
    }
  });
}

function enqueueStreamMessage(request, message) {
  if (request.failed) {
    return;
  }

  if (!request.viewerReady) {
    const bytes = normalizeBytes(message.bytes);
    const byteLength = bytes?.byteLength || 0;
    if (request.queuedBytes + byteLength > STREAM_BUFFER_LIMIT_BYTES) {
      failRequest(request.requestId, new Error("The video stream buffer is full"));
      return;
    }
    request.queuedMessages.push({ ...message, bytes });
    request.queuedBytes += byteLength;
    return;
  }

  const byteLength = normalizeBytes(message.bytes)?.byteLength || 0;
  if (request.deliveryBytes + byteLength > STREAM_BUFFER_LIMIT_BYTES) {
    failRequest(request.requestId, new Error("The video stream buffer is full"));
    return;
  }
  request.deliveryBytes += byteLength;
  request.delivery = request.delivery
    .then(() => {
      if (request.failed) {
        return undefined;
      }
      return browser.tabs.sendMessage(request.tabId, message);
    })
    .catch((error) => {
      failRequest(request.requestId, error);
    }).finally(() => { request.deliveryBytes = Math.max(0, request.deliveryBytes - byteLength); });
}

function getStreamRequest(message, sender) {
  const request = pendingRequests.get(message.requestId);
  if (!request || request.mode !== "stream" || !isExpectedSourceTab(request, sender)) {
    return null;
  }

  return request;
}

function handleViewerReady(message, sender) {
  const request = pendingRequests.get(message.requestId);
  if (!request || !isExpectedViewerTab(request, sender) ||
      (request.gallery && (!sender.url?.startsWith(browser.runtime.getURL(VIEWER_PATH) + "?") || sender.frameId !== 0))) {
    return Promise.reject(new Error("Viewer request expired"));
  }

  if (request.mode === "stream") {
    clearTimeout(request.timer);
    request.timer = 0;
    request.viewerReady = true;
    const queuedMessages = request.queuedMessages.splice(0);
    request.queuedBytes = 0;
    queuedMessages.forEach((queuedMessage) => enqueueStreamMessage(request, queuedMessage));
    scheduleStreamCleanup(request);
    return Promise.resolve({
      stream: true,
      platform: request.platform,
      kind: request.kind,
      mimeType: request.mimeType
    });
  }

  const payload = request.mode === "url"
    ? {
      srcUrl: request.srcUrl,
      srcUrls: request.srcUrls,
      kind: "image"
    }
    : {
      bytes: request.bytes,
      kind: request.kind,
      mimeType: request.mimeType,
      audioBytes: request.audioBytes || null,
      audioMimeType: request.audioMimeType || ""
    };
  if (request.gallery) {
    const entry = galleries.get(request.gallery.id);
    if (entry && entry.expected === request.gallery.index) {
      entry.viewer = sender.tab.id;
      entry.index = request.gallery.index;
      entry.expected = null;
      payload.gallery = request.gallery;
    }
  }
  payload.platform = request.platform;
  request.resolveReady(payload);
  forgetRequest(message.requestId);
  return Promise.resolve(payload);
}

function handleStreamChunk(message, sender) {
  const request = getStreamRequest(message, sender);
  const bytes = normalizeBytes(message.bytes);
  if (!request || !bytes) {
    return Promise.reject(new Error("Invalid blob media stream chunk"));
  }

  enqueueStreamMessage(request, {
    type: "blobMediaStreamChunk",
    requestId: message.requestId,
    bytes
  });
  if (request.failed) return Promise.reject(new Error("The video stream buffer is full"));
  return Promise.resolve({ accepted: true });
}

function handleStreamEnd(message, sender) {
  const request = getStreamRequest(message, sender);
  if (!request) {
    return Promise.reject(new Error("Streaming viewer request expired"));
  }

  request.ended = true;
  enqueueStreamMessage(request, {
    type: "blobMediaStreamEnd",
    requestId: message.requestId
  });
  scheduleStreamCleanup(request);
  return Promise.resolve({ accepted: true });
}

function handleStreamError(message, sender) {
  const request = getStreamRequest(message, sender);
  if (!request) {
    return Promise.reject(new Error("Streaming viewer request expired"));
  }

  request.ended = true;
  enqueueStreamMessage(request, {
    type: "blobMediaStreamError",
    requestId: message.requestId,
    error: typeof message.error === "string" ? message.error : "The page could not stream this video"
  });
  scheduleStreamCleanup(request);
  return Promise.resolve({ accepted: true });
}

function handleViewerStreamError(message, sender) {
  const request = pendingRequests.get(message.requestId);
  if (!request || request.mode !== "stream" || !isExpectedViewerTab(request, sender)) {
    return Promise.reject(new Error("Streaming viewer request expired"));
  }

  const error = new Error(typeof message.error === "string"
    ? message.error
    : "The viewer could not play the video stream");
  request.failed = true;
  forgetRequest(message.requestId);
  cancelSourceStream(request, error);
  return Promise.resolve({ cancelled: true });
}

const tiktokDownloads = new Map();
function tiktokDownloadUrl(raw) {
  try {
    if (typeof raw !== "string" || raw.length > 16384) return null;
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port ||
        !/^v\d+-webapp-prime\.tiktok\.com$/i.test(u.hostname) ||
        !/^\/video\/tos\/[a-z0-9/-]+\/?$/i.test(u.pathname) ||
        u.searchParams.get("mime_type") !== "video_mp4") return null;
    return u;
  } catch { return null; }
}
async function downloadTikTokRendition(message, sender) {
  const tabId = sender?.tab?.id, host = webHost(sender?.url);
  const url = tiktokDownloadUrl(message.url);
  if (!url || !Number.isInteger(tabId) || sender.frameId !== 0 || !isTikTokHost(host) ||
      webHost(sender.tab.url) !== host ||
      !BlobViewerSites.isEnabled(host, await loadEnabledSites(), await loadAllSites(), await loadExcludedSites())) {
    return {ok:false, reason:"background request not permitted"};
  }
  if (!await browser.permissions.contains({origins:[url.origin + "/*"]})) return {ok:false,reason:"CDN host permission unavailable"};
  if (tiktokDownloads.has(tabId) || tiktokDownloads.size >= 2) return {ok:false,reason:"background downloader busy"};
  const controller = new AbortController();
  const request = {controller, id:message.requestId};
  tiktokDownloads.set(tabId, request);
  const limit = 128 * 1024 * 1024;
  const timer = setTimeout(() => controller.abort(), Math.min(12000,Math.max(1000,Number(message.timeout)||12000)));
  try {
    const response = await fetch(url.href, {signal:controller.signal,credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
    if (!response.ok) return {ok:false,reason:`HTTP ${response.status}`};
    if (response.status !== 200 || response.headers.get("content-range") || !response.body) return {ok:false,reason:"incomplete response"};
    if (Number(response.headers.get("content-length")) > limit) return {ok:false,reason:"response exceeds limit"};
    const mimeType = (response.headers.get("content-type") || "").split(";")[0];
    if (!/^(video\/mp4|application\/octet-stream)$/i.test(mimeType)) return {ok:false,reason:"unexpected response type"};
    const reader = response.body.getReader(), chunks = [];
    let size = 0;
    try {
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) return {ok:false,reason:"response exceeds limit"};
        chunks.push(value);
      }
    } finally { void reader.cancel().catch(() => {}); }
    if (controller.signal.aborted) return {ok:false,reason:"background download cancelled"};
    return {ok:true,bytes:await new Blob(chunks).arrayBuffer(),mimeType};
  } catch (error) {
    return {ok:false,reason:controller.signal.aborted?"background timeout/cancelled":"background network failure"};
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (tiktokDownloads.get(tabId) === request) tiktokDownloads.delete(tabId);
  }
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "registerBlobGallery") return registerGallery(message,sender);
  if (message?.type === "navigateBlobGallery") return navigateGallery(message,sender);
  if (message?.type === "blobViewerTikTokDownload") return downloadTikTokRendition(message,sender);
  if (message?.type === "blobViewerTikTokCancelDownload") {
    const request = tiktokDownloads.get(sender?.tab?.id);
    if (request?.id === message.requestId && sender?.frameId === 0 && isTikTokHost(webHost(sender?.url))) request.controller.abort();
    return Promise.resolve({ok:true});
  }

  if (message?.type === "openBlobMedia" || message?.type === "openPlainImage") {
    return openViewer(message, sender);
  }

  if (message?.type === "openBlobMediaStream") {
    return openStreamViewer(message, sender);
  }

  if (message?.type === "viewerReady") {
    return handleViewerReady(message, sender);
  }

  if (message?.type === "blobMediaStreamChunk") {
    return handleStreamChunk(message, sender);
  }

  if (message?.type === "blobMediaStreamEnd") {
    return handleStreamEnd(message, sender);
  }

  if (message?.type === "blobMediaStreamError") {
    return handleStreamError(message, sender);
  }

  if (message?.type === "viewerStreamError") {
    return handleViewerStreamError(message, sender);
  }

  if (message?.type === "blobViewerEnsureTikTokBridge") {
    return ensureTikTokBridge(sender);
  }

  if (message?.type === "blobViewerSitesChanged") {
    return syncRegisteredScripts().then(async () => {
      if (typeof message.tabId === "number" && message.inject) {
        await injectIntoTab(message.tabId);
      }
      return { ok: true };
    });
  }

  return undefined;
});

const ISOLATED_SCRIPT_ID = "blob-viewer-isolated";
const MAIN_SCRIPT_ID = "blob-viewer-main";
const TIKTOK_PATTERNS = ["*://tiktok.com/*", "*://*.tiktok.com/*"];
const TIKTOK_EARLY_KEY = "viewerTikTokEarlyTracing";
const isTikTokHost = host => /(^|\.)tiktok\.com$/i.test(host || "");
const mainBridgeFiles = [
  "media-viewer/lib/instagram-media-versions.js",
  "media-viewer/bridge/page-bridge.js"
];

function webHost(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : ""; }
  catch { return ""; }
}

const earlyBridgeFiles = ["media-viewer/bridge/tiktok-early-opt-in.js", ...mainBridgeFiles];
// Filter positive matches as well as excluding TikTok for defense in depth.
function isTikTokPattern(pattern) {
  const host = pattern.split("://")[1]?.split("/")[0]?.replace(/^\*\./, "");
  return isTikTokHost(host);
}

async function ensureTikTokBridge(sender) {
  const host = webHost(sender?.url);
  const allSites = await loadAllSites();
  if (!isTikTokHost(host) || sender?.frameId !== 0 || !Number.isInteger(sender?.tab?.id) ||
      webHost(sender.tab.url) !== host ||
      !BlobViewerSites.isEnabled(host, await loadEnabledSites(), allSites, await loadExcludedSites())) {
    throw new Error("Viewer bridge is not enabled for this document");
  }
  // Use the extension scripting API instead of relying on page CSP allowing blob scripts.
  await browser.scripting.executeScript({
    target: { tabId: sender.tab.id, frameIds: [0] },
    files: mainBridgeFiles, world: "MAIN"
  });
  return { ok: true };
}

async function tiktokEarlyTracing() {
  const stored = await browser.storage.local.get(TIKTOK_EARLY_KEY);
  return stored[TIKTOK_EARLY_KEY] === true;
}

async function loadEnabledSites() {
  try {
    const stored = await browser.storage.local.get(BlobViewerSites.STORAGE_KEY);
    return BlobViewerSites.normalizeSites(stored[BlobViewerSites.STORAGE_KEY]);
  } catch {
    return [];
  }
}

async function loadAllSites() {
  try {
    const stored = await browser.storage.local.get(BlobViewerSites.ALL_SITES_KEY);
    return stored[BlobViewerSites.ALL_SITES_KEY] === true;
  } catch {
    return false;
  }
}

async function loadExcludedSites() {
  try {
    const stored = await browser.storage.local.get(BlobViewerSites.EXCLUDED_SITES_KEY);
    return BlobViewerSites.normalizeSites(stored[BlobViewerSites.EXCLUDED_SITES_KEY]);
  } catch {
    return [];
  }
}

let registrationQueue = Promise.resolve();
function syncRegisteredScripts() {
  const next = registrationQueue.then(applyRegisteredScripts);
  registrationQueue = next.catch((error) => console.warn("[Media Viewer] Script registration failed", error));
  return next;
}

async function applyRegisteredScripts() {
  const scripting = browser.scripting;
  if (!scripting?.registerContentScripts) return;

  const stored = await browser.storage.local.get([
    BlobViewerSites.ALL_SITES_KEY, BlobViewerSites.STORAGE_KEY,
    BlobViewerSites.EXCLUDED_SITES_KEY, TIKTOK_EARLY_KEY
  ]);
  const allSites = stored[BlobViewerSites.ALL_SITES_KEY] === true;
  const early = stored[TIKTOK_EARLY_KEY] === true;
  const sites = BlobViewerSites.normalizeSites(stored[BlobViewerSites.STORAGE_KEY]);
  const excludedSites = BlobViewerSites.normalizeSites(stored[BlobViewerSites.EXCLUDED_SITES_KEY]);
  if (allSites && !sites.some(site =>
    site.host === "instagram.com" || site.host.endsWith(".instagram.com"))) {
    sites.push({ host: "instagram.com", includeSubdomains: true });
  }
  headerSites = sites;

  const matches = BlobViewerSites.contentMatches(sites, allSites);
  const existing = await scripting.getRegisteredContentScripts({ ids: [ISOLATED_SCRIPT_ID, MAIN_SCRIPT_ID] });
  if (!matches.length) {
    if (existing.length) await scripting.unregisterContentScripts({ ids: existing.map(script => script.id) });
    return;
  }
  const excludeMatches = BlobViewerSites.contentExcludeMatches(excludedSites, allSites);
  const mainMatches = early ? matches : matches.filter(pattern => !isTikTokPattern(pattern));
  const scripts = [
    {
      id: ISOLATED_SCRIPT_ID,
      matches,
      ...(excludeMatches.length ? { excludeMatches } : {}),
      js: [
        "media-viewer/lib/site-settings.js",
        "media-viewer/lib/blob-image-utils.js",
        "media-viewer/lib/instagram-images.js",
        "media-viewer/lib/instagram-profile-images.js",
        "media-viewer/lib/instagram-media-versions.js",
        "media-viewer/content/content.js"
      ],
      css: ["media-viewer/content/content.css"],
      runAt: "document_idle",
      persistAcrossSessions: true
    }
  ];
  if (mainMatches.length) scripts.push({
      id: MAIN_SCRIPT_ID,
      matches: mainMatches,
      excludeMatches: [
        ...(early ? [] : TIKTOK_PATTERNS),
        ...excludeMatches
      ],
      js: early ? earlyBridgeFiles : mainBridgeFiles,
      runAt: "document_start",
      world: "MAIN",
      persistAcrossSessions: true
    });
  const byId = new Map(existing.map(script => [script.id, script]));
  const obsolete = existing.filter(script => !scripts.some(next => next.id === script.id));
  const missing = scripts.filter(script => !byId.has(script.id));
  const changed = scripts.filter(script => {
    const current = byId.get(script.id);
    if (!current) return false;
    return ["matches", "excludeMatches", "js", "css"].some(key =>
      JSON.stringify(current[key] ?? []) !== JSON.stringify(script[key] ?? []))
      || (current.world ?? "ISOLATED") !== (script.world ?? "ISOLATED")
      || current.runAt !== script.runAt || current.persistAcrossSessions === false;
  });
  if (obsolete.length) await scripting.unregisterContentScripts({ ids: obsolete.map(script => script.id) });
  if (changed.length) await scripting.updateContentScripts(changed);
  if (missing.length) await scripting.registerContentScripts(missing);
}

async function injectIntoTab(tabId) {
  if (!browser.scripting?.executeScript || typeof tabId !== "number") {
    return;
  }

  try {
    const tab = await browser.tabs.get(tabId);
    const host = webHost(tab.url);
    if (!host || !BlobViewerSites.isEnabled(host, await loadEnabledSites(), await loadAllSites(), await loadExcludedSites())) return;
    const early = await tiktokEarlyTracing();
    if (!isTikTokHost(host) || early) {
      await browser.scripting.executeScript({ target: { tabId }, files: early ? earlyBridgeFiles : mainBridgeFiles, world: "MAIN" });
    }
    await browser.scripting.insertCSS({
      target: { tabId },
      files: ["media-viewer/content/content.css"]
    });
    await browser.scripting.executeScript({
      target: { tabId },
      files: [
        "media-viewer/lib/site-settings.js",
        "media-viewer/lib/blob-image-utils.js",
        "media-viewer/lib/instagram-images.js",
        "media-viewer/lib/instagram-profile-images.js",
        "media-viewer/lib/instagram-media-versions.js",
        "media-viewer/content/content.js"
      ]
    });
  } catch {
    // Tab may be privileged or not yet permitted.
  }
}

browser.tabs.onRemoved.addListener((tabId) => {
  for (const [id,entry] of galleries) {
    if (entry.source === tabId || entry.viewer === tabId) galleries.delete(id);
  }
  tiktokDownloads.get(tabId)?.controller.abort();
  pendingRequests.forEach((request, requestId) => {
    if (request.tabId === tabId) {
      failRequest(requestId, new Error("The viewer tab was closed before it loaded"));
    } else if (request.sourceTabId === tabId && request.mode === "stream" && !request.ended) {
      failRequest(requestId, new Error("The source tab was closed"));
    }
  });
});

browser.storage?.onChanged?.addListener?.((changes, area) => {
  if (area === "local" && (changes[BlobViewerSites.STORAGE_KEY] || changes[BlobViewerSites.ALL_SITES_KEY] || changes[BlobViewerSites.EXCLUDED_SITES_KEY] || changes[TIKTOK_EARLY_KEY])) {
    void syncRegisteredScripts().catch(() => undefined);
  }
});

browser.runtime.onInstalled?.addListener?.(() => {
  void syncRegisteredScripts().catch(() => undefined);
});

browser.runtime.onStartup?.addListener?.(() => {
  void syncRegisteredScripts().catch(() => undefined);
});

void syncRegisteredScripts().catch(() => undefined);

})();

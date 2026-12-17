"use strict";

(() => {
  const bridgeSource = "blob-image-viewer";
  const isTikTokPage = /(^|\.)tiktok\.com$/i.test(location.hostname || "");
  const isInstagramPage = /(^|\.)instagram\.com$/i.test(location.hostname || "");
  const bridgeReadyType = "ready";
  const bridgePingType = "ping";
  const bridgeRequestType = "read-blob";
  const bridgeStreamRequestType = "stream-blob";
  const bridgeCancelType = "cancel-read-blob";
  const bridgeResponseType = "read-blob-result";
  const bridgeProgressType = "read-blob-progress";
  const bridgeStreamResponseType = "stream-blob-result";
  const bridgeProfileRequestType = "read-profile-payloads";
  const bridgeProfileResponseType = "read-profile-payloads-result";
  const bridgeMediaRequestType = "read-media-payloads";
  const bridgeMediaResponseType = "read-media-payloads-result";
  const bridgeImageResolveType = "resolve-image-candidates";
  const bridgeImageResolveResponseType = "resolve-image-candidates-result";
  const bridgeTeardownType = "teardown";
  const bridgeInstallTimeoutMs = 3000;
  const imageBridgeTimeoutMs = 15000;
  const videoBridgeTimeoutMs = 100000;
  const viewerMessageTimeoutMs = 100000;
  const streamMessageTimeoutMs = 5000;
  const streamBufferLimitBytes = 16 * 1024 * 1024;
  const bridgeRequests = new Map();
  const streamRequests = new Map();
  const profilePayloadRequests = new Map();
  const mediaPayloadRequests = new Map();
  const imageResolveRequests = new Map();
  let bridgeSequence = 0;
  let bridgeReady = false;
  let bridgeReadyPromise = null;
  let bridgeInstallTimer = 0;
  let resolveBridgeReady = null;
  let rejectBridgeReady = null;
  const teardownEvent = "blob-image-viewer:teardown";
  document.dispatchEvent(new Event(teardownEvent));

  const utils = globalThis.BlobImageViewerUtils;
  const imageUtils = globalThis.BlobImageViewerImages || null;
  const profileImageUtils = globalThis.BlobImageViewerProfileImages || null;
  const mediaVersionUtils = globalThis.BlobImageViewerMediaVersions || null;
  const debugStorageKey = globalThis.BlobViewerSites?.DEBUG_STORAGE_KEY || "extractDebug";
  // Plain Instagram photos below this displayed/natural size are avatars,
  // icons, and thumbnails that should not receive viewer controls.
  // Only images actually rendered at a meaningful size get controls. Their
  // loaded source size is irrelevant; tiny UI avatars may use large sources.
  const plainImageMinSizePx = 60;
  const profilePictureMinSizePx = 60;
  const controls = new Map();
  const orphanedControls = new Map();
  const profileImageCache = new Map();
  const mediaPayloadCache = new Map();
  const mediaPayloadCacheLimit = 24;
  const controlSize = 23;
  const controlInset = 8;
  const DIALOG_SELECTOR = 'dialog, [role="dialog"], [aria-modal="true"]';
  let layoutTimer = 0;
  let pendingAll = false;
  let pendingControls = new Set();
  let scrollTimer = 0;
  let observer = null;
  const tiktokMediaEvents = ["loadstart", "loadedmetadata", "loadeddata", "canplay", "playing", "emptied", "resize"];
  let destroyed = false;
  let extractDebug = false;
  const debugEvents = [];
  const debugEventLimit = 30;

  function recordDebug(step, detail) {
    // Recording reports every poll; repeating the same stage would push the
    // decision that led there out of the ring buffer.
    const last = debugEvents[0];
    if (last && last.step === step && last.detail?.phase === detail?.phase) {
      return;
    }
    debugEvents.unshift({
      at: new Date().toISOString().slice(11, 23),
      step,
      detail: detail === undefined ? null : detail
    });
    if (debugEvents.length > debugEventLimit) {
      debugEvents.length = debugEventLimit;
    }
  }

  async function loadExtractDebug() {
    try {
      const stored = await browser.storage.local.get(debugStorageKey);
      extractDebug = stored[debugStorageKey] === true;
    } catch {
      extractDebug = false;
    }
  }

  function handleStorageChange(changes, area) {
    if (area !== "local") return;
    if (changes[debugStorageKey]) extractDebug = changes[debugStorageKey].newValue === true;
    const sites = globalThis.BlobViewerSites;
    if (!sites) return;
    const relevant = changes[sites.STORAGE_KEY] || changes[sites.ALL_SITES_KEY] || changes[sites.EXCLUDED_SITES_KEY];
    if (!relevant) return;
    void browser.storage.local.get([
      sites.STORAGE_KEY, sites.ALL_SITES_KEY, sites.EXCLUDED_SITES_KEY
    ]).then((stored) => {
      if (!destroyed && !sites.isEnabled(
        location.hostname,
        stored[sites.STORAGE_KEY],
        stored[sites.ALL_SITES_KEY] === true,
        stored[sites.EXCLUDED_SITES_KEY]
      )) teardown();
    }).catch(() => undefined);
  }
  browser.storage?.onChanged?.addListener?.(handleStorageChange);

  void loadExtractDebug();

  function isArrayBuffer(value) {
    return value instanceof ArrayBuffer
      || Object.prototype.toString.call(value) === "[object ArrayBuffer]";
  }

  function normalizeBytes(value) {
    if (isArrayBuffer(value)) {
      return value;
    }

    if (ArrayBuffer.isView(value)) {
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    }

    return null;
  }

  function createBridgeRequestId() {
    bridgeSequence += 1;
    return `${Date.now().toString(36)}-${bridgeSequence.toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function errorMessage(error, fallback) {
    return error instanceof Error && error.message ? error.message : fallback;
  }

  function sendStreamError(backgroundRequestId, error) {
    if (typeof backgroundRequestId !== "string") {
      return;
    }

    void utils.withTimeout(
      browser.runtime.sendMessage({
        type: "blobMediaStreamError",
        requestId: backgroundRequestId,
        error: errorMessage(error, "The page could not stream this video")
      }),
      streamMessageTimeoutMs
    ).catch(() => undefined);
  }

  function clearStreamTimer(request) {
    if (request.timer) {
      window.clearTimeout(request.timer);
      request.timer = 0;
    }
  }

  function armStreamTimer(request) {
    clearStreamTimer(request);
    request.timer = window.setTimeout(() => {
      failStreamRequest(request, new Error("The page could not stream this video"));
    }, videoBridgeTimeoutMs);
  }

  function failStreamRequest(request, error, notifyBackground = true) {
    if (!request || request.failed) {
      return;
    }

    request.failed = true;
    request.error = error instanceof Error ? error : new Error("The page could not stream this video");
    clearStreamTimer(request);
    streamRequests.delete(request.requestId);
    request.pendingChunks.splice(0);
    request.pendingBytes = 0;

    if (!request.ended) {
      window.postMessage({
        source: bridgeSource,
        type: bridgeCancelType,
        requestId: request.requestId
      }, "*");
    }

    request.startResolve = null;
    if (request.startReject) {
      const reject = request.startReject;
      request.startReject = null;
      reject(request.error);
    }

    if (notifyBackground) {
      sendStreamError(request.backgroundRequestId, request.error);
    }
  }

  function queueStreamDelivery(request, message) {
    if (request.failed || typeof request.backgroundRequestId !== "string") {
      return;
    }

    const size = message.bytes?.byteLength || 0;
    if (request.deliveryBytes + size > streamBufferLimitBytes) {
      failStreamRequest(request, new Error("The video stream buffer is full"));
      return;
    }
    request.deliveryBytes += size;
    request.delivery = request.delivery
      .then(() => {
        if (request.failed) return;
        return utils.withTimeout(browser.runtime.sendMessage(message), streamMessageTimeoutMs);
      })
      .catch(error => failStreamRequest(request, error))
      .finally(() => { request.deliveryBytes = Math.max(0, request.deliveryBytes - size); });
  }

  function scheduleStreamCleanup(request) {
    if (!request.ended || request.failed || typeof request.backgroundRequestId !== "string") {
      return;
    }

    void request.delivery.then(() => {
      if (streamRequests.get(request.requestId) !== request || request.failed) {
        return;
      }

      clearStreamTimer(request);
      request.pendingChunks.splice(0);
      request.pendingBytes = 0;
      streamRequests.delete(request.requestId);
    });
  }

  function flushStreamRequest(request) {
    if (request.failed || typeof request.backgroundRequestId !== "string") {
      return;
    }

    const pendingChunks = request.pendingChunks.splice(0);
    request.pendingBytes = 0;
    pendingChunks.forEach((bytes) => {
      queueStreamDelivery(request, {
        type: "blobMediaStreamChunk",
        requestId: request.backgroundRequestId,
        bytes
      });
    });

    if (request.streamError) {
      queueStreamDelivery(request, {
        type: "blobMediaStreamError",
        requestId: request.backgroundRequestId,
        error: request.streamError.message
      });
    } else if (request.ended) {
      queueStreamDelivery(request, {
        type: "blobMediaStreamEnd",
        requestId: request.backgroundRequestId
      });
    }
    scheduleStreamCleanup(request);
  }

  function attachStreamRequest(request, backgroundRequestId) {
    if (request.failed) {
      sendStreamError(backgroundRequestId, request.error);
      return;
    }

    request.backgroundRequestId = backgroundRequestId;
    flushStreamRequest(request);
  }

  function handleStreamMessage(message) {
    const request = streamRequests.get(message.requestId);
    if (!request || request.failed) {
      return;
    }

    if (message.phase === "start") {
      if (request.started) {
        return;
      }

      request.started = true;
      request.mimeType = typeof message.mimeType === "string" ? message.mimeType : "";
      armStreamTimer(request);
      const resolve = request.startResolve;
      request.startResolve = null;
      request.startReject = null;
      resolve?.({ request, mimeType: request.mimeType });
      return;
    }

    if (!request.started) {
      failStreamRequest(request, new Error("The page returned video data before starting the stream"));
      return;
    }

    if (message.phase === "chunk") {
      const bytes = normalizeBytes(message.bytes);
      if (!bytes) {
        failStreamRequest(request, new Error("The page returned invalid video data"));
        return;
      }

      armStreamTimer(request);
      if (typeof request.backgroundRequestId === "string") {
        queueStreamDelivery(request, {
          type: "blobMediaStreamChunk",
          requestId: request.backgroundRequestId,
          bytes
        });
        return;
      }

      if (request.pendingBytes + bytes.byteLength > streamBufferLimitBytes) {
        failStreamRequest(request, new Error("The video stream buffer is full"));
        return;
      }

      request.pendingChunks.push(bytes);
      request.pendingBytes += bytes.byteLength;
      return;
    }

    if (message.phase === "end") {
      request.ended = true;
      clearStreamTimer(request);
      if (typeof request.backgroundRequestId === "string") {
        queueStreamDelivery(request, {
          type: "blobMediaStreamEnd",
          requestId: request.backgroundRequestId
        });
        scheduleStreamCleanup(request);
      }
      return;
    }

    if (message.phase === "error") {
      request.ended = true;
      clearStreamTimer(request);
      request.streamError = new Error(message.error || "The page could not stream this video");
      if (!request.started) {
        failStreamRequest(request, request.streamError);
        return;
      }

      if (typeof request.backgroundRequestId === "string") {
        queueStreamDelivery(request, {
          type: "blobMediaStreamError",
          requestId: request.backgroundRequestId,
          error: request.streamError.message
        });
        scheduleStreamCleanup(request);
      }
    }
  }

  function handleBridgeMessage(event) {
    if (event.source !== window || event.data?.source !== bridgeSource) {
      return;
    }

    const message = event.data;
    if (message.type === "tiktok-download-request") {
      const request = bridgeRequests.get(message.requestId);
      if (!isTikTokPage || request?.kind !== "video" || request.downloadBusy || (request.downloadAttempts || 0) >= 12 ||
          typeof message.downloadId !== "string" || message.downloadId.length > 100) return;
      request.downloadBusy = true;
      request.downloadAttempts = (request.downloadAttempts || 0) + 1;
      const downloadId = message.downloadId;
      const send = result => {
        if (bridgeRequests.get(message.requestId) !== request) return;
        const bytes = normalizeBytes(result?.bytes);
        window.postMessage({source:bridgeSource,type:"tiktok-download-result",requestId:message.requestId,downloadId,
          ok:result?.ok === true && !!bytes,bytes,mimeType:result?.mimeType,reason:result?.reason},"*",bytes?[bytes]:[]);
      };
      void browser.runtime.sendMessage({type:"blobViewerTikTokDownload",requestId:message.requestId,url:message.url,timeout:message.timeout})
        .then(send,()=>send({ok:false,reason:"extension download message failed"})).finally(()=>{request.downloadBusy=false;});
      return;
    }
    if (message.type === bridgeReadyType) {
      bridgeReady = true;
      if (bridgeInstallTimer) {
        window.clearTimeout(bridgeInstallTimer);
        bridgeInstallTimer = 0;
      }
      resolveBridgeReady?.();
      resolveBridgeReady = null;
      rejectBridgeReady = null;
      return;
    }

    if (message.type === bridgeStreamResponseType) {
      handleStreamMessage(message);
      return;
    }

    if (message.type === bridgeProfileResponseType) {
      const request = profilePayloadRequests.get(message.requestId);
      if (!request) {
        return;
      }

      clearTimeout(request.timer);
      profilePayloadRequests.delete(message.requestId);
      request.resolve(Array.isArray(message.payloads) ? message.payloads : []);
      return;
    }

    if (message.type === bridgeMediaResponseType) {
      const request = mediaPayloadRequests.get(message.requestId);
      if (!request) {
        return;
      }

      clearTimeout(request.timer);
      mediaPayloadRequests.delete(message.requestId);
      if (Array.isArray(message.summary)) {
        request.resolve({
          payloads: message.summary,
          traced: message.traced && typeof message.traced === "object"
            ? message.traced
            : null
        });
        return;
      }
      request.resolve(Array.isArray(message.payloads) ? message.payloads : []);
      return;
    }

    if (message.type === bridgeImageResolveResponseType) {
      const request = imageResolveRequests.get(message.requestId);
      if (!request) {
        return;
      }

      clearTimeout(request.timer);
      imageResolveRequests.delete(message.requestId);
      request.resolve(Array.isArray(message.urls) ? message.urls : []);
      return;
    }

    if (message.type === bridgeProgressType) {
      const request = bridgeRequests.get(message.requestId);
      const stage = message.debug && typeof message.debug === "object" ? message.debug : null;
      if (stage && /^(payload|cdn|recording)/.test(String(stage.phase || ""))) {
        recordDebug("video-stage", {
          phase: stage.phase,
          matched: stage.matched || "",
          renditions: stage.renditions ?? null,
          candidates: stage.candidates ?? null,
          entries: stage.entries ?? null,
          shortcode: stage.shortcode || "",
          mediaId: stage.mediaId || "",
          poster: stage.poster ?? null,
          width: stage.width ?? stage.bestWidth ?? null,
          height: stage.height ?? stage.bestHeight ?? null,
          urlPath: stage.urlPath || "",
          reason: stage.reason || "",
          index: stage.index ?? stage.candidate ?? null,
          bitrate: stage.bitrate ?? null,
          hasAudio: stage.hasAudio ?? null,
          blobSize: stage.blobSize ?? null,
          bytes: stage.bytes ?? null,
          blobDurationSec: stage.blobDurationSec || "",
          pageDurationSec: stage.pageDurationSec || "",
          error: stage.error || "",
          detail: typeof message.detail === "string" ? message.detail : ""
        });
      }
      request?.onProgress?.({
        ratio: Number(message.ratio) || 0,
        detail: typeof message.detail === "string" ? message.detail : "",
        debug: message.debug && typeof message.debug === "object" ? message.debug : null
      });
      return;
    }

    if (message.type !== bridgeResponseType) {
      return;
    }

    const request = bridgeRequests.get(message.requestId);
    if (!request) {
      return;
    }

    clearTimeout(request.timer);
    bridgeRequests.delete(message.requestId);

    if (message.ok !== true) {
      request.reject(new Error(message.error || "The page could not read this blob"));
      return;
    }

    const bytes = normalizeBytes(message.bytes);
    if (!bytes) {
      request.reject(new Error("The page returned invalid blob data"));
      return;
    }

    request.onProgress?.({ ratio: 1, detail: "Opening viewer…" });
    request.resolve({
      bytes,
      mimeType: typeof message.mimeType === "string" ? message.mimeType : "",
      audioBytes: normalizeBytes(message.audioBytes),
      audioMimeType: typeof message.audioMimeType === "string" ? message.audioMimeType : ""
    });
  }

  function failBridgeInstall() {
    if (bridgeReady) {
      return;
    }

    if (bridgeInstallTimer) {
      window.clearTimeout(bridgeInstallTimer);
      bridgeInstallTimer = 0;
    }
    bridgeReady = false;
    rejectBridgeReady?.(new Error("The page bridge could not be installed"));
    resolveBridgeReady = null;
    rejectBridgeReady = null;
    bridgeReadyPromise = null;
  }

  async function installBridgeViaBlobUrl() {
    // Instagram CSP blocks moz-extension: script src, but allows blob:.
    const [bridgeResponse, versionsResponse] = await Promise.all([
      fetch(browser.runtime.getURL("media-viewer/bridge/page-bridge.js")),
      fetch(browser.runtime.getURL("media-viewer/lib/instagram-media-versions.js"))
    ]);
    if (!bridgeResponse.ok) {
      throw new Error("The page bridge could not be loaded");
    }

    const bridgeCode = await bridgeResponse.text();
    const versionsCode = versionsResponse.ok ? await versionsResponse.text() : "";
    const code = versionsCode + "\n" + bridgeCode;
    const blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));

    try {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = blobUrl;
        script.addEventListener("load", () => {
          script.remove();
          resolve();
        }, { once: true });
        script.addEventListener("error", () => {
          script.remove();
          reject(new Error("The page bridge could not be installed"));
        }, { once: true });
        (document.head || document.documentElement).append(script);
      });
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  function ensurePageBridge() {
    if (bridgeReady) {
      return Promise.resolve();
    }

    if (bridgeReadyPromise) {
      return bridgeReadyPromise;
    }

    const readyPromise = new Promise((resolve, reject) => {
      resolveBridgeReady = resolve;
      rejectBridgeReady = reject;
    });
    bridgeReadyPromise = readyPromise;
    bridgeInstallTimer = window.setTimeout(failBridgeInstall, bridgeInstallTimeoutMs);

    // Registered MAIN-world script may already be present.
    window.postMessage({ source: bridgeSource, type: bridgePingType }, "*");

    window.setTimeout(() => {
      if (bridgeReady || destroyed) {
        return;
      }

      const installation = isTikTokPage
        ? browser.runtime.sendMessage({ type: "blobViewerEnsureTikTokBridge" })
        : installBridgeViaBlobUrl();
      void installation
        .then(() => {
          window.postMessage({ source: bridgeSource, type: destroyed ? bridgeTeardownType : bridgePingType }, "*");
        })
        .catch(() => {
          failBridgeInstall();
        });
    }, 50);

    return readyPromise;
  }

  async function readProfilePayloadsFromPage() {
    await ensurePageBridge();
    const requestId = createBridgeRequestId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        profilePayloadRequests.delete(requestId);
        reject(new Error("The page profile response capture timed out"));
      }, 3000);
      profilePayloadRequests.set(requestId, { resolve, reject, timer });
      window.postMessage({
        source: bridgeSource,
        type: bridgeProfileRequestType,
        requestId
      }, "*");
    });
  }

  async function readMediaPayloadsFromPage() {
    await ensurePageBridge();
    const requestId = createBridgeRequestId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        mediaPayloadRequests.delete(requestId);
        reject(new Error("The page media response capture timed out"));
      }, 3000);
      mediaPayloadRequests.set(requestId, { resolve, reject, timer });
      window.postMessage({
        source: bridgeSource,
        type: bridgeMediaRequestType,
        requestId
      }, "*");
    });
  }

  // Only endpoint, byte size and which rendition kinds a payload carries. The
  // raw payload text is megabytes wide and must stay in the page.
  async function readMediaPayloadSummaryFromPage() {
    await ensurePageBridge();
    const requestId = createBridgeRequestId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        mediaPayloadRequests.delete(requestId);
        reject(new Error("The page payload summary timed out"));
      }, 2500);
      mediaPayloadRequests.set(requestId, { resolve, reject, timer });
      window.postMessage({
        source: bridgeSource,
        type: bridgeMediaRequestType,
        requestId,
        summary: true
      }, "*");
    });
  }

  // Candidates are resolved where the payload already lives. Sending the raw
  // payload text through postMessage copied tens of megabytes per click and
  // blocked the tab, which looked like "nothing happens".
  async function resolveImageCandidatesFromPage(shortcode, displayedUrl) {
    await ensurePageBridge();
    const requestId = createBridgeRequestId();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        imageResolveRequests.delete(requestId);
        reject(new Error("The page payload lookup timed out"));
      }, 4000);
      imageResolveRequests.set(requestId, { resolve, reject, timer });
      window.postMessage({
        source: bridgeSource,
        type: bridgeImageResolveType,
        requestId,
        shortcode: shortcode || "",
        displayedUrl: displayedUrl || ""
      }, "*");
    });
  }

  async function publishDebugReport() {
    let payloads = null;
    let traced = null;
    let payloadError = "";
    try {
      if (isTikTokPage && !bridgeReady) throw new Error("TikTok bridge not started; open media to activate extraction");
      const summary = await readMediaPayloadSummaryFromPage();
      payloads = summary.payloads || [];
      traced = summary.traced || null;
    } catch (error) {
      payloadError = errorMessage(error, "payload summary unavailable");
    }

    const report = {
      host: location.hostname,
      path: location.pathname,
      bridgeReady,
      payloads,
      traced,
      payloadError,
      events: debugEvents
    };

    try {
      document.documentElement.setAttribute(
        "data-blob-viewer-debug",
        JSON.stringify(report)
      );
    } catch {
      // Publishing is best effort.
    }
  }

  function handleDebugRequest() {
    void publishDebugReport();
  }

  async function readBlobUrlInPage(url, kind, onProgress) {
    const blobUrl = utils.toBlobUrl(url);
    if (!blobUrl) {
      throw new Error("Invalid blob URL");
    }

    await ensurePageBridge();
    const requestId = createBridgeRequestId();
    const timeoutMs = kind === "video" ? videoBridgeTimeoutMs : imageBridgeTimeoutMs;

    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        bridgeRequests.delete(requestId);
        if (isTikTokPage && kind === "video") void browser.runtime.sendMessage({type:"blobViewerTikTokCancelDownload",requestId}).catch(()=>{});
        window.postMessage({
          source: bridgeSource,
          type: bridgeCancelType,
          requestId
        }, "*");
        reject(new Error("The page could not extract this blob media"));
      }, timeoutMs);

      bridgeRequests.set(requestId, {
        kind,
        resolve,
        reject,
        timer,
        onProgress: typeof onProgress === "function" ? onProgress : null
      });
      try {
        window.postMessage({
          source: bridgeSource,
          type: bridgeRequestType,
          requestId,
          url: blobUrl,
          kind
        }, "*");
      } catch (error) {
        clearTimeout(timer);
        bridgeRequests.delete(requestId);
        reject(error);
      }
    });
  }

  async function readMedia(url, kind, onProgress) {
    try {
      return await readBlobUrlInPage(url, kind, onProgress);
    } catch (pageError) {
      try {
        const fallbackTimeoutMs = kind === "video" ? videoBridgeTimeoutMs : 5000;
        return await utils.readBlobUrl(url, undefined, fallbackTimeoutMs);
      } catch {
        throw pageError;
      }
    }
  }

  async function startVideoStreamInPage(url) {
    const blobUrl = utils.toBlobUrl(url);
    if (!blobUrl) {
      throw new Error("Invalid blob URL");
    }

    await ensurePageBridge();
    const requestId = createBridgeRequestId();

    return new Promise((resolve, reject) => {
      const request = {
        requestId,
        timer: 0,
        started: false,
        mimeType: "",
        startResolve: resolve,
        startReject: reject,
        backgroundRequestId: null,
        pendingChunks: [],
        pendingBytes: 0,
        deliveryBytes: 0,
        delivery: Promise.resolve(),
        ended: false,
        streamError: null,
        failed: false,
        error: null
      };
      request.timer = window.setTimeout(() => {
        failStreamRequest(request, new Error("The page could not start streaming this video"));
      }, videoBridgeTimeoutMs);
      streamRequests.set(requestId, request);

      try {
        window.postMessage({
          source: bridgeSource,
          type: bridgeStreamRequestType,
          requestId,
          url: blobUrl,
          kind: "video"
        }, "*");
      } catch (error) {
        failStreamRequest(request, error);
      }
    });
  }

  async function openVideoStream(url) {
    const stream = await startVideoStreamInPage(url);
    try {
      const result = await utils.withTimeout(
        browser.runtime.sendMessage({
          type: "openBlobMediaStream",
          sourceRequestId: stream.request.requestId,
          kind: "video",
          mimeType: stream.mimeType
        }),
        viewerMessageTimeoutMs
      );
      if (!result?.opened || typeof result.requestId !== "string") {
        throw new Error("The streaming viewer could not be opened");
      }

      attachStreamRequest(stream.request, result.requestId);
      return result;
    } catch (error) {
      failStreamRequest(stream.request, error);
      throw error;
    }
  }

  async function openImage(url, kind, onProgress, gallery) {
    // Always deliver a complete media blob so the viewer can seek freely.
    try {
      recordDebug("blob-open", { kind });
      const media = await readMedia(url, kind, onProgress);
      recordDebug("blob-extracted", {
        kind,
        bytes: media?.bytes?.byteLength || 0,
        mimeType: media?.mimeType || ""
      });
      onProgress?.({ ratio: 1, detail: "Opening viewer…" });
      const result = await utils.withTimeout(
        browser.runtime.sendMessage({
          type: "openBlobMedia",
          ...(gallery ? {gallery} : {}),
          bytes: media.bytes,
          kind,
          mimeType: media.mimeType,
          audioBytes: media.audioBytes || null,
          audioMimeType: media.audioMimeType || ""
        }),
        viewerMessageTimeoutMs
      );
      recordDebug("viewer-result", { opened: result?.opened === true });
      return result?.opened ? result : { opened: false };
    } catch (error) {
      recordDebug("blob-error", {
        error: error instanceof Error ? error.message : "The media could not be extracted"
      });
      return {
        opened: false,
        error: error instanceof Error ? error.message : "The media could not be extracted"
      };
    }
  }

  function isProfileMainPage() {
    const path = location.pathname || "/";
    if (!/^\/[^\/]+\/?$/.test(path)) {
      return false;
    }

    const segment = (path.split("/").find(Boolean) || "").toLowerCase();
    const reserved = new Set([
      "p", "reel", "reels", "stories", "explore", "accounts", "direct", "tv",
      "about", "developer", "legal", "directories", "web", "graphql",
      "challenge", "emails", "session", "your_activity", "api", "topics"
    ]);
    return segment !== "" && !reserved.has(segment);
  }

  function isProfilePictureImage(image) {
    const alt = image.getAttribute?.("alt") || "";
    return alt.toLowerCase().includes("profile picture");
  }

  function isProfileHeaderImage(image) {
    return isProfilePictureImage(image) && isProfileMainPage();
  }

  function profileUsername() {
    return (location.pathname.split("/").find(Boolean) || "").trim();
  }

  function uniqueUrls(urls) {
    return Array.from(new Set((Array.isArray(urls) ? urls : []).filter(Boolean)));
  }

  function safeUrlPath(url) {
    try {
      return new URL(url, location.href).pathname;
    } catch {
      return "";
    }
  }

  function profileCandidateDebug(candidate) {
    try {
      const url = new URL(candidate.url);
      return {
        rank: candidate.rank,
        width: candidate.width,
        height: candidate.height,
        source: `${url.host}${url.pathname}`,
        transform: new URLSearchParams(url.search).get("stp") || "",
        queryKeys: Array.from(new URLSearchParams(url.search).keys())
      };
    } catch {
      return { rank: candidate.rank, width: candidate.width, height: candidate.height };
    }
  }

  function measureImageUrl(url) {
    return new Promise((resolve) => {
      const probe = new Image();
      const timer = window.setTimeout(() => resolve({ url, width: 0, height: 0 }), 5000);
      probe.addEventListener("load", () => {
        window.clearTimeout(timer);
        resolve({ url, width: probe.naturalWidth, height: probe.naturalHeight });
      }, { once: true });
      probe.addEventListener("error", () => {
        window.clearTimeout(timer);
        resolve({ url, width: 0, height: 0 });
      }, { once: true });
      probe.src = url;
    });
  }

  async function getProfileImageCandidates(image, fallbackUrls) {
    const fallback = uniqueUrls(fallbackUrls);
    if (!profileImageUtils || !isProfileHeaderImage(image)) {
      return fallback;
    }

    const username = profileUsername();
    if (!username) {
      return fallback;
    }

    if (!profileImageCache.has(username)) {
      while (profileImageCache.size >= 64) profileImageCache.delete(profileImageCache.keys().next().value);
      const pageHtml = document.documentElement?.innerHTML || "";
      const profileId = profileImageUtils.extractProfileIdFromText(pageHtml, username);
      const attempts = [];
      profileImageCache.set(
        username,
        utils.withTimeout(
          readProfilePayloadsFromPage().catch(() => []).then((networkPayloads) =>
            profileImageUtils.resolveCandidates({
              username,
              profileId,
              pageHtml,
              networkPayloads,
              onDebug: (attempt) => attempts.push(attempt)
            }).then((candidates) => ({ candidates, attempts, networkPayloads: networkPayloads.length }))
          ),
          8000
        ).catch(() => ({ candidates: [], attempts, networkPayloads: 0, error: "timeout" }))
      );
    }

    const lookup = await profileImageCache.get(username);
    const resolved = lookup.candidates || [];
    const resolvedUrls = resolved.map((candidate) => candidate?.url || candidate).filter(Boolean);
    const measured = await Promise.all(uniqueUrls(resolvedUrls).map(measureImageUrl));
    const orderedMeasured = measured.slice().sort((left, right) =>
      ((right.width * right.height) - (left.width * left.height))
    );
    const usableMeasured = orderedMeasured.filter((entry) => entry.width > 0 && entry.height > 0);
    if (extractDebug) {
      console.info(`[Blob Media Viewer] profile HD lookup\n${JSON.stringify({
        username,
        attempts: lookup.attempts || [],
        networkPayloads: lookup.networkPayloads || 0,
        candidates: resolved.map(profileCandidateDebug),
        fallback: uniqueUrls(fallbackUrls).map((url) => profileCandidateDebug({
          url,
          rank: 1,
          width: 0,
          height: 0
        })),
        measured,
        chosen: measured[0] || null,
        fallbackCount: uniqueUrls(fallbackUrls).length,
        error: lookup.error || ""
      }, null, 2)}`);
    }
    return uniqueUrls(
      usableMeasured.length
        ? usableMeasured.map((entry) => entry.url)
        : fallback
    );
  }

  function instagramShortcode() {
    return mediaVersionUtils
      ? mediaVersionUtils.shortcodeFromPath(location.pathname)
      : "";
  }

  // The rendered <img> only carries the variant Instagram picked for this
  // layout. The post payload lists every rendition, including the original.
  async function getPayloadImageCandidates(shortcode, displayedUrl) {
    if (!mediaVersionUtils || !displayedUrl) {
      return [];
    }

    const key = shortcode + "|" + displayedUrl;
    if (!mediaPayloadCache.has(key)) {
      if (mediaPayloadCache.size >= mediaPayloadCacheLimit) {
        mediaPayloadCache.clear();
      }
      mediaPayloadCache.set(
        key,
        utils.withTimeout(
          resolveImageCandidatesFromPage(shortcode, displayedUrl),
          4000
        ).catch(() => {
          recordDebug("image-payload-failed", { shortcode, displayedUrl });
          mediaPayloadCache.delete(key);
          return [];
        })
      );
    }

    return (await mediaPayloadCache.get(key)) || [];
  }

  async function fetchImageBytes(url) {
    try {
      const response = await utils.withTimeout(fetch(url, { credentials: "include" }), 8000);
      if (!response.ok) {
        return null;
      }
      const blob = await response.blob();
      if (!/^image\//i.test(blob.type || "") || blob.size > 64 * 1024 * 1024) {
        return null;
      }
      return {
        bytes: await blob.arrayBuffer(),
        mimeType: blob.type || "image/jpeg"
      };
    } catch {
      return null;
    }
  }

  async function openPlainImageSource(image, url, srcUrls, gallery) {
    recordDebug("plain-image", { shortcode: instagramShortcode() || "", path: safeUrlPath(url) });
    if (!isInstagramPage) {
      // Same-origin files (for example /fileadmin/...) often reject hotlinks
      // when the viewer tab loads them directly. Read them with the page's own
      // session first; cross-origin images keep the direct URL fallback.
      try {
        const sameOrigin = new URL(url, location.href).origin === location.origin;
        if (sameOrigin) {
          const image = await fetchImageBytes(url);
          if (image) {
            return openBlobBytes(image.bytes, image.mimeType, gallery);
          }
        }
      } catch {
        // Fall through to URL mode.
      }
      return openPlainImage(url, srcUrls || [], gallery);
    }
    const payloadUrls = await getPayloadImageCandidates(instagramShortcode(), url);
    recordDebug("plain-payload", { candidates: payloadUrls.length });
    const candidates = await getProfileImageCandidates(
      image,
      uniqueUrls([...payloadUrls, url, ...(srcUrls || [])])
    );
    recordDebug("plain-candidates", { count: candidates.length });
    if (isProfileHeaderImage(image) && candidates[0]) {
      try {
        const bytes = await fetchProfileImageBytes(candidates[0]);
        return openBlobBytes(bytes, "image/jpeg", gallery);
      } catch {
        // The signed CDN URL can still be shown directly as a fallback.
      }
    }
    return openPlainImage(candidates[0] || url, candidates, gallery);
  }

  function getPlainImageUrl(image) {
    if (!imageUtils || image.tagName?.toLowerCase() !== "img") {
      return "";
    }

    if (isInstagramPage && isProfilePictureImage(image) && !isProfileMainPage()) {
      // Comment avatars are profile pictures and never receive viewer controls.
      // Skip them before reading layout or parsing srcset on every insertion.
      return "";
    }

    const selected = imageUtils.selectFullSizeImageUrl(image);
    if (!selected) {
      return "";
    }

    if (!isInstagramPage) {
      // Generic pages are full of icons, sprites and decorative SVGs. Keep the
      // control for actual content images without needing a site allowlist.
      if (image.getAttribute?.("aria-hidden") === "true"
        || image.getAttribute?.("role") === "presentation"
        || /\.svg(?:[?#]|$)/i.test(selected.url)) {
        return "";
      }
      if (image.naturalWidth && image.naturalHeight
        && image.naturalWidth < 120 && image.naturalHeight < 120) {
        return "";
      }
    }

    const rect = image.getBoundingClientRect?.() || {};
    const displayed = Math.max(rect.width || 0, rect.height || 0);
    return displayed >= plainImageMinSizePx ? selected.url : "";
  }

  function getPlainImageCandidates(image) {
    if (!imageUtils || image.tagName?.toLowerCase() !== "img") {
      return [];
    }

    const selectCandidates = imageUtils.selectFullSizeImageCandidates;
    const candidates = typeof selectCandidates === "function"
      ? selectCandidates.call(imageUtils, image)
      : [];
    if (candidates.length) {
      return candidates;
    }

    const fallback = getPlainImageUrl(image);
    return fallback ? [fallback] : [];
  }

  async function openPlainImage(url, srcUrls, gallery) {
    try {
      recordDebug("open-viewer", {
        mode: "url",
        candidates: Array.isArray(srcUrls) ? srcUrls.length : 0,
        path: safeUrlPath(url)
      });
      const result = await utils.withTimeout(
        browser.runtime.sendMessage({
          type: "openPlainImage",
          ...(gallery ? {gallery} : {}),
          srcUrl: url,
          srcUrls: Array.isArray(srcUrls) ? srcUrls : [],
          kind: "image"
        }),
        viewerMessageTimeoutMs
      );
      recordDebug("viewer-result", { opened: result?.opened === true });
      return result?.opened ? result : { opened: false };
    } catch (error) {
      recordDebug("viewer-error", { error: errorMessage(error, "The image could not be opened") });
      return {
        opened: false,
        error: errorMessage(error, "The image could not be opened")
      };
    }
  }

  async function fetchProfileImageBytes(url) {
    const response = await fetch(url, {
      credentials: "omit",
      referrer: location.href,
      cache: "force-cache"
    });
    if (!response || response.ok === false) {
      throw new Error(`Profile image fetch failed (${response?.status || 0})`);
    }

    const bytes = await response.arrayBuffer();
    if (bytes.byteLength < 1024) {
      throw new Error("Profile image response was too small");
    }
    return bytes;
  }

  async function openBlobBytes(bytes, mimeType, gallery) {
    try {
      const result = await utils.withTimeout(
        browser.runtime.sendMessage({
          type: "openBlobMedia",
          ...(gallery ? {gallery} : {}),
          bytes,
          kind: "image",
          mimeType: mimeType || "image/jpeg"
        }),
        viewerMessageTimeoutMs
      );
      return result?.opened ? result : { opened: false };
    } catch (error) {
      return { opened: false, error: errorMessage(error, "The image could not be opened") };
    }
  }

  function getBlobMediaItems() {
    const seen = new Set();
    const items = [];

    document.querySelectorAll("img, video").forEach((media) => {
      const blobUrl = utils.getBlobMediaUrl(media);
      if (blobUrl) {
        if (seen.has(blobUrl)) {
          return;
        }

        seen.add(blobUrl);
        items.push({
          kind: media.tagName?.toLowerCase() === "video" ? "video" : "image",
          url: blobUrl,
          mode: "blob"
        });
        return;
      }

      const plainUrl = getPlainImageUrl(media);
      if (plainUrl && !seen.has(plainUrl)) {
        seen.add(plainUrl);
        items.push({
          kind: "image",
          url: plainUrl,
          mode: "url",
          urls: getPlainImageCandidates(media),
          image: media,
          profileImage: isProfileHeaderImage(media)
        });
      }
    });

    return items;
  }

  function getBlobImages() {
    return getBlobMediaItems().map((item) => item.url);
  }

  async function openImages(items) {
    let opened = 0;

    for (const item of items) {
      const result = await openItem(item);
      if (result.opened) {
        opened += 1;
      }
    }

    return { opened, requested: items.length };
  }

  async function openItem(item, gallery) {
    return item.mode === "url"
      ? openPlainImageSource(item.image, item.url, item.urls, gallery)
      : openImage(item.url, item.kind, undefined, gallery);
  }

  function shortErrorLabel(message) {
    const text = typeof message === "string" ? message : "";
    if (/still downloading|keep the reel|not readable yet|network\/blob/i.test(text)) {
      return "wait";
    }
    if (/NetworkError|Failed to fetch/i.test(text)) {
      return "net";
    }
    if (/timed out|timeout/i.test(text)) {
      return "time";
    }
    if (/decode|metadata|not supported/i.test(text)) {
      return "bad";
    }
    if (/could not be found|invalid blob/i.test(text)) {
      return "miss";
    }
    return "fail";
  }

  function formatProgressDebug(detail, debug) {
    const lines = [detail || "Caching…"];
    if (!debug) {
      return lines.join("\n");
    }

    lines.push(
      `t=${debug.elapsedSec || "?"}s  pageBuffer=${debug.pageBufferPct ?? "?"}%`
      + `  dur=${debug.pageDurationSec || "?"}s`
    );
    lines.push(
      `blob=${debug.blobSize || "?"}  peak=${debug.peakSize || "?"}`
      + `  stable=${debug.stableHits ?? "?"}`
    );
    lines.push(
      `ready=${debug.pageReady ? "yes" : "no"}`
      + `  structured=${debug.structured ? "yes" : "no"}`
      + `  fetchFail=${debug.fetchFailures ?? 0}`
      + (debug.totalFetchFailures != null ? `/${debug.totalFetchFailures}` : "")
    );
    if (String(debug.phase || "").startsWith("payload-tiktok")) {
      lines.push(`phase=${debug.phase} candidate=${debug.candidate ?? "?"}/${debug.candidates ?? "?"}`);
      if (debug.width || debug.height) lines.push(`quality=${debug.width || "?"}x${debug.height || "?"} bitrate=${debug.bitrate || "?"}`);
      if (debug.reason) lines.push(`reason=${debug.reason}`);
    }
    if (debug.lastError) {
      lines.push(`err=${debug.lastError}`);
    }
    if (debug.waitingOn) {
      lines.push(`waiting=${debug.waitingOn}`);
    }
    return lines.join("\n");
  }

  function setControlProgress(button, ratio, detail, debug) {
    const fill = button.querySelector(".blob-image-viewer__progress-fill");
    const tip = button.querySelector(".blob-image-viewer__tip");
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const percent = Math.round(clamped * 100);
    const text = formatProgressDebug(detail, debug);
    if (fill) {
      fill.style.setProperty("--blob-progress", String(Math.max(0.04, Math.min(1, clamped))));
    }
    button.title = extractDebug
      ? `${detail || "Caching video…"} (${percent}%) · click debug box to copy`
      : `${detail || "Caching video…"} (${percent}%)`;
    if (tip) {
      if (extractDebug) {
        tip.hidden = false;
        tip.textContent = `${text}\n(click to copy)`;
        tip.dataset.copyText = text;
      } else {
        tip.hidden = true;
        tip.textContent = "";
        delete tip.dataset.copyText;
      }
    }
    if (extractDebug) {
      console.info(`[Blob Media Viewer] ${percent}%\n${text}`);
    }
    scheduleLayout();
  }

  function setControlState(button, state, title) {
    const status = button.querySelector(".blob-image-viewer__status");
    const fill = button.querySelector(".blob-image-viewer__progress-fill");
    const tip = button.querySelector(".blob-image-viewer__tip");
    button.dataset.state = state || "";
    button.dataset.busy = state === "loading" ? "1" : "";
    button.disabled = state === "loading";
    if (title) {
      button.title = title;
    }
    if (fill && state !== "loading") {
      fill.style.setProperty("--blob-progress", "0");
    }
    if (tip) {
      if (extractDebug && state === "loading") {
        tip.hidden = false;
        tip.textContent = title || "Caching…";
      } else if (state === "error") {
        tip.hidden = false;
        tip.textContent = title || "Failed";
      } else {
        tip.hidden = true;
        tip.textContent = "";
        delete tip.dataset.copyText;
      }
    }
    if (!status) {
      scheduleLayout();
      return;
    }

    if (state === "loading") {
      status.textContent = "";
      if (fill) {
        fill.style.setProperty("--blob-progress", "0.04");
      }
    } else if (state === "ok") {
      status.textContent = "✓";
    } else if (state === "error") {
      status.textContent = shortErrorLabel(title);
    } else {
      status.textContent = "";
    }
    scheduleLayout();
  }

  function createControl(image) {
    const button = document.createElement("button");
    button.className = "blob-image-viewer__control";
    button.type = "button";

    const arrow = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    arrow.setAttribute("class", "blob-image-viewer__arrow");
    arrow.setAttribute("viewBox", "0 0 16 16");
    arrow.setAttribute("aria-hidden", "true");
    arrow.setAttribute("focusable", "false");
    const arrowPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    arrowPath.setAttribute("d", "M3 13 13 3M6 3h7v7");
    arrowPath.setAttribute("fill", "none");
    arrowPath.setAttribute("stroke", "currentColor");
    arrowPath.setAttribute("stroke-linecap", "round");
    arrowPath.setAttribute("stroke-linejoin", "round");
    arrowPath.setAttribute("stroke-width", "1.75");
    arrow.append(arrowPath);
    const progress = document.createElement("span");
    progress.className = "blob-image-viewer__progress";
    progress.setAttribute("aria-hidden", "true");
    const progressFill = document.createElement("span");
    progressFill.className = "blob-image-viewer__progress-fill";
    progress.append(progressFill);
    const status = document.createElement("span");
    status.className = "blob-image-viewer__status";
    status.setAttribute("aria-hidden", "true");
    const tip = document.createElement("span");
    tip.className = "blob-image-viewer__tip";
    tip.hidden = true;
    tip.title = "Click to copy debug text";
    tip.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const text = tip.dataset.copyText || tip.textContent || "";
      const done = () => {
        const previous = tip.textContent;
        tip.textContent = `${text}\n(copied)`;
        window.setTimeout(() => {
          if (tip.dataset.copyText) {
            tip.textContent = `${tip.dataset.copyText}\n(click to copy)`;
          } else {
            tip.textContent = previous;
          }
        }, 1200);
      };
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(done).catch(() => {
          console.info(`[Blob Media Viewer]\n${text}`);
          done();
        });
        return;
      }
      console.info(`[Blob Media Viewer]\n${text}`);
      done();
    });
    button.append(arrow, progress, status, tip);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.target === tip || tip.contains(event.target)) {
        return;
      }
      if (button.dataset.busy === "1") {
        return;
      }

      const currentBlobUrl = utils.getBlobMediaUrl(image);
      const plainCandidates = currentBlobUrl ? [] : getPlainImageCandidates(image);
      const plainImageUrl = plainCandidates[0]
        || (currentBlobUrl ? "" : button.dataset.plainUrl || "");
      const url = currentBlobUrl || button.dataset.blobUrl || "";
      const kind = image.tagName?.toLowerCase() === "video"
        || button.dataset.kind === "video"
        ? "video"
        : "image";
      setControlState(
        button,
        "loading",
        kind === "video"
          ? "Caching full video…"
          : "Opening full-size media…"
      );
      const openOperation = plainImageUrl
        ? openPlainImageSource(image, plainImageUrl, plainCandidates)
        : openImage(url, kind, (progressUpdate) => {
          if (button.dataset.busy === "1") {
            setControlProgress(
              button,
              progressUpdate.ratio,
              progressUpdate.detail,
              progressUpdate.debug
            );
          }
        });
      void openOperation.then((result) => {
        if (result.opened) {
          setControlState(button, "ok", "Opened full-size media");
        } else {
          setControlState(
            button,
            "error",
            result.error || "Could not extract this blob media"
          );
        }
        window.setTimeout(() => {
          if (button.dataset.orphaned === "1") {
            const orphanUrl = button.dataset.blobUrl;
            if (orphanedControls.get(orphanUrl) === button) {
              orphanedControls.delete(orphanUrl);
            }
            button.remove();
            return;
          }
          if (button.dataset.state !== "loading") {
            setControlState(
              button,
              "",
              button.dataset.kind === "video"
                ? "Open blob video at full size"
                : "Open blob image at full size"
            );
          }
        }, result.opened ? 1600 : 8000);
      });
    });
    button.style.setProperty("position", "fixed", "important");
    button.style.setProperty("left", "-9999px", "important");
    button.style.setProperty("top", "-9999px", "important");
    button.style.setProperty("contain", "layout style", "important");
    button.style.setProperty("float", "none", "important");
    button.style.setProperty("clear", "none", "important");
    button.style.setProperty("margin", "0", "important");
    button.style.setProperty("inline-size", "23px", "important");
    button.style.setProperty("block-size", "23px", "important");
    button.hidden = true;
    document.documentElement.append(button);
    controls.set(image, button);
    return button;
  }

  function removeControl(image) {
    const button = controls.get(image);
    if (!button) {
      return;
    }
    if (image?.isConnected) {
      markSiblingImages(image);
    }

    controls.delete(image);
    // Keep busy buttons alive and reclaim them when Instagram swaps the
    // underlying media node for the same blob URL.
    if (button.dataset.busy === "1") {
      const url = button.dataset.blobUrl || "";
      button.dataset.orphaned = "1";
      if (url) {
        const previous = orphanedControls.get(url);
        if (previous && previous !== button) {
          previous.remove();
        }
        orphanedControls.set(url, button);
      }
      return;
    }

    button.remove();
  }

  function claimOrphanedControl(url) {
    if (!url || !orphanedControls.has(url)) {
      return null;
    }

    const button = orphanedControls.get(url);
    orphanedControls.delete(url);
    delete button.dataset.orphaned;
    return button;
  }

  function syncControl(image) {
    const blobUrl = utils.getBlobMediaUrl(image);
    const plainUrl = blobUrl ? "" : getPlainImageUrl(image);
    if (!blobUrl && !plainUrl) {
      removeControl(image);
      return;
    }

    let button = controls.get(image);
    if (!button) {
      button = (blobUrl ? claimOrphanedControl(blobUrl) : null) || createControl(image);
      controls.set(image, button);
    }

    const kind = image.tagName?.toLowerCase() === "video" ? "video" : "image";
    const label = image.alt?.trim() || image.title?.trim();
    button.dataset.kind = kind;
    button.setAttribute(
      "aria-label",
      label ? `Open full-size ${kind}: ${label}` : `Open full-size ${kind}`
    );
    if (button.dataset.busy !== "1") {
      button.title = blobUrl ? `Open blob ${kind} at full size` : `Open image at full size`;
    }
    button.dataset.blobUrl = blobUrl;
    button.dataset.plainUrl = plainUrl;
    markPending(button);
    if (kind === "video") {
      markSiblingImages(image);
    }
  }

  function markPending(button) {
    if (!button) {
      return;
    }
    pendingControls.add(button);
    scheduleLayout();
  }

  // A poster image next to a freshly added video must re-check whether it is
  // now covered, otherwise both controls would stay visible.
  function markSiblingImages(media) {
    const parent = media?.parentElement;
    if (!parent) {
      return;
    }
    for (const sibling of parent.querySelectorAll("img")) {
      const button = controls.get(sibling);
      if (button) {
        pendingControls.add(button);
      }
    }
    scheduleLayout();
  }

  function findMediaForButton(button, mappedImage) {
    if (mappedImage && document.documentElement.contains(mappedImage)) {
      return mappedImage;
    }

    const blobUrl = button.dataset.blobUrl || "";
    const plainUrl = button.dataset.plainUrl || "";
    if (!blobUrl && !plainUrl) {
      return null;
    }

    return Array.from(document.querySelectorAll("img, video")).find((media) =>
      (blobUrl && utils.getBlobMediaUrl(media) === blobUrl)
      || (plainUrl && getPlainImageUrl(media) === plainUrl)
    ) || null;
  }

  let dialogsCache = null;
  let dialogCandidates = [];

  function openDialogs() {
    if (dialogsCache) {
      return dialogsCache;
    }
    if (typeof document.querySelectorAll !== "function") {
      return [];
    }

    dialogsCache = Array.from(document.querySelectorAll(DIALOG_SELECTOR));
    if (isTikTokPage) dialogCandidates = dialogsCache;
    if (isTikTokPage) {
      // A volume/menu popover with role=dialog is not a modal backdrop.
      // Hidden or inactive dialogs must not suppress the player controls.
      dialogsCache = dialogsCache.filter((dialog) => {
        if (!dialog.matches('dialog:modal, [aria-modal="true"]')) return false;
        if (dialog.closest('[hidden], [aria-hidden="true"]')) return false;
        const rect = dialog.getBoundingClientRect();
        const style = window.getComputedStyle(dialog);
        return rect.width > 0 && rect.height > 0
          && style.visibility !== "hidden" && style.display !== "none"
          && (typeof dialog.checkVisibility !== "function"
            || dialog.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
      });
    }
    return dialogsCache;
  }

  function containingDialog(media) {
    const nearest = typeof media?.closest === "function"
      ? media.closest(DIALOG_SELECTOR)
      : null;
    if (nearest && (!isTikTokPage || openDialogs().includes(nearest))) {
      return nearest;
    }

    return openDialogs().find((dialog) =>
      typeof dialog.contains === "function" && dialog.contains(media)
    ) || null;
  }

  function isTallInstagramOverlay(media, rect) {
    const onInstagram = /(^|\.)instagram\.com$/i.test(location.hostname || "");
    const viewportHeight = window.innerHeight || 0;
    const tallPortrait = rect.height > rect.width
      && rect.height >= Math.min(viewportHeight * 0.65, 520);
    return Boolean(media) && onInstagram && tallPortrait;
  }

  function storyControlInset(media, rect) {
    if (isTikTokPage) {
      // TikTok mounts its native volume controls in the upper-left strip.
      // Reserve that strip rather than competing for the same hit target.
      return controlInset + 56;
    }
    if (!isTallInstagramOverlay(media, rect)) {
      return controlInset;
    }

    // Story progress and account chrome occupy the upper strip. Keep the
    // action below that hit-tested layer instead of only raising its z-index.
    return controlInset + 44;
  }

  function highestFixedAncestor(media) {
    let element = media?.parentElement || null;
    let highest = null;
    while (element && element !== document.body && element !== document.documentElement) {
      const style = typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(element)
        : null;
      if (String(style?.position || "").toLowerCase() === "fixed") {
        highest = element;
      }
      element = element.parentElement;
    }
    return highest;
  }

  function isDialogHidden(media) {
    const dialogs = openDialogs();
    if (!dialogs.length) {
      return false;
    }

    // Media outside every open dialog sits behind the modal backdrop; its
    // control must not float above the lightbox.
    return !dialogs.some((dialog) =>
      typeof dialog.contains === "function" && dialog.contains(media)
    );
  }

  function isClippedByAncestor(media, rect) {
    // Carousel slides translated out of the clipped viewport still report
    // on-screen rects. Compare the media rect against overflow-clipping
    // ancestors instead of hit-testing, which gesture layers would defeat.
    const mediaArea = rect.width * rect.height;
    if (!(mediaArea > 0)) {
      return true;
    }

    let element = media.parentElement;
    while (element && element !== document.body && element !== document.documentElement) {
      const style = typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(element)
        : null;
      const overflowX = String(style?.overflowX ?? style?.overflow ?? "").toLowerCase();
      const overflowY = String(style?.overflowY ?? style?.overflow ?? "").toLowerCase();
      const clips = /hidden|clip|auto|scroll/.test(overflowX)
        || /hidden|clip|auto|scroll/.test(overflowY);
      if (clips && typeof element.getBoundingClientRect === "function") {
        const box = element.getBoundingClientRect();
        const overlapWidth = Math.min(rect.right, box.right) - Math.max(rect.left, box.left);
        const overlapHeight = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
        const visibleRatio = (Math.max(0, overlapWidth) * Math.max(0, overlapHeight)) / mediaArea;
        if (visibleRatio < 0.5) {
          return true;
        }
      }

      element = element.parentElement;
    }

    return false;
  }

  function isModalCoveringMedia(media, rect) {
    if (isDialogHidden(media)) {
      return true;
    }

    return isClippedByAncestor(media, rect);
  }

  // Instagram's story viewer lays its cards out inside transformed wrappers.
  // Viewport math then lands in the wrapper's own coordinate space, which is
  // why neighbouring cards showed controls in the middle of the active story.
  // Story cards are therefore anchored inside their own frame instead.
  function isInstagramStoryCard(media, rect, dialog) {
    if (!/(^|\.)instagram\.com$/i.test(location.hostname || "")) {
      return false;
    }
    if (!dialog && !isTallInstagramOverlay(media, rect)) {
      return false;
    }
    if (!(rect.width >= 120 && rect.height >= 240)) {
      return false;
    }

    // Story frames are 9:16; a 4:5 post image stays on the viewport path.
    const ratio = rect.height / rect.width;
    return ratio >= 1.55 && ratio <= 2.4;
  }

  function tightFrameHost(media, rect) {
    let host = media.parentElement;
    if (!host || host === document.body || host === document.documentElement) {
      return null;
    }

    let hostRect = host.getBoundingClientRect?.();
    if (!hostRect) {
      return null;
    }

    let element = host.parentElement;
    while (element && element !== document.body && element !== document.documentElement) {
      const elementRect = element.getBoundingClientRect?.();
      if (!elementRect) {
        break;
      }
      const stillCovers = elementRect.width + 2 >= rect.width
        && elementRect.height + 2 >= rect.height;
      const barelyGrows = elementRect.width <= rect.width * 1.6 + 12
        && elementRect.height <= rect.height * 1.6 + 12;
      if (!stillCovers || !barelyGrows) {
        break;
      }
      host = element;
      hostRect = elementRect;
      element = element.parentElement;
    }

    return { host, hostRect };
  }

  function anchorControlInFrame(button, media, rect, topInset, visibility) {
    const frame = tightFrameHost(media, rect);
    if (!frame) {
      return false;
    }

    const { host, hostRect } = frame;
    if (getComputedStyle(host).position === "static") {
      return false;
    }
    const layoutWidth = host.offsetWidth || 0;
    const layoutHeight = host.offsetHeight || 0;
    const scaleX = layoutWidth > 0 ? hostRect.width / layoutWidth : 1;
    const scaleY = layoutHeight > 0 ? hostRect.height / layoutHeight : 1;
    const safeX = scaleX > 0.1 ? scaleX : 1;
    const safeY = scaleY > 0.1 ? scaleY : 1;

    if (button.parentElement !== host) {
      button.style.setProperty("position", "absolute", "important");
      button.style.setProperty("contain", "layout style", "important");
      button.style.setProperty("float", "none", "important");
      button.style.setProperty("clear", "none", "important");
      button.style.setProperty("margin", "0", "important");
      button.style.setProperty("inline-size", "23px", "important");
      button.style.setProperty("block-size", "23px", "important");
      host.appendChild(button);
    }

    button.style.setProperty("position", "absolute", "important");
    // Inside a scaled wrapper every length is scaled too, so the inset has to
    // be expressed in the wrapper's own coordinate space.
    const insetLeft = Math.max(
      controlInset / safeX,
      (rect.left - hostRect.left + controlInset) / safeX
    );
    const insetTop = Math.max(
      topInset / safeY,
      (rect.top - hostRect.top + topInset) / safeY
    );
    button.style.left = `${insetLeft}px`;
    button.style.top = `${insetTop}px`;

    // A scaled preview card must not shrink the control with it.
    const unscaled = Math.abs(safeX - 1) < 0.02 && Math.abs(safeY - 1) < 0.02;
    button.style.setProperty("transform-origin", "top left", "important");
    button.style.setProperty(
      "transform",
      unscaled ? "none" : `scale(${1 / safeX}, ${1 / safeY})`,
      "important"
    );
    button.hidden = visibility.covered || !visibility.visible || !visibility.sufficientlyVisible;
    return true;
  }

  function positionControl(button, media, coveredByMedia = () => false) {
    if (!media) {
      return;
    }

    const rect = media.getBoundingClientRect?.()
      || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const visible = rect.width > 0
      && rect.height > 0
      && rect.bottom > 0
      && rect.right > 0
      && rect.top < window.innerHeight
      && rect.left < window.innerWidth;
    // Partially offscreen twins in background grids must not surface clamped
    // controls at the screen edge; require a meaningful visible fraction.
    const visibleWidth = Math.max(
      0,
      Math.min(rect.right, window.innerWidth || 0) - Math.max(rect.left, 0)
    );
    const visibleHeight = Math.max(
      0,
      Math.min(rect.bottom, window.innerHeight || 0) - Math.max(rect.top, 0)
    );
    const mediaArea = rect.width * rect.height;
    const sufficientlyVisible = mediaArea <= 0
      || (visibleWidth * visibleHeight) / mediaArea >= 0.3;

    const siblingCovers = visible && sufficientlyVisible && coveredByMedia();
    const covered = siblingCovers || isModalCoveringMedia(media, rect);
    const dialog = containingDialog(media);
    const tallOverlay = isTallInstagramOverlay(media, rect);
    const topInset = storyControlInset(media, rect);

    const host = media.parentElement;

    if (isInstagramStoryCard(media, rect, dialog)
      && anchorControlInFrame(button, media, rect, topInset, {
        covered,
        visible,
        sufficientlyVisible
      })) {
      button.hidden = covered || !visible || !sufficientlyVisible;
      return;
    }

    if (isInstagramPage && !dialog && !tallOverlay
      && host && host !== document.body && host !== document.documentElement
      && getComputedStyle(host).position !== "static") {
      // Mounted inside the media tile, so the browser moves the control with
      // the tile itself. The offset is set once per host instead of on every
      // scroll frame, which keeps large grids responsive.
      if (button.parentElement !== host) {
        const hostRect = host.getBoundingClientRect();
        const insetLeft = Math.max(controlInset, rect.left - hostRect.left + controlInset);
        const insetTop = Math.max(controlInset, rect.top - hostRect.top + controlInset);
        button.style.setProperty("position", "absolute", "important");
        button.style.setProperty("contain", "layout style", "important");
        button.style.setProperty("float", "none", "important");
        button.style.setProperty("clear", "none", "important");
        button.style.setProperty("margin", "0", "important");
        button.style.setProperty("inline-size", "23px", "important");
        button.style.setProperty("block-size", "23px", "important");
        host.appendChild(button);
        button.style.left = `${insetLeft}px`;
        button.style.top = `${insetTop}px`;
      }
      // Visibility is handled by the tile's own clipping, so scrolling never
      // has to touch this control again.
      button.hidden = covered || !visible || !sufficientlyVisible;
      return;
    }

    button.hidden = covered || !visible || !sufficientlyVisible;
    if (isTikTokPage) {
      button.dataset.layoutReason = !visible ? "outside-viewport"
        : !sufficientlyVisible ? "partially-visible"
        : siblingCovers ? "sibling-media"
        : isDialogHidden(media) ? "modal"
        : covered ? "ancestor-clipping" : "visible";
    }
    if (button.hidden) {
      return;
    }

    const overlayHost = isTikTokPage ? document.documentElement : (dialog
      || (tallOverlay ? highestFixedAncestor(media) : null)
      || document.documentElement);
    if (button.parentElement !== overlayHost) {
      button.style.setProperty("position", "fixed", "important");
      button.style.setProperty("contain", "layout style", "important");
      button.style.setProperty("float", "none", "important");
      button.style.setProperty("clear", "none", "important");
      button.style.setProperty("margin", "0", "important");
      overlayHost.appendChild(button);
    }
    button.style.setProperty("position", "fixed", "important");
    button.style.removeProperty("transform");
    button.style.removeProperty("transform-origin");
    button.style.setProperty("contain", "layout style", "important");
    button.style.setProperty("float", "none", "important");
    button.style.setProperty("clear", "none", "important");
    button.style.setProperty("margin", "0", "important");
    const width = button.dataset.state === "loading"
      ? Math.max(button.offsetWidth || 0, 72)
      : (button.offsetWidth || controlSize);
    const height = button.dataset.state === "error"
      ? Math.max(button.offsetHeight || 0, controlSize)
      : (button.offsetHeight || controlSize);
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(window.innerHeight, rect.bottom);
    const visibleRight = Math.min(window.innerWidth, rect.right);
    // In a short or clipped tile, use the right edge instead of pushing the
    // action below the media or back into the reserved volume-control strip.
    const useRightEdge = isTikTokPage
      && visibleBottom - visibleTop < topInset + height + controlInset;
    const left = Math.min(
      window.innerWidth - width - controlInset,
      Math.max(controlInset, useRightEdge
        ? visibleRight - width - controlInset : rect.left + controlInset),
    );
    const top = Math.min(
      window.innerHeight - height - controlInset,
      Math.max(useRightEdge ? controlInset : topInset,
        rect.top + (useRightEdge ? controlInset : topInset)),
    );
    button.style.left = `${left}px`;
    button.style.top = `${top}px`;
    const onVisibleMedia =
      rect.top >= 0 &&
      rect.left >= 0 &&
      left >= rect.left &&
      top >= rect.top &&
      left + width <= Math.min(window.innerWidth, rect.right) &&
      top + height <= visibleBottom;
    button.hidden = !onVisibleMedia;
  }

  function rectArea(rect) {
    return Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
  }

  function rectCoversRect(outer, inner) {
    const innerArea = rectArea(inner);
    if (innerArea <= 0) {
      return false;
    }

    const overlapWidth = Math.min(inner.right, outer.right) - Math.max(inner.left, outer.left);
    const overlapHeight = Math.min(inner.bottom, outer.bottom) - Math.max(inner.top, outer.top);
    return Math.max(0, overlapWidth) * Math.max(0, overlapHeight) >= innerArea * 0.8;
  }

  // Stacked twins (poster <img> behind a blob <video>, duplicated carousel
  // nodes) must not produce overlapping controls; the video or the larger
  // media wins and the smaller image control hides.
  function createSiblingCoverageCheck() {
    // The controls are out of flow. Reuse media geometry and group membership
    // within this layout pass instead of querying the same sibling group per control.
    const rectangles = new WeakMap();
    const groups = new WeakMap();
    const rectFor = node => {
      if (!rectangles.has(node)) rectangles.set(node, node.getBoundingClientRect?.());
      return rectangles.get(node);
    };
    const mediaIn = scope => {
      if (!groups.has(scope)) groups.set(scope, scope.querySelectorAll("img, video"));
      return groups.get(scope);
    };
    return media => isCoveredBySiblingMedia(media, rectFor, mediaIn);
  }

  function isCoveredBySiblingMedia(media, rectFor, mediaIn) {
    if (!media || media.tagName?.toLowerCase() !== "img") {
      return false;
    }

    const parent = media.parentElement;
    if (!parent) {
      return false;
    }

    const own = rectFor(media);
    if (!own || own.width <= 0 || own.height <= 0) {
      return false;
    }

    // Twins live in the same tile. Comparing against every image on the page
    // made this quadratic, which is why large grids froze while scrolling.
    const scopes = [parent];
    const wider = parent.parentElement;
    if (wider && wider !== document.body && mediaIn(wider).length <= 30) {
      scopes.push(wider);
    }

    for (const scope of scopes) {
      for (const other of mediaIn(scope)) {
        if (other === media) {
          continue;
        }
        const rect = rectFor(other);
        if (!rect || !rectCoversRect(rect, own)) {
          continue;
        }
        if (other.tagName?.toLowerCase() === "video"
          || rectArea(rect) >= rectArea(own) * 0.95) {
          return true;
        }
      }
    }
    return false;
  }

  function layoutControls() {
    dialogsCache = null;
    const full = pendingAll;
    pendingAll = false;
    const pending = pendingControls;
    pendingControls = new Set();
    const coveredBySibling = createSiblingCoverageCheck();

    controls.forEach((button, image) => {
      if (!full && !pending.has(button) && !needsViewportLayout(button)) {
        return;
      }
      if (!document.documentElement.contains(image) && button.dataset.busy !== "1") {
        removeControl(image);
        return;
      }
      positionControl(
        button,
        findMediaForButton(button, image),
        () => coveredBySibling(image)
      );
    });

    orphanedControls.forEach((button) => {
      positionControl(button, findMediaForButton(button, null));
    });
  }

  function needsViewportLayout(button) {
    return button.style.position === "fixed";
  }

  function scheduleLayout(force = false) {
    if (force) {
      pendingAll = true;
    }
    if (layoutTimer) {
      return;
    }

    layoutTimer = window.setTimeout(() => {
      layoutTimer = 0;
      layoutControls();
    }, 90);
  }

  function handleScrollLayout() {
    // Anchored controls move with their tile; only detached media needs a
    // refresh on scroll.
    if (scrollTimer) return;
    scrollTimer = window.setTimeout(() => {
      scrollTimer = 0;
      dialogsCache = null;
      const coveredBySibling = createSiblingCoverageCheck();
      controls.forEach((button, image) => {
        if (needsViewportLayout(button)) {
          positionControl(button, image, () => coveredBySibling(image));
        }
      });
    }, 120);
  }

  function scheduleLayoutForce() {
    scheduleLayout(true);
  }

  function syncImages() {
    const media = Array.from(document.querySelectorAll("img, video"));
    const currentMedia = new Set(media);
    media.forEach(syncControl);
    controls.forEach((button, image) => {
      if (!currentMedia.has(image)) {
        removeControl(image);
      }
    });
    scheduleLayout();
  }

  let activeGallery = null;

  async function startGallery() {
    const items = getBlobMediaItems().slice(0, 100);
    if (!items.length) return {opened:false,error:"No media found."};
    const registration = await browser.runtime.sendMessage({type:"registerBlobGallery",count:items.length});
    if (typeof registration?.id !== "string") return {opened:false,error:"Could not start gallery."};
    activeGallery = {id:registration.id,items};
    return openItem(items[0],{id:registration.id,index:0});
  }

  function handleMessage(message) {
    if (message?.type === "openMediaGallery") return startGallery();
    if (message?.type === "readGalleryItem") {
      const current = activeGallery;
      if (!current || current.id !== message.id || !Number.isInteger(message.index) ||
          message.index < 0 || message.index >= current.items.length) {
        return Promise.resolve({opened:false,error:"The gallery expired. Open it again from the source tab."});
      }
      return openItem(current.items[message.index], {id:current.id,index:message.index});
    }
    if (message?.type === "getBlobImages") {
      return Promise.resolve({ images: getBlobImages() });
    }

    if (message?.type === "openAllBlobImages") {
      return openImages(getBlobMediaItems());
    }

    if (message?.type === "cancelBlobMediaStream") {
      const request = streamRequests.get(message.sourceRequestId);
      if (request) {
        failStreamRequest(
          request,
          new Error(message.error || "The streaming viewer was closed"),
          false
        );
      }
      return Promise.resolve({ cancelled: Boolean(request) });
    }

    return undefined;
  }

  function handleKeydown(event) {
    if (!event.altKey || !event.shiftKey || event.code !== "KeyI") {
      return;
    }

    const [firstItem] = getBlobMediaItems();
    if (!firstItem) {
      return;
    }

    event.preventDefault();
    void openItem(firstItem);
  }

  function handleTikTokMediaEvent(event) {
    if (event.target?.tagName !== "VIDEO" || !event.target.isConnected) return;
    syncControl(event.target);
    scheduleLayout();
  }

  function teardown() {
    if (destroyed) {
      return;
    }

    destroyed = true;
    browser.storage?.onChanged?.removeListener?.(handleStorageChange);
    observer?.disconnect();
    observer = null;

    if (layoutTimer) {
      clearTimeout(layoutTimer);
      layoutTimer = 0;
    }
    pendingControls.clear();
    if (scrollTimer) {
      clearTimeout(scrollTimer);
      scrollTimer = 0;
    }

    controls.forEach((button) => button.remove());
    controls.clear();
    dialogsCache = null;
    dialogCandidates = [];
    orphanedControls.forEach((button) => button.remove());
    orphanedControls.clear();

    bridgeRequests.forEach((request, requestId) => {
      if (isTikTokPage && request.kind === "video") void browser.runtime.sendMessage({type:"blobViewerTikTokCancelDownload",requestId}).catch(()=>{});
      clearTimeout(request.timer);
      request.reject(new Error("The page media reader was closed"));
    });
    bridgeRequests.clear();
    Array.from(streamRequests.values()).forEach((request) => {
      failStreamRequest(request, new Error("The page media reader was closed"));
    });
    streamRequests.clear();
    profilePayloadRequests.forEach((request) => {
      clearTimeout(request.timer);
      request.reject(new Error("The page media reader was closed"));
    });
    profilePayloadRequests.clear();
    mediaPayloadRequests.forEach((request) => {
      clearTimeout(request.timer);
      request.reject(new Error("The page media reader was closed"));
    });
    mediaPayloadRequests.clear();
    rejectBridgeReady?.(new Error("The page media reader was closed"));
    resolveBridgeReady = null;
    rejectBridgeReady = null;
    if (bridgeInstallTimer) {
      window.clearTimeout(bridgeInstallTimer);
      bridgeInstallTimer = 0;
    }
    bridgeReadyPromise = null;
    bridgeReady = false;
    window.postMessage({ source: bridgeSource, type: bridgeTeardownType }, "*");
    window.removeEventListener("message", handleBridgeMessage);

    browser.runtime.onMessage.removeListener(handleMessage);
    document.removeEventListener(teardownEvent, teardown);
    document.removeEventListener("blob-viewer-debug", handleDebugRequest);
    document.removeEventListener("keydown", handleKeydown, true);
    window.removeEventListener("scroll", handleScrollLayout, true);
    if (isTikTokPage) tiktokMediaEvents.forEach(type => document.removeEventListener(type, handleTikTokMediaEvent, true));
    window.removeEventListener("resize", scheduleLayoutForce);
  }

  window.addEventListener("message", handleBridgeMessage);
  browser.runtime.onMessage.addListener(handleMessage);
  document.addEventListener(teardownEvent, teardown);
  document.addEventListener("keydown", handleKeydown, true);
  window.addEventListener("scroll", handleScrollLayout, { passive: true, capture: true });
  window.addEventListener("resize", scheduleLayoutForce, { passive: true });

  if (isTikTokPage) tiktokMediaEvents.forEach(type => document.addEventListener(type, handleTikTokMediaEvent, true));

  observer = new MutationObserver((mutations) => {
    let changed = false;
    let dialogs = false;
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        const target = mutation.target;
        if (target && (target.tagName === "IMG" || target.tagName === "VIDEO")) {
          if (!isTikTokPage || ["src", "srcset"].includes(mutation.attributeName)) {
            syncControl(target);
            changed = true;
          } else if (controls.has(target)) {
            markPending(controls.get(target));
          }
        }
        if (isTikTokPage && target?.tagName === "SOURCE" && target.parentElement?.tagName === "VIDEO") {
          syncControl(target.parentElement);
          changed = true;
        }
        if (isTikTokPage && target?.nodeType === Node.ELEMENT_NODE
          && !target.closest(".blob-image-viewer__control")) {
          const attr = mutation.attributeName;
          if (["role", "aria-modal", "open", "hidden", "aria-hidden"].includes(attr)
            || target.matches(DIALOG_SELECTOR)
            || (dialogCandidates.some(dialog => target.contains(dialog)))) dialogs = true;
        }
        continue;
      }

      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) {
          continue;
        }
        if (node.matches("img, video")) {
          syncControl(node);
        }
        const media = node.querySelectorAll("img, video");
        if (media.length) {
          media.forEach(syncControl);
          changed = true;
        }
        if (node.matches(DIALOG_SELECTOR) || node.querySelector(DIALOG_SELECTOR)) {
          dialogs = true;
        }
      }

      for (const node of mutation.removedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) {
          continue;
        }
        if (isTikTokPage && node.matches(".blob-image-viewer__control")
          && !node.isConnected && Array.from(controls.values()).includes(node)) {
          markPending(node);
        }
        if (node.matches("img, video") && (!isTikTokPage || !node.isConnected)) {
          removeControl(node);
        }
        const media = node.querySelectorAll("img, video");
        if (media.length) {
          media.forEach(item => { if (!isTikTokPage || !item.isConnected) removeControl(item); });
          changed = true;
        }
        if (node.matches(DIALOG_SELECTOR) || node.querySelector(DIALOG_SELECTOR)) {
          dialogs = true;
        }
      }
    }

    if (dialogs) {
      scheduleLayout(true);
      return;
    }
    if (changed) {
      scheduleLayout();
    }
  });
  observer.observe(isTikTokPage ? document.documentElement : (document.body || document.documentElement), {
    attributes: true,
    attributeFilter: isTikTokPage
      ? ["src", "srcset", "role", "aria-modal", "open", "hidden", "aria-hidden", "style", "class"]
      : ["src", "srcset"],
    childList: true,
    subtree: true
  });

  window.addEventListener("pagehide", teardown, { once: true });

  // The page bridge captures Instagram API payloads, which is the only route
  // to the untouched original file. It used to be installed on the first
  // extraction, but story payloads arrive while the viewer opens, so by the
  // time the user clicks, the response is long gone and only recording is
  // left. Install the capture up front on Instagram.
  if (/(^|\.)instagram\.com$/i.test(location.hostname || "")) {
    void ensurePageBridge().catch(() => {});
  }

  document.addEventListener("blob-viewer-debug", handleDebugRequest);

  syncImages();
})();

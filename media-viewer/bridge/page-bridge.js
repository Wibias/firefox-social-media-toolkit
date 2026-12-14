(() => {
  "use strict";

  const source = "blob-image-viewer";
  const readyType = "ready";
  const pingType = "ping";
  const requestType = "read-blob";
  const streamRequestType = "stream-blob";
  const cancelType = "cancel-read-blob";
  const responseType = "read-blob-result";
  const progressType = "read-blob-progress";
  const streamResponseType = "stream-blob-result";
  const profileRequestType = "read-profile-payloads";
  const profileResponseType = "read-profile-payloads-result";
  const mediaRequestType = "read-media-payloads";
  const mediaResponseType = "read-media-payloads-result";
  const imageResolveType = "resolve-image-candidates";
  const imageResolveResponseType = "resolve-image-candidates-result";
  const teardownType = "teardown";
  const marker = "__blobImageViewerPageBridge";
  const imageBlobFetchTimeoutMs = 4000;
  const videoBlobFetchTimeoutMs = 90000;
  const imageLoadTimeoutMs = 5000;
  const videoCaptureTimeoutMs = 90000;
  const videoSeekTimeoutMs = 8000;
  const videoBlobStablePollMs = 400;

  const onTikTok = /(^|\.)tiktok\.com$/i.test(typeof location === "undefined" ? "" : location.hostname || "");
  const earlyTikTok = onTikTok && window.__blobViewerTikTokEarlyOptIn === true;
  const onInstagram = /(^|\.)instagram\.com$/i.test(typeof location === "undefined" ? "" : location.hostname || "");
  if (onTikTok) delete window.__blobViewerTikTokEarlyOptIn;

  if (window[marker]) {
    return;
  }

  window[marker] = true;
  const reads = new Map();
  let active = true;
  const restoreHooks = [];
  let associationTimer = null;
  let associationObserver = null;
  function recordHook(target, key, original) {
    const installed = target[key];
    restoreHooks.push(() => { if (target[key] === installed) target[key] = original; });
  }
  function boundedSet(map, key, value) {
    map.delete(key);
    map.set(key, value);
    while (map.size > 256) map.delete(map.keys().next().value);
  }

  const mediaVersionUtils = globalThis.BlobImageViewerMediaVersions || null;
  const profilePayloads = [];
  const profilePayloadLimit = 6;
  const profilePayloadByteLimit = 1024 * 1024;
  // Post and feed payloads carry every rendition, which is the only reliable
  // route to the original photo or video file behind an MSE blob.
  // Payloads are parsed into compact entries right away. Keeping the raw text
  // forced a tiny ring buffer (four responses), so the payload of the clicked
  // post was regularly displaced while scrolling reels or switching stories.
  const mediaPayloadIndex = [];
  const mediaPayloadEntryLimit = 240;
  const mediaPayloadVariantLimit = 256;
  const mediaPayloadQueueLimit = 12;
  const mediaPayloadByteLimit = 8 * 1024 * 1024;
  const mediaPayloadQueue = [];
  let mediaPayloadQueueScheduled = false;
  // Content types observed for CDN responses, so a media URL does not have to
  // carry ".mp4" or a readable efg hint to be classified correctly.
  const observedMediaTypes = new Map();
  const observedMediaTypeLimit = 400;
  // Maps blob: video URLs → CDN mp4 candidates observed around the same time.
  // Without this, page-wide "largest mp4" ranking opens the wrong reel.
  const blobToNetworkVideos = new Map();
  const blobToNetworkAudios = new Map();
  const recentNetworkVideos = [];
  const recentNetworkAudios = [];
  const recentNetworkVideoLimit = 40;

  function respond(message, transfer) {
    if (active) window.postMessage({ source, ...message }, "*", transfer || []);
  }

  function rememberMediaPayload(text, url) {
    if (!active || typeof text !== "string" || !text
      || text.length > mediaPayloadByteLimit
      || !/"(?:video_versions|image_versions2|video_dash_manifest)"/.test(text)) {
      return;
    }
    queueMediaPayload(text);
  }

  function mediaEntryKey(entry) {
    const code = String(entry?.shortcode || "");
    const mediaId = String(entry?.mediaId || "");
    if (code || mediaId) {
      return code + "|" + mediaId;
    }
    const first = entry?.videos?.[0]?.url || entry?.images?.[0]?.url || entry?.audios?.[0]?.url || "";
    return first ? "url|" + first : "";
  }

  function mergeIndexedEntry(existing, entry) {
    for (const kind of ["videos", "images", "audios"]) {
      // Signed URLs rotate even for the same rendition. Keep fresh candidates
      // before older fallbacks so the per-post limit cannot pin expired links.
      const seen = new Set();
      const versions = [];
      for (const batch of [entry[kind], existing[kind]]) {
        for (const item of batch || []) {
          if (versions.length === mediaPayloadVariantLimit) break;
          if (!item?.url || seen.has(item.url)) continue;
          seen.add(item.url);
          versions.push(item);
        }
      }
      existing[kind] = versions;
    }
  }

  function indexMediaEntries(entries) {
    (Array.isArray(entries) ? entries : []).slice(0, 80).forEach((entry) => {
      const key = mediaEntryKey(entry);
      if (!key) {
        return;
      }
      const index = mediaPayloadIndex.findIndex((candidate) => candidate.key === key);
      if (index >= 0) {
        const [existing] = mediaPayloadIndex.splice(index, 1);
        mergeIndexedEntry(existing, entry);
        mediaPayloadIndex.unshift(existing);
        return;
      }
      const indexed = {
        key,
        shortcode: String(entry.shortcode || ""),
        mediaId: String(entry.mediaId || "")
      };
      mergeIndexedEntry(indexed, entry);
      mediaPayloadIndex.unshift(indexed);
      if (mediaPayloadIndex.length > mediaPayloadEntryLimit) {
        mediaPayloadIndex.length = mediaPayloadEntryLimit;
      }
    });
  }

  function drainMediaPayloadQueue() {
    mediaPayloadQueueScheduled = false;
    if (!mediaVersionUtils) {
      mediaPayloadQueue.length = 0;
      return;
    }
    while (mediaPayloadQueue.length) {
      const text = mediaPayloadQueue.shift();
      try {
        indexMediaEntries(mediaVersionUtils.extractMediaVersions(text));
      } catch {
        // A malformed response must not break capture for the next one.
      }
    }
  }

  function queueMediaPayload(text) {
    mediaPayloadQueue.push(text);
    if (mediaPayloadQueue.length > mediaPayloadQueueLimit) {
      mediaPayloadQueue.shift();
    }
    if (mediaPayloadQueueScheduled) {
      return;
    }
    mediaPayloadQueueScheduled = true;
    const schedule = typeof window.setTimeout === "function"
      ? window.setTimeout.bind(window)
      : (fn) => fn();
    schedule(drainMediaPayloadQueue, 0);
  }

  function rememberObservedMediaType(url, contentType) {
    if (!active || typeof url !== "string") {
      return;
    }
    if (!/cdninstagram\.com|fbcdn\.net/i.test(url)) {
      return;
    }
    const type = String(contentType || "").split(";")[0].trim().toLowerCase();
    const kind = type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "";
    if (!kind) {
      return;
    }
    const key = normalizeNetworkVideoUrl(url);
    if (!observedMediaTypes.has(key)) {
      while (observedMediaTypes.size >= observedMediaTypeLimit) {
        observedMediaTypes.delete(observedMediaTypes.keys().next().value);
      }
    }
    observedMediaTypes.set(key, kind);
  }

  function observedMediaKind(url) {
    return observedMediaTypes.get(normalizeNetworkVideoUrl(url)) || "";
  }

  function rememberProfilePayload(text, url) {
    if (!active || typeof text !== "string"
      || !/(?:hd_profile_pic|profile_pic_url)/i.test(text)
      || text.length > profilePayloadByteLimit) {
      return;
    }

    let endpoint = "network response";
    try {
      endpoint = new URL(url, location.href).pathname;
    } catch {
      // Keep the generic label.
    }
    profilePayloads.unshift({ endpoint, text });
    if (profilePayloads.length > profilePayloadLimit) {
      profilePayloads.length = profilePayloadLimit;
    }
  }

  function isInstagramApiUrl(value) {
    try {
      const valueUrl = typeof value === "string" ? value : value?.url || value?.href || "";
      const url = new URL(valueUrl, location.href);
      return /(^|\.)instagram\.com$/i.test(url.hostname)
        && /^\/(?:api|graphql)\//i.test(url.pathname);
    } catch {
      return false;
    }
  }

  function installProfileResponseCapture() {
    if (typeof window.fetch === "function") {
      const originalFetch = window.fetch;
      window.fetch = async function capturedFetch(input, init) {
        const response = await originalFetch.call(this, input, init);
        if (!active) return response;
        try {
          const url = typeof input === "string" ? input : input?.url || "";
          if (isInstagramApiUrl(url)) {
            void response.clone().text().then((text) => {
              rememberProfilePayload(text, url);
              rememberMediaPayload(text, url);
            }).catch(() => {});
          } else {
            rememberObservedMediaType(url, response.headers?.get?.("content-type") || "");
          }
        } catch {
          // Capture must never affect the page request.
        }
        return response;
      };
      recordHook(window, "fetch", originalFetch);
    }

    const prototype = window.XMLHttpRequest?.prototype;
    if (prototype) {
      const originalOpen = prototype.open;
      const originalSend = prototype.send;
      prototype.open = function capturedOpen(method, url, ...rest) {
        if (!active) return originalOpen.call(this, method, url, ...rest);
        const rawUrl = typeof url === "string" ? url : String(url || "");
        try {
          this.__blobImageViewerProfileUrl = new URL(rawUrl, location.href).href;
        } catch {
          this.__blobImageViewerProfileUrl = rawUrl;
        }
        return originalOpen.call(this, method, url, ...rest);
      };
      recordHook(prototype, "open", originalOpen);
      prototype.send = function capturedSend(...args) {
        if (!active) return originalSend.apply(this, args);
        this.addEventListener("loadend", () => {
          const url = this.__blobImageViewerProfileUrl || "";
          if (!active) {
            return;
          }
          if (!isInstagramApiUrl(url)) {
            try {
              rememberObservedMediaType(url, this.getResponseHeader("content-type") || "");
            } catch {}
            return;
          }
          // responseText throws when the page asked for responseType "json",
          // which is how Instagram fetches several of its payloads.
          let text = "";
          try {
            text = this.responseText || "";
          } catch {
            try {
              text = this.response && typeof this.response === "object"
                ? JSON.stringify(this.response)
                : "";
            } catch {
              text = "";
            }
          }
          rememberProfilePayload(text, url);
          rememberMediaPayload(text, url);
        }, { once: true });
        return originalSend.apply(this, args);
      };
      recordHook(prototype, "send", originalSend);
    }
  }

  // Profile/feed response capture only consumes Instagram API payloads.
  // Never replace fetch/XHR on unrelated pages, even in early tracing mode.
  const pageHost = typeof location !== "undefined"
    ? (location.hostname || (() => { try { return new URL(location.href).hostname; } catch { return ""; } })())
    : "";
  if (/(^|\.)instagram\.com$/i.test(pageHost)) installProfileResponseCapture();

  function rememberNetworkVideoUrl(url, when, activeBlob) {
    if (!active) return;
    const normalized = normalizeNetworkVideoUrl(url);
    const kind = classifyNetworkMediaUrl(normalized);
    if (!kind) {
      return;
    }

    const bucket = kind === "audio" ? recentNetworkAudios : recentNetworkVideos;
    const existing = bucket.find((entry) => entry.url === normalized);
    if (existing) {
      existing.when = Math.max(existing.when, when);
    } else {
      bucket.push({ url: normalized, when });
      bucket.sort((left, right) => right.when - left.when);
      if (bucket.length > recentNetworkVideoLimit) {
        bucket.length = recentNetworkVideoLimit;
      }
    }

    // Live MSE loads: attribute fresh CDN fetches to the active/visible video.
    const blobUrl = activeBlob();
    if (blobUrl) {
      const map = kind === "audio" ? blobToNetworkAudios : blobToNetworkVideos;
      const known = map.get(blobUrl) || [];
      boundedSet(map, blobUrl, Array.from(new Set([normalized, ...known])).slice(0, 8));
    }
  }

  function rememberNetworkResources(entries, fallbackWhen = 0) {
    // All entries in this synchronous batch see the same viewport. Resolve
    // it lazily, so a batch without media URLs never measures video geometry.
    let blobUrl;
    const activeBlob = () => blobUrl ??= activeVideoBlobUrl();
    for (const entry of entries) {
      rememberNetworkVideoUrl(
        entry.name,
        entry.responseEnd || entry.startTime || fallbackWhen,
        activeBlob
      );
    }
  }

  // MSE playback hides the file behind a blob URL. The bytes the player appends
  // come from one specific CDN URL, so tracing that hand-off names the exact
  // file for the exact element instead of ranking network traffic by timing.
  const bufferSourceUrls = new WeakMap();
  const mediaSourceUrls = new WeakMap();
  const sourceBufferBlobUrls = new WeakMap();
  // Instagram serves video and audio as separate streams; only the
  // SourceBuffer's mime type tells them apart, not the CDN URL.
  const sourceBufferKinds = new WeakMap();

  function installMseTracing() {
    try {
      if (typeof Response === "function" && Response.prototype.arrayBuffer) {
        const originalArrayBuffer = Response.prototype.arrayBuffer;
        Response.prototype.arrayBuffer = function tracedArrayBuffer() {
          const url = typeof this.url === "string" ? this.url : "";
          return originalArrayBuffer.call(this).then((buffer) => {
            try {
              if (active && buffer instanceof ArrayBuffer && url) {
                bufferSourceUrls.set(buffer, url);
              }
            } catch {
              // Tracing must never affect playback.
            }
            return buffer;
          });
        };
        recordHook(Response.prototype, "arrayBuffer", originalArrayBuffer);
      }

      if (typeof URL.createObjectURL === "function") {
        const originalCreate = URL.createObjectURL;
        URL.createObjectURL = function tracedCreateObjectURL(subject) {
          const url = originalCreate.call(URL, subject);
          try {
            if (active && typeof MediaSource === "function" && subject instanceof MediaSource) {
              mediaSourceUrls.set(subject, url);
            }
          } catch {
            // Tracing must never affect playback.
          }
          return url;
        };
        recordHook(URL, "createObjectURL", originalCreate);
      }

      const mediaSourceProto = typeof MediaSource === "function" ? MediaSource.prototype : null;
      if (mediaSourceProto?.addSourceBuffer) {
        const originalAdd = mediaSourceProto.addSourceBuffer;
        mediaSourceProto.addSourceBuffer = function tracedAddSourceBuffer(type) {
          const sourceBuffer = originalAdd.call(this, type);
          try {
            const blobUrl = mediaSourceUrls.get(this);
            if (active && sourceBuffer && blobUrl) {
              sourceBufferBlobUrls.set(sourceBuffer, blobUrl);
              sourceBufferKinds.set(
                sourceBuffer,
                /^audio\//i.test(String(type || "")) ? "audio" : "video"
              );
            }
          } catch {
            // Tracing must never affect playback.
          }
          return sourceBuffer;
        };
        recordHook(mediaSourceProto, "addSourceBuffer", originalAdd);
      }

      const sourceBufferProto = typeof SourceBuffer === "function" ? SourceBuffer.prototype : null;
      if (sourceBufferProto?.appendBuffer) {
        const originalAppend = sourceBufferProto.appendBuffer;
        sourceBufferProto.appendBuffer = function tracedAppendBuffer(data) {
          try {
            const blobUrl = sourceBufferBlobUrls.get(this);
            const buffer = data instanceof ArrayBuffer
              ? data
              : (ArrayBuffer.isView(data) && data.buffer instanceof ArrayBuffer ? data.buffer : null);
            const cdnUrl = buffer ? bufferSourceUrls.get(buffer) : "";
            if (active && blobUrl && cdnUrl) {
              const bucket = sourceBufferKinds.get(this) === "audio"
                ? blobToNetworkAudios
                : blobToNetworkVideos;
              const known = bucket.get(blobUrl) || [];
              boundedSet(bucket,
                blobUrl,
                Array.from(new Set([cdnUrl, ...known])).slice(0, 8)
              );
            }
          } catch {
            // Tracing must never affect playback.
          }
          return originalAppend.call(this, data);
        };
        recordHook(sourceBufferProto, "appendBuffer", originalAppend);
      }
    } catch {
      // Older engines without MSE simply keep the timing based mapping.
    }
  }

  // On-demand TikTok extraction uses existing network/element fallbacks.
  // Do not patch live player primitives unless early tracing was explicitly requested.
  if (!onTikTok || earlyTikTok) installMseTracing();

  function mediaVisibilityScore(media) {
    if (!(media instanceof HTMLVideoElement)) {
      return -1;
    }
    const rect = media.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) {
      return -1;
    }
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 1;
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1;
    const visibleHeight = Math.max(0, Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0));
    const visibleWidth = Math.max(0, Math.min(rect.right, viewportWidth) - Math.max(rect.left, 0));
    const area = visibleHeight * visibleWidth;
    if (area <= 0) {
      return -1;
    }
    let score = area;
    if (!media.paused && !media.ended) {
      score *= 8;
    }
    return score;
  }

  function activeVideoBlobUrl() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
      return "";
    }

    let best = null;
    let bestScore = 0;
    document.querySelectorAll("video").forEach((video) => {
      const score = mediaVisibilityScore(video);
      if (score > bestScore) {
        best = video;
        bestScore = score;
      }
    });
    const blobUrl = best?.currentSrc || best?.src || "";
    return blobUrl.startsWith("blob:") ? blobUrl : "";
  }

  function associateBlobWithRecentNetworkVideos(blobUrl) {
    if (typeof blobUrl !== "string" || !blobUrl.startsWith("blob:")) {
      return;
    }
    if (!blobToNetworkVideos.has(blobUrl) || !blobToNetworkVideos.get(blobUrl).length) {
      const related = recentNetworkVideos.slice(0, 4).map((entry) => entry.url);
      if (related.length) {
        boundedSet(blobToNetworkVideos, blobUrl, related);
      }
    }
    if (!blobToNetworkAudios.has(blobUrl) || !blobToNetworkAudios.get(blobUrl).length) {
      const relatedAudio = recentNetworkAudios.slice(0, 4).map((entry) => entry.url);
      if (relatedAudio.length) {
        boundedSet(blobToNetworkAudios, blobUrl, relatedAudio);
      }
    }
  }

  function watchVideoBlobAssociations() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
      return;
    }

    const scan = () => {
      if (!active) return;
      document.querySelectorAll("video").forEach((video) => {
        const blobUrl = video.currentSrc || video.src || "";
        if (!blobUrl.startsWith("blob:")) {
          return;
        }
        associateBlobWithRecentNetworkVideos(blobUrl);
      });
    };

    scan();
    if (typeof window !== "undefined" && typeof window.setInterval === "function") {
      associationTimer = window.setInterval(scan, 750);
    }

    if (typeof PerformanceObserver === "function") {
      try {
        const observer = new PerformanceObserver((list) => {
          const now = typeof performance !== "undefined" ? performance.now() : 0;
          rememberNetworkResources(list.getEntries(), now);
          scan();
        });
        observer.observe({ type: "resource", buffered: true });
        associationObserver = observer;
      } catch {
        // Older engines may reject type/buffered; resource scan still works.
      }
    }

    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      rememberNetworkResources(performance.getEntriesByType("resource"));
    }
  }

  watchVideoBlobAssociations();

  function throwIfAborted(controller) {
    if (controller?.signal.aborted) {
      throw new Error("Media extraction was cancelled");
    }
  }

  function waitForEvent(target, eventName, timeoutMs, controller, prepare) {
    throwIfAborted(controller);

    return new Promise((resolve, reject) => {
      let timer = 0;

      const cleanup = () => {
        target.removeEventListener(eventName, handleEvent);
        controller?.signal.removeEventListener("abort", handleAbort);
        window.clearTimeout(timer);
      };
      const handleEvent = () => {
        cleanup();
        resolve();
      };
      const handleAbort = () => {
        cleanup();
        reject(new Error("Media extraction was cancelled"));
      };

      target.addEventListener(eventName, handleEvent, { once: true });
      controller?.signal.addEventListener("abort", handleAbort, { once: true });
      timer = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Media did not become ready within ${timeoutMs}ms`));
      }, timeoutMs);
      try {
        prepare?.();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  function sleep(ms, controller) {
    throwIfAborted(controller);
    return new Promise((resolve, reject) => {
      let timer = 0;
      const finish = () => {
        controller?.signal.removeEventListener("abort", onAbort);
        window.clearTimeout(timer);
        resolve();
      };
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new Error("Media extraction was cancelled"));
      };
      controller?.signal.addEventListener("abort", onAbort, { once: true });
      timer = window.setTimeout(finish, ms);
    });
  }

  function isFetchNetworkError(error) {
    const name = error?.name || "";
    const message = error instanceof Error ? error.message : String(error || "");
    return name === "TypeError"
      || name === "NetworkError"
      || /NetworkError|Failed to fetch|NetworkError when attempting to fetch/i.test(message);
  }

  async function fetchBlob(url, controller, timeoutMs = imageBlobFetchTimeoutMs) {
    const fetchController = typeof AbortController === "function"
      ? new AbortController()
      : null;
    const abortFetch = () => fetchController?.abort();
    let timer = 0;
    controller?.signal.addEventListener("abort", abortFetch, { once: true });

    try {
      const options = {};
      if (fetchController) {
        options.signal = fetchController.signal;
      }
      // Instagram CDN is signed via query params and does not allow credentialed
      // CORS (Access-Control-Allow-Credentials). Use omit for https fetches.
      if (/^https?:/i.test(url)) {
        options.credentials = "omit";
        options.mode = "cors";
      }

      const response = await Promise.race([
        fetch(url, options),
        new Promise((resolve, reject) => {
          timer = window.setTimeout(() => {
            fetchController?.abort();
            reject(new Error("The blob fetch timed out"));
          }, timeoutMs);
        })
      ]);
      if (!response || response.ok === false || typeof response.blob !== "function") {
        throw new Error("The page could not read this blob");
      }

      return response.blob();
    } catch (error) {
      throwIfAborted(controller);
      if (isFetchNetworkError(error)) {
        throw new Error("The video URL is not readable yet (network/blob revoked)");
      }
      throw error instanceof Error ? error : new Error("The page could not read this blob");
    } finally {
      window.clearTimeout(timer);
      controller?.signal.removeEventListener("abort", abortFetch);
    }
  }

  function findMediaElement(url, kind) {
    const tagName = kind === "video" ? "VIDEO" : "IMG";
    return Array.from(document.querySelectorAll("img, video"))
      .find((media) => media.tagName === tagName
        && (media.currentSrc === url || media.src === url));
  }

  function getBufferedEnd(media) {
    const ranges = media?.buffered;
    if (!ranges || ranges.length === 0) {
      return 0;
    }

    let end = 0;
    for (let index = 0; index < ranges.length; index += 1) {
      const start = ranges.start(index);
      const rangeEnd = ranges.end(index);
      if (start <= end + 0.5) {
        end = Math.max(end, rangeEnd);
      }
    }
    return end;
  }

  function reportProgress(requestId, ratio, detail, debug) {
    if (typeof requestId !== "string") {
      return;
    }

    respond({
      type: progressType,
      requestId,
      ratio: Math.max(0, Math.min(1, Number(ratio) || 0)),
      detail: typeof detail === "string" ? detail : "",
      debug: debug && typeof debug === "object" ? debug : null
    });
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) {
      return `${value}B`;
    }
    if (value < 1024 * 1024) {
      return `${(value / 1024).toFixed(1)}KB`;
    }
    return `${(value / (1024 * 1024)).toFixed(2)}MB`;
  }

  function resolveLiveVideo(url, fallback) {
    return findMediaElement(url, "video") || fallback || null;
  }

  function getPageDuration(media) {
    return media && Number.isFinite(media.duration) && media.duration > 0
      ? media.duration
      : null;
  }

  async function ensurePageMetadata(media, controller, timeoutMs) {
    if (!media || getPageDuration(media)) {
      return;
    }
    try {
      await waitForEvent(media, "loadedmetadata", timeoutMs, controller);
    } catch {
      // Still unknown; the duration checks then treat it as unconstrained.
    }
  }

  function getPageBufferRatio(media) {
    const pageDuration = getPageDuration(media);
    if (!pageDuration) {
      return 0;
    }
    return Math.max(0, Math.min(1, getBufferedEnd(media) / pageDuration));
  }

  function isPageBufferComplete(media) {
    return getPageBufferRatio(media) >= 0.98;
  }

  async function blobHasFourcc(blob, fourcc) {
    if (!(blob instanceof Blob) || blob.size < 8 || typeof fourcc !== "string" || fourcc.length !== 4) {
      return false;
    }

    const codes = [
      fourcc.charCodeAt(0),
      fourcc.charCodeAt(1),
      fourcc.charCodeAt(2),
      fourcc.charCodeAt(3)
    ];
    const windows = [[0, Math.min(blob.size, 1024 * 1024)]];
    if (blob.size > 1024 * 1024) {
      windows.push([Math.max(0, blob.size - (2 * 1024 * 1024)), blob.size]);
    }

    for (const [start, end] of windows) {
      const buffer = new Uint8Array(await blob.slice(start, end).arrayBuffer());
      for (let index = 0; index <= buffer.length - 4; index += 1) {
        if (
          buffer[index] === codes[0]
          && buffer[index + 1] === codes[1]
          && buffer[index + 2] === codes[2]
          && buffer[index + 3] === codes[3]
        ) {
          return true;
        }
      }
    }

    return false;
  }

  async function looksLikeVideoBlob(blob) {
    if (!(blob instanceof Blob) || blob.size < 64) {
      return false;
    }

    const mime = typeof blob.type === "string" ? blob.type : "";
    if (/javascript|json|text\/|css|wasm/i.test(mime)) {
      return false;
    }

    try {
      const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
      // ISO BMFF / MP4: ....ftyp
      if (head.length >= 8
        && head[4] === 0x66
        && head[5] === 0x74
        && head[6] === 0x79
        && head[7] === 0x70) {
        return true;
      }
      // WebM / Matroska EBML header
      if (head.length >= 4
        && head[0] === 0x1a
        && head[1] === 0x45
        && head[2] === 0xdf
        && head[3] === 0xa3) {
        return true;
      }
    } catch {
      return false;
    }

    return false;
  }

  // Structural check only — never create a <video> probe here.
  // Probing incomplete Instagram blobs with HTMLMediaElement floods the
  // console with NS_ERROR_DOM_MEDIA_METADATA_ERR.
  async function isStructuredVideoBlob(blob) {
    if (!(await looksLikeVideoBlob(blob))) {
      return false;
    }

    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    const isWebm = head.length >= 4
      && head[0] === 0x1a
      && head[1] === 0x45
      && head[2] === 0xdf
      && head[3] === 0xa3;
    if (isWebm) {
      return blob.size > 10_000;
    }

    return await blobHasFourcc(blob, "moov") && await blobHasFourcc(blob, "mdat");
  }

  function decodeEfgHint(url) {
    try {
      const efg = new URL(url).searchParams.get("efg");
      if (!efg) {
        return "";
      }
      const decodedParam = decodeURIComponent(efg);
      const padded = decodedParam
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        + "=".repeat((4 - (decodedParam.length % 4)) % 4);
      return atob(padded);
    } catch {
      return "";
    }
  }

  function classifyNetworkMediaUrl(url) {
    const name = String(url || "");
    if (!/cdninstagram\.com|fbcdn\.net|instagram\.com/i.test(name)) {
      return "";
    }
    if (/\.js(\?|$)|\/rsrc\.php|javascript/i.test(name)) {
      return "";
    }
    if (/\.m4a(\?|$)/i.test(name)) {
      return "audio";
    }
    const efg = decodeEfgHint(name).toLowerCase();
    if (efg) {
      const hasAudio = /\baudio\b|audio_|_audio|aac|mp4a/.test(efg);
      const hasVideo = /\bvideo\b|video_|_video|avc|hevc|vp9|clips?\./.test(efg);
      if (hasAudio && !hasVideo) {
        return "audio";
      }
      if (hasVideo && !hasAudio) {
        return "video";
      }
      if (hasAudio && hasVideo) {
        return "video";
      }
    }
    if (/\.mp4(\?|$)/i.test(name)) {
      return "video";
    }
    return "";
  }

  function normalizeNetworkVideoUrl(url) {
    try {
      const parsed = new URL(url);
      // Instagram media pipeline logs byte-range fetches; those partial URLs are
      // not valid standalone MP4s. Strip range markers to fetch the full file.
      ["bytestart", "byteend", "range"].forEach((key) => {
        parsed.searchParams.delete(key);
      });
      return parsed.href;
    } catch {
      return url;
    }
  }

  async function probeVideoBlobMeta(blob) {
    if (!(blob instanceof Blob) || blob.size < 64) {
      return { duration: null, hasAudio: null, width: 0, height: 0 };
    }

    const objectUrl = URL.createObjectURL(blob);
    try {
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.muted = true;
      probe.playsInline = true;
      probe.src = objectUrl;
      await waitForEvent(probe, "loadedmetadata", 4000, null, () => {
        probe.load();
      });
      const duration = Number.isFinite(probe.duration) && probe.duration > 0
        ? probe.duration
        : null;
      const width = Number(probe.videoWidth) || 0;
      const height = Number(probe.videoHeight) || 0;
      let hasAudio = null;
      if (typeof probe.mozHasAudio === "boolean") {
        hasAudio = probe.mozHasAudio;
      } else if (probe.audioTracks && typeof probe.audioTracks.length === "number") {
        hasAudio = probe.audioTracks.length > 0;
      }
      probe.removeAttribute("src");
      probe.load();
      return { duration, hasAudio, width, height };
    } catch {
      return { duration: null, hasAudio: null, width: 0, height: 0 };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  function durationsMatch(pageDuration, blobDuration) {
    if (!pageDuration || !blobDuration) {
      return true;
    }
    const delta = Math.abs(pageDuration - blobDuration);
    return delta <= Math.max(1.25, pageDuration * 0.08);
  }

  // Used when the clicked item could not be identified from its poster or CDN
  // files: two story items often share a duration, so demand a close match.
  function durationsClose(pageDuration, blobDuration) {
    if (!pageDuration || !blobDuration) {
      return false;
    }
    const delta = Math.abs(pageDuration - blobDuration);
    return delta <= Math.min(0.4, Math.max(0.15, pageDuration * 0.01));
  }

  function listCandidateNetworkUrls(media, kind) {
    const ranked = new Map();
    // Entries traced from the player itself are already known to belong to the
    // requested kind, even when the URL shape suggests otherwise (Instagram
    // serves audio-only files under .mp4 paths).
    const bump = (url, size, when, weight, trusted = false) => {
      const normalized = normalizeNetworkVideoUrl(url);
      // A response Content-Type is stronger evidence than a URL suffix: Instagram
      // serves audio under .mp4 paths and video without any file extension.
      const hintedKind = observedMediaKind(normalized) || classifyNetworkMediaUrl(normalized);
      if (!trusted && hintedKind !== kind) {
        return;
      }
      const current = ranked.get(normalized) || { size: 0, when: 0, weight: 0 };
      ranked.set(normalized, {
        size: Math.max(current.size, size || 0),
        when: Math.max(current.when, when || 0),
        weight: Math.max(current.weight, weight || 0)
      });
    };

    const blobUrl = media?.currentSrc || media?.src || "";
    const associated = kind === "audio" ? blobToNetworkAudios : blobToNetworkVideos;
    const recent = kind === "audio" ? recentNetworkAudios : recentNetworkVideos;
    if (typeof blobUrl === "string" && blobUrl.startsWith("blob:")) {
      associateBlobWithRecentNetworkVideos(blobUrl);
      (associated.get(blobUrl) || []).forEach((url) => {
        bump(url, 0, performance.now(), 1000, true);
      });
    }

    recent.forEach((entry, index) => {
      bump(entry.url, 0, entry.when, 500 - index);
    });

    // Response headers are the only reliable kind for URLs without .mp4 or a
    // readable efg hint; include them even when no resource timing entry exists.
    observedMediaTypes.forEach((observedKind, url) => {
      if (observedKind === kind) {
        bump(url, 0, Date.now(), 5, true);
      }
    });

    if (typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
      performance.getEntriesByType("resource").forEach((entry) => {
        const name = entry?.name || "";
        const size = entry.decodedBodySize || entry.transferSize || 0;
        const isRange = /[?&]bytestart=|[?&]byteend=/i.test(name);
        if (size < 8_000 && !isRange) {
          return;
        }
        bump(
          name,
          size,
          entry.responseEnd || entry.startTime || 0,
          10
        );
      });
    }

    return Array.from(ranked.entries())
      .sort((left, right) => {
        const leftMeta = left[1];
        const rightMeta = right[1];
        // A traced candidate is the exact file the player uses. Without one,
        // prefer the largest file: identical durations mean the duration check
        // cannot tell a 720p from a 1080p rendition, and recency would hand
        // back whatever the player fetched last.
        const leftExact = leftMeta.weight >= 1000 ? 1 : 0;
        const rightExact = rightMeta.weight >= 1000 ? 1 : 0;
        if (rightExact !== leftExact) {
          return rightExact - leftExact;
        }
        if (rightMeta.size !== leftMeta.size) {
          return rightMeta.size - leftMeta.size;
        }
        if (rightMeta.when !== leftMeta.when) {
          return rightMeta.when - leftMeta.when;
        }
        return rightMeta.weight - leftMeta.weight;
      })
      .map(([url]) => url)
      .slice(0, 8);
  }

  async function tryFetchCompanionAudio(media, controller, requestId, videoDuration, explicitUrls = []) {
    const seen = new Set();
    const candidates = [...explicitUrls, ...listCandidateNetworkUrls(media, "audio")]
      .filter((url) => {
        if (!url || seen.has(url)) {
          return false;
        }
        seen.add(url);
        return true;
      })
      .slice(0, 8);
    if (!candidates.length) {
      return null;
    }

    reportProgress(requestId, 0.88, "Fetching companion audio…", {
      phase: "cdn-audio",
      candidates: candidates.length,
      fromPayload: explicitUrls.length > 0
    });

    for (let index = 0; index < candidates.length; index += 1) {
      throwIfAborted(controller);
      const url = candidates[index];
      try {
        const blob = await fetchBlob(url, controller, 20000);
        if (blob.size < 4_000) {
          continue;
        }
        const meta = await probeVideoBlobMeta(blob);
        if (!durationsMatch(videoDuration, meta.duration)) {
          continue;
        }
        // Audio-only files may report hasAudio true, or null on some builds.
        if (meta.hasAudio === false) {
          continue;
        }
        return {
          blob,
          mimeType: blob.type || "audio/mp4"
        };
      } catch {
        // Try the next companion candidate.
      }
    }
    return null;
  }

  async function tryFetchNetworkVideo(media, controller, requestId) {
    const pageDuration = getPageDuration(media);
    const pageAspect = Number(media?.videoWidth) && Number(media?.videoHeight)
      ? media.videoWidth / media.videoHeight
      : 0;
    const candidates = listCandidateNetworkUrls(media, "video");
    if (!candidates.length) {
      reportProgress(requestId, 0.08, "No cached mp4 candidates", {
        phase: "cdn",
        candidates: 0
      });
      return null;
    }

    const minBytes = pageDuration ? Math.max(80_000, pageDuration * 20_000) : 80_000;
    reportProgress(requestId, 0.08, "Checking cached mp4…", {
      phase: "cdn",
      candidates: candidates.length,
      pageDurationSec: pageDuration ? pageDuration.toFixed(1) : "?"
    });

    let silentCandidate = null;
    let audioCandidate = null;
    for (let index = 0; index < candidates.length; index += 1) {
      throwIfAborted(controller);
      const url = candidates[index];
      try {
        reportProgress(
          requestId,
          0.1 + (index / Math.max(candidates.length, 1)) * 0.25,
          `Fetching cached mp4… (${index + 1}/${candidates.length})`,
          {
            phase: "cdn",
            candidate: index + 1,
            candidates: candidates.length,
            urlHost: (() => {
              try {
                return new URL(url).host;
              } catch {
                return "?";
              }
            })()
          }
        );
        const blob = await fetchBlob(url, controller, 25000);
        if (blob.size < minBytes) {
          continue;
        }
        if (!(await isStructuredVideoBlob(blob))) {
          continue;
        }

        const meta = await probeVideoBlobMeta(blob);
        if (pageAspect && meta.width && meta.height
          && Math.abs((meta.width / meta.height) - pageAspect) > Math.max(0.02, pageAspect * 0.05)) {
          continue;
        }
        if (!durationsMatch(pageDuration, meta.duration)) {
          reportProgress(
            requestId,
            0.1 + (index / Math.max(candidates.length, 1)) * 0.25,
            `Cached mp4 duration mismatch (${index + 1}/${candidates.length})`,
            {
              phase: "cdn-skip",
              pageDurationSec: pageDuration ? pageDuration.toFixed(1) : "?",
              blobDurationSec: meta.duration ? meta.duration.toFixed(1) : "?"
            }
          );
          continue;
        }

        if (meta.hasAudio === false) {
          const silentResolution = (meta.width || 0) * (meta.height || 0);
          if (!silentCandidate
            || silentResolution > silentCandidate.resolution
            || (silentResolution === silentCandidate.resolution && blob.size > silentCandidate.blob.size)) {
            silentCandidate = {
              blob,
              duration: meta.duration,
              resolution: silentResolution,
              width: meta.width,
              height: meta.height
            };
          }
          reportProgress(
            requestId,
            0.1 + (index / Math.max(candidates.length, 1)) * 0.25,
            `Cached mp4 has no audio (${index + 1}/${candidates.length})`,
            {
              phase: "cdn-silent",
              blobSize: formatBytes(blob.size)
            }
          );
          continue;
        }

        const resolution = (meta.width || 0) * (meta.height || 0);
        if (!audioCandidate
          || resolution > audioCandidate.resolution
          || (resolution === audioCandidate.resolution && blob.size > audioCandidate.blob.size)) {
          audioCandidate = {
            blob,
            duration: meta.duration,
            resolution,
            width: meta.width,
            height: meta.height
          };
        }
      } catch (error) {
        reportProgress(
          requestId,
          0.1 + (index / Math.max(candidates.length, 1)) * 0.25,
          `Cached mp4 failed (${index + 1}/${candidates.length})`,
          {
            phase: "cdn-fail",
            lastError: error instanceof Error ? error.message : "fetch failed"
          }
        );
      }
    }

    if (audioCandidate) {
      reportProgress(requestId, 0.95, "Cached mp4 ready", {
        phase: "cdn-ready",
        blobSize: formatBytes(audioCandidate.blob.size),
        width: audioCandidate.width,
        height: audioCandidate.height,
        blobDurationSec: audioCandidate.duration ? audioCandidate.duration.toFixed(1) : "?",
        pageDurationSec: pageDuration ? pageDuration.toFixed(1) : "?"
      });
      return { blob: audioCandidate.blob, audioBlob: null, audioMimeType: "" };
    }

    if (silentCandidate) {
      const audio = await tryFetchCompanionAudio(
        media,
        controller,
        requestId,
        silentCandidate.duration || pageDuration,
        (selection.audios || []).map((audio) => audio.url)
      );
      if (audio) {
        reportProgress(requestId, 0.95, "Cached mp4 + audio ready", {
          phase: "cdn-ready-audio",
          blobSize: formatBytes(silentCandidate.blob.size),
          audioSize: formatBytes(audio.blob.size)
        });
        return {
          blob: silentCandidate.blob,
          audioBlob: audio.blob,
          audioMimeType: audio.mimeType
        };
      }
    }

    // Do not return silent video-only CDN files — fall through to recording.
    return null;
  }

  function computeCacheProgress(liveMedia, blobSize, peakBlobSize) {
    const bufferRatio = getPageBufferRatio(liveMedia);
    const pageDuration = getPageDuration(liveMedia);
    const sizeEstimate = pageDuration ? pageDuration * 70_000 : 0;
    const sizeRatio = sizeEstimate > 0
      ? Math.min(0.99, blobSize / sizeEstimate)
      : (peakBlobSize > 0 ? Math.min(0.99, blobSize / peakBlobSize) : 0);
    return Math.max(0.03, Math.min(0.97, Math.max(bufferRatio, sizeRatio)));
  }

  function getLiveBlobUrl(media, fallbackUrl) {
    const live = media?.currentSrc || media?.src || "";
    if (typeof live === "string" && live.startsWith("blob:")) {
      return live;
    }
    return fallbackUrl;
  }

  function payloadMediaEntries() {
    if (!mediaVersionUtils) {
      return [];
    }
    // A click can arrive before the deferred parse has run; drain it now so a
    // just-received response is not reported as "no payload".
    if (mediaPayloadQueue.length) {
      drainMediaPayloadQueue();
    }
    const entries = [];
    mediaPayloadIndex.forEach((entry) => {
      entries.push({
        shortcode: entry.shortcode,
        mediaId: entry.mediaId,
        videos: entry.videos,
        images: entry.images,
        audios: entry.audios
      });
    });
    pageHtmlEntries().forEach((entry) => entries.push(entry));
    return entries;
  }

  // Direct post navigation ships the media data inside the document instead of
  // a fetch response, so only the page itself carries the post entry. Parsing
  // is done once per document and only when a payload lookup actually runs.
  let cachedPageHtmlEntries = null;
  let cachedPageHtmlPath = "";
  function pageHtmlEntries() {
    const path = typeof location === "undefined" ? "" : location.pathname + location.search;
    if (cachedPageHtmlEntries && cachedPageHtmlPath === path) {
      return cachedPageHtmlEntries;
    }
    cachedPageHtmlPath = path;
    cachedPageHtmlEntries = [];
    try {
      if (typeof document === "undefined") {
        return cachedPageHtmlEntries;
      }
      const limit = 6 * 1024 * 1024;
      const marker = /"(?:video_versions|image_versions2)"/;
      const parts = [];
      let total = 0;
      document.querySelectorAll("script").forEach((script) => {
        if (script.src) {
          return;
        }
        const text = script.textContent || "";
        if (!text || text.length > limit || !marker.test(text)) {
          return;
        }
        if (total + text.length > limit) {
          return;
        }
        parts.push(text);
        total += text.length;
      });
      if (!parts.length) {
        const html = document.documentElement?.innerHTML || "";
        if (html && html.length <= limit && marker.test(html)) {
          parts.push(html);
        }
      }
      parts.forEach((text) => {
        mediaVersionUtils.extractMediaVersions(text).forEach((entry) => cachedPageHtmlEntries.push(entry));
      });
    } catch {
      cachedPageHtmlEntries = [];
    }
    return cachedPageHtmlEntries;
  }

  // A story item has no shortcode in the URL and its <video> usually carries no
  // poster attribute, so the payload cannot be tied to the clicked item from
  // the element alone. The item's thumbnail is rendered next to the video
  // inside the same card, and every rendition of one asset keeps the same CDN
  // pathname. Matching that path therefore identifies the exact story item.
  function findItemPosterUrl(media) {
    const explicit = media?.poster || media?.getAttribute?.("poster") || "";
    if (explicit) {
      return explicit;
    }

    const rect = media?.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0 && rect.height > 0)) {
      return "";
    }

    const minArea = rect.width * rect.height * 0.2;
    let host = media.parentElement;
    for (let depth = 0; depth < 4 && host && host !== document.body; depth += 1) {
      const hostRect = host.getBoundingClientRect?.();
      if (!hostRect) {
        break;
      }
      // Only look at the card that actually frames this video; a wider
      // container would hand back a neighbour's thumbnail.
      if (hostRect.width > rect.width * 1.6 + 12
        || hostRect.height > rect.height * 1.6 + 12) {
        break;
      }

      let best = "";
      let bestArea = 0;
      host.querySelectorAll("img").forEach((img) => {
        const imgRect = img.getBoundingClientRect();
        const area = imgRect.width * imgRect.height;
        if (area < minArea || area <= bestArea) {
          return;
        }
        const url = img.currentSrc || img.src || "";
        if (!/^https?:/i.test(url)) {
          return;
        }
        best = url;
        bestArea = area;
      });
      if (best) {
        return best;
      }
      best = largestBackgroundImage(host, minArea);
      if (best) {
        return best;
      }
      host = host.parentElement;
    }

    return "";
  }

  // Reel and story cards often paint the thumbnail as a CSS background instead
  // of an <img>, which used to make the poster match impossible.
  function largestBackgroundImage(host, minArea) {
    if (typeof window.getComputedStyle !== "function") {
      return "";
    }
    let best = "";
    let bestArea = 0;
    const nodes = host.querySelectorAll("div, span, li, figure, section");
    const count = Math.min(nodes.length || 0, 120);
    for (let index = 0; index < count; index += 1) {
      const node = nodes[index];
      const rect = node.getBoundingClientRect?.();
      const area = (rect?.width || 0) * (rect?.height || 0);
      if (area < minArea || area <= bestArea) {
        continue;
      }
      let background = "";
      try {
        background = window.getComputedStyle(node).backgroundImage || "";
      } catch {
        continue;
      }
      const match = /url\(\s*["']?([^"')]+)["']?\s*\)/i.exec(background);
      const url = match ? match[1] : "";
      if (!/^https?:/i.test(url)) {
        continue;
      }
      best = url;
      bestArea = area;
    }
    return best;
  }

  // The API payload lists every rendition of a post. Fetching the largest one
  // is a single HTTP request and yields the untouched original file, unlike
  // MediaRecorder, which re-encodes the playing page video in real time.

  // The URL only names the story that is currently on screen. Clicking one of
  // the neighbouring preview cards must open that card, so its own story link
  // wins over the address bar.
  function findItemMediaId(media) {
    if (!media || typeof media.closest !== "function" || !mediaVersionUtils
      || typeof mediaVersionUtils.storyMediaIdFromPath !== "function") {
      return "";
    }

    const readAnchor = (anchor) => {
      try {
        return mediaVersionUtils.storyMediaIdFromPath(
          new URL(anchor.getAttribute("href") || "", location.href).pathname
        );
      } catch {
        return "";
      }
    };

    const direct = media.closest('a[href*="/stories/"]');
    if (direct) {
      const id = readAnchor(direct);
      if (id) {
        return id;
      }
    }

    const rect = media.getBoundingClientRect?.();
    let host = media.parentElement;
    for (let depth = 0; depth < 4 && host && host !== document.body; depth += 1) {
      const hostRect = host.getBoundingClientRect?.();
      if (rect && hostRect
        && (hostRect.width > rect.width * 1.6 + 12
          || hostRect.height > rect.height * 1.6 + 12)) {
        break;
      }

      const anchor = host.querySelector('a[href*="/stories/"]');
      if (anchor) {
        const id = readAnchor(anchor);
        if (id) {
          return id;
        }
      }
      host = host.parentElement;
    }

    return "";
  }

  const instagramPostHrefPattern = /^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})\/?(?:$|[?#])/i;
  const instagramStoryHrefPattern = /^\/stories\/([^/]+)\/(\d{5,})\/?(?:$|[?#])/i;

  function instagramIdentityFromHref(href) {
    try {
      const url = new URL(href, location.href);
      if (url.origin !== location.origin) {
        return null;
      }
      const post = instagramPostHrefPattern.exec(url.pathname);
      if (post) {
        return { shortcode: post[1], mediaId: "" };
      }
      const story = instagramStoryHrefPattern.exec(url.pathname);
      if (story) {
        return { shortcode: "", mediaId: story[2] };
      }
    } catch {}
    return null;
  }

  function identityKey(identity) {
    return String(identity?.shortcode || "") + "|" + String(identity?.mediaId || "");
  }

  // A feed card or reel usually links to its own /p/ or /reel/ permalink. Read
  // that instead of relying on the address bar, which stays on /reels/.
  function collectDomIdentities(media) {
    const identities = new Map();
    const add = (identity) => {
      if (identity && (identity.shortcode || identity.mediaId)) {
        identities.set(identityKey(identity), identity);
      }
    };

    try {
      const direct = media.closest?.("a[href]");
      if (direct) {
        add(instagramIdentityFromHref(direct.getAttribute("href") || ""));
      }
    } catch {}

    let host = media.parentElement;
    for (let depth = 0; host && host !== document.body && depth < 6; depth += 1) {
      if (host.querySelectorAll("video").length > 1) {
        break;
      }
      host.querySelectorAll("a[href]").forEach((anchor) => {
        add(instagramIdentityFromHref(anchor.getAttribute("href") || ""));
      });
      if (identities.size > 1) {
        return null;
      }
      host = host.parentElement;
    }

    return identities.size === 1 ? Array.from(identities.values())[0] : null;
  }

  function reactMediaIdentity(value, depth) {
    if (!value || typeof value !== "object" || depth > 6) {
      return null;
    }
    const code = typeof value.code === "string"
      ? value.code
      : (typeof value.shortcode === "string" ? value.shortcode : "");
    const rawId = value.pk ?? value.media_id ?? value.mediaId ?? value.id;
    const mediaId = /^\d{5,}$/.test(String(rawId ?? "")) ? String(rawId) : "";
    const looksMedia = Boolean(
      value.video_versions
      || value.image_versions2
      || value.video_dash_manifest
      || value.carousel_media
      || value.media_type
      || value.taken_at
    );
    if ((code || mediaId) && looksMedia) {
      return { shortcode: code, mediaId };
    }
    for (const key of ["media", "item", "post", "node", "data", "itemStruct"]) {
      const found = reactMediaIdentity(value[key], depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }

  function collectReactIdentities(media) {
    const identities = new Map();
    for (let host = media, depth = 0;
      host && host !== document.body && depth < 8;
      host = host.parentElement, depth += 1) {
      if (host !== media && host.querySelectorAll("video").length !== 1) {
        break;
      }
      try {
        for (const key of Object.keys(host)) {
          if (!key.startsWith("__reactFiber$") && !key.startsWith("__reactProps$")) {
            continue;
          }
          if (key.startsWith("__reactProps$")) {
            const found = reactMediaIdentity(host[key], 0);
            if (found) {
              identities.set(identityKey(found), found);
            }
            continue;
          }
          let fiber = host[key];
          for (let level = 0; fiber && level < 10; level += 1, fiber = fiber.return) {
            const found = reactMediaIdentity(fiber.memoizedProps, 0);
            if (found) {
              identities.set(identityKey(found), found);
            }
          }
        }
      } catch {}
      if (identities.size > 1) {
        return null;
      }
    }
    return identities.size === 1 ? Array.from(identities.values())[0] : null;
  }

  function instagramSelectedMedia(media) {
    return collectDomIdentities(media) || collectReactIdentities(media) || {
      shortcode: "",
      mediaId: ""
    };
  }

  async function tryFetchPayloadVideo(media, controller, requestId) {
    const entries = payloadMediaEntries();
    if (!entries.length) {
      reportProgress(requestId, 0.05, "No captured payload", {
        phase: "payload-miss",
        reason: "no-payload"
      });
      return null;
    }

    // The address bar keeps /reels/ when a reel is opened from the feed. The
    // card's own permalink is the reliable identifier, with React props as a
    // fallback for cards that render no anchor.
    const identity = onInstagram ? instagramSelectedMedia(media) : { shortcode: "", mediaId: "" };
    const shortcode = identity.shortcode || mediaVersionUtils.shortcodeFromPath(
      typeof location === "undefined" ? "" : location.pathname
    );
    const mediaId = identity.mediaId
      || findItemMediaId(media)
      || (typeof mediaVersionUtils.storyMediaIdFromPath === "function"
        ? mediaVersionUtils.storyMediaIdFromPath(location.pathname)
        : "");
    const posterUrl = findItemPosterUrl(media);
    const blobUrl = media?.currentSrc || media?.src || "";
    const selection = mediaVersionUtils.videoCandidatesFor(entries, {
      shortcode,
      mediaId,
      posterUrl,
      networkUrls: blobUrl && blobToNetworkVideos.get(blobUrl) ? blobToNetworkVideos.get(blobUrl) : [],
      aspectRatio: Number(media?.videoWidth) && Number(media?.videoHeight)
        ? media.videoWidth / media.videoHeight
        : 0
    });
    const videos = selection.versions;
    if (!videos.length) {
      reportProgress(requestId, 0.06, "Payload has no match", {
        phase: "payload-miss",
        reason: "no-match",
        entries: entries.length,
        shortcode,
        mediaId,
        poster: Boolean(posterUrl),
        identity: identity.shortcode || identity.mediaId ? "dom" : "none"
      });
      return null;
    }

    const pageDuration = getPageDuration(media);
    // Without a reference duration a strict check can only reject everything,
    // which ends in a recording. Keep it strict only when it can compare.
    const strictDuration = (selection.matched === "aspect" || selection.strict === true)
      && Boolean(pageDuration);
    reportProgress(requestId, 0.1, "Looking for the original video file…", {
      phase: "payload",
      renditions: videos.length,
      audios: (selection.audios || []).length,
      matched: selection.matched,
      bestWidth: videos[0].width,
      bestHeight: videos[0].height
    });

    let elapsedSec = 0;
    const ticker = typeof window.setInterval === "function"
      ? window.setInterval(() => {
        elapsedSec += 1;
        reportProgress(
          requestId,
          Math.min(0.85, 0.12 + elapsedSec * 0.04),
          "Downloading original video…",
          { phase: "payload-download", elapsedSec, bestWidth: videos[0].width, bestHeight: videos[0].height }
        );
      }, 1000)
      : 0;

    let silentCandidate = null;
    // Every rejection names its reason so a fallback to recording can be
    // explained from the report instead of guessed at.
    const reject = (index, reason, extra) => {
      reportProgress(requestId, 0.2, "Skipping a video rendition…", {
        phase: "payload-reject",
        index,
        reason,
        ...extra
      });
    };
    try {
      for (let index = 0; index < videos.length; index += 1) {
        throwIfAborted(controller);
        const version = videos[index];
        try {
          const blob = await fetchBlob(version.url, controller, 45000);
          if (blob.size < 40_000) {
            reject(index, "too-small", { bytes: blob.size });
            continue;
          }
          if (!(await isStructuredVideoBlob(blob))) {
            reject(index, "not-mp4", { bytes: blob.size });
            continue;
          }

          const meta = await probeVideoBlobMeta(blob);
          const durationOk = strictDuration
            ? durationsClose(pageDuration, meta.duration)
            : durationsMatch(pageDuration, meta.duration);
          if (!durationOk) {
            reject(index, "duration-mismatch", {
              bytes: blob.size,
              pageDurationSec: pageDuration ? pageDuration.toFixed(1) : "?",
              blobDurationSec: meta.duration ? meta.duration.toFixed(1) : "?"
            });
            continue;
          }
          if (meta.hasAudio === false) {
            reject(index, "no-audio", { bytes: blob.size });
            if (!silentCandidate) {
              silentCandidate = { blob, duration: meta.duration };
            }
            continue;
          }

          reportProgress(requestId, 0.95, "Original video file ready", {
            phase: "payload-ready",
            blobSize: formatBytes(blob.size),
            width: meta.width || version.width,
            height: meta.height || version.height,
            urlPath: (() => {
              try {
                return new URL(version.url).pathname;
              } catch {
                return "";
              }
            })(),
            blobDurationSec: meta.duration ? meta.duration.toFixed(1) : "?"
          });
          return { blob, audioBlob: null, audioMimeType: "" };
        } catch (error) {
          reject(index, "fetch-failed", {
            error: error instanceof Error ? error.message : "fetch failed"
          });
        }
      }
    } finally {
      if (ticker) {
        window.clearInterval(ticker);
      }
    }

    if (silentCandidate) {
      const audio = await tryFetchCompanionAudio(
        media,
        controller,
        requestId,
        silentCandidate.duration || pageDuration
      );
      if (audio) {
        return {
          blob: silentCandidate.blob,
          audioBlob: audio.blob,
          audioMimeType: audio.mimeType
        };
      }
    }
    return null;
  }

  function asVideoPackage(value) {
    if (value && value.blob instanceof Blob) {
      return {
        blob: value.blob,
        audioBlob: value.audioBlob instanceof Blob ? value.audioBlob : null,
        audioMimeType: typeof value.audioMimeType === "string" ? value.audioMimeType : ""
      };
    }
    if (value instanceof Blob) {
      return { blob: value, audioBlob: null, audioMimeType: "" };
    }
    return null;
  }

  // TikTok: resolve the clicked item's public web metadata on demand. No player
  // hooks, API interception, third-party downloader or playback manipulation.
  function tiktokPostLink(href) {
    try {
      const u = new URL(href, location.href);
      if (u.origin !== location.origin) return null;
      const match = u.pathname.match(/^\/@[^/]+\/video\/(\d{10,25})\/?$/);
      return match ? { id: match[1], url: u.origin + u.pathname } : null;
    } catch { return null; }
  }

  function tiktokItemPost(item) {
    if (!item || typeof item !== 'object' || !item.video || typeof item.video !== 'object') return null;
    const id = item.id ?? item.itemId ?? item.aweme_id;
    if (typeof id !== 'string' || !/^\d{10,25}$/.test(id)) return null;
    const author = item.author?.uniqueId || item.author?.unique_id || (typeof item.author === 'string' ? item.author : '');
    const link = typeof author === 'string' && /^[\w.-]{1,64}$/.test(author)
      ? tiktokPostLink('/@' + author + '/video/' + id) : null;
    return { id, url: link?.url || '', video: item.video };
  }

  function tiktokLocalPlayerItem(media) {
    // React's DOM-bound props are an optional, read-only fallback for feed cards
    // without a permalink. Never traverse global state or other player cards.
    for (let host = media, depth = 0; host && host !== document.body && depth < 8; host = host.parentElement, depth++) {
      if (host !== media && host.querySelectorAll('video').length !== 1) break;
      try {
        const keys = Object.keys(host);
        const fiberKey = keys.find(k => k.startsWith('__reactFiber$'));
        let fiber = fiberKey && host[fiberKey];
        for (let i = 0; fiber && i < 8; fiber = fiber.return, i++) {
          const props = fiber.memoizedProps;
          if (!props || typeof props !== 'object') continue;
          const items = [props.item, props.itemInfo?.itemStruct, props.itemStruct, props.aweme, props.awemeInfo, props.videoItem, props.videoData].map(tiktokItemPost).filter(Boolean);
          const ids = new Set(items.map(item => item.id));
          if (ids.size > 1) return null;
          if (ids.size === 1) return items[0];
          // Crossing another host node could leave the selected player's subtree.
          if (i > 0 && fiber.stateNode?.nodeType === 1) break;
        }
      } catch { /* No accessible player props. */ }
    }
    return null;
  }

  function tiktokSelectedPost(media) {
    if (!media || !media.isConnected) return null;
    const direct = media.closest('a[href*="/video/"]');
    const own = direct && tiktokPostLink(direct.href);
    if (own) return own;
    for (let host = media.parentElement, depth = 0;
      host && host !== document.body && depth < 10; host = host.parentElement, depth++) {
      // Do not cross into a container with multiple video players.
      if (host.querySelectorAll('video').length !== 1) break;
      const links = new Map();
      for (const a of host.querySelectorAll('a[href*="/video/"]')) {
        const link = tiktokPostLink(a.href);
        if (link) links.set(link.id, link);
      }
      if (links.size === 1) return links.values().next().value;
      if (links.size > 1) return null;
    }
    // On a detail page the address is evidence only for a unique video element.
    return tiktokLocalPlayerItem(media) || (document.querySelectorAll('video').length === 1 ? tiktokPostLink(location.href) : null);
  }

  function tiktokVideoUrl(value) {
    if (typeof value !== 'string' || value.length > 16384) return '';
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
      if (!/(^|\.)(tiktok\.com|tiktokcdn(?:-eu|-us)?\.com|tiktokv\.com|byteoversea\.com|ibytedtos\.com|byteicdn\.com|ttwstatic\.com|tiktokcdn\.com\.edgekey\.net)$/i.test(u.hostname)) return '';
      return value;
    } catch { return ''; }
  }

  function tiktokRenditions(video) {
    const items = [];
    const number = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
    function add(addr, width, height, bitrate, priority) {
      const urls = typeof addr === 'string' ? [addr] : (addr?.UrlList || addr?.urlList || []);
      if (!Array.isArray(urls)) return;
      for (const raw of urls.slice(0, 8)) {
        const url = tiktokVideoUrl(raw);
        if (!url) continue;
        items.push({ url, width: number(addr?.Width || addr?.width || width),
          height: number(addr?.Height || addr?.height || height), bitrate: number(bitrate), priority });
      }
    }
    const bitrates = video.bitrateInfo || video.bitrate_info || video.BitRate || [];
    if (Array.isArray(bitrates)) for (const entry of bitrates.slice(0, 32)) {
      if (!entry || typeof entry !== 'object') continue;
      add(entry.PlayAddr || entry.playAddr || entry.play_addr, entry.Width, entry.Height, entry.Bitrate || entry.bitRate, 3);
    }
    add(video.PlayAddrStruct, video.width, video.height, video.bitrate, 2);
    add(video.playAddr, video.width, video.height, video.bitrate, 2);
    add(video.downloadAddr, 0, 0, 0, 1);
    items.sort((a,b) => b.width*b.height-a.width*a.height || b.bitrate-a.bitrate || b.priority-a.priority);
    const seen = new Set();
    return items.filter(v => !seen.has(v.url) && seen.add(v.url)).slice(0, 12);
  }

  function tiktokMetadata(doc, id) {
    // IDs must remain strings (TikTok IDs exceed JS's safe integer range).
    const scripts = doc.querySelectorAll('script#__UNIVERSAL_DATA_FOR_REHYDRATION__, script#SIGI_STATE, script[type="application/json"]');
    let total = 0, visited = 0;
    const candidates = [];
    for (const script of scripts) {
      const text = script.textContent || '';
      total += text.length;
      if (total > 8 * 1024 * 1024) break;
      let root;
      try { root = JSON.parse(text); } catch { continue; }
      const stack = [root];
      while (stack.length && visited++ < 100000) {
        const obj = stack.pop();
        if (!obj || typeof obj !== 'object') continue;
        const itemId = obj.id ?? obj.itemId ?? obj.aweme_id;
        if (itemId === id && obj.video && typeof obj.video === 'object') {
          candidates.push(...tiktokRenditions(obj.video));
        }
        for (const value of Object.values(obj)) if (value && typeof value === 'object') stack.push(value);
      }
    }
    candidates.sort((a,b) => b.width*b.height-a.width*a.height || b.bitrate-a.bitrate || b.priority-a.priority);
    const seen = new Set();
    return candidates.filter(v => !seen.has(v.url) && seen.add(v.url)).slice(0,12);
  }

  async function tiktokFetchBytes(url, controller, {limit, timeout, metadata = false}) {
    throwIfAborted(controller);
    const abort = new AbortController();
    const cancel = () => abort.abort();
    controller?.signal.addEventListener('abort', cancel, {once:true});
    const timer = window.setTimeout(cancel, timeout);
    try {
      // Use browser-managed cookies only for the first-party video endpoint.
      // Do not read cookies, rewrite headers, or follow credentialed redirects.
      const target = new URL(url);
      const firstPartyVideo = !metadata && location.origin === 'https://www.tiktok.com'
        && target.protocol === 'https:' && !target.port && !target.username && !target.password
        && /^v\d+-webapp-prime\.tiktok\.com$/i.test(target.hostname)
        && target.pathname.startsWith('/video/tos/');
      const response = await fetch(url, {
        signal: abort.signal,
        credentials: metadata ? 'same-origin' : firstPartyVideo ? 'include' : 'omit',
        mode: metadata ? 'same-origin' : 'cors',
        redirect: metadata || firstPartyVideo ? 'error' : 'follow'
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (response.status === 206 || response.headers.get('content-range') || !response.body) throw new Error('incomplete response');
      if (!metadata && response.url && !tiktokVideoUrl(response.url)) throw new Error('unexpected CDN destination');
      const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
      if (!metadata && /^(text\/|application\/(json|xml|vtt))/.test(mime)) throw new Error('non-video response');
      if (Number(response.headers.get('content-length')) > limit) throw new Error('response exceeds limit');
      const reader = response.body.getReader(), chunks = [];
      let size = 0;
      try {
        while (true) {
          const {done,value} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) throw new Error('response exceeds limit');
          chunks.push(value);
        }
      } finally { void reader.cancel().catch(() => {}); }
      throwIfAborted(controller);
      return new Blob(chunks, {type: response.headers.get('content-type')?.split(';')[0] || ''});
    } finally {
      abort.abort();
      window.clearTimeout(timer);
      controller?.signal.removeEventListener('abort', cancel);
    }
  }

  let tiktokDownloadSequence = 0;
  function tiktokExtensionDownload(url, controller, requestId, timeout) {
    return new Promise((resolve,reject) => {
      throwIfAborted(controller);
      const downloadId = `${requestId}-${++tiktokDownloadSequence}`;
      const cleanup = () => {
        window.clearTimeout(timer);
        window.removeEventListener('message',onMessage);
        controller?.signal.removeEventListener('abort',cancel);
      };
      const cancel = () => {cleanup();reject(new Error('extension download cancelled or timed out'));};
      const onMessage = event => {
        const m = event.data;
        if (event.source !== window || m?.source !== source || m.type !== 'tiktok-download-result' || m.requestId !== requestId || m.downloadId !== downloadId) return;
        cleanup();
        if (m.ok !== true || !(m.bytes instanceof ArrayBuffer) || !m.bytes.byteLength || m.bytes.byteLength > 128*1024*1024) reject(new Error(m.reason || 'extension download failed'));
        else resolve(new Blob([m.bytes],{type:m.mimeType || 'video/mp4'}));
      };
      const timer = window.setTimeout(cancel,timeout+500);
      window.addEventListener('message',onMessage);
      controller?.signal.addEventListener('abort',cancel,{once:true});
      respond({type:'tiktok-download-request',requestId,downloadId,url,timeout});
    });
  }

  async function tryFetchTikTokVideo(media, controller, requestId) {
    const selected = tiktokSelectedPost(media);
    const miss = reason => {
      reportProgress(requestId, 0.06, 'TikTok original unavailable; using existing fallback', {phase:'payload-tiktok-miss', reason});
      return null;
    };
    if (!selected) return miss('no-unambiguous-post-id');
    const sourceUrl = media.currentSrc || media.src;
    const stillSelected = () => media.isConnected && (media.currentSrc || media.src) === sourceUrl && tiktokSelectedPost(media)?.id === selected.id;
    const local = tiktokLocalPlayerItem(media);
    let candidates = tiktokMetadata(document, selected.id);
    if (local?.id === selected.id) {
      candidates = [...candidates, ...tiktokRenditions(local.video)].sort((a,b) => b.width*b.height-a.width*a.height || b.bitrate-a.bitrate || b.priority-a.priority);
      const seen = new Set();
      candidates = candidates.filter(v => !seen.has(v.url) && seen.add(v.url)).slice(0, 12);
    }
    if (!candidates.length && selected.url) {
      try {
        reportProgress(requestId, 0.07, 'Loading TikTok post metadata…', {phase:'payload-tiktok-detail'});
        const html = await tiktokFetchBytes(selected.url, controller, {limit:8*1024*1024,timeout:8000,metadata:true});
        // Parse inert HTML; scripts are never executed.
        const doc = new DOMParser().parseFromString(await html.text(), 'text/html');
        candidates = tiktokMetadata(doc, selected.id);
      } catch (error) { throwIfAborted(controller); return miss('detail-fetch-failed'); }
    }
    if (!candidates.length) return miss('no-matching-renditions');
    // Cap the whole direct-download attempt, not just individual mirrors.
    const deadline = Date.now() + 35000;
    for (const [index, version] of candidates.entries()) {
      throwIfAborted(controller);
      if (!stillSelected()) throw new Error('Selected TikTok video changed during extraction');
      const remaining = deadline - Date.now();
      if (remaining < 1000) break;
      reportProgress(requestId, 0.1, 'Downloading TikTok original video…', {phase:'payload-tiktok-download',candidate:index+1,candidates:candidates.length,width:version.width,height:version.height,bitrate:version.bitrate});
      try {
        let blob;
        try {
          blob = await tiktokFetchBytes(version.url, controller, {limit:128*1024*1024,timeout:Math.min(12000,remaining)});
        } catch (pageError) {
          throwIfAborted(controller);
          const timeLeft = deadline - Date.now();
          if (!(pageError instanceof TypeError) || timeLeft < 1000 || !/^v\d+-webapp-prime\.tiktok\.com$/i.test(new URL(version.url).hostname)) throw pageError;
          reportProgress(requestId,0.12,'Trying permitted extension download…',{phase:'payload-tiktok-background',candidate:index+1,candidates:candidates.length,reason:'page network/CORS failure'});
          blob = await tiktokExtensionDownload(version.url,controller,requestId,Math.min(12000,timeLeft));
        }
        if (!(await isStructuredVideoBlob(blob))) throw new Error('not a complete video container');
        const meta = await probeVideoBlobMeta(blob);
        if (!meta.duration || !meta.width || !meta.height || meta.hasAudio === false || !durationsMatch(getPageDuration(media),meta.duration)) throw new Error('metadata or audio check failed');
        throwIfAborted(controller);
        if (!stillSelected()) throw new Error('Selected TikTok video changed during extraction');
        reportProgress(requestId, 0.95, 'TikTok original video ready', {phase:'payload-tiktok-ready',width:meta.width,height:meta.height,blobSize:formatBytes(blob.size),hasAudio:meta.hasAudio});
        return asVideoPackage(blob);
      } catch (error) {
        throwIfAborted(controller);
        if (!stillSelected()) throw new Error('Selected TikTok video changed during extraction');
        reportProgress(requestId, 0.15, 'TikTok rendition unavailable; trying next', {phase:'payload-tiktok-reject',candidate:index+1,candidates:candidates.length,reason:error?.message || 'download failed'});
      }
    }
    return miss('all-direct-renditions-failed');
  }

  async function fetchCompleteVideoBlob(url, media, controller, requestId) {
    // Passive only: never seek/play/pause the page video.
    // The duration is the only way to tell two carousel videos apart, and on a
    // first click the element often has no metadata yet. Waiting briefly is
    // cheaper than falling through to a lower quality file or a recording.
    await ensurePageMetadata(media, controller, 2000);
    const payloadPackage = onTikTok
      ? await tryFetchTikTokVideo(media, controller, requestId)
      : asVideoPackage(await tryFetchPayloadVideo(media, controller, requestId));
    if (payloadPackage) {
      return payloadPackage;
    }

    const networkPackage = asVideoPackage(
      await tryFetchNetworkVideo(media, controller, requestId)
    );
    if (networkPackage) {
      return networkPackage;
    }

    let currentUrl = url;
    let bestBlob = null;
    let lastSize = -1;
    let peakSize = 0;
    let stableHits = 0;
    let fetchFailures = 0;
    let structured = false;
    let totalFetchFailures = 0;
    const startedAt = Date.now();
    const deadline = startedAt + videoBlobFetchTimeoutMs;

    const emitDebug = (ratio, detail, liveMedia, blobSize = 0, extra = {}) => {
      const pageDuration = getPageDuration(liveMedia);
      const bufferRatio = getPageBufferRatio(liveMedia);
      reportProgress(requestId, ratio, detail, {
        phase: detail,
        elapsedSec: ((Date.now() - startedAt) / 1000).toFixed(1),
        pageBufferPct: Math.round(bufferRatio * 100),
        pageDurationSec: pageDuration ? pageDuration.toFixed(1) : "?",
        blobSize: formatBytes(blobSize),
        peakSize: formatBytes(peakSize),
        stableHits,
        fetchFailures,
        totalFetchFailures,
        pageReady: isPageBufferComplete(liveMedia),
        structured,
        ...extra
      });
    };

    emitDebug(0.05, "Waiting for full blob cache…", media);

    while (Date.now() < deadline) {
      throwIfAborted(controller);
      const remainingMs = deadline - Date.now();
      if (remainingMs < 500) {
        break;
      }

      // Blob URL never becomes readable (typical for MediaSource-backed reels).
      // Stop spinning CDN/blob retries and fall through to recording.
      if (totalFetchFailures >= 6 && peakSize === 0) {
        emitDebug(0.15, "Blob URL unreadable — switching to recording…", media, 0, {
          waitingOn: "capture fallback"
        });
        break;
      }

      const liveMedia = resolveLiveVideo(currentUrl, media) || resolveLiveVideo(url, media);
      currentUrl = getLiveBlobUrl(liveMedia, currentUrl);

      let blob;
      try {
        blob = await fetchBlob(currentUrl, controller, Math.min(15000, remainingMs));
        fetchFailures = 0;
      } catch (error) {
        throwIfAborted(controller);
        fetchFailures += 1;
        totalFetchFailures += 1;
        emitDebug(
          Math.max(0.05, getPageBufferRatio(liveMedia) * 0.9),
          "Waiting for a readable video URL…",
          liveMedia,
          peakSize,
          { lastError: error instanceof Error ? error.message : "fetch failed" }
        );

        // One CDN retry after a few failures, then keep counting toward capture.
        if (fetchFailures === 3) {
          const midNetworkPackage = asVideoPackage(
            await tryFetchNetworkVideo(liveMedia || media, controller, requestId)
          );
          if (midNetworkPackage) {
            return midNetworkPackage;
          }
        }

        await sleep(videoBlobStablePollMs, controller);
        continue;
      }

      peakSize = Math.max(peakSize, blob.size);
      if (!bestBlob || blob.size >= bestBlob.size) {
        bestBlob = blob;
      }

      if (blob.size > 0 && blob.size === lastSize) {
        stableHits += 1;
      } else {
        stableHits = 0;
        lastSize = blob.size;
      }

      structured = await isStructuredVideoBlob(blob);
      const progress = computeCacheProgress(liveMedia, blob.size, peakSize);
      const waitingOn = !isPageBufferComplete(liveMedia)
        ? "page buffer"
        : stableHits < 3
          ? "size stability"
          : structured
            ? "ready checks"
            : "mp4 structure (moov/mdat)";
      emitDebug(progress, `Caching video blob… (${waitingOn})`, liveMedia, blob.size, {
        waitingOn
      });

      // Accept only structurally complete media after the page buffer is full
      // and the blob size stopped growing. No <video> probing (avoids METADATA_ERR).
      if (
        stableHits >= 3
        && isPageBufferComplete(liveMedia)
        && structured
      ) {
        reportProgress(requestId, 1, "Video cache complete", {
          phase: "complete",
          elapsedSec: ((Date.now() - startedAt) / 1000).toFixed(1),
          blobSize: formatBytes(blob.size)
        });
        return asVideoPackage(blob);
      }

      await sleep(videoBlobStablePollMs, controller);
    }

    const liveMedia = resolveLiveVideo(currentUrl, media) || media;
    if (
      bestBlob
      && isPageBufferComplete(liveMedia)
      && await isStructuredVideoBlob(bestBlob)
    ) {
      reportProgress(requestId, 1, "Video cache complete");
      return asVideoPackage(bestBlob);
    }

    // Skip another CDN pass when the blob URL path already proved unreadable —
    // that just burned ~3s twice in the logs with no benefit.
    if (peakSize > 0 || totalFetchFailures < 6) {
      const lateNetworkPackage = asVideoPackage(
        await tryFetchNetworkVideo(liveMedia || media, controller, requestId)
      );
      if (lateNetworkPackage) {
        return lateNetworkPackage;
      }
    }

    // Last resort: record one full pass. Prefer starting at 0 (seek or wait for loop)
    // so a mid-reel click does not capture only the remaining tail.
    if (liveMedia) {
      const stopAt = getCaptureStopAtSeconds(liveMedia) || 60;
      try {
        await ensureCaptureStartsAtBeginning(liveMedia, controller, {
          onProgress: ({ detail, ratio }) => {
            reportProgress(requestId, Math.max(0.15, Math.min(0.2, ratio || 0.15)), detail || "Waiting for start…", {
              phase: "wait-start",
              pageDurationSec: stopAt.toFixed(1),
              currentTimeSec: Number.isFinite(liveMedia.currentTime)
                ? liveMedia.currentTime.toFixed(1)
                : "?"
            });
          }
        });
      } catch (error) {
        throwIfAborted(controller);
        throw error instanceof Error
          ? error
          : new Error("Could not reach the start of the video");
      }

      reportProgress(requestId, 0.2, "Recording page video…", {
        phase: "recording",
        pageDurationSec: stopAt.toFixed(1),
        waitingOn: "mediarecorder",
        startAtSec: Number.isFinite(liveMedia.currentTime)
          ? liveMedia.currentTime.toFixed(1)
          : "?"
      });
      const recorded = await captureVideo(liveMedia, controller, {
        // Already positioned near 0; avoid restoring a mid-roll seek afterward (breaks MSE).
        skipRestart: true,
        onProgress: ({ ratio, elapsedSec }) => {
          reportProgress(
            requestId,
            0.2 + Math.min(0.75, ratio * 0.75),
            "Recording page video…",
            {
              phase: "recording",
              elapsedSec: elapsedSec.toFixed(1),
              pageDurationSec: stopAt.toFixed(1),
              waitingOn: "mediarecorder",
              pageBufferPct: Math.round(getPageBufferRatio(liveMedia) * 100)
            }
          );
        }
      });
      reportProgress(requestId, 1, "Recording complete", {
        phase: "recording-done",
        blobSize: formatBytes(recorded.size)
      });
      return asVideoPackage(recorded);
    }

    throw new Error(
      "Video still downloading — keep the reel playing, then try again."
    );
  }

  async function captureImage(media, controller) {
    if (!media.complete || !media.naturalWidth) {
      await waitForEvent(media, "load", imageLoadTimeoutMs, controller);
    }
    throwIfAborted(controller);

    const width = media.naturalWidth;
    const height = media.naturalHeight;
    if (!width || !height) {
      throw new Error("The image has no readable dimensions");
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("The image canvas is unavailable");
    }

    context.drawImage(media, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) {
          resolve(result);
          return;
        }
        reject(new Error("The image could not be copied from the page"));
      }, "image/png");
    });
    throwIfAborted(controller);
    return blob;
  }

  function getRecorderMimeType() {
    if (typeof MediaRecorder !== "function") {
      return "";
    }

    return [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm"
    ].find((mimeType) => MediaRecorder.isTypeSupported(mimeType)) || "";
  }

  // MediaRecorder always re-encodes. Give it enough headroom that the fallback
  // does not visibly degrade a 1080p source on top of the resolution loss.
  function getRecorderOptions(mimeType, media) {
    const pixels = (Number(media?.videoWidth) || 0) * (Number(media?.videoHeight) || 0);
    const videoBitsPerSecond = pixels > 0
      ? Math.min(20_000_000, Math.max(6_000_000, Math.round(pixels * 6)))
      : 8_000_000;
    const options = {
      videoBitsPerSecond,
      audioBitsPerSecond: 160_000
    };
    if (mimeType) {
      options.mimeType = mimeType;
    }
    return options;
  }

  async function restartMediaForCapture(media, controller) {
    if (!media.ended && media.currentTime <= 0.05) {
      return;
    }

    try {
      media.pause();
      media.currentTime = 0;
      await waitForEvent(media, "seeked", videoSeekTimeoutMs, controller);
    } catch {
      // Some page videos are not seekable; capture from the current position.
    }
  }

  async function ensureCaptureStartsAtBeginning(media, controller, handlers = {}) {
    if (!(media instanceof HTMLVideoElement)) {
      return;
    }
    if (!Number.isFinite(media.currentTime) || media.currentTime <= 0.4) {
      return;
    }

    const pageDuration = getPageDuration(media);
    const emit = (detail, ratio = 0.08) => {
      handlers.onProgress?.({
        ratio,
        detail,
        phase: "wait-start",
        currentTime: media.currentTime,
        pageDuration
      });
    };

    emit("Seeking to start of video…", 0.06);
    try {
      const seekTarget = media.currentTime;
      media.pause();
      media.currentTime = 0;
      await waitForEvent(media, "seeked", 2500, controller);
      if (Number.isFinite(media.currentTime) && media.currentTime <= 0.5) {
        return;
      }
      // Seek appeared to work but position barely moved / bounced back.
      if (Math.abs(media.currentTime - seekTarget) < 0.2) {
        // Treat as failed seek.
      } else if (media.currentTime <= 0.5) {
        return;
      }
    } catch {
      // Instagram MSE often rejects seeks; wait for the natural loop instead.
    }

    throwIfAborted(controller);
    emit("Waiting for video to restart from the beginning…", 0.08);

    if (media.paused) {
      try {
        await media.play();
      } catch {
        // Keep waiting; looping reels usually keep playing.
      }
    }

    const remainingSec = pageDuration
      ? Math.max(2, pageDuration - media.currentTime + 3)
      : 45;
    const timeoutMs = Math.min(videoCaptureTimeoutMs, Math.ceil(remainingSec * 1000));

    await new Promise((resolve, reject) => {
      let timer = 0;
      let last = media.currentTime;
      const cleanup = () => {
        window.clearTimeout(timer);
        media.removeEventListener("timeupdate", onTimeUpdate);
        controller?.signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new Error("Media extraction was cancelled"));
      };
      const onTimeUpdate = () => {
        const current = media.currentTime;
        emit("Waiting for video to restart from the beginning…", 0.08);
        if (current <= 0.45) {
          cleanup();
          resolve();
          return;
        }
        // Natural loop detected — keep watching until we are near t=0.
        if (current + 0.4 < last) {
          last = current;
          return;
        }
        last = current;
      };

      media.addEventListener("timeupdate", onTimeUpdate);
      controller?.signal.addEventListener("abort", onAbort, { once: true });
      timer = window.setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for the video to restart from the beginning"));
      }, timeoutMs);
      onTimeUpdate();
    });
  }

  function getCaptureStopAtSeconds(media) {
    const duration = media.duration;
    if (Number.isFinite(duration) && duration > 0) {
      return duration;
    }
    return null;
  }

  function getCaptureTimeoutMs(stopAtSeconds) {
    if (stopAtSeconds === null) {
      return videoCaptureTimeoutMs;
    }

    return Math.min(videoCaptureTimeoutMs, Math.ceil((stopAtSeconds + 3) * 1000));
  }

  async function captureVideo(media, controller, handlers = {}) {
    if (media.readyState < 2) {
      await waitForEvent(
        media,
        "loadeddata",
        imageLoadTimeoutMs,
        controller,
        () => media.load?.()
      );
    }
    throwIfAborted(controller);

    const captureStream = media.captureStream || media.mozCaptureStream;
    if (typeof captureStream !== "function") {
      throw new Error("This browser cannot capture the page video");
    }
    if (typeof MediaRecorder !== "function") {
      throw new Error("This browser cannot record the page video");
    }

    const originalTime = media.currentTime;
    const wasPaused = media.paused;
    const wasMuted = media.muted;
    // Seeking MSE-backed Instagram videos often revokes/breaks the element.
    // Callers that set skipRestart should already have ensured we're near t=0.
    if (handlers.skipRestart !== true) {
      await restartMediaForCapture(media, controller);
      throwIfAborted(controller);
    } else if (Number.isFinite(media.currentTime) && media.currentTime > 0.75) {
      await ensureCaptureStartsAtBeginning(media, controller, handlers);
      throwIfAborted(controller);
    }

    // Muted elements often yield silent MediaRecorder output in Firefox.
    if (media.muted) {
      media.muted = false;
    }

    const stream = captureStream.call(media);
    if (!stream || stream.getTracks().length === 0) {
      media.muted = wasMuted;
      throw new Error("The page video has no capturable tracks");
    }

    if (media.paused) {
      try {
        await media.play();
      } catch {
        media.muted = wasMuted;
        stream.getTracks().forEach((track) => track.stop());
        throw new Error("The page video could not be played for capture");
      }
    }

    const mimeType = getRecorderMimeType();
    const options = getRecorderOptions(mimeType, media);
    const stopAtSeconds = getCaptureStopAtSeconds(media);
    const recordStartedAt = Date.now();
    const targetMs = Math.ceil(((stopAtSeconds || 60) + 0.5) * 1000);

    return new Promise((resolve, reject) => {
      let recorder;
      let settled = false;
      let timer = 0;
      let lastTime = media.currentTime;
      let chunkChain = Promise.resolve();
      const chunks = [];

      const restoreMedia = () => {
        media.muted = wasMuted;
        if (handlers.skipRestart === true) {
          if (wasPaused) {
            media.pause();
          }
          return;
        }

        try {
          media.currentTime = originalTime;
        } catch {
          // Ignore restore failures on non-seekable page videos.
        }

        if (wasPaused) {
          media.pause();
          return;
        }

        if (media.paused) {
          void media.play().catch(() => undefined);
        }
      };

      const cleanup = () => {
        window.clearTimeout(timer);
        media.removeEventListener("ended", stop);
        media.removeEventListener("timeupdate", handleTimeUpdate);
        controller?.signal.removeEventListener("abort", cancel);
        stream.getTracks().forEach((track) => track.stop());
        restoreMedia();
      };

      const settle = (error, blob) => {
        if (settled) {
          return;
        }

        settled = true;
        cleanup();
        if (error) {
          reject(error);
          return;
        }
        resolve(blob);
      };

      const stop = () => {
        if (recorder && recorder.state !== "inactive") {
          recorder.stop();
        }
      };

      const handleTimeUpdate = () => {
        const currentTime = media.currentTime;
        const elapsedMs = Date.now() - recordStartedAt;
        const elapsedSec = elapsedMs / 1000;
        const ratio = Math.min(0.99, elapsedMs / targetMs);
        if (typeof handlers.onProgress === "function") {
          handlers.onProgress({ ratio, elapsedSec, currentTime, stopAtSeconds });
        }

        if (elapsedMs >= targetMs) {
          stop();
          return;
        }

        if (stopAtSeconds !== null && currentTime >= Math.max(0, stopAtSeconds - 0.08)) {
          stop();
          return;
        }

        // Looping reels never fire `ended`; a wrap means one full pass is done.
        if (currentTime + 0.35 < lastTime) {
          stop();
          return;
        }

        lastTime = currentTime;
      };

      const cancel = () => {
        if (recorder && recorder.state !== "inactive") {
          recorder.stop();
        }
        settle(new Error("Media extraction was cancelled"));
      };

      let queuedCaptureBytes = 0;
      const handleChunk = (chunk) => {
        if (typeof handlers.onChunk !== "function") {
          chunks.push(chunk);
          return;
        }

        if (settled) return;
        if (queuedCaptureBytes + chunk.size > 16 * 1024 * 1024) {
          stop();
          settle(new Error("The video stream buffer is full"));
          return;
        }
        queuedCaptureBytes += chunk.size;
        chunkChain = chunkChain.then(async () => {
          if (settled) return;
          throwIfAborted(controller);
          await handlers.onChunk(chunk);
        }).finally(() => { queuedCaptureBytes -= chunk.size; });
        chunkChain.catch((error) => {
          if (!settled) {
            stop();
            settle(error instanceof Error ? error : new Error("The video chunk could not be sent"));
          }
        });
      };

      try {
        recorder = new MediaRecorder(stream, options);
        const resolvedMimeType = recorder.mimeType || mimeType || "video/webm";
        recorder.addEventListener("dataavailable", (event) => {
          if (event.data?.size) {
            handleChunk(event.data);
          }
        });
        recorder.addEventListener("error", () => {
          settle(new Error("The page video could not be recorded"));
        }, { once: true });
        recorder.addEventListener("stop", () => {
          if (typeof handlers.onChunk === "function") {
            chunkChain.then(
              () => settle(null),
              (error) => settle(error instanceof Error ? error : new Error("The video chunk could not be sent"))
            );
            return;
          }

          const result = new Blob(chunks, { type: resolvedMimeType });
          if (!result.size) {
            settle(new Error("The page video produced no data"));
            return;
          }
          settle(null, result);
        }, { once: true });
        media.addEventListener("ended", stop);
        media.addEventListener("timeupdate", handleTimeUpdate);
        controller?.signal.addEventListener("abort", cancel, { once: true });
        handlers.onStart?.({ mimeType: resolvedMimeType });
        timer = window.setTimeout(stop, targetMs + 2000);
        recorder.start(250);
        handleTimeUpdate();
      } catch (error) {
        settle(error instanceof Error ? error : new Error("The page video could not be recorded"));
      }
    });
  }

  async function readFromMediaElement(url, kind, controller) {
    const media = findMediaElement(url, kind);
    if (!media) {
      throw new Error("The page media element could not be found");
    }

    return kind === "video"
      ? captureVideo(media, controller)
      : captureImage(media, controller);
  }

  async function readBlob(message) {
    const controller = typeof AbortController === "function"
      ? new AbortController()
      : null;
    reads.set(message.requestId, controller);

    try {
      if (typeof message.url !== "string" || !message.url.startsWith("blob:")) {
        throw new Error("Invalid blob URL");
      }

      let blob;
      let audioBlob = null;
      let audioMimeType = "";
      if (message.kind === "video") {
        const media = findMediaElement(message.url, "video");
        if (!media) {
          throw new Error("The page video element could not be found");
        }

        const pack = await fetchCompleteVideoBlob(
          message.url,
          media,
          controller,
          message.requestId
        );
        blob = pack.blob;
        audioBlob = pack.audioBlob;
        audioMimeType = pack.audioMimeType;
      } else {
        try {
          blob = await fetchBlob(message.url, controller, imageBlobFetchTimeoutMs);
        } catch (error) {
          throwIfAborted(controller);
          blob = await readFromMediaElement(message.url, message.kind, controller);
        }
      }

      throwIfAborted(controller);
      const bytes = await blob.arrayBuffer();
      const transfer = [bytes];
      const response = {
        type: responseType,
        requestId: message.requestId,
        ok: true,
        bytes,
        mimeType: typeof blob.type === "string" ? blob.type : ""
      };
      if (audioBlob) {
        const audioBytes = await audioBlob.arrayBuffer();
        response.audioBytes = audioBytes;
        response.audioMimeType = audioMimeType || "audio/mp4";
        transfer.push(audioBytes);
      }
      respond(response, transfer);
    } catch (error) {
      respond({
        type: responseType,
        requestId: message.requestId,
        ok: false,
        error: error && typeof error.message === "string"
          ? error.message
          : String(error || "The page could not read this blob")
      });
    } finally {
      reads.delete(message.requestId);
    }
  }

  async function streamBlob(message) {
    const controller = typeof AbortController === "function"
      ? new AbortController()
      : null;
    reads.set(message.requestId, controller);

    try {
      if (typeof message.url !== "string" || !message.url.startsWith("blob:")) {
        throw new Error("Invalid blob URL");
      }
      if (message.kind !== "video") {
        throw new Error("Only page videos can be streamed");
      }

      const media = findMediaElement(message.url, "video");
      if (!media) {
        throw new Error("The page media element could not be found");
      }

      await captureVideo(media, controller, {
        onStart: ({ mimeType }) => {
          respond({
            type: streamResponseType,
            phase: "start",
            requestId: message.requestId,
            mimeType
          });
        },
        onChunk: async (chunk) => {
          const bytes = await chunk.arrayBuffer();
          throwIfAborted(controller);
          respond({
            type: streamResponseType,
            phase: "chunk",
            requestId: message.requestId,
            bytes
          }, [bytes]);
        }
      });
      respond({
        type: streamResponseType,
        phase: "end",
        requestId: message.requestId
      });
    } catch (error) {
      respond({
        type: streamResponseType,
        phase: "error",
        requestId: message.requestId,
        error: error instanceof Error ? error.message : "The page could not stream this video"
      });
    } finally {
      reads.delete(message.requestId);
    }
  }

  function handleMessage(event) {
    if (event.source !== window || event.data?.source !== source) {
      return;
    }

    const message = event.data;
    if (message.type === pingType) {
      respond({ type: readyType });
      return;
    }

    if (message.type === requestType) {
      void readBlob(message);
      return;
    }

    if (message.type === streamRequestType) {
      void streamBlob(message);
      return;
    }

    if (message.type === profileRequestType) {
      respond({
        type: profileResponseType,
        requestId: message.requestId,
        payloads: profilePayloads.slice()
      });
      return;
    }

    if (message.type === cancelType) {
      reads.get(message.requestId)?.abort();
      reads.delete(message.requestId);
      return;
    }

    if (message.type === mediaRequestType) {
      if (message.summary) {
        respond({
          type: mediaResponseType,
          requestId: message.requestId,
          traced: {
            videos: blobToNetworkVideos.size,
            audios: blobToNetworkAudios.size
          },
          summary: mediaPayloadIndex.slice(0, 60).map((entry) => ({
            endpoint: entry.shortcode
              ? "/" + entry.shortcode
              : (entry.mediaId ? "#" + entry.mediaId : "indexed"),
            videos: entry.videos.length,
            images: entry.images.length,
            audios: entry.audios.length,
            videoVersions: entry.videos.length > 0,
            imageVersions: entry.images.length > 0,
            audioVersions: entry.audios.length > 0
          }))
        });
        return;
      }

      respond({
        type: mediaResponseType,
        requestId: message.requestId,
        payloads: mediaPayloadIndex.slice()
      });
      return;
    }

    // Resolving inside the page keeps multi-megabyte payload text out of the
    // message channel; copying it on every image click stalled the tab.
    if (message.type === imageResolveType) {
      const urls = mediaVersionUtils
        ? mediaVersionUtils.imageCandidatesFor(payloadMediaEntries(), {
          shortcode: typeof message.shortcode === "string" ? message.shortcode : "",
          displayedUrl: typeof message.displayedUrl === "string" ? message.displayedUrl : "",
          mediaId: typeof mediaVersionUtils.storyMediaIdFromPath === "function"
            ? mediaVersionUtils.storyMediaIdFromPath(location.pathname)
            : ""
        }).map((candidate) => candidate.url)
        : [];
      respond({
        type: imageResolveResponseType,
        requestId: message.requestId,
        urls
      });
      return;
    }

    if (message.type === teardownType) {
      active = false;
      if (associationTimer !== null) window.clearInterval?.(associationTimer);
      associationObserver?.disconnect();
      for (const restore of restoreHooks.reverse()) { try { restore(); } catch {} }
      restoreHooks.length = 0;
      profilePayloads.length = 0;
      mediaPayloadIndex.length = 0;
      mediaPayloadQueue.length = 0;
      mediaPayloadQueueScheduled = false;
      observedMediaTypes.clear();
      recentNetworkVideos.length = recentNetworkAudios.length = 0;
      blobToNetworkVideos.clear();
      blobToNetworkAudios.clear();
      reads.forEach((controller) => controller?.abort());
      reads.clear();
      window.removeEventListener("message", handleMessage);
      delete window[marker];
    }
  }

  window.addEventListener("message", handleMessage);
  window.postMessage({ source, type: readyType }, "*");
})();

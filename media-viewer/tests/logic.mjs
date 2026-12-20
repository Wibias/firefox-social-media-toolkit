import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const utils = require("../lib/blob-image-utils.js");
const sites = require("../lib/site-settings.js");
const instagramImages = require("../lib/instagram-images.js");
const profileImages = require("../lib/instagram-profile-images.js");
const mediaVersions = require("../lib/instagram-media-versions.js");
const zoom = require("../viewer/zoom-state.js");
const viewerSource = await readFile(new URL("../viewer/viewer.js", import.meta.url), "utf8");
const viewerMarkup = await readFile(new URL("../viewer/viewer.html", import.meta.url), "utf8");
const contentSource = await readFile(new URL("../content/content.js", import.meta.url), "utf8");
const contentStyles = await readFile(new URL("../content/content.css", import.meta.url), "utf8");
const viewerStyles = await readFile(new URL("../viewer/viewer.css", import.meta.url), "utf8");

test("does not register content scripts for every site", async () => {
  const manifest = JSON.parse(await readFile(new URL("../../manifest.json", import.meta.url), "utf8"));
  assert.ok(manifest.content_scripts.every(entry => !entry.matches.includes("<all_urls>") && !entry.matches.includes("*://*/*") && !entry.js.some(path => path.startsWith("media-viewer/"))));
  assert.ok(manifest.optional_host_permissions.includes("*://*/*"));
});

test("matches exact hosts and optional subdomains without overlapping neighbors", () => {
  const list = sites.normalizeSites([
    { host: "tiktok.com", includeSubdomains: true },
    { host: "example.com", includeSubdomains: false }
  ]);

  assert.equal(sites.isEnabled("tiktok.com", list), true);
  assert.equal(sites.isEnabled("www.tiktok.com", list), true);
  assert.equal(sites.isEnabled("m.tiktok.com", list), true);
  assert.equal(sites.isEnabled("nottiktok.com", list), false);
  assert.equal(sites.isEnabled("example.com", list), true);
  assert.equal(sites.isEnabled("www.example.com", list), false);
  assert.deepEqual(sites.contentMatches(list).sort(), [
    "*://*.tiktok.com/*",
    "*://example.com/*",
    "*://tiktok.com/*"
  ]);
});

test("stores www hosts as the apex when subdomains are included", () => {
  const list = sites.upsertSite([], "www.instagram.com", true);
  assert.deepEqual(list, [{ host: "instagram.com", includeSubdomains: true }]);
  assert.equal(sites.isEnabled("i.instagram.com", list), true);
});

test("all-websites mode enables every host and registers all http(s) URLs", () => {
  const list = sites.normalizeSites([{ host: "example.com", includeSubdomains: false }]);
  assert.equal(sites.isEnabled("anything.invalid", list, true), true);
  assert.equal(sites.isEnabled("anything.invalid", list, false), false);
  assert.deepEqual(sites.contentMatches(list, true), ["*://*/*"]);
  assert.deepEqual(sites.ALL_SITES_ORIGINS, ["*://*/*"]);
});

test("exclusions apply only in all-websites mode and become excludeMatches", () => {
  const excluded = sites.normalizeSites([
    { host: "example.com", includeSubdomains: false },
    { host: "sub.ads.net", includeSubdomains: false }
  ]);
  assert.equal(sites.isEnabled("example.com", [], true, excluded), false);
  assert.equal(sites.isEnabled("other.example", [], true, excluded), true);
  assert.equal(sites.isEnabled("example.com", [], false, excluded), false);
  assert.equal(sites.isEnabled("example.com",
    [{ host: "example.com", includeSubdomains: false }], false, excluded), true);
  assert.deepEqual(sites.contentExcludeMatches(excluded, true), [
    "*://example.com/*",
    "*://sub.ads.net/*"
  ]);
  assert.deepEqual(sites.contentExcludeMatches(excluded, false), []);
});

test("subdomain exclusions cover their subdomains but not sibling domains", () => {
  const excluded = sites.upsertSite([], "ads.example.com", true);
  assert.equal(sites.isExcluded("www.ads.example.com", excluded), true);
  assert.equal(sites.isExcluded("ads.example.com", excluded), true);
  assert.equal(sites.isExcluded("example.com", excluded), false);
  assert.equal(sites.isExcluded("notads.example.com", excluded), false);
  assert.deepEqual(sites.contentExcludeMatches(excluded, true).sort(), [
    "*://*.ads.example.com/*",
    "*://ads.example.com/*"
  ]);
});

test("migration round-trips exclusions and rejects malformed ones", () => {
  const parsed = sites.parseMigration(JSON.stringify({
    enabledSites: [{ host: "example.org", includeSubdomains: false }],
    excludedSites: [{ host: "www.ads.example.org", includeSubdomains: true }],
    allSites: true
  }));
  assert.deepEqual(parsed.excludedSites, [{ host: "ads.example.org", includeSubdomains: true }]);
  assert.equal(parsed.allSites, true);
  assert.throws(() => sites.parseMigration(JSON.stringify({
    enabledSites: [],
    excludedSites: [{ host: "*", includeSubdomains: false }]
  })), /Invalid domain/);
  assert.throws(() => sites.parseMigration('{"enabledSites":[],"excludedSites":"ads.example.org"}'));
});

test("resolves relative src images and prefers explicit full-size variants", () => {
  const fakeImage = (attributes, extra = {}) => ({
    baseURI: "https://example.org/aktuelles/",
    currentSrc: extra.currentSrc || "",
    src: extra.src || "",
    naturalWidth: 640,
    naturalHeight: 480,
    getAttribute: (name) => (name in attributes ? attributes[name] : null),
    closest: (selector) => (selector === "a[href]" ? extra.anchor || null : null)
  });

  const srcsetImage = fakeImage({
    src: "/fileadmin/bild.jpg",
    srcset: "/fileadmin/bild-640.jpg 640w, /fileadmin/bild-1920.jpg 1920w"
  });
  assert.equal(
    instagramImages.selectFullSizeImageUrl(srcsetImage).url,
    "https://example.org/fileadmin/bild-1920.jpg"
  );
  assert.equal(
    instagramImages.selectFullSizeImageCandidates(srcsetImage)[0],
    "https://example.org/fileadmin/bild-1920.jpg"
  );

  const plainImage = fakeImage({
    src: "/fileadmin/bild.jpg",
    "data-full": "/fileadmin/bild-original.jpg"
  });
  assert.equal(
    instagramImages.selectFullSizeImageUrl(plainImage).url,
    "https://example.org/fileadmin/bild-original.jpg"
  );
  assert.equal(
    instagramImages.selectFullSizeImageCandidates(plainImage)[0],
    "https://example.org/fileadmin/bild-original.jpg"
  );

  const linkedImage = fakeImage(
    { src: "/fileadmin/thumb.jpg" },
    { anchor: { getAttribute: () => "/downloads/original.png" } }
  );
  assert.ok(
    instagramImages.selectFullSizeImageCandidates(linkedImage)
      .includes("https://example.org/downloads/original.png")
  );
});

test("accepts blob URLs and rejects unrelated URLs", () => {
  assert.equal(utils.toBlobUrl(" blob:origin-a/id "), "blob:origin-a/id");
  assert.equal(utils.toBlobUrl("https-other-origin/image.png"), null);
  assert.equal(utils.toBlobUrl("data-image/png;base64,abc"), null);
  assert.equal(utils.toBlobUrl(null), null);
});

test("prefers currentSrc and falls back to src for blob media", () => {
  assert.equal(
    utils.getBlobMediaUrl({ currentSrc: "blob:origin-a/current", src: "blob:origin-a/fallback" }),
    "blob:origin-a/current"
  );
  assert.equal(
    utils.getBlobMediaUrl({ currentSrc: "https-other-origin/current", src: "blob:origin-a/fallback" }),
    "blob:origin-a/fallback"
  );
  assert.equal(
    utils.getBlobMediaUrl({ tagName: "VIDEO", src: "blob:origin-a/story-video" }),
    "blob:origin-a/story-video"
  );
});

test("returns unique blob URLs for images and videos", () => {
  assert.deepEqual(
    utils.uniqueBlobUrls([
      { src: "blob:origin-a/one" },
      { src: "blob:origin-a/one" },
      { tagName: "VIDEO", src: "blob:origin-a/video" },
      { src: "https-other-origin/two" },
      { src: "blob:origin-a/three" }
    ]),
    ["blob:origin-a/one", "blob:origin-a/video", "blob:origin-a/three"]
  );
});

test("clamps manual zoom to the supported range", () => {
  assert.equal(zoom.clampZoom(0.1), 0.25);
  assert.equal(zoom.clampZoom(4), 4);
  assert.equal(zoom.clampZoom(12), 8);
});

test("calculates a fit scale without upscaling media", () => {
  assert.equal(zoom.getFitScale(2000, 1000, 1000, 800), 0.5);
  assert.equal(zoom.getFitScale(400, 300, 1000, 800), 1);
});

test("clamps panning to the visible media bounds", () => {
  assert.deepEqual(
    zoom.clampTranslation({
      x: 900,
      y: -900,
      mediaWidth: 1000,
      mediaHeight: 800,
      scale: 2,
      viewportWidth: 1000,
      viewportHeight: 800
    }),
    { x: 500, y: -400 }
  );
});

test("zooms around the pointer without moving the pointed media pixel", () => {
  const result = zoom.zoomAroundPoint({
    scale: 1,
    nextScale: 2,
    translationX: 0,
    translationY: 0,
    pointerX: 100,
    pointerY: 100,
    mediaWidth: 1000,
    mediaHeight: 800,
    viewportWidth: 1000,
    viewportHeight: 800
  });

  assert.equal(result.scale, 2);
  assert.equal(result.translationX, 400);
  assert.equal(result.translationY, 300);
});

test("keeps mouse movement available after a pointer drag starts", () => {
  const startDragSource = viewerSource.slice(
    viewerSource.indexOf("function startDrag"),
    viewerSource.indexOf("function handleMouseDown")
  );

  assert.match(viewerSource, /document\.addEventListener\("pointermove"/);
  assert.match(viewerSource, /document\.addEventListener\("pointerup"/);
  assert.doesNotMatch(viewerSource, /stage\.addEventListener\("pointermove"/);
  assert.doesNotMatch(viewerSource, /if \(!drag \|\| drag\.mode !== "mouse"\)/);
  assert.doesNotMatch(startDragSource, /event\.preventDefault\(\)/);
});

test("routes mouse dragging through document compatibility events", () => {
  assert.match(viewerSource, /document\.addEventListener\("mousedown"/);
  assert.match(viewerSource, /document\.addEventListener\("mousemove"/);
  assert.match(viewerSource, /document\.addEventListener\("mouseup"/);
  assert.match(viewerSource, /function handleMouseDown/);
  assert.match(viewerSource, /function handleMouseMove/);
  assert.match(viewerSource, /function handleMouseUp/);
});

test("starts mouse drags from the document pointer stream", () => {
  assert.match(viewerSource, /document\.addEventListener\("pointerdown"/);
  assert.match(viewerSource, /document\.addEventListener\("pointermove"/);
  assert.match(viewerSource, /document\.addEventListener\("pointerup"/);
  assert.doesNotMatch(viewerSource, /if \(event\.pointerType === "mouse"\)/);
});

test("provides bounded opt-in pointer diagnostics", () => {
  assert.match(viewerMarkup, /id="debug-panel"/);
  assert.match(viewerMarkup, /id="debug-log"/);
  assert.match(viewerSource, /const debugLogLimit =/);
  assert.match(viewerSource, /const debugActionLimit =/);
  assert.match(viewerSource, /event\.key\.toLowerCase\(\) === "d"/);
  assert.match(viewerSource, /debugEntries\.length > debugLogLimit/);
  assert.match(viewerSource, /debugActions\.length > debugActionLimit/);
  assert.match(viewerSource, /recent actions/);
  assert.match(viewerSource, /console\.debug/);
  assert.match(viewerStyles, /\.debug-panel/);
});

test("does not block a grab before pan bounds are calculated", () => {
  const dragReasonSource = viewerSource.slice(
    viewerSource.indexOf("function getDragBlockReason"),
    viewerSource.indexOf("function handlePointerDown")
  );

  assert.doesNotMatch(dragReasonSource, /media-not-pannable/);
  assert.match(dragReasonSource, /media-not-ready/);
  assert.match(viewerSource, /function getDebugPanState/);
  assert.match(viewerSource, /debugLog\(`pointer state/);
});

test("can recover a held mouse drag when pointerdown was missed", () => {
  assert.match(viewerSource, /held-button pointermove/);
  assert.match(viewerSource, /event\.buttons & 1/);
  assert.match(viewerSource, /dragFallbacks/);
});

test("times out media that never becomes ready", () => {
  const waitForMediaSource = viewerSource.slice(
    viewerSource.indexOf("function waitForMedia"),
    viewerSource.indexOf("function isAtFitScale")
  );
  const sourceOpenSource = viewerSource.slice(
    viewerSource.indexOf("function handleSourceOpen"),
    viewerSource.indexOf("function handleStreamMetadata")
  );
  const streamMetadataSource = viewerSource.slice(
    viewerSource.indexOf("function handleStreamMetadata"),
    viewerSource.indexOf("function handleStreamMediaError")
  );

  assert.match(viewerSource, /const mediaLoadTimeoutMs =/);
  assert.match(waitForMediaSource, /window\.setTimeout/);
  assert.doesNotMatch(sourceOpenSource, /clearTimeout\(streamSetupTimer\)/);
  assert.match(streamMetadataSource, /clearTimeout\(streamSetupTimer\)/);
});

test("uses a geometrically centered arrow icon", () => {
  assert.match(contentSource, /document\.createElementNS\("http:\/\/www\.w3\.org\/2000\/svg", "svg"\)/);
  assert.match(contentSource, /viewBox.*0 0 16 16/);
  assert.match(contentStyles, /\.blob-image-viewer__arrow\s*\{[\s\S]*width: 12px/);
  assert.match(contentStyles, /\.blob-image-viewer__arrow\s*\{[\s\S]*height: 12px/);
});

test("skips comment avatars before decoding image sources", () => {
  const source = contentSource.slice(
    contentSource.indexOf("function getPlainImageUrl"),
    contentSource.indexOf("function getPlainImageCandidates")
  );
  assert.ok(
    source.indexOf("isProfilePictureImage(image) && !isProfileMainPage()")
      < source.indexOf("selectFullSizeImageUrl(image)")
  );
});

test("keeps story controls below the progress and header overlay", () => {
  const storyInsetSource = contentSource.slice(
    contentSource.indexOf("function storyControlInset"),
    contentSource.indexOf("function isDialogHidden")
  );

  assert.match(storyInsetSource, /isTallInstagramOverlay\(media, rect\)/);
  assert.match(storyInsetSource, /return controlInset \+ 44;/);
  assert.match(contentSource, /const dialog = containingDialog\(media\);/);
  assert.match(contentSource, /if \(isInstagramPage && !dialog && !tallOverlay/);
  assert.match(contentSource, /const overlayHost = isTikTokPage \? document.documentElement : \(dialog/);
  assert.match(contentSource, /highestFixedAncestor\(media\)/);
  assert.match(contentStyles, /pointer-events: auto !important/);
});

test("positions story controls inside their frame without hiding visible cards", () => {
  const anchorSource = contentSource.slice(
    contentSource.indexOf("function anchorControlInFrame"),
    contentSource.indexOf("function positionControl")
  );
  const positioningSource = contentSource.slice(
    contentSource.indexOf("function positionControl"),
    contentSource.indexOf("function rectArea")
  );
  assert.match(
    positioningSource,
    /anchorControlInFrame\(button,\s*media,\s*rect,\s*topInset,\s*\{[\s\S]*?covered[\s\S]*?visible[\s\S]*?sufficientlyVisible[\s\S]*?\}/
  );

  const hostRect = { left: 0, top: 0, right: 300, bottom: 500, width: 300, height: 500 };
  const host = {
    offsetWidth: 300,
    offsetHeight: 500,
    parentElement: null,
    children: [],
    getBoundingClientRect: () => hostRect,
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
    },
  };
  const button = {
    hidden: true,
    parentElement: null,
    style: {
      values: {},
      setProperty(name, value) { this.values[name] = value; },
    },
  };
  const context = vm.createContext({
    controlInset: 8,
    getComputedStyle: () => ({ position: "relative" }),
    tightFrameHost: () => ({ host, hostRect }),
  });
  const anchor = vm.runInContext(`${anchorSource}\nanchorControlInFrame;`, context);
  const media = { parentElement: host };

  assert.equal(anchor(button, media, hostRect, 8, {
    covered: false,
    visible: true,
    sufficientlyVisible: true,
  }), true);
  assert.equal(button.hidden, false);

  anchor(button, media, hostRect, 8, {
    covered: true,
    visible: true,
    sufficientlyVisible: true,
  });
  assert.equal(button.hidden, true);
});

test("viewer controls hide while their media top is scrolled out", () => {
  assert.match(contentSource, /rect\.top >= 0/);
  assert.match(contentSource, /rect\.left >= 0/);
});

test("viewer controls are out of flow until positioned", () => {
  const controlCss = contentStyles.slice(0, contentStyles.indexOf(".blob-image-viewer__arrow"));
  assert.match(controlCss, /contain: layout style !important;/);
  assert.match(controlCss, /float: none !important;/);
  assert.match(controlCss, /inline-size: 23px !important;/);
  assert.match(controlCss, /margin: 0 !important;/);
  assert.match(contentStyles, /inline-size: 72px !important;/);
  assert.match(contentStyles, /inline-size: auto !important;/);
  assert.match(contentSource, /button\.style\.setProperty\("position", "fixed", "important"\);/);
});

test("times out a hung operation", async () => {
  await assert.rejects(
    utils.withTimeout(new Promise(() => {}), 5),
    /timed out/
  );
});

test("reads blob bytes and preserves the media MIME type", async () => {
  const result = await utils.readBlobUrl(" blob:origin-a/media ", async (url) => ({
    ok: true,
    url,
    blob: async () => ({
      type: "video/mp4",
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
    })
  }));

  assert.equal(result.mimeType, "video/mp4");
  assert.deepEqual(Array.from(new Uint8Array(result.bytes)), [1, 2, 3]);
});

test("aborts a blob read that exceeds its timeout", async () => {
  const controllerSignals = [];
  await assert.rejects(
    utils.readBlobUrl("blob:origin-a/media", (_url, options) => {
      controllerSignals.push(options.signal);
      return new Promise(() => {});
    }, 5),
    /timed out/
  );

  assert.equal(controllerSignals.length, 1);
  assert.equal(controllerSignals[0].aborted, true);
});

test("page bridge reads page-owned blob bytes and transfers them", async () => {
  const source = await readFile(new URL("../bridge/page-bridge.js", import.meta.url), "utf8");
  const bytes = Uint8Array.from([7, 8, 9]).buffer;
  const messages = [];
  let messageHandler;
  const pageWindow = {
    clearTimeout,
    postMessage: (message, _targetOrigin, transfer) => {
      messages.push({ message, transfer });
    },
    addEventListener: (_type, handler) => {
      messageHandler = handler;
    },
    removeEventListener: () => undefined,
    setTimeout
  };

  vm.runInNewContext(source, {
    AbortController,
    ArrayBuffer,
    Error,
    Map,
    Promise,
    Uint8Array,
    fetch: async () => ({
      ok: true,
      blob: async () => ({
        type: "image/jpeg",
        arrayBuffer: async () => bytes
      })
    }),
    window: pageWindow
  });

  assert.equal(messages[0].message.type, "ready");
  messageHandler({
    source: pageWindow,
    data: {
      source: "blob-image-viewer",
      type: "ping"
    }
  });
  assert.equal(messages[1].message.type, "ready");
  messageHandler({
    source: pageWindow,
    data: {
      source: "blob-image-viewer",
      type: "read-blob",
      requestId: "request-1",
      url: "blob:origin-a/image",
      kind: "image"
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const response = messages.find(({ message }) => message.type === "read-blob-result");
  assert.equal(response.message.ok, true);
  assert.equal(response.message.mimeType, "image/jpeg");
  assert.deepEqual(Array.from(new Uint8Array(response.message.bytes)), [7, 8, 9]);
  assert.equal(response.transfer.length, 1);
  assert.equal(response.transfer[0].byteLength, 3);
});

test("page bridge streams video chunks before capture ends", async () => {
  const source = await readFile(new URL("../bridge/page-bridge.js", import.meta.url), "utf8");
  const messages = [];
  let messageHandler;
  let activeRecorder;
  const recorderListeners = new Map();
  const mediaListeners = new Map();
  const media = {
    tagName: "VIDEO",
    currentSrc: "blob:origin-a/video",
    src: "blob:origin-a/video",
    readyState: 0,
    paused: false,
    ended: false,
    currentTime: 0,
    addEventListener: (type, handler) => mediaListeners.set(type, handler),
    removeEventListener: (type, handler) => {
      if (mediaListeners.get(type) === handler) {
        mediaListeners.delete(type);
      }
    },
    load: () => {
      media.readyState = 2;
      mediaListeners.get("loadeddata")?.();
    },
    captureStream: () => ({
      getTracks: () => [{ stop: () => undefined }]
    })
  };
  class FakeMediaRecorder {
    static isTypeSupported() {
      return true;
    }

    constructor() {
      this.mimeType = "video/webm;codecs=vp8,opus";
      this.state = "inactive";
      activeRecorder = this;
    }

    addEventListener(type, handler) {
      const listeners = recorderListeners.get(type) || [];
      listeners.push(handler);
      recorderListeners.set(type, listeners);
    }

    emit(type, event) {
      recorderListeners.get(type)?.forEach((handler) => handler(event));
    }

    start() {
      this.state = "recording";
    }

    stop() {
      this.state = "inactive";
      this.emit("dataavailable", {
        data: new Blob([Uint8Array.from([3, 4])], { type: this.mimeType })
      });
      this.emit("stop", {});
    }
  }
  const pageWindow = {
    clearTimeout,
    postMessage: (message, _targetOrigin, transfer) => {
      messages.push({ message, transfer });
    },
    addEventListener: (_type, handler) => {
      messageHandler = handler;
    },
    removeEventListener: () => undefined,
    setTimeout
  };

  vm.runInNewContext(source, {
    AbortController,
    ArrayBuffer,
    Blob,
    Error,
    Map,
    MediaRecorder: FakeMediaRecorder,
    Promise,
    Uint8Array,
    document: {
      querySelectorAll: () => [media]
    },
    window: pageWindow
  });

  messageHandler({
    source: pageWindow,
    data: {
      source: "blob-image-viewer",
      type: "ping"
    }
  });
  messageHandler({
    source: pageWindow,
    data: {
      source: "blob-image-viewer",
      type: "stream-blob",
      requestId: "stream-1",
      url: "blob:origin-a/video",
      kind: "video"
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(activeRecorder);
  const start = messages.find(({ message }) => message.type === "stream-blob-result");
  assert.equal(start.message.phase, "start");
  assert.equal(start.message.mimeType, "video/webm;codecs=vp8,opus");

  activeRecorder.emit("dataavailable", {
    data: new Blob([Uint8Array.from([1, 2])], { type: activeRecorder.mimeType })
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const chunkBeforeStop = messages.find(({ message }) => message.phase === "chunk");
  assert.deepEqual(Array.from(new Uint8Array(chunkBeforeStop.message.bytes)), [1, 2]);

  activeRecorder.stop();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const phases = messages
    .filter(({ message }) => message.type === "stream-blob-result")
    .map(({ message }) => message.phase);
  assert.deepEqual(phases, ["start", "chunk", "chunk", "end"]);
});

test("delivers blob bytes through the background viewer handshake", async () => {
  const source = await readFile(new URL("../background.js", import.meta.url), "utf8");
  const bytes = Uint8Array.from([4, 5, 6]).buffer;
  let messageHandler;
  let createdTab;

  const browser = {
    runtime: {
      getURL: (path) => `moz-extension://test/${path}`,
      onMessage: {
        addListener: (handler) => {
          messageHandler = handler;
        }
      }
    },
    tabs: {
      create: async (options) => {
        createdTab = options;
        return { id: 42 };
      },
      onRemoved: {
        addListener: () => undefined
      }
    }
  };

  vm.runInNewContext(source, {
    ArrayBuffer,
    browser,
    clearTimeout,
    Date,
    encodeURIComponent,
    Math,
    Promise,
    setTimeout
  });

  const opening = messageHandler(
    { type: "openBlobMedia", bytes, kind: "video", mimeType: "video/mp4" },
    { tab: { id: 7 } }
  );
  await Promise.resolve();
  const requestId = new URL(createdTab.url).searchParams.get("request");
  const payload = await messageHandler(
    { type: "viewerReady", requestId },
    { tab: { id: 42 } }
  );

  assert.equal(payload.kind, "video");
  assert.equal(payload.mimeType, "video/mp4");
  assert.deepEqual(Array.from(new Uint8Array(payload.bytes)), [4, 5, 6]);
  const opened = await opening;
  assert.equal(opened.opened, true);
  assert.equal(opened.requestId, requestId);
});

test("opens a streaming viewer before the source video ends", async () => {
  const source = await readFile(new URL("../background.js", import.meta.url), "utf8");
  let messageHandler;
  let createdTab;
  const viewerMessages = [];
  const browser = {
    runtime: {
      getURL: (path) => `moz-extension://test/${path}`,
      onMessage: {
        addListener: (handler) => {
          messageHandler = handler;
        }
      }
    },
    tabs: {
      create: async (options) => {
        createdTab = options;
        return { id: 42 };
      },
      sendMessage: async (tabId, message) => {
        viewerMessages.push({ tabId, message });
        return undefined;
      },
      onRemoved: {
        addListener: () => undefined
      }
    }
  };

  vm.runInNewContext(source, {
    ArrayBuffer,
    browser,
    clearTimeout,
    Date,
    encodeURIComponent,
    Math,
    Promise,
    setTimeout,
    Uint8Array
  });

  const opening = messageHandler(
    {
      type: "openBlobMediaStream",
      sourceRequestId: "stream-1",
      kind: "video",
      mimeType: "video/webm;codecs=vp8,opus"
    },
    { tab: { id: 7 } }
  );
  await Promise.resolve();
  const requestId = new URL(createdTab.url).searchParams.get("request");
  const opened = await opening;
  assert.equal(opened.opened, true);

  const payload = await messageHandler(
    { type: "viewerReady", requestId },
    { tab: { id: 42 } }
  );
  assert.equal(payload.stream, true);
  assert.equal(payload.mimeType, "video/webm;codecs=vp8,opus");

  await messageHandler(
    {
      type: "blobMediaStreamChunk",
      requestId,
      bytes: Uint8Array.from([1, 2])
    },
    { tab: { id: 7 } }
  );
  await messageHandler(
    { type: "blobMediaStreamEnd", requestId },
    { tab: { id: 7 } }
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(
    viewerMessages.map(({ tabId, message }) => [tabId, message.type, Array.from(new Uint8Array(message.bytes || []))]),
    [
      [42, "blobMediaStreamChunk", [1, 2]],
      [42, "blobMediaStreamEnd", []]
    ]
  );
});

test("accepts typed array bytes in the background viewer handshake", async () => {
  const source = await readFile(new URL("../background.js", import.meta.url), "utf8");
  let messageHandler;
  let createdTab;
  const browser = {
    runtime: {
      getURL: (path) => `moz-extension://test/${path}`,
      onMessage: {
        addListener: (handler) => {
          messageHandler = handler;
        }
      }
    },
    tabs: {
      create: async (options) => {
        createdTab = options;
        return { id: 42 };
      },
      onRemoved: {
        addListener: () => undefined
      }
    }
  };

  vm.runInNewContext(source, {
    ArrayBuffer,
    browser,
    clearTimeout,
    Date,
    encodeURIComponent,
    Math,
    Promise,
    setTimeout,
    Uint8Array
  });

  const opening = messageHandler(
    { type: "openBlobMedia", bytes: Uint8Array.from([10, 11, 12]), kind: "image" },
    { tab: { id: 7 } }
  );
  await Promise.resolve();
  const requestId = new URL(createdTab.url).searchParams.get("request");
  const payload = await messageHandler(
    { type: "viewerReady", requestId },
    { tab: { id: 42 } }
  );

  assert.deepEqual(Array.from(new Uint8Array(payload.bytes)), [10, 11, 12]);
  assert.equal((await opening).opened, true);
});

test("parses srcset width and density candidates", () => {
  assert.deepEqual(
    instagramImages.parseSrcset("a.jpg 480w, b.jpg 1080w, c.jpg 2x"),
    [
      { url: "a.jpg", width: 480, density: 0 },
      { url: "b.jpg", width: 1080, density: 0 },
      { url: "c.jpg", width: 0, density: 2 }
    ]
  );
  assert.deepEqual(instagramImages.parseSrcset(""), []);
});

test("selects the largest width variant for a full-size URL", () => {
  const img = {
    getAttribute: (name) => ({
      srcset: "small.jpg 320w, large.jpg 1080w",
      src: "medium.jpg 640w"
    })[name],
    currentSrc: "small.jpg",
    baseURI: "https://www.instagram.com/p/abc/",
    naturalWidth: 320,
    naturalHeight: 320
  };

  const selected = instagramImages.selectFullSizeImageUrl(img);
  assert.equal(selected.url, "https://www.instagram.com/p/abc/large.jpg");
  assert.equal(selected.width, 1080);
});

test("lists full-size candidates from largest to displayed variant", () => {
  const img = {
    getAttribute: (name) => ({
      srcset: "a.jpg 320w, b.jpg 1080w, c.jpg 2x",
      src: "d.jpg 640w"
    })[name],
    currentSrc: "small.jpg",
    baseURI: "https://www.instagram.com/p/abc/"
  };

  assert.deepEqual(instagramImages.selectFullSizeImageCandidates(img), [
    "https://www.instagram.com/p/abc/b.jpg",
    "https://www.instagram.com/p/abc/d.jpg",
    "https://www.instagram.com/p/abc/a.jpg",
    "https://www.instagram.com/p/abc/c.jpg",
    "https://www.instagram.com/p/abc/small.jpg"
  ]);
});

test("finds larger picture-source variants behind a small displayed image", () => {
  const source = {
    getAttribute: (name) => name === "srcset" ? "small.jpg 150w, large.jpg 1080w" : ""
  };
  const picture = {
    querySelectorAll: () => [source]
  };
  const img = {
    getAttribute: (name) => name === "src" ? "small.jpg" : "",
    currentSrc: "small.jpg",
    src: "small.jpg",
    closest: () => picture,
    baseURI: "https://www.instagram.com/"
  };

  assert.equal(
    instagramImages.selectFullSizeImageCandidates(img)[0],
    "https://www.instagram.com/large.jpg"
  );
});

test("falls back to density and src candidates when no width exists", () => {
  const densityImg = {
    getAttribute: () => "photo.jpg 2x",
    currentSrc: "",
    baseURI: "https://www.instagram.com/p/abc/",
    naturalWidth: 540,
    naturalHeight: 675
  };
  const density = instagramImages.selectFullSizeImageUrl(densityImg);
  assert.equal(density.url, "https://www.instagram.com/p/abc/photo.jpg");
  assert.equal(density.selection, "srcset-density");

  const plainImg = {
    getAttribute: () => "plain.jpg",
    currentSrc: "",
    baseURI: "https://www.instagram.com/p/abc/",
    naturalWidth: 800,
    naturalHeight: 1000
  };
  const plain = instagramImages.selectFullSizeImageUrl(plainImg);
  assert.equal(plain.url, "https://www.instagram.com/p/abc/plain.jpg");
  assert.equal(plain.selection, "src");
});

test("recognizes Instagram CDN hosts only", () => {
  assert.equal(
    instagramImages.isInstagramHost("https://scontent.cdninstagram.com/v/t51.2885-15/photo.jpg"),
    true
  );
  assert.equal(
    instagramImages.isInstagramHost("https://scontent-arn2-1.fbcdn.net/v/photo.jpg"),
    true
  );
  assert.equal(
    instagramImages.isInstagramHost("https://www.instagram.com/p/abc/?img_index=1"),
    true
  );
  assert.equal(instagramImages.isInstagramHost("https://evil-instagram.com/photo.jpg"), false);
  assert.equal(instagramImages.isInstagramHost("https://instagram.com.evil.test/photo.jpg"), false);
  assert.equal(instagramImages.isInstagramHost("blob:https://instagram.com/id"), false);
});

test("prioritizes Instagram HD profile picture sources", () => {
  const candidates = profileImages.candidatesFromUser({
    profile_pic_url: "https://cdn.example/profile-small.jpg",
    profile_pic_url_hd: "https://cdn.example/profile-hd.jpg",
    hd_profile_pic_url_info: {
      url: "https://cdn.example/profile-info.jpg",
      width: 1080,
      height: 1080
    },
    hd_profile_pic_versions: [
      { url: "https://cdn.example/profile-320.jpg", width: 320, height: 320 },
      { url: "https://cdn.example/profile-640.jpg", width: 640, height: 640 }
    ]
  });

  assert.deepEqual(profileImages.sortCandidates(candidates).map((candidate) => candidate.url), [
    "https://cdn.example/profile-info.jpg",
    "https://cdn.example/profile-hd.jpg",
    "https://cdn.example/profile-640.jpg",
    "https://cdn.example/profile-320.jpg",
    "https://cdn.example/profile-small.jpg"
  ]);
});

test("extracts HD profile candidates and profile ids from Instagram payloads", () => {
  const json = profileImages.extractCandidatesFromJson(
    '{"data":{"user":{"hd_profile_pic_url_info":{"url":"https:\\/\\/cdn.example\\/json.jpg","width":1080}}}}'
  );
  assert.equal(json[0].url, "https://cdn.example/json.jpg");

  const html = `{${[
    '\"profile_id\":\"6071251998\"',
    '\"username\":\"hsvfrauen\"',
    '\"profile_pic_url_hd\":\"https:\\u002f\\u002fcdn.example\\u002fhtml.jpg\"'
  ].join(",")}}`;
  assert.equal(profileImages.extractProfileIdFromText(html, "hsvfrauen"), "6071251998");
  assert.equal(
    profileImages.extractCandidatesFromText(html, {
      username: "hsvfrauen",
      profileId: "6071251998"
    })[0].url,
    "https://cdn.example/html.jpg"
  );

  const bootstrap = [
    '{"username":"my_account","profile_pic_url_hd":"https://cdn.example/my-account.jpg"}',
    '{"username":"hsvfrauen","profile_pic_url_hd":"https://cdn.example/target.jpg"}'
  ].join("\n");
  assert.deepEqual(
    profileImages.extractCandidatesFromText(bootstrap, { username: "hsvfrauen" })
      .map((candidate) => candidate.url),
    ["https://cdn.example/target.jpg"]
  );
  assert.deepEqual(profileImages.extractCandidatesFromText(
    '{"bootstrap":{"profile_pic_url":"https://cdn.example/my-account.jpg"}}',
    { username: "hsvfrauen" }
  ), []);
});

test("resolves profile HD candidates through the authenticated Instagram endpoint", async () => {
  const calls = [];
  const requests = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    requests.push({ url, init });
    return {
      ok: true,
      text: async () => JSON.stringify({
        data: {
          user: {
            hd_profile_pic_url_info: { url: "https://cdn.example/hd.jpg", width: 1080 }
          }
        }
      })
    };
  };

  const candidates = await profileImages.resolveCandidates({
    username: "hsvfrauen",
    profileId: "6071251998",
    pageHtml: "",
    fetchImpl
  });
  assert.equal(candidates[0].url, "https://cdn.example/hd.jpg");
  assert.equal(
    calls[0],
    "https://i.instagram.com/api/v1/users/web_profile_info/?username=hsvfrauen"
  );
  assert.equal(requests[0].init.method, undefined);
  assert.equal(requests[0].init.credentials, "include");
});

test("does not accept a small profile picture as a completed HD lookup", async () => {
  let call = 0;
  const fetchImpl = async () => {
    call += 1;
    return {
      ok: true,
      text: async () => JSON.stringify(call === 1
        ? { data: { user: { username: "hsvfrauen", profile_pic_url: "https://cdn.example/small.jpg" } } }
        : { data: { user: {
            username: "hsvfrauen",
            hd_profile_pic_url_info: { url: "https://cdn.example/hd.jpg", width: 1080 }
          } } })
    };
  };

  const candidates = await profileImages.resolveCandidates({
    username: "hsvfrauen",
    profileId: "6071251998",
    fetchImpl
  });
  assert.equal(candidates[0].url, "https://cdn.example/hd.jpg");
  assert.equal(call, 2);
});

test("uses HD profile data captured from the page's own network response", async () => {
  let calls = 0;
  const candidates = await profileImages.resolveCandidates({
    username: "hsvfrauen",
    profileId: "6071251998",
    fetchImpl: async () => {
      calls += 1;
      return { ok: false };
    },
    networkPayloads: [{
      endpoint: "/graphql/query",
      text: '{"data":{"user":{"username":"hsvfrauen","hd_profile_pic_url_info":' +
        '{"url":"https://cdn.example/captured-hd.jpg","width":1080}}}}'
    }]
  });
  assert.equal(candidates[0].url, "https://cdn.example/captured-hd.jpg");
  assert.equal(calls, 0);
});

test("does not send its own profile GraphQL request", async () => {
  const requests = [];
  const candidates = await profileImages.resolveCandidates({
    username: "hsvfrauen",
    profileId: "6071251998",
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return {
        ok: false,
        status: 429,
        text: async () => ""
      };
    }
  });
  assert.deepEqual(candidates, []);
  assert.ok(requests.length > 0);
  assert.equal(requests.some((request) => /\/graphql\//i.test(request.url)), false);
});

test("extracts every rendition from an Instagram media payload", () => {
  const entries = mediaVersions.extractMediaVersions({
    data: {
      items: [{
        code: "C9abcDEF",
        pk: "3456789",
        image_versions2: {
          candidates: [
            { url: "https://cdn.example/photo-640.jpg", width: 640, height: 640 },
            { url: "https://cdn.example/photo-1440.jpg", width: 1440, height: 1440 }
          ]
        },
        video_versions: [
          { url: "https://cdn.example/video-720.mp4", width: 720, height: 1280 },
          { url: "https://cdn.example/video-1080.mp4", width: 1080, height: 1920 }
        ]
      }]
    }
  });

  assert.equal(entries.length, 1);
  assert.equal(entries[0].shortcode, "C9abcDEF");
  assert.equal(entries[0].mediaId, "3456789");
  assert.deepEqual(
    mediaVersions.sortedBySize(entries[0].images).map((image) => image.url),
    ["https://cdn.example/photo-1440.jpg", "https://cdn.example/photo-640.jpg"]
  );
  assert.deepEqual(
    mediaVersions.videoCandidates(entries).map((video) => video.url),
    ["https://cdn.example/video-1080.mp4", "https://cdn.example/video-720.mp4"]
  );
});

test("matches the clicked photo by CDN path before falling back to size", () => {
  const entries = mediaVersions.extractMediaVersions({
    items: [
      {
        code: "CotherPOST",
        image_versions2: {
          candidates: [{ url: "https://cdn.example/other-2160.jpg", width: 2160, height: 2160 }]
        }
      },
      {
        code: "CtargetPOST",
        image_versions2: {
          candidates: [
            // Instagram keeps the same CDN pathname for every rendition of one
            // asset; only the size query changes.
            { url: "https://cdn.example/target.jpg?stp=dst-jpg_e35_p640x640", width: 640, height: 640 },
            { url: "https://cdn.example/target.jpg?stp=dst-jpg_e35_p1440x1440", width: 1440, height: 1440 }
          ]
        }
      }
    ]
  });

  const candidates = mediaVersions.imageCandidatesFor(entries, {
    shortcode: "CtargetPOST",
    displayedUrl: "https://cdn.example/target.jpg?stp=dst-jpg_e35_p640x640"
  });
  assert.deepEqual(candidates.slice(0, 2).map((candidate) => candidate.width), [1440, 640]);
  assert.equal(mediaVersions.pickLargest(entries[1].images).width, 1440);
  assert.deepEqual(mediaVersions.imageCandidatesFor(entries, {
    shortcode: "CunknownXX",
    displayedUrl: "https://cdn.example/stranger.jpg"
  }), []);
});

test("prefers video renditions of the current post before other payload media", () => {
  const entries = mediaVersions.extractMediaVersions({
    items: [
      { code: "CnewsREEL1", video_versions: [{ url: "https://cdn.example/news.mp4", width: 1440, height: 2560 }] },
      { code: "CclickED12", video_versions: [{ url: "https://cdn.example/clicked-720.mp4", width: 720, height: 1280 }] }
    ]
  });

  assert.deepEqual(
    mediaVersions.videoCandidates(entries, { shortcode: "CclickED12" }).map((video) => video.url),
    ["https://cdn.example/clicked-720.mp4", "https://cdn.example/news.mp4"]
  );
});

test("identifies the clicked story video by its poster", () => {
  const entries = mediaVersions.extractMediaVersions({
    reels_media: [{
      items: [
        {
          pk: "111",
          image_versions2: {
            candidates: [{ url: "https://cdn.example/person-a-poster.jpg", width: 640, height: 1136 }]
          },
          video_versions: [{ url: "https://cdn.example/person-a.mp4", width: 1080, height: 1920 }]
        },
        {
          pk: "222",
          image_versions2: {
            candidates: [{ url: "https://cdn.example/story-first-poster.jpg", width: 640, height: 1136 }]
          },
          video_versions: [{ url: "https://cdn.example/story-first.mp4", width: 1080, height: 1920 }]
        },
        {
          pk: "333",
          image_versions2: {
            candidates: [
              { url: "https://cdn.example/story-second-poster.jpg?stp=dst-jpg_s640x1136", width: 640, height: 1136 }
            ]
          },
          video_versions: [
            { url: "https://cdn.example/story-second-720.mp4", width: 720, height: 1280 },
            { url: "https://cdn.example/story-second-1080.mp4", width: 1080, height: 1920 }
          ]
        }
      ]
    }]
  });

  const selection = mediaVersions.videoCandidatesFor(entries, {
    posterUrl: "https://cdn.example/story-second-poster.jpg?stp=dst-jpg_s640x1136&sig=9"
  });
  assert.equal(selection.matched, "poster");
  assert.deepEqual(
    selection.versions.map((version) => version.url),
    ["https://cdn.example/story-second-1080.mp4", "https://cdn.example/story-second-720.mp4"]
  );
});

test("matches a story video through its own CDN files before guessing", () => {
  const entries = mediaVersions.extractMediaVersions({
    items: [
      {
        pk: "111",
        video_versions: [{ url: "https://cdn.example/previous-person.mp4", width: 1080, height: 1920 }]
      },
      {
        pk: "222",
        video_versions: [{ url: "https://cdn.example/clicked-story.mp4", width: 1080, height: 1920 }]
      }
    ]
  });

  const selection = mediaVersions.videoCandidatesFor(entries, {
    networkUrls: ["https://cdn.example/clicked-story.mp4?bytestart=0&byteend=9000"]
  });
  assert.equal(selection.matched, "network");
  assert.deepEqual(selection.versions.map((version) => version.url), [
    "https://cdn.example/clicked-story.mp4"
  ]);
});

test("uses the aspect ratio only as a last resort and never guesses blindly", () => {
  const entries = mediaVersions.extractMediaVersions({
    items: [
      {
        pk: "111",
        video_versions: [{ url: "https://cdn.example/landscape.mp4", width: 1920, height: 1080 }]
      },
      {
        pk: "222",
        video_versions: [{ url: "https://cdn.example/portrait.mp4", width: 1080, height: 1920 }]
      }
    ]
  });

  const portrait = mediaVersions.videoCandidatesFor(entries, { aspectRatio: 1080 / 1920 });
  assert.equal(portrait.matched, "aspect");
  assert.deepEqual(portrait.versions.map((version) => version.url), ["https://cdn.example/portrait.mp4"]);

  const unidentified = mediaVersions.videoCandidatesFor(entries, {});
  assert.deepEqual(unidentified, { versions: [], matched: "", audios: [] });
});

test("keeps carousel renditions with the post that the URL names", () => {
  const entries = mediaVersions.extractMediaVersions({
    xdt_shortcode_media: {
      shortcode: "Ccarousel1",
      carousel_media: [
        {
          image_versions2: {
            candidates: [{ url: "https://cdn.example/carousel-photo.jpg", width: 1440, height: 1440 }]
          }
        },
        {
          video_versions: [{ url: "https://cdn.example/carousel-video.mp4", width: 1080, height: 1350 }]
        }
      ]
    }
  });

  const selection = mediaVersions.videoCandidatesFor(entries, { shortcode: "Ccarousel1" });
  assert.equal(selection.matched, "shortcode");
  assert.deepEqual(selection.versions.map((version) => version.url), [
    "https://cdn.example/carousel-video.mp4"
  ]);
});

test("reads escaped payload text and drops byte-range markers", () => {
  const text = JSON.stringify({
    items: [{
      code: "CescapedX",
      video_versions: [{
        url: "https://cdn.example/video.mp4?bytestart=0&byteend=1200&sig=1",
        width: 1080,
        height: 1920
      }]
    }]
  }).replace(/\//g, "\\/");

  const entries = mediaVersions.extractMediaVersions(text);
  assert.equal(entries[0].shortcode, "CescapedX");
  assert.equal(mediaVersions.videoCandidates(entries)[0].url, "https://cdn.example/video.mp4?sig=1");
  assert.equal(mediaVersions.shortcodeFromPath("/hsv/p/CabcDEF123/"), "CabcDEF123");
  assert.equal(mediaVersions.shortcodeFromPath("/reel/Cxyz987/"), "Cxyz987");
});

test("page bridge opens the original payload video instead of recording", async () => {
  const bridgeSource = await readFile(new URL("../bridge/page-bridge.js", import.meta.url), "utf8");
  const versionsSource = await readFile(new URL("../lib/instagram-media-versions.js", import.meta.url), "utf8");
  const messages = [];
  const fetchCalls = [];
  const apiPayload = JSON.stringify({
    items: [{
      code: "CreelPOST1",
      video_versions: [
        { url: "https://cdn.example/reel-720.mp4", width: 720, height: 1280 },
        {
          url: "https://cdn.example/reel-1080.mp4?bytestart=0&sig=1",
          width: 1080,
          height: 1920
        }
      ]
    }]
  });
  const originalBytes = new Uint8Array(60_000);
  originalBytes.set([0x1a, 0x45, 0xdf, 0xa3]);
  let messageHandler;
  let recorderStarted = false;
  const media = {
    tagName: "VIDEO",
    currentSrc: "blob:origin-a/reel",
    src: "blob:origin-a/reel",
    duration: 12.5,
    videoWidth: 1080,
    videoHeight: 1920,
    paused: true,
    ended: false,
    muted: true,
    readyState: 4,
    currentTime: 0,
    getBoundingClientRect: () => ({
      width: 400,
      height: 700,
      top: 0,
      left: 0,
      right: 400,
      bottom: 700
    }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    play: async () => undefined,
    pause: () => undefined,
    captureStream: () => {
      recorderStarted = true;
      return { getTracks: () => [] };
    }
  };
  const pageWindow = {
    clearTimeout,
    setTimeout,
    addEventListener: (_type, handler) => {
      messageHandler = handler;
    },
    removeEventListener: () => undefined,
    postMessage: (message, _origin, transfer) => {
      messages.push({ message, transfer });
    },
    fetch: async () => ({
      clone: () => ({ text: async () => apiPayload })
    })
  };
  class TestUrl extends URL {
    static createObjectURL() {
      return "blob:probe";
    }

    static revokeObjectURL() {}
  }

  vm.runInNewContext(versionsSource + "\n" + bridgeSource, {
    AbortController,
    ArrayBuffer,
    Blob,
    Error,
    Map,
    Math,
    Promise,
    Set,
    Uint8Array,
    URL: TestUrl,
    console,
    document: {
      querySelectorAll: () => [media],
      createElement: () => {
        const listeners = new Map();
        return {
          preload: "",
          muted: false,
          playsInline: false,
          src: "",
          duration: 12.5,
          videoWidth: 1080,
          videoHeight: 1920,
          mozHasAudio: true,
          addEventListener: (type, handler) => listeners.set(type, handler),
          removeEventListener: () => undefined,
          removeAttribute: () => undefined,
          load: () => listeners.get("loadedmetadata")?.()
        };
      }
    },
    location: { href: "https://www.instagram.com/reel/CreelPOST1/", pathname: "/reel/CreelPOST1/" },
    fetch: async (url) => {
      fetchCalls.push(url);
      return {
        ok: true,
        blob: async () => new Blob([originalBytes], { type: "video/mp4" })
      };
    },
    window: pageWindow
  });

  await pageWindow.fetch("https://www.instagram.com/api/v1/feed/");
  await new Promise((resolve) => setTimeout(resolve, 0));

  messageHandler({
    source: pageWindow,
    data: {
      source: "blob-image-viewer",
      type: "read-blob",
      requestId: "reel-1",
      url: "blob:origin-a/reel",
      kind: "video"
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  const response = messages.find(({ message }) => message.type === "read-blob-result");
  assert.equal(response.message.ok, true);
  assert.equal(response.message.mimeType, "video/mp4");
  assert.equal(new Uint8Array(response.message.bytes).byteLength, 60_000);
  assert.deepEqual(fetchCalls, ["https://cdn.example/reel-1080.mp4?sig=1"]);
  assert.equal(recorderStarted, false);
});

test("reads separate DASH video and audio representations", () => {
  const manifest = '<MPD><Period>'
    + '<AdaptationSet mimeType="video/mp4">'
    + '<Representation id="v1" width="1080" height="1920" bandwidth="2000000" mimeType="video/mp4" codecs="avc1.640028">'
    + '<BaseURL>https://cdn.example/dash-video.mp4</BaseURL></Representation>'
    + '<Representation id="v2" width="720" height="1280" bandwidth="900000" mimeType="video/mp4" codecs="avc1.4d401f">'
    + '<BaseURL>https://cdn.example/dash-720.mp4?sig=1</BaseURL></Representation>'
    + '</AdaptationSet>'
    + '<AdaptationSet mimeType="audio/mp4">'
    + '<Representation id="a1" bandwidth="128000" mimeType="audio/mp4" codecs="mp4a.40.2">'
    + '<BaseURL>https://cdn.example/dash-audio.m4a</BaseURL></Representation>'
    + '<Representation id="a2" bandwidth="64000" mimeType="video/mp4" codecs="avc1.4d401f">'
    + '<BaseURL>https://cdn.example/segment-$Number$.m4s</BaseURL></Representation>'
    + '</AdaptationSet></Period></MPD>';

  const entries = mediaVersions.extractMediaVersions({
    items: [{ code: "CdashPOST", video_dash_manifest: manifest }]
  });
  const selection = mediaVersions.videoCandidatesFor(entries, { shortcode: "CdashPOST" });
  assert.deepEqual(selection.versions.map((version) => version.url), [
    "https://cdn.example/dash-video.mp4",
    "https://cdn.example/dash-720.mp4?sig=1"
  ]);
  assert.deepEqual(selection.audios.map((audio) => audio.url), [
    "https://cdn.example/dash-audio.m4a"
  ]);

  const text = JSON.stringify({
    items: [{ code: "CtextDASH", video_dash_manifest: manifest }]
  }).replace(/\//g, "\\/");
  const fromText = mediaVersions.videoCandidatesFor(
    mediaVersions.extractMediaVersions(text),
    { shortcode: "CtextDASH" }
  );
  assert.deepEqual(fromText.audios.map((audio) => audio.url), [
    "https://cdn.example/dash-audio.m4a"
  ]);
});

async function bridgeScenario({
  locationHref,
  media,
  payloads,
  observedMedia = [],
  silentVideo = false,
  bytesSize = 60_000,
  backgroundUrl = ""
}) {
  const bridgeSource = await readFile(new URL("../bridge/page-bridge.js", import.meta.url), "utf8");
  const versionsSource = await readFile(new URL("../lib/instagram-media-versions.js", import.meta.url), "utf8");
  const messages = [];
  const fetchCalls = [];
  const pendingPayloads = payloads.slice();
  let messageHandler;
  let recorderStarted = false;
  const originalBytes = new Uint8Array(bytesSize);
  originalBytes.set([0x1a, 0x45, 0xdf, 0xa3]);
  const observedTypes = new Map(
    observedMedia.map((entry) => [String(entry.url), String(entry.type || "video/mp4")])
  );

  const pageWindow = {
    clearTimeout,
    setTimeout,
    addEventListener: (_type, handler) => {
      messageHandler = handler;
    },
    removeEventListener: () => undefined,
    postMessage: (message, _origin, transfer) => {
      messages.push({ message, transfer });
    },
    fetch: async (input) => ({
      clone: () => ({ text: async () => pendingPayloads.shift() || "{}" }),
      headers: {
        get: () => observedTypes.get(typeof input === "string" ? input : input?.url) || "application/json"
      }
    }),
    getComputedStyle: () => ({ backgroundImage: backgroundUrl ? 'url("' + backgroundUrl + '")' : "none" })
  };
  class TestUrl extends URL {
    static createObjectURL(blob) {
      return "blob:probe/" + blob.type;
    }

    static revokeObjectURL() {}
  }

  vm.runInNewContext(versionsSource + "\n" + bridgeSource, {
    AbortController,
    ArrayBuffer,
    Blob,
    Error,
    Map,
    Math,
    Promise,
    Set,
    Uint8Array,
    URL: TestUrl,
    console,
    document: {
      body: {},
      querySelectorAll: () => [media],
      createElement: () => {
        const listeners = new Map();
        return {
          preload: "",
          muted: false,
          playsInline: false,
          src: "",
          duration: 12.5,
          videoWidth: 1080,
          videoHeight: 1920,
          get mozHasAudio() {
            return !silentVideo || this.src.endsWith("audio/mp4");
          },
          addEventListener: (type, handler) => listeners.set(type, handler),
          removeEventListener: () => undefined,
          removeAttribute: () => undefined,
          load: () => listeners.get("loadedmetadata")?.()
        };
      }
    },
    location: {
      href: locationHref,
      pathname: new URL(locationHref).pathname,
      origin: new URL(locationHref).origin,
      hostname: new URL(locationHref).hostname
    },
    fetch: async (url) => {
      fetchCalls.push(url);
      if (String(url).includes("recording-trigger")) {
        recorderStarted = true;
      }
      return {
        ok: true,
        blob: async () => new Blob([originalBytes], { type: url.endsWith(".m4a") ? "audio/mp4" : "video/mp4" })
      };
    },
    window: pageWindow
  });

  for (let index = 0; index < payloads.length; index += 1) {
    await pageWindow.fetch("https://www.instagram.com/api/v1/feed/");
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  for (const entry of observedMedia) {
    await pageWindow.fetch(entry.url);
  }

  messageHandler({
    source: pageWindow,
    data: {
      source: "blob-image-viewer",
      type: "read-blob",
      requestId: "scenario",
      url: "blob:origin-a/reel",
      kind: "video"
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { messages, fetchCalls, recorderStarted };
}

function reelMedia(extra = {}) {
  return {
    tagName: "VIDEO",
    currentSrc: "blob:origin-a/reel",
    src: "blob:origin-a/reel",
    duration: 12.5,
    videoWidth: 1080,
    videoHeight: 1920,
    paused: true,
    ended: false,
    muted: true,
    readyState: 4,
    currentTime: 0,
    getBoundingClientRect: () => ({
      width: 400,
      height: 700,
      top: 0,
      left: 0,
      right: 400,
      bottom: 700
    }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    play: async () => undefined,
    pause: () => undefined,
    captureStream: () => ({ getTracks: () => [] }),
    ...extra
  };
}

test("keeps the clicked post payload indexed after many later responses", async () => {
  const payloads = [
    JSON.stringify({
      items: [{
        code: "CtargetPOST",
        video_versions: [{ url: "https://cdn.example/target.mp4", width: 1080, height: 1920 }]
      }]
    })
  ];
  for (let index = 0; index < 5; index += 1) {
    payloads.push(JSON.stringify({
      items: [{
        code: "Clater" + index,
        video_versions: [{ url: "https://cdn.example/later-" + index + ".mp4", width: 1080, height: 1920 }]
      }]
    }));
  }

  const { messages, fetchCalls } = await bridgeScenario({
    locationHref: "https://www.instagram.com/reel/CtargetPOST/",
    media: reelMedia(),
    payloads
  });
  const response = messages.find(({ message }) => message.type === "read-blob-result");
  assert.equal(response.message.ok, true);
  assert.deepEqual(fetchCalls, ["https://cdn.example/target.mp4"]);
});

test("identifies a feed reel through its card permalink when the URL is /reels/", async () => {
  const payloads = [JSON.stringify({
    items: [
      { code: "CotherPOST", video_versions: [{ url: "https://cdn.example/other.mp4", width: 1080, height: 1920 }] },
      { code: "CcardPOST", video_versions: [{ url: "https://cdn.example/card.mp4", width: 1080, height: 1920 }] }
    ]
  })];
  const anchor = { getAttribute: (name) => (name === "href" ? "/reel/CcardPOST/" : null) };
  const media = reelMedia({
    closest: (selector) => (selector === "a[href]" ? anchor : null),
    parentElement: {
      querySelectorAll: () => [],
      querySelector: () => null,
      parentElement: null
    }
  });

  const { messages, fetchCalls } = await bridgeScenario({
    locationHref: "https://www.instagram.com/reels/",
    media,
    payloads
  });
  const response = messages.find(({ message }) => message.type === "read-blob-result");
  assert.equal(response.message.ok, true, response.message.error || "extraction failed");
  assert.deepEqual(fetchCalls, ["https://cdn.example/card.mp4"]);
});

test("classifies a CDN candidate by its response Content-Type without .mp4", async () => {
  const observedUrl = "https://scontent.cdninstagram.com/v/t50/unknown-media";
  const payloads = [JSON.stringify({
    items: [
      { code: "CotherAAAA", video_versions: [{ url: "https://cdn.example/other-a.mp4", width: 1920, height: 1080 }] },
      { code: "CotherBBBB", video_versions: [{ url: "https://cdn.example/other-b.mp4", width: 1920, height: 1080 }] }
    ]
  })];

  const { messages, fetchCalls } = await bridgeScenario({
    locationHref: "https://www.instagram.com/reel/CmissPOST/",
    media: reelMedia({ duration: 12.5 }),
    payloads,
    observedMedia: [{ url: observedUrl, type: "video/mp4" }],
    bytesSize: 300_000
  });
  const response = messages.find(({ message }) => message.type === "read-blob-result");
  assert.equal(response.message.ok, true, response.message.error || "extraction failed");
  assert.deepEqual(fetchCalls, [observedUrl]);
});

for (const source of ["cache", "payload"]) {
  test(`pairs silent ${source} video with its companion audio`, async () => {
    const video = "https://scontent.cdninstagram.com/v/silent.mp4";
    const audio = "https://scontent.cdninstagram.com/v/track.m4a";
    const manifest = '<MPD><Period><AdaptationSet mimeType="audio/mp4">'
      + '<Representation mimeType="audio/mp4" codecs="mp4a.40.2">'
      + `<BaseURL>${audio}</BaseURL></Representation></AdaptationSet></Period></MPD>`;
    const { messages, fetchCalls } = await bridgeScenario({
      locationHref: "https://www.instagram.com/reel/CsplitPOST/",
      media: reelMedia(),
      silentVideo: true,
      bytesSize: 300_000,
      observedMedia: source === "cache" ? [{ url: video }, { url: audio, type: "audio/mp4" }] : [],
      payloads: source === "payload" ? [JSON.stringify({ items: [{
        code: "CsplitPOST",
        video_versions: [{ url: video, width: 1080, height: 1920 }],
        video_dash_manifest: manifest
      }] })] : []
    });
    const { message } = messages.find(({ message }) => message.type === "read-blob-result");
    assert.equal(message.ok, true, message.error);
    assert.deepEqual(fetchCalls, [video, audio]);
    assert.equal(message.audioMimeType, "audio/mp4");
    assert.equal(message.audioBytes.byteLength, 300_000);
  });
}

test("identifies a reel whose poster is a CSS background image", async () => {
  const backgroundUrl = "https://cdn.example/poster.jpg?stp=2";
  const posterNode = { getBoundingClientRect: () => ({ width: 400, height: 700 }) };
  // Browsers return a NodeList here; it has length/forEach but no array methods.
  const nodeList = (...items) => {
    const list = {
      length: items.length,
      forEach: (callback) => items.forEach(callback)
    };
    items.forEach((item, index) => {
      list[index] = item;
    });
    return list;
  };
  const media = reelMedia();
  media.parentElement = {
    getBoundingClientRect: () => ({ width: 400, height: 700, left: 0, top: 0 }),
    querySelectorAll: (selector) => {
      if (selector === "video") return nodeList(media);
      if (selector === "a[href]") return nodeList();
      if (selector === "img") return nodeList();
      return nodeList(posterNode);
    },
    querySelector: () => null,
    parentElement: null
  };

  const payloads = [JSON.stringify({
    items: [
      { code: "CotherPOST", video_versions: [{ url: "https://cdn.example/other.mp4", width: 1080, height: 1920 }] },
      {
        code: "CposterPOST",
        image_versions2: {
          candidates: [{ url: "https://cdn.example/poster.jpg?stp=1", width: 1080, height: 1920 }]
        },
        video_versions: [{ url: "https://cdn.example/poster-video.mp4", width: 720, height: 1280 }]
      }
    ]
  })];

  const { messages, fetchCalls } = await bridgeScenario({
    locationHref: "https://www.instagram.com/reels/",
    media,
    payloads,
    backgroundUrl
  });
  const response = messages.find(({ message }) => message.type === "read-blob-result");
  assert.equal(response.message.ok, true, response.message.error || "extraction failed");
  assert.deepEqual(fetchCalls, ["https://cdn.example/poster-video.mp4"]);
});


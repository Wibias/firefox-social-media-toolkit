(function () {
  "use strict";

  const DEFAULTS = {
    enabled: false,
    delaySeconds: 3,
  };

  let settings = { ...DEFAULTS };
  let likeTimer = null;
  let trackedVideoId = null;
  let scheduledForVideoId = null;
  const likedVideos = new Set();
  const MAX_REMEMBERED_VIDEOS = 400;
  function rememberLiked(videoId) {
    likedVideos.add(videoId);
    if (likedVideos.size > MAX_REMEMBERED_VIDEOS) {
      likedVideos.delete(likedVideos.values().next().value);
    }
  }

  function log(...args) {
    console.log("[TikTok Auto-Liker]", ...args);
  }

  async function loadSettings() {
    const stored = await browser.storage.sync.get(DEFAULTS);
    settings = { ...DEFAULTS, ...stored };
    updateBadge();
    if (!settings.enabled) {
      cancelScheduledLike();
      trackedVideoId = null;
    }
  }

  function updateBadge() {
    browser.runtime.sendMessage({
      type: "badge-update",
      enabled: settings.enabled,
    }).catch(() => {});
  }

  function cancelScheduledLike() {
    if (likeTimer !== null) {
      clearTimeout(likeTimer);
      likeTimer = null;
    }
    scheduledForVideoId = null;
  }

  function randomDelayMs() {
    const base = settings.delaySeconds;
    const jitter = Math.random() * 2 - 1;
    return Math.max(500, (base + jitter) * 1000);
  }

  function getVisibleVideos() {
    return [...document.querySelectorAll("video")].filter((video) => {
      const rect = video.getBoundingClientRect();
      return rect.width > 50 && rect.height > 50 && rect.bottom > 0 && rect.top < window.innerHeight;
    });
  }

  function getActiveVideo() {
    const videos = getVisibleVideos();
    if (videos.length === 0) return null;

    const centerY = window.innerHeight / 2;

    const playing = videos.find((v) => !v.paused && !v.ended);
    if (playing) return playing;

    let best = null;
    let bestScore = -Infinity;

    for (const video of videos) {
      const rect = video.getBoundingClientRect();
      const videoCenter = rect.top + rect.height / 2;
      const distFromCenter = Math.abs(videoCenter - centerY);
      const visibleHeight = Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0);
      const score = visibleHeight - distFromCenter;

      if (score > bestScore) {
        bestScore = score;
        best = video;
      }
    }

    return best;
  }

  function getVideoId(video) {
    if (!video) return null;

    const src = (video.currentSrc || video.src || "").trim();
    if (src && src !== location.href) return src;

    const container =
      video.closest("[data-e2e='browse-video']") ||
      video.closest("[data-e2e='user-post-item']") ||
      video.closest("[id^='xgwrapper']") ||
      video.closest("article") ||
      video.parentElement?.parentElement;

    if (container) {
      const link = container.querySelector("a[href*='/video/']");
      if (link) return link.href;
    }

    const match = location.href.match(/\/video\/(\d+)/);
    if (match) return match[1];

    const index = getVisibleVideos().indexOf(video);
    if (index >= 0) return `fallback:${index}:${video.offsetTop}`;

    return null;
  }

  function findLikeButton() {
    const selectors = [
      '[data-e2e="browse-like-icon"]',
      '[data-e2e="like-icon"]',
      '[data-e2e="video-like-icon"]',
      'button[aria-label*="Like"]',
      'button[aria-label*="like"]',
      'button[aria-label*="Gefällt"]',
      'button[aria-label*="gefällt"]',
    ];

    const activeVideo = getActiveVideo();
    const searchRoots = [];

    if (activeVideo) {
      const container =
        activeVideo.closest("[data-e2e='browse-video']") ||
        activeVideo.closest("article") ||
        activeVideo.closest("[class*='DivItemContainer']") ||
        activeVideo.parentElement?.parentElement?.parentElement;
      if (container) searchRoots.push(container);
    }

    searchRoots.push(document);

    for (const root of searchRoots) {
      for (const selector of selectors) {
        const el = root.querySelector(selector);
        if (el) {
          return el.closest("button") || el;
        }
      }
    }

    return null;
  }

  function isAlreadyLiked(button) {
    if (!button) return true;

    if (button.getAttribute("aria-pressed") === "true") return true;

    const label = (button.getAttribute("aria-label") || "").toLowerCase();
    if (/unlike|entliken|gefällt mir nicht|liked|remove like/.test(label)) return true;

    const svg = button.querySelector("svg");
    if (svg) {
      const fill = svg.querySelector("[fill='#FE2C55'], [fill='#fe2c55'], [fill='currentColor']");
      const style = svg.getAttribute("style") || "";
      if (fill && /fe2c55|rgb\(254,\s*44,\s*85\)/i.test(style + (fill.getAttribute("fill") || ""))) {
        return true;
      }
    }

    return false;
  }

  function performLike(videoId) {
    if (!settings.enabled || document.hidden) return;
    if (getVideoId(getActiveVideo()) !== videoId) return;
    if (likedVideos.has(videoId)) return;

    const likeBtn = findLikeButton();
    if (!likeBtn) {
      log("Like-Button nicht gefunden");
      return;
    }

    if (isAlreadyLiked(likeBtn)) {
      rememberLiked(videoId);
      log("Bereits geliked:", videoId);
      return;
    }

    likeBtn.click();
    rememberLiked(videoId);
    log("Geliked nach Verzögerung:", videoId);
  }

  function scheduleLike(videoId) {
    if (!settings.enabled || document.hidden || !videoId || likedVideos.has(videoId)) return;
    if (scheduledForVideoId === videoId) return;

    cancelScheduledLike();
    scheduledForVideoId = videoId;

    const delay = randomDelayMs();
    log(`Like geplant in ${(delay / 1000).toFixed(1)}s für:`, videoId);

    likeTimer = setTimeout(() => {
      scheduledForVideoId = null;
      likeTimer = null;
      performLike(videoId);
    }, delay);
  }

  function checkVideo() {
    if (!settings.enabled || document.hidden) return;

    const activeVideo = getActiveVideo();
    const videoId = getVideoId(activeVideo);

    if (!videoId) return;

    if (videoId !== trackedVideoId) {
      trackedVideoId = videoId;
      scheduleLike(videoId);
    }
  }

  // A queued action must never carry over into a background tab.
  document.addEventListener("visibilitychange", () => {
    cancelScheduledLike();
    trackedVideoId = null;
    if (!document.hidden) checkVideo();
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.enabled) settings.enabled = changes.enabled.newValue;
    if (changes.delaySeconds) settings.delaySeconds = changes.delaySeconds.newValue;
    updateBadge();

    if (!settings.enabled) {
      cancelScheduledLike();
      trackedVideoId = null;
    } else {
      checkVideo();
    }
  });

  browser.runtime.onMessage.addListener((message) => {
    if (message.type === "settings-updated") {
      loadSettings().then(() => checkVideo());
    }
  });

  // Coalesce page mutations. When disabled, do not run DOM queries.
  let scanScheduled = false;
  const observer = new MutationObserver(() => {
    if (!settings.enabled || scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(() => {
      scanScheduled = false;
      if (settings.enabled && !document.hidden) checkVideo();
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  // Slow fallback for video changes without DOM mutations (e.g. src reuse).
  setInterval(() => {
    if (settings.enabled && !document.hidden) checkVideo();
  }, 1500);

  loadSettings().then(() => {
    log("Geladen. Aktiv:", settings.enabled, "| Verzögerung:", settings.delaySeconds, "s");
    checkVideo();
  });
})();

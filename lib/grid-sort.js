(() => {
  "use strict";

  // Instagram shortcodes are the base64-style encoding of the media id. The
  // upper bits of that id are the creation time in milliseconds.
  const SHORTCODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const SHORTCODE_SHIFT = 23n;
  const SHORTCODE_EPOCH_MS = 1314220021721;
  const MIN_TIMESTAMP_MS = Date.UTC(2010, 9, 6);
  const MAX_FUTURE_MS = 7 * 24 * 60 * 60 * 1000;

  const VIDEO_LABELS = new Set(["clip", "video", "reel", "reels", "clip (video)", "video (reel)"]);
  const CAROUSEL_LABELS = new Set(["carousel", "album", "multiple images", "karussell", "mehrere bilder", "multiple photos"]);
  const TYPE_LABELS = {
    photo: ["Foto", "Fotos"],
    video: ["Video", "Videos"],
    carousel: ["Karussell", "Karussells"]
  };

  function decodeShortcode(code) {
    if (typeof code !== "string" || !/^[A-Za-z0-9_-]{8,32}$/.test(code)) return null;

    let value = 0n;
    for (const character of code) {
      const digit = SHORTCODE_ALPHABET.indexOf(character);
      if (digit < 0) return null;
      value = value * 64n + BigInt(digit);
    }

    const timestamp = Number((value >> SHORTCODE_SHIFT) + BigInt(SHORTCODE_EPOCH_MS));
    if (!Number.isFinite(timestamp)) return null;
    if (timestamp < MIN_TIMESTAMP_MS || timestamp > Date.now() + MAX_FUTURE_MS) return null;
    return timestamp;
  }

  function mediaIdFromShortcode(code) {
    if (decodeShortcode(code) === null) return null;
    let id = 0n;
    for (const c of code) id = id * 64n + BigInt(SHORTCODE_ALPHABET.indexOf(c));
    return String(id);
  }

  function readMetadataText(text) {
    const result = new Map();
    if (typeof text !== "string" || text.length > 4 * 1024 * 1024) return result;
    const clean = text.trim().replace(/^for\s*\(\s*;\s*;\s*\)\s*;\s*/, "").replace(/^\)\]\}',?\s*/, "");
    function merge(payload) {
      for (const [code, meta] of readPostMetadata(payload)) result.set(code, {...result.get(code), ...meta});
    }
    try { merge(JSON.parse(clean)); return result; } catch {}
    // Relay can deliver newline-separated JSON records.
    for (const line of clean.split(/\r?\n/).slice(0, 1000)) {
      try { merge(JSON.parse(line.replace(/^for\s*\(\s*;\s*;\s*\)\s*;\s*/, ""))); } catch {}
    }
    return result;
  }

  function shortcodeFromHref(href) {
    if (typeof href !== "string") return "";
    const match = /\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{8,64})(?:[/?#]|$)/i.exec(href);
    return match ? match[1] : "";
  }

  function isPostHref(href) {
    if (typeof href !== "string" || !href.trim()) return false;
    try {
      const url = new URL(href, "https://www.instagram.com/");
      if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return false;
    } catch {
      return false;
    }
    return shortcodeFromHref(href) !== "";
  }

  function collectLabels(root) {
    const labels = [];
    if (!root || typeof root.querySelectorAll !== "function") return labels;

    const nodes = root.querySelectorAll("[aria-label], img[alt], svg title");
    for (const node of nodes) {
      const raw = node.getAttribute?.("aria-label")
        || node.getAttribute?.("alt")
        || node.textContent
        || "";
      const label = String(raw).trim().toLowerCase();
      // Icon labels are short; this keeps long captions out of the matcher.
      if (!label || label.length > 40 || labels.includes(label)) continue;
      labels.push(label);
    }
    return labels;
  }

  function classify({ href = "", labels = [] } = {}) {
    if (/\/(?:reel|reels)\//i.test(String(href))) return "video";

    const set = new Set(
      (Array.isArray(labels) ? labels : [])
        .map((label) => String(label).trim().toLowerCase())
        .filter(Boolean)
    );
    for (const label of set) {
      if (VIDEO_LABELS.has(label)) return "video";
    }
    for (const label of set) {
      if (CAROUSEL_LABELS.has(label)) return "carousel";
    }
    return "photo";
  }

  const SORT_MODES = Object.freeze(["newest", "oldest", "likes", "comments", "views"]);
  const METRICS = ["likes", "comments", "views"];

  function normalizeSort(sort) {
    return SORT_MODES.includes(sort) ? sort : "newest";
  }

  function countValue(value) {
    if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
    if (typeof value !== "string") return null;
    const text = value.trim().replace(/[\s\u00a0\u202f]/g, "");
    const abbreviated = /^(\d+(?:[.,]\d+)?)(k|m|b|tsd\.?|mio\.?|mrd\.?)$/i.exec(text);
    if (abbreviated) {
      const suffix = abbreviated[2].toLowerCase().replace(/\.$/, "");
      const multiplier = {k: 1e3, tsd: 1e3, m: 1e6, mio: 1e6, b: 1e9, mrd: 1e9}[suffix];
      const n = Math.round(Number(abbreviated[1].replace(",", ".")) * multiplier);
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    }
    if (!/^(?:\d+|\d{1,3}(?:[.,]\d{3})+)$/.test(text)) return null;
    const n = Number(text.replace(/[.,]/g, ""));
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }

  function labeledCount(value) {
    const text = String(value || "").trim();
    const names = {
      likes: /^(?:likes?|gefällt mir(?:-angaben)?|gefällt-mir-angaben)$/i,
      comments: /^(?:comments?|kommentare?)$/i,
      views: /^(?:views?|plays?|aufrufe?|wiedergaben?)$/i
    };
    for (const [metric, pattern] of Object.entries(names)) {
      if (pattern.test(text)) return { metric, count: null };
      const match = /^(\d[\d.,\s\u00a0\u202f]*(?:k|m|b|tsd\.?|mio\.?|mrd\.?)?)\s+(.+)$/i.exec(text);
      if (match && pattern.test(match[2])) {
        return { metric, count: countValue(match[1]) };
      }
      const prefix = /^(.+?):\s*(\d.+|\d)$/.exec(text);
      if (prefix && pattern.test(prefix[1])) return { metric, count: countValue(prefix[2]) };
    }
    return null;
  }

  // Read only explicitly labelled metrics from the current tile. An unlabeled
  // number can be a duration, caption, or unrelated count and is not evidence.
  function readTileMetrics(root) {
    const result = {};
    if (!root?.querySelectorAll) return result;
    for (const node of [root, ...root.querySelectorAll("[aria-label], svg title, [title]")]) {
      if (node.closest?.(".igsv-view-badge")) continue;
      const label = node.getAttribute?.("aria-label") || node.getAttribute?.("title") ||
        (node.localName === "title" ? node.textContent : "");
      const parsed = labeledCount(label);
      if (!parsed) continue;
      let count = parsed.count;
      if (count === null) {
        // Icon + count in a small shared container, never the entire tile.
        let parent = node.parentElement;
        for (let depth = 0; parent && parent !== root && depth < 3; depth++, parent = parent.parentElement) {
          const text = (parent.textContent || "").trim();
          count = countValue(text);
          if (count === null && label && text.startsWith(label)) count = countValue(text.slice(label.length));
          if (count !== null) break;
        }
      }
      if (count !== null) result[parsed.metric] = count;
    }
    return result;
  }

  function firstCount(...values) {
    for (const value of values) {
      const count = countValue(value);
      if (count !== null) return count;
    }
    return null;
  }

  // Only accept metadata explicitly attached to a valid Instagram shortcode.
  // Do not infer identity from neighboring feed entries, captions or URLs.
  function readPostMetadata(data, limit = 80000) {
    const result = new Map();
    const stack = [data];
    let visited = 0;
    while (stack.length && visited++ < limit) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      const code = node.shortcode ?? node.code;
      if (typeof code === "string" && decodeShortcode(code) !== null) {
        const metrics = {};
        const hidden = node.like_and_view_counts_disabled === true || node.hide_like_and_view_counts === true;
        const likes = hidden
          ? null : firstCount(node.like_count, node.edge_liked_by?.count, node.edge_media_preview_like?.count, node.likes?.count);
        const comments = firstCount(node.comment_count, node.edge_media_to_comment?.count, node.edge_media_to_parent_comment?.count, node.comments?.count);
        const views = hidden
          ? null : firstCount(node.video_view_count, node.view_count, node.play_count, node.video_play_count);
        for (const [key, value] of Object.entries({likes, comments, views})) {
          if (value !== null || (hidden && key !== "comments")) metrics[key] = value;
        }
        const rawTime = node.taken_at ?? node.taken_at_timestamp;
        const time = typeof rawTime === "number" ? rawTime * (rawTime < 1e12 ? 1000 : 1) : NaN;
        const timestamp = Number.isFinite(time) && time >= MIN_TIMESTAMP_MS && time <= Date.now() + MAX_FUTURE_MS ? time : null;
        if (Object.keys(metrics).length || timestamp !== null) {
          const previous = result.get(code) || {};
          result.set(code, { ...previous, ...metrics, ...(timestamp !== null ? { timestamp } : {}) });
        }
      }
      for (const child of Object.values(node)) if (child && typeof child === "object" && stack.length < limit) stack.push(child);
    }
    return result;
  }

  function sortItems(items, options = {}) {
    const mode = normalizeSort(options.sort);
    const metric = METRICS.includes(mode) ? mode : null;
    const direction = mode === "oldest" ? 1 : -1;
    return items
      .map((item, index) => ({ item, index }))
      .sort((left, right) => {
        const a = left.item, b = right.item;
        const field = metric || "timestamp";
        const av = Number.isFinite(a[field]) && a[field] >= 0 ? a[field] : null;
        const bv = Number.isFinite(b[field]) && b[field] >= 0 ? b[field] : null;
        if (av === null && bv !== null) return 1;
        if (bv === null && av !== null) return -1;
        if (av !== null && bv !== null && av !== bv) return (av - bv) * direction;
        if (metric) {
          const at = Number.isFinite(a.timestamp) ? a.timestamp : -Infinity;
          const bt = Number.isFinite(b.timestamp) ? b.timestamp : -Infinity;
          if (at !== bt) return bt - at;
        }
        return left.index - right.index;
      })
      .map((entry) => entry.item);
  }

  function isVisible(type, filter) {
    if (!filter || filter === "all") return true;
    if (filter === "photo") return type === "photo" || type === "carousel";
    return type === filter;
  }

  function summarize(items) {
    const summary = { total: 0, photo: 0, video: 0, carousel: 0 };
    for (const item of items) {
      summary.total += 1;
      if (Object.hasOwn(summary, item.type)) summary[item.type] += 1;
    }
    return summary;
  }

  function describeCounts(summary, filter = "all") {
    const totalLabel = summary.total === 1 ? "Beitrag" : "Beiträge";
    // Carousels share the Fotos filter, so they are counted as photos here.
    const counts = {
      photo: (summary.photo || 0) + (summary.carousel || 0),
      video: summary.video || 0
    };
    const parts = [`${summary.total} ${totalLabel}`];
    for (const [type, [single, plural]] of Object.entries(TYPE_LABELS)) {
      if (type === "carousel") continue;
      if (counts[type] > 0) {
        parts.push(`${counts[type]} ${counts[type] === 1 ? single : plural}`);
      }
    }
    if (filter && filter !== "all" && (counts[filter] || 0) === 0) {
      parts.push(`keine ${TYPE_LABELS[filter][1]}`);
    }
    return parts.join(" · ");
  }

  function shouldDeferLayout(now, lastScrollAt, idleMs = 250) {
    const current = Number(now) || 0;
    const last = Number(lastScrollAt) || 0;
    return last > 0 && current - last < Math.max(0, Number(idleMs) || 0);
  }

  function scrollTopForAnchor(currentScrollTop, beforeTop, afterTop) {
    const current = Number(currentScrollTop) || 0;
    const before = beforeTop == null ? NaN : Number(beforeTop);
    const after = afterTop == null ? NaN : Number(afterTop);
    if (!Number.isFinite(before) || !Number.isFinite(after)) return current;
    return current + after - before;
  }

  function isNativeOrder(settings) {
    const sort = normalizeSort(settings && settings.sort);
    const filter = settings && settings.filter || "all";
    return sort === "newest" && filter === "all";
  }

  const api = {
    SORT_MODES,
    METRICS,
    normalizeSort,
    countValue,
    labeledCount,
    readTileMetrics,
    readPostMetadata,
    readMetadataText,
    mediaIdFromShortcode,
    classify,
    collectLabels,
    decodeShortcode,
    describeCounts,
    isPostHref,
    isNativeOrder,
    isVisible,
    scrollTopForAnchor,
    shouldDeferLayout,
    shortcodeFromHref,
    sortItems,
    summarize
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    globalThis.InstagramMediaSorter = api;
  }
})();

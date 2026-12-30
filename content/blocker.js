(function () {
  "use strict";

  const CONTENT_SCRIPT_REVISION = 77;
  if (globalThis.__SMB_IG_API_V2__ === CONTENT_SCRIPT_REVISION) return;
  // A content-script repair may reinject this file into an existing tab.
  // Stop the previous revision before starting new observers/listeners.
  if (typeof globalThis.__SMB_IG_TEARDOWN__ === "function") {
    globalThis.__SMB_IG_TEARDOWN__();
  }
  let alive = true;
  const pendingTimers = new Set();
  function delayed(callback, ms) {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      if (alive) callback();
    }, ms);
    pendingTimers.add(id);
    return id;
  }
  const INJECTED_ATTR = "data-igbb-btn";
  const PROCESSED_ATTR = "data-igbb-processed";
  const DEBUG_ATTR = "data-igbb-debug";
  const COMMENT_FLAG_CLASS = "smb-comment-flag";
  const COMMENT_FLAG_ATTR = "data-smb-comment-flag";
  const COMMENT_MODERATION_KEY = "commentModerationSettings";
  const LIKES_AUTO_MARK_KEY = "instagramLikesAutoMark";
  const LIKES_AUTO_MARK_ATTR = "data-igbb-likes-auto-mark";
  const LIKES_PASS_THROUGH_CLASS = "igbb-likes-click-pass-through";
  let activeLikesDialog = null;
  const LIKES_LAYER_ATTR = "data-igbb-likes-layer";
  const LIKES_AUTOMARK_DISABLED = false;
  const previousRevision = document.documentElement?.getAttribute?.("data-smb-ig-ready");
  if (previousRevision && previousRevision !== String(CONTENT_SCRIPT_REVISION)) {
    document.querySelectorAll(`.igbb-add-btn[${INJECTED_ATTR}]`).forEach((button) => button.remove());
    document.querySelectorAll(`[${PROCESSED_ATTR}]`).forEach((row) =>
      row.removeAttribute?.(PROCESSED_ATTR)
    );
    document.querySelectorAll(".igbb-comment-row-anchor").forEach((row) =>
      row.classList.remove("igbb-comment-row-anchor")
    );
    document.querySelectorAll(".igbb-likes-row-anchor").forEach((row) =>
      row.classList.remove("igbb-likes-row-anchor")
    );
    document.querySelectorAll("." + LIKES_PASS_THROUGH_CLASS).forEach((row) =>
      row.classList.remove(LIKES_PASS_THROUGH_CLASS)
    );
    document.querySelectorAll(".igbb-avatar-wrap").forEach((wrap) => {
      const anchor = wrap.querySelector('a[href]');
      if (anchor && wrap.parentElement) {
        wrap.parentElement.insertBefore(anchor, wrap);
        wrap.remove();
      }
    });
    document.documentElement?.removeAttribute?.("data-smb-ig-ready");
  }
  document.querySelectorAll("." + COMMENT_FLAG_CLASS).forEach((badge) => badge.remove());
  document.querySelectorAll("[" + COMMENT_FLAG_ATTR + "]").forEach((row) => row.removeAttribute?.(COMMENT_FLAG_ATTR));
  document.querySelectorAll("[" + LIKES_AUTO_MARK_ATTR + "]").forEach((row) => row.removeAttribute?.(LIKES_AUTO_MARK_ATTR));
  document.querySelectorAll("[data-igbb-badge-layer]").forEach((layer) => layer.remove());
  document.querySelectorAll("[data-igbb-likes-layer]").forEach((layer) => layer.remove());
  document.documentElement?.setAttribute?.(
    "data-smb-ig-injection",
    String(CONTENT_SCRIPT_REVISION)
  );
  globalThis.__SMB_IG_API_V2__ = CONTENT_SCRIPT_REVISION;

  const USERNAME_PATTERN = /^[a-zA-Z0-9._]{1,30}$/;
  const BLOCK_LIST_KEY = "blockList";

  const RESERVED_PATHS = new Set([
    "p", "reel", "reels", "stories", "explore", "direct", "accounts",
    "about", "legal", "developer", "privacy", "terms", "challenge",
    "api", "static", "www", "tv", "directory", "tags", "locations",
  ]);

  const COMMENT_ROOT_SELECTORS = [
    '[role="dialog"]',
    '[aria-modal="true"]',
    "article",
    "main",
    "section",
    'div[class*="Comment"]',
  ];

  const LEGACY_COMMENT_ITEM_SELECTORS = [
    "article ul > li",
    "article ul ul li",
    '[role="dialog"] ul > li',
    '[role="dialog"] ul ul li',
  ];

  const REPLY_LABELS = new Set(["reply", "antworten"]);
  const LIKE_TITLES = new Set(["likes", "gefällt mir", "gefaellt mir"]);
  const FOLLOW_LABELS = new Set(["follow", "following", "folgen", "gefolgt"]);
  const IG_APP_ID = "936619743392459";

  let commentScanScheduled = false;
  let commentLayoutDirty = false;
  let commentFullScanPending = false;
  const pendingCommentRoots = new Set();
  let observerPaused = false;
  let scanCount = 0;
  let lastScanError = "";
  let lastSweepAt = 0;
  let processCalls = 0;
  const processedUsers = new Set();
  // One badge per avatar, even when different scans choose nested row wrappers.
  // Weak keys do not keep detached Instagram DOM subtrees alive.
  const avatarButtonByMedia = new WeakMap();
  const avatarButtonByLink = new WeakMap();
  const rowButtonByElement = new WeakMap();
  // Entries are reachable only while the actual button remains in the DOM.
  // No strong collection of Instagram nodes survives removal of a comment.
  const commentButtonAnchors = new WeakMap();
  let commentRepositionFrame = 0;
  let commentScanTimer = 0;

  let observerDropped = false;
  let lastScanAt = 0;
  let isScrolling = false;
  let scrollEndTimer = 0;
  let scrollPendingScan = false;
  let overlayScanDirty = false;
  let likesScanRoot = null;
  let scanLikesCache = null;
  const likesDialogCache = new WeakMap();
  let instagramBlockList = new Set();
  let blockListLoading = null;
  let blockListRevision = 0;
  let commentModerationSettings = { enabled: false, terms: [] };
  let commentModerationLoading = null;
  let likesAutoMarkEnabled = false;
  let likesAutoMarkLoading = null;
  let likesCollectionGeneration = 0;
  let likesAutoMarkScanTimer = 0;
  let likesAutoMarkScanQueued = false;
  let likesAutoMarkObserver = null;
  let likesAutoMarkObservedRoot = null;
  let likesAutoMarkObservedDialog = null;
  let likesAutoMarkDialogSignature = "";
  let likesAutoMarkDialogSignatureAt = 0;
  const likesAutoAddPending = new Set();
  let likesAutoAddTimer = 0;
  let likesAutoAddInFlight = null;
  let likesAutoAddBackoffUntil = 0;
  const LIKES_AUTO_ADD_BATCH_SIZE = 50;
  const LIKES_AUTO_ADD_DELAY_MS = 250;
  // Kommentare kommen per Streaming/Scroll in Dutzenden Mini-Mutationen an. Ohne
  // Drossel feuert jede davon einen kompletten Seiten-Scan samt getBoundingClientRect,
  // was den +-Klick verzögert und das Nachladen von Kommentaren blockiert.
  const SCAN_THROTTLE_MS = 350;
  const lastButtonDebug = new WeakMap();
  const attemptedRows = new WeakSet();
  const likesButtonLinks = new Map();
  const likesButtonOwners = new WeakMap();
  let seenLikesRows = new WeakMap();
  let likesLayerHost = null;
  let likesRepositionFrame = 0;
  let likesDialogRepairTimer = 0;
  const COMMENT_BADGE_LAYER_ATTR = "data-igbb-comment-layer";
  let commentBadgeLayerHost = null;
  const commentBadgeButtons = new Set();
  const retiredBadges = new WeakSet();
  const pendingProfileLinks = new WeakMap();
  const pendingLikesLayout = new Set();
  const likesLayoutObserver = typeof ResizeObserver === "function"
    ? new ResizeObserver((entries) => {
      if (!alive) return;
      for (const { target } of entries) {
        const button = likesButtonLinks.get(target);
        if (pendingLikesLayout.has(button)) positionLikesButton(button, likesButtonOwners.get(button).dialog);
      }
    })
    : null;
  const badgeVisibilityObserver = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => {
      if (!alive) return;
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) {
          badgeVisibilityObserver.unobserve(target);
          continue;
        }
        updateBadgeVisibility(target, isIntersecting);
      }
    })
    : null;

  function log(...args) {
    console.log("[Instagram Bulk Blocker]", ...args);
  }

  function isVisible(node) {
    if (!node) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function normalizeUsername(raw) {
    if (!raw || typeof raw !== "string") return null;

    let value = raw.trim();
    if (!value) return null;

    const urlMatch = value.match(/(?:instagram\.com\/|^\/+)([a-zA-Z0-9._]+)/i);
    if (urlMatch) {
      value = urlMatch[1];
    }

    value = value.replace(/^@+/, "").replace(/^\/+/, "").replace(/\/+$/, "").trim();
    if (!value || RESERVED_PATHS.has(value.toLowerCase())) return null;
    if (!USERNAME_PATTERN.test(value)) return null;

    return value.toLowerCase();
  }

  function usernameFromHref(href) {
    if (!href) return null;
    const match = href.match(/^\/([a-zA-Z0-9._]+)\/?(?:\?|#|$)/);
    if (match) return normalizeUsername(match[1]);

    const story = href.match(/^\/stories\/([a-zA-Z0-9._]+)(?:\/\d+)?\/?(?:\?|#|$)/i);
    if (!story || story[1].toLowerCase() === "highlights") return null;
    return normalizeUsername(story[1]);
  }

  function isProfileHref(href) {
    return Boolean(usernameFromHref(href));
  }

  function isStoryHref(href) {
    return /^\/stories\//i.test(String(href || ""));
  }

  // Avatars with a story ring render the photo inside a gradient wrapper, so
  // the <img> is smaller than the link that carries it.
  function isCommentSizedElement(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const aspect = rect.width / rect.height;
    return rect.width >= 16 && rect.width <= 80
      && rect.height >= 16 && rect.height <= 80
      && aspect >= 0.55 && aspect <= 1.8;
  }

  async function getBlockList() {
    const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
    return stored[BLOCK_LIST_KEY] || [];
  }

  function platformUsernames(entries) {
    return (entries || []).filter((entry) => entry?.platform === "instagram").map((entry) => entry.username);
  }

  function updateButtonStates(usernames) {
    document.querySelectorAll(`.igbb-add-btn[${INJECTED_ATTR}]`).forEach((button) => {
      const username = button.getAttribute(INJECTED_ATTR);
      if (username && (!usernames || usernames.has(username))) {
        refreshButtonState(button, username);
      }
    });
  }

  function applyBlockList(entries) {
    const next = new Set(platformUsernames(entries).map(normalizeUsername).filter(Boolean));
    const changed = new Set();
    for (const username of instagramBlockList) {
      if (!next.has(username)) changed.add(username);
    }
    for (const username of next) {
      if (!instagramBlockList.has(username)) changed.add(username);
    }
    instagramBlockList = next;
    if (changed.size) updateButtonStates(changed);
  }

  function ensureBlockListLoaded() {
    if (!blockListLoading) {
      const revision = blockListRevision;
      blockListLoading = getBlockList().then((entries) => {
        if (!alive || revision !== blockListRevision) return;
        applyBlockList(entries);
      }).catch((error) => {
        blockListLoading = null;
        throw error;
      });
    }
    return blockListLoading;
  }

  function ensureCommentModerationLoaded() {
    if (!commentModerationLoading) {
      const moderate = globalThis.SocialMediaCommentModeration;
      const load = moderate?.loadSettings
        ? moderate.loadSettings()
        : Promise.resolve(
          browser.storage.local
            .get({ [COMMENT_MODERATION_KEY]: { enabled: false, terms: [] } })
            .then((stored) => moderate?.parseSettings
              ? moderate.parseSettings(stored?.[COMMENT_MODERATION_KEY])
              : { enabled: false, terms: [] })
        );
      commentModerationLoading = Promise.resolve(load)
        .then((settings) => {
          if (!alive) return commentModerationSettings;
          commentModerationSettings = settings && typeof settings === "object"
            ? settings
            : { enabled: false, terms: [] };
          return commentModerationSettings;
        })
        .catch(() => {
          commentModerationSettings = { enabled: false, terms: [] };
          return commentModerationSettings;
        });
    }
    return commentModerationLoading;
  }

  function ensureLikesAutoMarkLoaded() {
    if (!likesAutoMarkLoading) {
      const generation = likesCollectionGeneration;
      likesAutoMarkLoading = Promise.resolve(
        browser.storage.local.get({ [LIKES_AUTO_MARK_KEY]: false })
      )
        .then((stored) => {
          if (!alive || generation !== likesCollectionGeneration) return likesAutoMarkEnabled;
          likesAutoMarkEnabled = !LIKES_AUTOMARK_DISABLED && stored?.[LIKES_AUTO_MARK_KEY] === true;
          return likesAutoMarkEnabled;
        })
        .catch(() => {
          if (generation === likesCollectionGeneration) likesAutoMarkEnabled = false;
          return likesAutoMarkEnabled;
        });
    }
    return likesAutoMarkLoading;
  }

  function likesRowSeen(row, username) {
    if (!row) return false;
    if (row.hasAttribute?.(LIKES_AUTO_MARK_ATTR)) return true;
    const seen = seenLikesRows.get(row);
    if (!seen) return false;
    return !username || seen === normalizeUsername(username);
  }

  function markLikesRowSeen(row, username) {
    // The row itself is React-owned. Remember seen rows in memory instead
    // of writing attributes onto native Instagram elements.
    try { seenLikesRows.set(row, normalizeUsername(username) || "*"); } catch { /* marker is best effort */ }
  }

  function clearLikesAutoMarks(root = document) {
    try {
      const scope = root && typeof root.querySelectorAll === "function" ? root : document;
      scope.querySelectorAll("[" + LIKES_AUTO_MARK_ATTR + "]").forEach((row) => {
        try { row.removeAttribute?.(LIKES_AUTO_MARK_ATTR); } catch { /* ignore */ }
      });
      seenLikesRows = new WeakMap();
    } catch { /* ignore */ }
  }

  function normalizeLikesAutoAddUsernames(usernames) {
    const seen = new Set();
    const result = [];
    for (const raw of usernames || []) {
      const username = normalizeUsername(raw);
      if (!username || instagramBlockList.has(username) || seen.has(username)) continue;
      seen.add(username);
      result.push(username);
      if (result.length >= LIKES_AUTO_ADD_BATCH_SIZE) break;
    }
    return result;
  }

  async function flushLikesAutoAdd() {
    if (!alive || !likesAutoMarkEnabled || likesAutoAddInFlight) return;
    const now = Date.now();
    if (now < likesAutoAddBackoffUntil) {
      scheduleLikesAutoAddFlush(likesAutoAddBackoffUntil - now);
      return;
    }
    const usernames = normalizeLikesAutoAddUsernames(likesAutoAddPending);
    if (!usernames.length) {
      likesAutoAddPending.clear();
      return;
    }
    for (const username of usernames) likesAutoAddPending.delete(username);
    const generation = likesCollectionGeneration;
    const isCurrent = () => alive && likesAutoMarkEnabled && generation === likesCollectionGeneration;
    likesAutoAddInFlight = (async () => {
      try {
        await ensureBlockListLoaded();
        const stillMissing = usernames.filter((username) => !instagramBlockList.has(username));
        if (!isCurrent() || !stillMissing.length) return;
        const revision = blockListRevision;
        const entries = await browser.runtime.sendMessage({
          type: "block-list-add-many",
          platform: "instagram",
          usernames: stillMissing,
        });
        if (!isCurrent()) return;
        if (!Array.isArray(entries)) throw new Error("Block list batch add failed");
        if (revision === blockListRevision) applyBlockList(entries);
      } catch {
        if (!isCurrent()) return;
        for (const username of usernames) likesAutoAddPending.add(username);
        likesAutoAddBackoffUntil = Date.now() + 2000;
      } finally {
        likesAutoAddInFlight = null;
        if (alive && likesAutoMarkEnabled && likesAutoAddPending.size) {
          scheduleLikesAutoAddFlush(Date.now() < likesAutoAddBackoffUntil ? likesAutoAddBackoffUntil - Date.now() : LIKES_AUTO_ADD_DELAY_MS);
        }
      }
    })();
    await likesAutoAddInFlight;
  }

  function scheduleLikesAutoAddFlush(delay = LIKES_AUTO_ADD_DELAY_MS) {
    if (!alive || !likesAutoMarkEnabled || likesAutoAddTimer) return;
    likesAutoAddTimer = setTimeout(() => {
      likesAutoAddTimer = 0;
      void flushLikesAutoAdd();
    }, Math.max(0, delay));
  }

  function queueLikesAutoAdd(username) {
    const normalized = normalizeUsername(username);
    if (!normalized || instagramBlockList.has(normalized)) return;
    likesAutoAddPending.add(normalized);
    scheduleLikesAutoAddFlush();
  }

  function cancelLikesAutoAdd() {
    likesAutoAddBackoffUntil = 0;
    clearTimeout(likesAutoAddTimer);
    likesAutoAddTimer = 0;
    likesAutoAddPending.clear();
  }

  function commentModerationResultForRow(row, username) {
    const moderate = globalThis.SocialMediaCommentModeration;
    if (!moderate?.classify || !commentModerationSettings?.enabled || !row) return null;
    const chunks = [];
    for (const node of row.querySelectorAll?.("span, div, p") || []) {
      if (belongsToNestedComment(node, row)) continue;
      const text = (node.textContent || "").trim();
      if (!text || text.length < 2 || text.length > 1000) continue;
      if (node.querySelector?.("." + COMMENT_FLAG_CLASS)) continue;
      const ownText = Array.from(node.childNodes || [])
        .filter((child) => child.nodeType === 3)
        .map((child) => child.nodeValue || "")
        .join(" ")
        .trim();
      if (ownText) chunks.push(ownText);
      else chunks.push(text);
    }
    let text = chunks.join(" ");
    if (username) text = text.replace(new RegExp("\\b" + username.replace(/[.*+?^()|[\]{}]/g, "\\$&") + "\\b", "i"), " ");
    text = text
      .replace(/\b(?:reply|antworten|like|gefällt mir|gefaellt mir|more|mehr|view replies|alle antworten anzeigen)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text ? moderate.classify(text, commentModerationSettings) : null;
  }

  function processCommentModeration(row, username) {
    const moderate = globalThis.SocialMediaCommentModeration;
    if (!row || !moderate?.markElement) return;
    if (!commentModerationSettings?.enabled) {
      moderate.unmarkElement?.(row);
      return;
    }
    let result = null;
    try { result = commentModerationResultForRow(row, username); } catch { result = null; }
    if (!result) {
      moderate.unmarkElement?.(row);
      return;
    }
    moderate.markElement(row, result, row);
  }

  function refreshButtonState(button, username) {
    const inList = instagramBlockList.has(username);
    const label = inList ? "✓" : "+";
    if (button.textContent !== label) button.textContent = label;
    button.classList.toggle("igbb-added", inList);
    const title = inList ? "Aus Blockliste entfernen" : "Zur Blockliste hinzufügen";
    if (button.title !== title) button.title = title;
  }

  // Replacing "+" with "✓" removes a text node. Losing the button itself
  // is a mutation on its parent and must still trigger Instagram row repair.
  function isPageMutation({ target, addedNodes, removedNodes, type }) {
    if (type === "attributes") return avatarButtonByLink.has(target) || likesButtonLinks.has(target) || pendingProfileLinks.has(target);
    if (commentButtonAnchors.has(target) || likesButtonOwners.has(target)) return false;
    if (removedNodes?.length === 1 && !addedNodes?.length && retiredBadges.has(removedNodes[0])) return false;
    return true;
  }

  function removeStaleBadgeLayers() {
    document.querySelectorAll?.("[data-igbb-badge-layer]").forEach((layer) => layer.remove());
    document.querySelectorAll?.("[" + LIKES_LAYER_ATTR + "]").forEach((layer) => layer.remove());
    document.querySelectorAll?.("[" + COMMENT_BADGE_LAYER_ATTR + "]").forEach((layer) => layer.remove());
    likesLayerHost = null;
    commentBadgeLayerHost = null;
  }

  // Badges live inside their Instagram rows again. Row-local absolute
  // positioning scrolls and clips with the native list, so nothing can
  // render outside the window and nothing jumps on scroll. The shared
  // fixed layer from 2.13.11 caused exactly those stray badges.
  function ensureLikesLayer() {
    removeStaleBadgeLayers();
    return null;
  }

  function ensureCommentBadgeLayer() {
    removeStaleBadgeLayers();
    return null;
  }

  function commentBadgeLayer() {
    return null;
  }

  function createCommentButton(username) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "igbb-add-btn";
    button.setAttribute(INJECTED_ATTR, username);

    button.addEventListener("click", async (event) => {
      // Native Instagram controls must always keep their own click path.
      // Only clicks that start on this injected button are handled here.
      if (event.target && event.target !== button && !button.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();

      const owner = commentButtonAnchors.get(button) || likesButtonOwners.get(button);
      if (!alive || !button.isConnected || !owner || !button.parentElement?.contains(owner.link)) return;
      if (owner.link.tagName === "A" && usernameFromHref(owner.link.getAttribute("href")) !== username) return;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      button.textContent = "…";
      button.title = "Blockliste wird aktualisiert";
      let failed = false;
      try {
        await ensureBlockListLoaded();
        const revision = blockListRevision;
        const alreadyAdded = instagramBlockList.has(username);
        const entries = await browser.runtime.sendMessage({
          type: "block-list-mutate", platform: "instagram", username,
          operation: alreadyAdded ? "remove" : "add"
        });
        if (!Array.isArray(entries)) throw new Error("Block list mutation failed");
        if (alive && revision === blockListRevision) applyBlockList(entries);
      } catch {
        failed = true;
      } finally {
        refreshButtonState(button, username);
        if (failed) button.title = "Speichern fehlgeschlagen. Zum Wiederholen klicken.";
        button.removeAttribute("aria-busy");
        button.disabled = false;
      }
    });

    for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter"]) {
      button.addEventListener(type, (event) => event.stopPropagation());
    }

    refreshButtonState(button, username);
    return button;
  }

  function isInsideCommentSection(element) {
    if (!element) return false;
    if (element.closest("header, nav")) return false;

    for (const selector of COMMENT_ROOT_SELECTORS) {
      if (element.closest(selector)) return true;
    }

    // Current Instagram dialogs use generated class names and sometimes carry
    // only aria-modal. A comment permalink or a reply control identifies the
    // row regardless of the surrounding markup.
    return Boolean(element.querySelector?.('a[href*="/c/"]')) || hasReplyControl(element);
  }

  function hasReplyControl(root) {
    if (!root) return false;
    for (const el of root.querySelectorAll('[role="button"], button, span')) {
      if (isReplyElement(el)) return true;
    }
    return false;
  }

  function directText(el) {
    let text = "";
    for (const node of el.childNodes || []) {
      if (node.nodeType === 3) text += node.nodeValue || "";
    }
    return text.trim().toLowerCase();
  }

  // Instagram renders the label inside a wrapper that may also hold the
  // timestamp or a count, so an exact text match misses many comment rows.
  function isReplyElement(el) {
    if (!el) return false;
    const own = directText(el);
    const text = own || (el.textContent || "").trim().toLowerCase();
    if (!text || text.length > 30) return false;
    for (const label of REPLY_LABELS) {
      if (text === label || text.startsWith(label + " ") || text.startsWith(label + "·")) {
        return true;
      }
    }
    return false;
  }

  function looksLikeCommentChunk(node) {
    if (!(node instanceof Element)) return false;
    if (!node.querySelector('a[href^="/"] img')) return false;
    return hasReplyControl(node) || Boolean(node.querySelector('a[href*="/c/"]'));
  }

  function isCommentSizedMedia(media) {
    if (!media) return false;
    const rect = media.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const aspect = rect.width / rect.height;
    // Story rings draw a gradient wrapper around the photo, so both the photo
    // and the wrapper have to pass as an avatar.
    return rect.width >= 16 && rect.width <= 72
      && rect.height >= 16 && rect.height <= 72
      && aspect >= 0.55 && aspect <= 1.8;
  }

  function isCommentSizedAvatarLink(link, media) {
    if (!(link instanceof Element)) return false;
    return isCommentSizedMedia(media || link.querySelector("img, picture") || link);
  }

  function bestAvatarMedia(link) {
    // A text-only profile link or a story-ring wrapper must never be used as
    // the position anchor. A real image makes every badge attributable to
    // exactly one visible avatar rather than an arbitrary comment container.
    const nodes = Array.from(link?.querySelectorAll?.("img") || []);
    return nodes.find(isCommentSizedMedia) || null;
  }

  function firstCommentAvatarLink(node) {
    if (!node) return null;
    for (const img of node.querySelectorAll('a[href^="/"] img')) {
      const link = img.closest('a[href^="/"]');
      if (!link) continue;
      if (!isProfileHref(link.getAttribute("href") || "")) continue;
      if (!isCommentSizedAvatarLink(link, img)) continue;
      return link;
    }
    return null;
  }

  function containsOtherCommentAvatar(node, avatarLink) {
    for (const img of node.querySelectorAll('a[href^="/"] img')) {
      const link = img.closest('a[href^="/"]');
      if (!link || link === avatarLink) continue;
      if (!isProfileHref(link.getAttribute("href") || "")) continue;
      if (!isCommentSizedAvatarLink(link, img)) continue;
      return true;
    }
    return false;
  }

  function findModernCommentRow(avatarLink) {
    let node = avatarLink;
    let match = null;
    for (let depth = 0; node && node.parentElement && node !== document.body && depth < 12; depth += 1) {
      if (node.matches?.("header, nav, body, html")) break;
      // Never climb from one comment into a parent containing other commenters
      // or the post author. That used to produce stray + badges in the left
      // gutter of Instagram's post dialog.
      const rect = node.getBoundingClientRect?.();
      if (rect && rect.height > 400) break;
      const avatarImages = node.querySelectorAll('a[href^="/"] img');
      if (avatarImages.length > 1) break;
      // Take the smallest qualifying wrapper, not the outermost dialog section.
      if (avatarImages.length === 1 && (hasReplyControl(node) || node.querySelector('a[href*="/c/"]'))) {
        match = node;
        break;
      }
      node = node.parentElement;
    }
    return match;
  }

  function collectCommentItems(root = document) {
    const items = [];
    const seen = new Set();
    const seenAvatars = new Set();
    const queryAll = (selector) => {
      const nodes = Array.from(root.querySelectorAll?.(selector) || []);
      if (root.matches?.(selector) && root.nodeType === 1) nodes.unshift(root);
      return nodes;
    };

    const add = (el) => {
      if (!el || seen.has(el)) return;
      // A nested reply badge must not mark the parent row as handled.
      seen.add(el);
      items.push(el);
    };

    const addForAvatar = (el, avatarLink) => {
      if (!avatarLink || seenAvatars.has(avatarLink)) return;
      seenAvatars.add(avatarLink);
      add(el);
    };

    for (const selector of LEGACY_COMMENT_ITEM_SELECTORS) {
      for (const commentItem of queryAll(selector)) {
        add(commentItem);
      }
    }

    for (const control of queryAll('[role="button"], button, span, a')) {
      const label = (control.textContent || "").trim().toLowerCase();
      if (!isReplyElement(control)) continue;

      let node = control.parentElement;
      let row = null;
      let media = null;
      for (let depth = 0; node && depth < 9; depth += 1, node = node.parentElement) {
        if (node.matches?.("header, nav, body, html")) break;
        const rect = node.getBoundingClientRect?.();
        if (rect && rect.height > 400) break;
        // Story rings nest extra links around the photo, so counting anchors
        // rejects valid rows. Counting photos keeps working for both shapes.
        if (node.querySelectorAll('a[href^="/"] img').length > 1) break;
        const avatarTarget = findCommentAvatarTarget(node);
        if (avatarTarget) {
          if (media && avatarTarget.media !== media) break;
          media = avatarTarget.media;
        }
        if (hasReplyControl(node)) row = node;
      }
      if (!row) {
        let fallback = control.parentElement;
        for (let depth = 0; fallback && depth < 4; depth += 1, fallback = fallback.parentElement) {
          if (fallback.matches?.("header, nav, body, html")) break;
          if (hasReplyControl(fallback)) {
            row = fallback;
            break;
          }
        }
      }
      if (row) addForAvatar(row, media || row);
    }

    // Detached story-ring photos cannot be discovered by the linked-image
    // query. Restrict this fallback to the open modal to avoid grid scans.
    for (const img of queryAll('[role="dialog"] img, [aria-modal="true"] img')) {
      if (isInLikesDialog(img) || img.closest('a[href^="/"]') || !isCommentSizedMedia(img)) continue;
      const row = findModernDetachedCommentRow(img);
      if (row && !ownButton(row)) addForAvatar(row, img);
    }

    for (const img of queryAll('a[href^="/"] img')) {
      if (isInLikesDialog(img)) continue;
      const link = img.closest('a[href^="/"]');
      if (!link) continue;
      const row = findModernCommentRow(link);
      if (row && ownButton(row)) continue;
      if (!isProfileHref(link.getAttribute("href") || "")) continue;
      if (link.closest("header, nav")) continue;
      if (!isCommentSizedAvatarLink(link, img)
        && !(isStoryHref(link.getAttribute("href") || "") && isCommentSizedElement(link))) continue;
      addForAvatar(row, link);
    }

    const preferredByAvatar = new Map();
    for (const item of items) {
      const avatarTarget = findCommentAvatarTarget(item);
      const key = avatarTarget?.media;
      if (!key) continue;
      const rect = key.getBoundingClientRect();
      const score = (rect.height || 0) * 1000 + (rect.width || 0);
      const previous = preferredByAvatar.get(key);
      if (!previous || score > previous.score) {
        preferredByAvatar.set(key, { item, score });
      }
    }

    return items.filter((item) => {
      const key = findCommentAvatarTarget(item)?.media;
      return !key || preferredByAvatar.get(key)?.item === item;
    });
  }

  function collectPendingCommentItems() {
    if (!pendingCommentRoots.size) return [];

    const roots = Array.from(pendingCommentRoots);
    pendingCommentRoots.clear();
    const items = [];
    const seen = new Set();
    const visited = new Set();
    for (const start of roots) {
      let root = start;
      if (!root?.isConnected) continue;
      for (let depth = 0; root && depth < 7; depth += 1, root = root.parentElement) {
        if (visited.has(root)) break;
        visited.add(root);
        const found = collectCommentItems(root);
        for (const item of found) {
          if (!seen.has(item)) {
            seen.add(item);
            items.push(item);
          }
        }
        if (found.length) break;
        if (root === document.body || root === document.documentElement) break;
      }
    }
    return items;
  }

  function isMentionLink(link) {
    if (!(link instanceof Element)) return false;
    return (link.textContent || "").trim().startsWith("@");
  }

  function isAvatarLink(link) {
    if (!(link instanceof Element)) return false;
    const nodes = Array.from(link.querySelectorAll?.("img, picture") || []);
    const href = link.getAttribute?.("href") || "";
    if (nodes.length) {
      return nodes.some(isCommentSizedMedia)
        || (isStoryHref(href) && isCommentSizedElement(link));
    }

    const rect = link.getBoundingClientRect();
    const aspect = rect.width / Math.max(1, rect.height);
    return rect.width >= 16 && rect.width <= 72
      && rect.height >= 16 && rect.height <= 72
      && aspect >= 0.55 && aspect <= 1.8;
  }

  // A parent <li> can contain a complete replies subtree. The avatars and
  // author links of nested <li>s belong to those replies, not the parent.
  function belongsToNestedComment(node, row) {
    const nestedLi = node?.closest?.("li");
    return Boolean(nestedLi && nestedLi !== row && row.contains(nestedLi));
  }

  function findCommentAvatarLink(commentItem) {
    if (!commentItem) return null;

    for (const img of commentItem.querySelectorAll("img")) {
      if (belongsToNestedComment(img, commentItem)) continue;
      const link = img.closest('a[href^="/"]');
      if (!link) continue;
      const href = link.getAttribute("href") || "";
      if (
        isProfileHref(href) &&
        !link.closest("time") &&
        (isCommentSizedAvatarLink(link, img)
          || (isStoryHref(href) && isCommentSizedElement(link)))
      ) {
        return link;
      }
    }

    for (const link of commentItem.querySelectorAll('a[href^="/"]')) {
      if (belongsToNestedComment(link, commentItem)) continue;
      const href = link.getAttribute("href") || "";
      if (!isProfileHref(href) || link.closest("time") || isMentionLink(link)) {
        continue;
      }
      if (isAvatarLink(link)) {
        return link;
      }
    }

    return null;
  }

  // Instagram's clickable story-ring avatars are sometimes separate from the
  // username <a>. In that layout the avatar <img> is inside a button/div,
  // while the author name is the only profile link in the comment row.
  // Accept that shape only with an actual nearby photo AND a matching row,
  // never based on a text link or an outer wrapper alone.
  function isDetachedAvatarMedia(media, authorLink) {
    if (!media || !authorLink || media.closest('a[href^="/"]')) return false;
    if (!isCommentSizedMedia(media)) return false;
    const photo = media.getBoundingClientRect();
    if (photo.width < 24 || photo.height < 24) return false; // exclude emojis
    const name = authorLink.getBoundingClientRect();
    if (name.width <= 0 || name.height <= 0) return false;
    // A genuine comment avatar sits immediately to the left of its author.
    // Reject media inside comment text, media posts and nested replies.
    return photo.left <= name.left + 6
      && name.left - photo.right >= -16
      && name.left - photo.right <= 140
      && Math.abs((photo.top + photo.height / 2) - (name.top + name.height / 2)) <= 34;
  }

  function findDetachedAvatarTarget(commentItem) {
    if (!commentItem) return null;
    const authorLink = findCommentAuthorUsernameLink(commentItem);
    if (!authorLink) return null;
    const href = authorLink.getAttribute("href") || "";
    if (!usernameFromHref(href)) return null;
    let photo = null;
    for (const img of commentItem.querySelectorAll("img")) {
      if (belongsToNestedComment(img, commentItem)) continue;
      if (!isDetachedAvatarMedia(img, authorLink)) continue;
      // Two candidate photos means we reached a parent containing another
      // comment, or a duplicated DOM rendering: fail closed.
      if (photo) return null;
      photo = img;
    }
    return photo ? { link: authorLink, media: photo, href, detached: true } : null;
  }

  function findCommentAvatarTarget(commentItem) {
    const link = findCommentAvatarLink(commentItem);
    const media = link && bestAvatarMedia(link);
    if (link && media) return { link, href: link.getAttribute("href") || "", media, detached: false };
    return findDetachedAvatarTarget(commentItem);
  }

  // The exact image is the identity of an avatar. This avoids counting the
  // story-ring gradient, the username link or the same photo twice, while
  // rejecting large ancestors containing avatars from several comments.
  function hasUniqueCommentAvatar(row, target) {
    if (!row || !target?.media || !row.contains(target.media)) return false;
    let avatars = 0;
    for (const img of row.querySelectorAll("img")) {
      if (belongsToNestedComment(img, row)) continue;
      const link = img.closest('a[href^="/"]');
      const linkedAvatar = link && isProfileHref(link.getAttribute("href") || "") && isCommentSizedMedia(img);
      const detachedAvatar = target.detached && isDetachedAvatarMedia(img, target.link);
      if (linkedAvatar || detachedAvatar || img === target.media) {
        avatars += 1;
        if (avatars > 1) return false;
      }
    }
    return avatars === 1;
  }

  function findModernDetachedCommentRow(img) {
    let node = img.parentElement;
    for (let depth = 0; node && depth < 12; depth += 1, node = node.parentElement) {
      if (node.matches?.("header, nav, body, html")) break;
      const rect = node.getBoundingClientRect?.();
      if (rect?.height > 400) break;
      if (node.querySelectorAll('a[href^="/"] img').length > 1) break;
      if (!hasReplyControl(node) && !node.querySelector('a[href*="/c/"]')) continue;
      const target = findDetachedAvatarTarget(node);
      if (target?.media === img && hasUniqueCommentAvatar(node, target)) return node;
    }
    return null;
  }

  function findCommentAuthorUsernameLink(commentItem) {
    if (!commentItem) return null;

    for (const link of commentItem.querySelectorAll('a[href^="/"]')) {
      if (belongsToNestedComment(link, commentItem)) continue;
      const href = link.getAttribute("href") || "";
      if (!isProfileHref(href) || link.closest("time") || isAvatarLink(link) || isMentionLink(link)) {
        continue;
      }
      return link;
    }

    return null;
  }

  function validCommentAnchor(owner) {
    if (!owner?.row || !owner?.link || !owner?.media) return false;
    if (!document.body.contains(owner.row) || !owner.row.contains(owner.link)) return false;
    if (owner.detached) {
      if (!isDetachedAvatarMedia(owner.media, owner.link)) return false;
    } else if (!owner.link.contains(owner.media)) return false;
    const hrefUsername = usernameFromHref(owner.link.getAttribute("href") || "");
    if (!hrefUsername || hrefUsername !== owner.username) return false;
    if (owner.link.closest("header, nav") || !isInsideCommentSection(owner.row)) return false;
    if (!isCommentSizedMedia(owner.media)) return false;
    // Prevent a giant parent container or an unrelated image from owning a
    // button. An individual row cannot own several different profile avatars.
    if (!hasUniqueCommentAvatar(owner.row, owner)) return false;
    return true;
  }

  // The badge is a child of its own comment row, so it scrolls and clips
  // with that row. No viewport math, no stray badges outside the window.
  function ensureCommentAnchorRow(row) {
    const position = typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(row).position
      : row.style?.position || "static";
    if (!position || position === "static") row.classList.add("igbb-comment-row-anchor");
  }

  function positionButtonUnderMedia(commentItem, media, button, href = "") {
    const owner = commentButtonAnchors.get(button);
    if (!owner || owner.row !== commentItem || owner.media !== media) return false;
    if (!validCommentAnchor(owner)) {
      removeBadge(button);
      return false;
    }
    const mediaRect = media.getBoundingClientRect();
    const linkRect = owner.link.getBoundingClientRect();
    // The story ring can have its own clickable wrapper independent of the
    // author link. Use that wrapper for the vertical placement, if present.
    let ringRect = linkRect;
    if (owner.detached) {
      ringRect = mediaRect;
      let wrapper = media.parentElement;
      for (let depth = 0; wrapper && wrapper !== commentItem && depth < 3; depth += 1, wrapper = wrapper.parentElement) {
        const box = wrapper.getBoundingClientRect();
        if (box.width < mediaRect.width || box.height < mediaRect.height
          || box.width > mediaRect.width + 24 || box.height > mediaRect.height + 24) break;
        ringRect = box;
      }
    }
    const ring = ringRect.width >= mediaRect.width && ringRect.width <= mediaRect.width + 24
      && ringRect.height >= mediaRect.height && ringRect.height <= mediaRect.height + 24;
    const anchor = ring ? ringRect : mediaRect;
    const rowRect = commentItem.getBoundingClientRect();
    const left = Math.round(mediaRect.left + mediaRect.width / 2 - rowRect.left - (commentItem.clientLeft || 0) + (commentItem.scrollLeft || 0));
    const top = Math.round(anchor.bottom + 2 - rowRect.top - (commentItem.clientTop || 0) + (commentItem.scrollTop || 0));
    const behindLikes = Boolean(activeLikesDialog?.isConnected && isVisible(activeLikesDialog));
    const nextLeft = `${left}px`;
    const nextTop = `${top}px`;
    if (button.style.left !== nextLeft) button.style.left = nextLeft;
    if (button.style.top !== nextTop) button.style.top = nextTop;
    if (button.parentElement !== commentItem) commentItem.appendChild(button);
    button.classList.toggle("igbb-behind-likes", behindLikes);
    trackBadgeVisibility(button);
    // localStorage can throw SecurityError in restricted/private contexts.
    let debugEnabled = false;
    try { debugEnabled = globalThis.localStorage?.getItem("smbDebugAvatarButtons") === "1"; } catch { /* optional diagnostics */ }
    if (debugEnabled) {
      const key = `${left}:${top}:${owner.username}`;
      if (lastButtonDebug.get(button) !== key) {
        lastButtonDebug.set(button, key);
        console.info("[Instagram Bulk Blocker] avatar-local badge", {
          username: owner.username, href, anchor: [left, top], row: commentItem.tagName
        });
      }
    }
    return true;
  }

  function removeBadge(button) {
    retiredBadges.add(button);
    if (pendingLikesLayout.delete(button)) likesLayoutObserver?.unobserve(likesButtonOwners.get(button).link);
    badgeVisibilityObserver?.unobserve(button);
    commentBadgeButtons.delete(button);
    button.remove();
  }

  // A virtual list dropping whole rows needs cleanup, not a repair of
  // every surviving row. Losing just a badge or a dialog still needs repair.
  function releaseDetachedRows(node) {
    if (node.isConnected || !node.querySelectorAll || (activeLikesDialog && node.contains(activeLikesDialog))) return false;
    const buttons = node.querySelectorAll(`.igbb-add-btn[${INJECTED_ATTR}]`);
    if (!buttons.length) return false;
    for (const button of buttons) {
      const owner = commentButtonAnchors.get(button) || likesButtonOwners.get(button);
      if (!owner || !node.contains(owner.row || owner.host) || owner.link.isConnected) return false;
      if (likesButtonLinks.get(owner.link) === button) likesButtonLinks.delete(owner.link);
      removeBadge(button);
    }
    return true;
  }

  function trackBadgeVisibility(button) {
    if (badgeVisibilityObserver) badgeVisibilityObserver.observe(button);
    else updateBadgeVisibility(button, isBadgeInsideVisibleWindow(button, button.parentElement));
  }

  function updateBadgeVisibility(button, visible) {
    const outsideClass = likesButtonOwners.has(button) ? "igbb-outside-dialog" : "igbb-outside-view";
    button.classList.toggle(outsideClass, !visible);
  }

  function isBadgeInsideVisibleWindow(button, commentItem) {
    if (!button || !commentItem || !button.isConnected || !commentItem.isConnected) return false;
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const viewportHeight = window.innerHeight || 0;
    const viewportWidth = window.innerWidth || 0;
    if (viewportHeight > 0 && (rect.bottom <= 0 || rect.top >= viewportHeight)) return false;
    if (viewportWidth > 0 && (rect.right <= 0 || rect.left >= viewportWidth)) return false;
    let ancestor = commentItem.parentElement;
    while (ancestor && ancestor !== document.body) {
      const style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(ancestor) : null;
      if (!style) break;
      const overflow = `${style.overflowX} ${style.overflowY}`;
      if (/(auto|scroll|hidden|clip)/.test(overflow)) {
        const box = ancestor.getBoundingClientRect();
        if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) {
          return false;
        }
      }
      ancestor = ancestor.parentElement;
    }
    const dialog = closestModalRoot(commentItem);
    if (dialog) {
      const box = dialog.getBoundingClientRect();
      if (!box.width || !box.height) return true;
      if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) {
        return false;
      }
    }
    return true;
  }

  function positionButtonUnderAvatar(commentItem, avatarLink, button) {
    return positionButtonUnderMedia(commentItem, bestAvatarMedia(avatarLink), button, avatarLink.getAttribute("href") || "");
  }

  function placeButtonUnderAvatar(commentItem, avatarLink, button) {
    if (!avatarLink) return false;
    return positionButtonUnderAvatar(commentItem, avatarLink, button);
  }

  function placeButtonUnderTarget(commentItem, avatarTarget, button) {
    const link = avatarTarget?.link;
    const media = avatarTarget?.media;
    const username = button.getAttribute(INJECTED_ATTR);
    if (!link || !media || !username) return false;
    if (!commentItem.contains(link) || !commentItem.contains(media)) return false;
    if (avatarTarget.detached ? !isDetachedAvatarMedia(media, link) : !link.contains(media)) return false;
    if (usernameFromHref(link.getAttribute("href") || "") !== username) return false;
    if (avatarButtonByLink.get(link)?.isConnected && avatarButtonByLink.get(link) !== button) return false;
    if (avatarButtonByMedia.get(media)?.isConnected && avatarButtonByMedia.get(media) !== button) return false;
    button.classList.add("igbb-under-avatar", "igbb-comment-floating");
    button.classList.remove("igbb-inline");
    commentButtonAnchors.set(button, { row: commentItem, link, media, username, detached: Boolean(avatarTarget.detached) });
    ensureCommentAnchorRow(commentItem);
    if (button.parentElement !== commentItem) commentItem.appendChild(button);
    commentBadgeButtons.add(button);
    if (!positionButtonUnderMedia(commentItem, media, button, avatarTarget.href)) return false;
    rowButtonByElement.set(commentItem, button);
    avatarButtonByLink.set(link, button);
    avatarButtonByMedia.set(media, button);
    return true;
  }

  function mountCommentButton(commentItem, username, avatarTarget) {
    const link = avatarTarget?.link;
    const media = avatarTarget?.media;
    if (!link || !media || !commentItem.contains(link)) return false;
    if (avatarButtonByLink.get(link)?.isConnected || avatarButtonByMedia.get(media)?.isConnected) return false;
    if (username !== usernameFromHref(link.getAttribute("href") || "")) return false;
    // Do not make a button for text continuations, captions, mentions or
    // multi-comment wrapper nodes: only a visible, unique avatar qualifies.
    if (!hasUniqueCommentAvatar(commentItem, avatarTarget)) return false;
    const button = createCommentButton(username);
    if (placeButtonUnderTarget(commentItem, avatarTarget, button)) return true;
    button.remove();
    return false;
  }

  function findCommentAuthorUsername(commentItem) {
    const avatarLink = findCommentAvatarLink(commentItem);
    if (avatarLink) {
      return usernameFromHref(avatarLink.getAttribute("href") || "");
    }

    const authorLink = findCommentAuthorUsernameLink(commentItem);
    if (authorLink) {
      return usernameFromHref(authorLink.getAttribute("href") || "");
    }

    return null;
  }

  function isLeafCommentItem(commentItem) {
    const avatarLink = findCommentAvatarLink(commentItem);
    if (!avatarLink) return false;

    for (const nested of commentItem.querySelectorAll("li")) {
      if (nested === commentItem) continue;
      if (nested.contains(avatarLink) && findCommentAvatarLink(nested)) {
        return false;
      }
    }

    return true;
  }

  // Collected rows can be inner wrappers that do not contain the avatar.
  // Walk up to the element that actually holds the profile photo.
  function resolveCommentRow(element) {
    if (!element) return element;
    if (element.querySelector?.('a[href^="/"] img')) return element;
    let node = element.parentElement;
    for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
      if (node.matches?.('body, html')) break;
      const photos = node.querySelectorAll?.('a[href^="/"] img') || [];
      if (photos.length === 1) return node;
      if (photos.length > 1) break;
    }
    return element;
  }

  function processCommentItem(commentItem) {
    if (!commentItem) return;
    commentItem = resolveCommentRow(commentItem);
    if (isInLikesDialog(commentItem)) return;
    processCalls += 1;
    attemptedRows.add(commentItem);
    const existing = ownButton(commentItem);
    if (existing) {
      const owner = commentButtonAnchors.get(existing);
      if (owner && validCommentAnchor(owner)) {
        processCommentModeration(commentItem, owner.username);
        return;
      }
      removeBadge(existing);
    }
    if (!hasReplyControl(commentItem) && !commentItem.querySelector('a[href*="/c/"]')) return;
    if (!isInsideCommentSection(commentItem) || commentItem.closest("header, nav")) return;

    const avatarTarget = findCommentAvatarTarget(commentItem);
    if (!avatarTarget || !hasUniqueCommentAvatar(commentItem, avatarTarget)) return;
    const username = usernameFromHref(avatarTarget.href);
    if (!username) return;
    processedUsers.add(username);
    if (processedUsers.size > 256) processedUsers.delete(processedUsers.values().next().value);
    mountCommentButton(commentItem, username, avatarTarget);
    processCommentModeration(commentItem, username);
  }

  function findCommentRowForAvatarImage(image) {
    let node = image;
    while (node && node.parentElement && node !== document.body) {
      if (
        looksLikeCommentChunk(node) &&
        hasReplyControl(node) &&
        node.querySelectorAll('img[alt*="profile picture" i]').length === 1
      ) {
        return node;
      }
      node = node.parentElement;
      if (node.matches("header, nav, body, html")) break;
    }
    return null;
  }

  function scanAvatarImagesDirectly() {
    // Alt text is localized ("Profilbild von …"), so match the avatar link
    // instead and filter by size.
    for (const image of document.querySelectorAll('a[href^="/"] img')) {
      if (!isCommentSizedMedia(image)) continue;
      if (!isInsideCommentSection(image)) continue;
      if (image.closest("header, nav")) continue;
      if (isInLikesDialog(image)) continue;
      const link = image.closest('a[href^="/"]');
      const href = link?.getAttribute("href") || "";
      const row = link ? findModernCommentRow(link) : findCommentRowForAvatarImage(image);
      if (!row || ownButton(row)) continue;
      const username = href ? usernameFromHref(href) : findCommentAuthorUsername(row);
      if (!username) continue;
      const target = { link: link || null, href, media: image };
      mountCommentButton(row, username, target);
      processCommentModeration(row, username);
    }
    // Story-ring avatars are often clickable <div>s without an enclosing
    // <a>, but they still have a nearby username link in their comment row.
    for (const image of document.querySelectorAll('[role="dialog"] img, [aria-modal="true"] img')) {
      if (image.closest('a[href^="/"]') || !isCommentSizedMedia(image)) continue;
        if (isInLikesDialog(image)) continue;
      const row = findModernDetachedCommentRow(image);
      if (!row || ownButton(row)) continue;
      const target = findDetachedAvatarTarget(row);
      if (!target || target.media !== image) continue;
      const username = usernameFromHref(target.href);
      if (username) mountCommentButton(row, username, target);
      if (username) processCommentModeration(row, username);
    }
  }

  function isLikesTitleLine(value) {
    const line = String(value || "").trim().toLowerCase().split(/\r?\n/, 1)[0].trim();
    return line.length > 0 && line.length < 40 && LIKE_TITLES.has(line);
  }

  // A post dialog also shows its like count ("10.5K likes") and a Follow
  // button. Only a title line identifies the likes list, so a like count in a
  // post must not classify its whole dialog as likes and hide comment badges.
  function hasLikesTitle(dialog) {
    const heading = dialog.querySelector?.("[role=heading], h1, h2");
    const headingText = (heading?.textContent || "").trim();
    if (headingText) return isLikesTitleLine(headingText);
    const label = (dialog.getAttribute?.("aria-label") || "").trim();
    if (label) return isLikesTitleLine(label);
    const text = String(dialog.innerText || dialog.textContent || "").trimStart();
    return isLikesTitleLine(text.slice(0, 120));
  }

  function isLikesDialog(dialog) {
    if (!hasLikesTitle(dialog)) return false;
    return Array.from(dialog.querySelectorAll("button, [role=\"button\"]")).some((node) => {
      const text = (node.textContent || "").trim().toLowerCase();
      return FOLLOW_LABELS.has(text);
    });
  }

  function isInLikesDialog(node) {
    const dialog = closestModalRoot(node);
    if (!dialog) return false;
    if (!scanLikesCache) return isLikesDialog(dialog);
    if (!scanLikesCache.has(dialog)) scanLikesCache.set(dialog, isLikesDialog(dialog));
    return scanLikesCache.get(dialog);
  }

  function positionLikesButton(button, dialog) {
    const owner = likesButtonOwners.get(button);
    const link = owner?.link;
    const host = owner?.host;
    if (!link || !link.isConnected || !host || !dialog || !dialog.contains(link) || !host.contains(link)) {
      button.hidden = true;
      return;
    }
    const hostPosition = typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(host).position
      : host.style?.position || "static";
    if (!hostPosition || hostPosition === "static") host.classList.add("igbb-likes-row-anchor");
    const rect = link.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      button.hidden = true;
      if (!pendingLikesLayout.has(button)) {
        pendingLikesLayout.add(button);
        likesLayoutObserver?.observe(link);
      }
      return;
    }
    if (pendingLikesLayout.delete(button)) likesLayoutObserver?.unobserve(link);
    const hostRect = host.getBoundingClientRect();
    const left = Math.round(rect.right + 6 - hostRect.left - (host.clientLeft || 0) + (host.scrollLeft || 0));
    const top = Math.round(rect.top + Math.max(0, (rect.height - 18) / 2) - hostRect.top - (host.clientTop || 0) + (host.scrollTop || 0));
    const nextLeft = `${left}px`;
    const nextTop = `${top}px`;
    if (button.hidden) button.hidden = false;
    if (button.style.left !== nextLeft) button.style.left = nextLeft;
    if (button.style.top !== nextTop) button.style.top = nextTop;
    if (button.parentElement !== host) host.appendChild(button);
    trackBadgeVisibility(button);
  }

  function likesDialogOf(node) {
    const dialog = closestModalRoot(node);
    if (!dialog) return null;
    // Instagram reuses the same dialog element for later likes views. Only
    // trust the cache while that element is still connected and visible.
    if (likesDialogCache.has(dialog)) {
      const cached = likesDialogCache.get(dialog);
      if (cached?.isConnected && isVisible(cached)) return cached;
      likesDialogCache.delete(dialog);
    }
    const heading = dialog.querySelector("[role=heading], h1, h2");
    const title = ((heading && heading.textContent) || dialog.getAttribute?.("aria-label") || "")
      .trim()
      .toLowerCase();
    if (title.length < 40 && LIKE_TITLES.has(title)) {
      likesDialogCache.set(dialog, dialog);
      return dialog;
    }
    likesDialogCache.delete(dialog);
    return null;
  }

  function isLinkVisible(link, rect) {
    if (!link.isConnected || rect.width <= 0 || rect.height <= 0) return false;
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) return false;
    if (rect.right <= 0 || rect.left >= window.innerWidth) return false;

    let element = link.parentElement;
    while (element && element !== document.body) {
      const style = window.getComputedStyle(element);
      const scrolls = /(auto|scroll|hidden|clip)/.test(style.overflowX + style.overflowY);
      if (scrolls) {
        const box = element.getBoundingClientRect();
        if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) {
          return false;
        }
      }
      element = element.parentElement;
    }
    return true;
  }

  function ensureLikesButton(link, username, dialog = null) {
    let button = likesButtonLinks.get(link);
    const existingHost = button ? likesButtonOwners.get(button)?.host : null;
    if (button?.isConnected && button.getAttribute(INJECTED_ATTR) === username
      && existingHost?.contains(button) && existingHost.contains(link)) {
      positionLikesButton(button, dialog || closestModalRoot(link));
      return button;
    }
    if (button) {
      removeBadge(button);
      likesButtonLinks.delete(link);
    }
    const targetDialog = dialog || closestModalRoot(link);
    if (!targetDialog || !targetDialog.contains(link)) return null;
    let host = link.parentElement;
    if (host?.matches?.('a, button, [role="button"]')) host = host.parentElement;
    if (!host || host === document.body) return null;
    const hostPosition = typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(host).position
      : host.style?.position || "static";
    if (!hostPosition || hostPosition === "static") host.classList.add("igbb-likes-row-anchor");
    button = createCommentButton(username);
    button.classList.add("igbb-likes-floating");
    host.appendChild(button);
    likesButtonOwners.set(button, { host, link, dialog: targetDialog, kind: "likes" });
    likesButtonLinks.set(link, button);
    positionLikesButton(button, targetDialog);
    return button;
  }

  function repositionLikesButtons() {
    likesRepositionFrame = 0;
    for (const [link, button] of likesButtonLinks) {
      const owner = likesButtonOwners.get(button);
      const dialog = owner?.dialog;
      const host = owner?.host;
      if (!link.isConnected || !button.isConnected || !host?.contains(button) || !host.contains(link) || !dialog?.isConnected || !dialog.contains(link)) {
        scheduleLikesDialogRepairScan();
        removeBadge(button);
        likesButtonLinks.delete(link);
        continue;
      }
      positionLikesButton(button, dialog);
    }
  }

  function scheduleLikesReposition() {
    if (likesRepositionFrame) return;
    likesRepositionFrame = requestAnimationFrame(repositionLikesButtons);
  }

  function needsLikesDialogBadgeRepair() {
    if (!activeLikesDialog?.isConnected || !isVisible(activeLikesDialog)) return false;
    for (const [link, button] of likesButtonLinks) {
      if (!link?.isConnected || !button?.isConnected || !button.parentElement) return true;
    }
    return false;
  }

  function scheduleLikesDialogRepairScan() {
    if (!activeLikesDialog?.isConnected || !isVisible(activeLikesDialog)) return false;
    likesScanRoot = activeLikesDialog;
    overlayScanDirty = false;
    if (likesDialogRepairTimer) return true;
    likesDialogRepairTimer = setTimeout(() => {
      likesDialogRepairTimer = 0;
      if (!alive) return;
      scheduleCommentScan(false, false);
    }, 0);
    return true;
  }

  function repairLikesDialogBadgesNow() {
    const dialog = activeLikesDialog;
    if (!dialog?.isConnected || !isVisible(dialog)) return false;
    if (likesAutoMarkEnabled) scanLikesDialogs();
    else scanFollowButtons(dialog);
    return true;
  }

  function scheduleLikesAutoMarkScan() {
    if (!alive || !likesAutoMarkEnabled || likesAutoMarkScanQueued) return;
    likesAutoMarkScanQueued = true;
    clearTimeout(likesAutoMarkScanTimer);
    likesAutoMarkScanTimer = setTimeout(() => {
      likesAutoMarkScanTimer = 0;
      likesAutoMarkScanQueued = false;
      if (!alive || !likesAutoMarkEnabled) return;
      try { scanLikesDialogs(); } catch { /* keep page interactions alive */ }
    }, 120);
  }

  function stopLikesAutoMarkObserver() {
    try { likesAutoMarkObserver?.disconnect?.(); } catch { /* ignore */ }
    likesAutoMarkObserver = null;
    likesAutoMarkObservedRoot = null;
    likesAutoMarkObservedDialog = null;
    likesAutoMarkDialogSignature = "";
    likesAutoMarkDialogSignatureAt = 0;
    clearTimeout(likesAutoMarkScanTimer);
    likesAutoMarkScanTimer = 0;
    likesAutoMarkScanQueued = false;
  }

  function likesDialogSignature(dialog) {
    if (!dialog) return "";
    const heading = dialog.querySelector?.("[role=heading], h1, h2");
    const title = ((heading && heading.textContent) || dialog.getAttribute?.("aria-label") || "")
      .trim()
      .toLowerCase();
    const links = Array.from(dialog.querySelectorAll?.('a[href^="/"]') || [])
      .slice(0, 8)
      .map((link) => usernameFromHref(link.getAttribute("href") || "") || "")
      .filter(Boolean)
      .join(",");
    return title + "|" + links;
  }

  function likesDialogChanged(dialog) {
    if (!dialog) return false;
    const signature = likesDialogSignature(dialog);
    const now = Date.now();
    if (!signature || signature === likesAutoMarkDialogSignature) return false;
    const changed = Boolean(likesAutoMarkDialogSignature) && now - likesAutoMarkDialogSignatureAt > 750;
    likesAutoMarkDialogSignature = signature;
    likesAutoMarkDialogSignatureAt = now;
    return changed;
  }

  function clearLikesButtonsForDialogChange() {
    clearTimeout(likesDialogRepairTimer);
    likesDialogRepairTimer = 0;
    for (const button of likesButtonLinks.values()) removeBadge(button);
    likesButtonLinks.clear();
    removeStaleBadgeLayers();
    try { globalThis.SocialMediaCommentModeration?.clearMarks?.(document); } catch { /* ignore */ }
  }

  // While a likes dialog is open, comment badges behind it must not show
  // through. Our layer sits above Instagram, so hide them by class and
  // bring them back when the dialog closes.
  function setCommentBadgesHidden(hidden) {
    const behind = Boolean(hidden);
    for (const button of Array.from(commentBadgeButtons)) {
      button.classList.toggle("igbb-behind-likes", behind);
    }
  }

  function noteActiveLikesDialog(dialog) {
    if (!dialog || !isVisible(dialog)) return false;
    // Appending or recycling rows in the same dialog keeps its badges.
    if (activeLikesDialog === dialog) return false;
    const changed = Boolean(activeLikesDialog);
    activeLikesDialog = dialog;
    if (changed) clearLikesButtonsForDialogChange();
    setCommentBadgesHidden(true);
    return changed;
  }

  function syncLikesAutoMarkObserver(root, dialog = null) {
    if (!alive || !likesAutoMarkEnabled || !root?.isConnected) {
      stopLikesAutoMarkObserver();
      return;
    }
    const targetDialog = dialog || closestModalRoot(root) || root;
    // The page observer already handles modal rows, including recycled hrefs.
    // Only heading-based lists outside a modal need a second observer.
    if (closestModalRoot(root)) {
      if (likesAutoMarkObserver) stopLikesAutoMarkObserver();
      return;
    }
    const dialogChanged = likesAutoMarkObservedDialog !== targetDialog || likesDialogChanged(targetDialog);
    if (
      !dialogChanged &&
      likesAutoMarkObservedRoot === root &&
      likesAutoMarkObservedDialog === targetDialog &&
      likesAutoMarkObserver &&
      root.isConnected &&
      isVisible(root)
    ) return;
    stopLikesAutoMarkObserver();
    if (typeof MutationObserver !== "function") return;
    likesAutoMarkObserver = new MutationObserver((mutations) => {
      if (mutations.some(isPageMutation)) scheduleLikesAutoMarkScan();
    });
    try {
      likesAutoMarkObserver.observe(root, { childList: true, subtree: true });
      likesAutoMarkObservedRoot = root;
      likesAutoMarkObservedDialog = targetDialog;
    } catch {
      likesAutoMarkObserver = null;
      likesAutoMarkObservedRoot = null;
      likesAutoMarkObservedDialog = null;
    }
  }

  function findLikesRoots() {
    const roots = [];
    const seen = new Set();
    const add = (root) => {
      if (!root || !root.isConnected || seen.has(root)) return;
      if (!isVisible(root)) return;
      seen.add(root);
      roots.push(root);
    };
    for (const heading of document.querySelectorAll('[role="heading"], h1, h2')) {
      const text = (heading.textContent || "").trim().toLowerCase();
      if (!LIKE_TITLES.has(text)) continue;
      let root = heading.parentElement;
      for (let depth = 0; root && depth < 10; depth += 1, root = root.parentElement) {
        const followCount = Array.from(root.querySelectorAll("button, [role=\"button\"]"))
          .filter((node) => FOLLOW_LABELS.has((node.textContent || "").trim().toLowerCase()))
          .length;
        if (followCount > 0 && root.querySelector("img")) {
          add(root);
          break;
        }
      }
    }
    for (const dialog of document.querySelectorAll("dialog[open], [role=\"dialog\"], [aria-modal=\"true\"]")) {
      if (isLikesDialog(dialog)) add(dialog);
    }
    return roots;
  }

  function scanLikesDialogs(options = {}) {
    const roots = findLikesRoots();
    const visibleRoots = roots.filter((root) => root?.isConnected && isVisible(root));
    if (likesScanRoot && !visibleRoots.includes(likesScanRoot)) likesScanRoot = null;
    if (likesAutoMarkEnabled && visibleRoots.length) {
      const activeRoot = visibleRoots[visibleRoots.length - 1];
      const activeDialog = closestModalRoot(activeRoot) || activeRoot;
      if (noteActiveLikesDialog(activeDialog) || likesDialogChanged(activeDialog)) {
        stopLikesAutoMarkObserver();
        likesScanRoot = activeRoot;
      }
      syncLikesAutoMarkObserver(activeRoot, activeDialog);
    } else if (likesAutoMarkEnabled) {
      stopLikesAutoMarkObserver();
    }
    for (const dialog of visibleRoots) {
      if (!isVisible(dialog)) continue;
      for (const follow of dialog.querySelectorAll("button, [role=\"button\"]")) {
        if (!FOLLOW_LABELS.has((follow.textContent || "").trim().toLowerCase())) continue;
        let row = follow.parentElement;
        for (let depth = 0; row && depth < 6; depth += 1, row = row.parentElement) {
          if (row.querySelector("img") && row.querySelector('a[href^="/"]')) break;
          if (row.querySelector("img") && row.textContent && row.textContent.length > 3) break;
        }
        if (!row) continue;

        const links = Array.from(row.querySelectorAll('a[href^="/"]'));
        const profileLink = links.find((link) => !link.querySelector("img")) || links[0] || null;
        let username = profileLink ? usernameFromHref(profileLink.getAttribute("href") || "") : null;
        let nameNode = profileLink;
        if (!username) {
          for (const node of row.querySelectorAll("span, div")) {
            const text = (node.textContent || "").trim();
            if (!text || text.length > 30 || /\s/.test(text)) continue;
            if (FOLLOW_LABELS.has(text.toLowerCase())) continue;
            const candidate = normalizeUsername(text);
            if (candidate) {
              username = candidate;
              nameNode = node;
              break;
            }
          }
        }
        if (!username) {
          const alt = row.querySelector("img")?.getAttribute("alt") || "";
          const match = alt.match(/^([a-zA-Z0-9._]+)'s profile picture/i);
          if (match) username = normalizeUsername(match[1]);
        }
        if (!username || !nameNode?.parentElement) continue;

        const badge = ensureLikesButton(nameNode, username, dialog);
        if (badge) {
          likesButtonOwners.get(badge).likesRow = row;
          if (likesAutoMarkEnabled && !likesRowSeen(row, username)) {
            markLikesRowSeen(row, username);
            queueLikesAutoAdd(username);
          }
        }
      }
    }
  }

  // Only real modals qualify. The "Suggested for you" sidebar also sits in a
  // fixed rail, and injecting floating buttons there produced badges that
  // painted above a post overlay opened on top of the page.
  function closestModalRoot(node) {
    return node?.closest?.('dialog[open], [role="dialog"], [aria-modal="true"]') || null;
  }

  // A floating button is only useful while its row is the top layer. Hit
  // testing the link keeps stale badges from showing through an overlay.
  function isCoveredByOtherLayer(link, rect) {
    if (typeof document.elementFromPoint !== "function") return false;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    if (hit === link || link.contains(hit) || hit.contains(link)) return false;
    // Instagram covers a like-row with its own click target. That is not a
    // foreign layer; only a different dialog should hide the button.
    const linkModal = closestModalRoot(link);
    const hitModal = closestModalRoot(hit);
    if (linkModal && hitModal === linkModal) return false;
    if (!linkModal && !hitModal) return false;
    return true;
  }

  function scanFollowButtons(root, partial = false) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    const scope = root;
    if (!scope.isConnected || (!partial && !isVisible(scope))) {
      if (likesAutoMarkObservedRoot === scope || likesAutoMarkObservedDialog === closestModalRoot(scope)) {
        stopLikesAutoMarkObserver();
      }
      return;
    }
    if (!partial && likesAutoMarkEnabled) syncLikesAutoMarkObserver(scope, closestModalRoot(scope) || scope);
    let found = false;
    for (const follow of scope.querySelectorAll("button, [role=\"button\"]")) {
      if (!FOLLOW_LABELS.has((follow.textContent || "").trim().toLowerCase())) continue;
      if (!closestModalRoot(follow)) continue;

      let row = follow.parentElement;
      for (let depth = 0; row && depth < 8; depth += 1, row = row.parentElement) {
        if (row.querySelector("img") && row.querySelector('a[href^="/"]')) break;
        if (partial && row === scope) return false;
      }
      if (!row) continue;

      const links = Array.from(row.querySelectorAll('a[href^="/"]'));
      const profileLink = links.find((link) => !link.querySelector("img")) || links[0] || null;
      const username = profileLink ? usernameFromHref(profileLink.getAttribute("href") || "") : null;
      if (!username || !profileLink?.parentElement) {
        if (partial) return false;
        continue;
      }

      const badge = ensureLikesButton(profileLink, username, closestModalRoot(profileLink));
      if (badge) {
        likesButtonOwners.get(badge).likesRow = row;
        found = true;
        if (likesAutoMarkEnabled && !likesRowSeen(row, username)) {
          markLikesRowSeen(row, username);
          queueLikesAutoAdd(username);
        }
      }
    }
    return found;
  }

  function cleanupStaleButtons() {
    for (const button of document.querySelectorAll(`.igbb-add-btn[${INJECTED_ATTR}]`)) {
      if (button.classList.contains("igbb-likes-floating")) continue;
      const owner = commentButtonAnchors.get(button);
      if (!button.classList.contains("igbb-comment-floating") || !validCommentAnchor(owner)) {
        removeBadge(button);
        continue;
      }
    }
  }

  function repositionCommentButtons() {
    for (const button of Array.from(commentBadgeButtons)) {
      const owner = commentButtonAnchors.get(button);
      if (!owner || !button.isConnected) {
        removeBadge(button);
      } else {
        positionButtonUnderMedia(owner.row, owner.media, button, owner.link.getAttribute("href") || "");
      }
    }
    for (const button of Array.from(document.querySelectorAll(".igbb-add-btn.igbb-comment-floating"))) {
      if (!commentBadgeButtons.has(button)) removeBadge(button);
    }
  }

  function scheduleCommentReposition() {
    if (commentRepositionFrame) return;
    commentRepositionFrame = requestAnimationFrame(() => {
      commentRepositionFrame = 0;
      repositionCommentButtons();
    });
  }

  function hasCommentSurface() {
    const path = String(location.pathname || location.href || "");
    if (/\/(?:p|reel|tv)\//i.test(path)) return true;
    return Boolean(document.querySelector("article")
      || document.querySelector('[role="dialog"]')
      || document.querySelector('[aria-modal="true"]'));
  }

  function scanComments(options = {}) {
    if (observerPaused) return;
    scanCount += 1;

    const layout = options.layout !== false;
    const full = options.full !== false;
    observerPaused = true;
    scanLikesCache = new WeakMap();
    try {
      if (layout) {
        cleanupStaleButtons();
        repositionCommentButtons();
      }
      // Kommentare gibt es nur in einem Beitrag (article) oder einem offenen
      // Dialog. Auf dem Profilraster lief der komplette Seiten-Scan trotzdem
      // bei jeder Mutation mit und hat die Seite ausgebremst.
      if (hasCommentSurface()) {
        let swept = false;
        let commentItems = full ? collectCommentItems() : collectPendingCommentItems();
        if (!full && !commentItems.length && !likesScanRoot && Date.now() - lastSweepAt > 1500) {
          // React renders rows in place, so the incremental roots can stay
          // empty while comments are visible. Sweep only the comment surface.
          const surface = document.querySelector('[role="dialog"], [aria-modal="true"]')
            || document.querySelector("article");
          if (surface) {
            lastSweepAt = Date.now();
            swept = true;
            for (const item of collectCommentItems(surface)) {
              if (!commentItems.includes(item)) commentItems.push(item);
            }
          }
        }
        if (full) pendingCommentRoots.clear();
        for (const commentItem of commentItems) {
          processCommentItem(commentItem);
        }
        if (full || swept) scanAvatarImagesDirectly();
      } else {
        // Profilraster erzeugen laufend Mutationen, enthalten aber keine
        // Kommentare. Bleiben ihre Roots gespeichert, scannt der erste
        // geöffnete Beitrag das gesamte Raster erneut.
        pendingCommentRoots.clear();
      }
      if (full && !likesScanRoot && !likesAutoMarkEnabled) {
        // A tab repair can run after the dialog was already opened.
        likesScanRoot = findLikesRoots().filter(root => closestModalRoot(root)).at(-1) || null;
      }
      if (likesScanRoot && likesScanRoot.isConnected) {
        const root = likesScanRoot;
        likesScanRoot = null;
        overlayScanDirty = false;
        const dialog = closestModalRoot(root) || root;
        if (isVisible(root) && !noteActiveLikesDialog(dialog) && !likesDialogChanged(dialog)) scanFollowButtons(root);
        else if (isVisible(root)) scanLikesDialogs();
        else if (likesAutoMarkEnabled) scanLikesDialogs();
      } else if (likesAutoMarkEnabled) {
        overlayScanDirty = false;
        scanLikesDialogs();
      } else {
        likesScanRoot = null;
        overlayScanDirty = false;
      }
      repositionLikesButtons();
    } catch (error) {
      lastScanError = String((error && error.message) || error);
    } finally {
      scanLikesCache = null;
      lastScanAt = Date.now();
      observerPaused = false;
      if (observerDropped) {

        observerDropped = false;

        scheduleCommentScan(false, true);

      }

    }
  }

  function scheduleCommentScan(layout = false, full = false) {
    if (layout) commentLayoutDirty = true;
    if (full) commentFullScanPending = true;
    if (commentScanScheduled || observerPaused) return;
    const elapsed = Date.now() - lastScanAt;
    if (elapsed < SCAN_THROTTLE_MS) {
      if (!commentScanScheduled) {
        commentScanScheduled = true;
        commentScanTimer = delayed(() => {
          commentScanTimer = 0;
          commentScanScheduled = false;
          const applyLayout = commentLayoutDirty;
          const applyFull = commentFullScanPending;
          commentLayoutDirty = false;
          commentFullScanPending = false;
          scanComments({ layout: applyLayout, full: applyFull });
        }, SCAN_THROTTLE_MS - elapsed);
      }
      return;
    }

    commentScanScheduled = true;
    requestAnimationFrame(() => {
      commentScanScheduled = false;
      const applyLayout = commentLayoutDirty;
      const applyFull = commentFullScanPending;
      commentLayoutDirty = false;
      commentFullScanPending = false;
      scanComments({ layout: applyLayout, full: applyFull });
    });
  }

  function result(type, message, extra) {
    return Object.assign({ type, message }, extra || {});
  }

  function cookieValue(name) {
    const prefix = name + "=";
    for (const chunk of document.cookie.split(";")) {
      const value = chunk.trim();
      if (!value.startsWith(prefix)) continue;
      const raw = value.slice(prefix.length);
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
    return "";
  }

  function instagramHeaders(includeContentType, wwwClaim) {
    const html = String(document.documentElement?.innerHTML || "");
    const ajax = (html.match(/"rollout_hash":"([^"]+)"/) || [])[1] || "";
    const asbd = (html.match(/"asbd_id":"([^"]+)"/) || [])[1] || "";
    const headers = {
      "X-CSRFToken": cookieValue("csrftoken"),
      "X-IG-App-ID": IG_APP_ID,
      "X-Requested-With": "XMLHttpRequest",
      "X-IG-WWW-Claim": wwwClaim || cookieValue("x-ig-www-claim") || "0",
      Accept: "*/*",
      "Accept-Language": "en-US,en;q=0.9",
    };
    if (ajax) headers["X-Instagram-AJAX"] = ajax;
    if (asbd) headers["X-ASBD-ID"] = asbd;
    if (includeContentType) headers["Content-Type"] = "application/x-www-form-urlencoded";
    return headers;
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

  function looksLikeLoginResponse(response, parsed) {
    const url = String(response.url || "").toLowerCase();
    if (url.includes("/accounts/login") || url.includes("/challenge/")) {
      return true;
    }
    return String(parsed.json?.message || "").toLowerCase() === "login_required";
  }

  function isGenuineRateLimit(response) {
    return Number(response.status) === 429;
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function decodeEmbeddedJson(html) {
    return String(html || "").replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  }

  function parseInstagramProfileHtml(html, username) {
    const want = String(username || "").toLowerCase();
    const escaped = escapeRegExp(want);
    const blob = decodeEmbeddedJson(html);
    const scoped =
      blob.match(
        new RegExp(
          `"username"\\s*:\\s*"${escaped}"[\\s\\S]{0,2000}?"(?:id|pk|pk_id)"\\s*:\\s*"?(\\d{2,})`,
          "i"
        )
      ) ||
      blob.match(
        new RegExp(
          `"(?:id|pk|pk_id)"\\s*:\\s*"?(\\d{2,})[\\s\\S]{0,2000}?"username"\\s*:\\s*"${escaped}"`,
          "i"
        )
      ) ||
      blob.match(
        new RegExp(
          `"username"\\s*:\\s*"${escaped}"[\\s\\S]{0,2000}?"(?:id|pk|pk_id)"\\s*:\\s*(\\d{2,})`,
          "i"
        )
      );
    const pageId = blob.match(/"logging_page_id"\s*:\s*"profilePage_(\d{2,})"/i) ||
      blob.match(/profilePage_(\d{2,})/);
    const userId = scoped?.[1] || (blob.toLowerCase().includes(want) ? pageId?.[1] : "");
    if (!userId) return null;
    const alreadyBlocked = new RegExp(
      `"username"\\s*:\\s*"${escaped}"[\\s\\S]{0,2000}?"blocked_by_viewer"\\s*:\\s*true`,
      "i"
    ).test(blob) ||
      new RegExp(
        `"blocked_by_viewer"\\s*:\\s*true[\\s\\S]{0,2000}?"username"\\s*:\\s*"${escaped}"`,
        "i"
      ).test(blob) ||
      new RegExp(
        `"username"\\s*:\\s*"${escaped}"[\\s\\S]{0,2000}?"blocking"\\s*:\\s*true`,
        "i"
      ).test(blob);
    return {
      userId: String(userId),
      alreadyBlocked,
    };
  }

  function userFromSearchPayload(json, username) {
    const want = String(username || "").toLowerCase();
    const entries = json?.users || json?.list || [];
    for (const entry of entries) {
      const user = entry?.user || entry;
      if (String(user?.username || "").toLowerCase() !== want) continue;
      const userId = user.pk || user.pk_id || user.id;
      if (!userId) continue;
      return {
        userId: String(userId),
        alreadyBlocked: Boolean(
          user.friendship_status?.blocking ||
          user.blocking ||
          user.blocked_by_viewer
        ),
      };
    }
    return null;
  }

  async function instagramSearchLookup(username) {
    const urls = [
      "/web/search/topsearch/?context=user&count=1&query=" + encodeURIComponent(username),
      "/api/v1/web/search/topsearch/?context=user&query=" + encodeURIComponent(username),
    ];
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          method: "GET",
          credentials: "include",
          redirect: "follow",
          headers: instagramHeaders(false),
          referrer: location.href,
          referrerPolicy: "strict-origin-when-cross-origin",
        });
        const parsed = await parseJsonSafe(response);
        const found = userFromSearchPayload(parsed.json, username);
        if (found) {
          return result("ok", "Profil geladen", {
            userId: found.userId,
            alreadyBlocked: found.alreadyBlocked,
            wwwClaim: response.headers.get("x-ig-set-www-claim") || cookieValue("x-ig-www-claim") || "0",
          });
        }
      } catch {}
    }
    return null;
  }

  async function instagramLookup(username) {
    try {
      const page = await fetch("/" + encodeURIComponent(username) + "/", {
        method: "GET",
        credentials: "include",
        redirect: "follow",
        headers: {
          Accept: "text/html,application/xhtml+xml",
          "Accept-Language": "en-US,en;q=0.9",
        },
        referrer: location.href,
      });
      const html = await page.text();
      const parsedUser = parseInstagramProfileHtml(html, username);
      if (parsedUser) {
        return result("ok", "Profil geladen", {
          userId: parsedUser.userId,
          alreadyBlocked: parsedUser.alreadyBlocked,
          wwwClaim: cookieValue("x-ig-www-claim") || "0",
        });
      }
    } catch {}

    const searched = await instagramSearchLookup(username);
    if (searched) return searched;

    const response = await fetch(
      "/api/v1/users/web_profile_info/?username=" + encodeURIComponent(username),
      {
        method: "GET",
        credentials: "include",
        redirect: "follow",
        headers: instagramHeaders(false),
        referrer: location.href,
        referrerPolicy: "strict-origin-when-cross-origin",
      }
    );
    const parsed = await parseJsonSafe(response);

    if (looksLikeLoginResponse(response, parsed) || response.status === 401 || response.status === 403) {
      return result("login", "Instagram-Login erforderlich (HTTP " + response.status + ")");
    }
    if (response.status === 404) return result("missing", "Account nicht gefunden");
    if (isGenuineRateLimit(response)) {
      return result(
        "error",
        "@" + username + ": Instagram HTTP 429 bei Profil-Lookup"
      );
    }

    const user = parsed.json?.data?.user || parsed.json?.user;
    const userId = user?.id || user?.pk || user?.pk_id;
    if (!userId) {
      const apiMessage = String(parsed.json?.message || parsed.text || "").slice(0, 80);
      return result(
        "error",
        "@" + username + ": Profil nicht lesbar" + (apiMessage ? " (" + apiMessage + ")" : "")
      );
    }

    return result("ok", "Profil geladen", {
      userId: String(userId),
      alreadyBlocked: Boolean(user.blocked_by_viewer || user.friendship_status?.blocking),
      wwwClaim: response.headers.get("x-ig-set-www-claim") || "",
    });
  }

  function shouldVerifyBlock(response, parsed) {
    if (response.type === "opaqueredirect" || response.status === 0) return true;
    if (response.status >= 300 && response.status < 400) return true;
    if (response.status === 405) return true;
    return !parsed.json && response.status >= 200 && response.status < 400;
  }

  async function instagramBlockById(username, userId, wwwClaim) {
    const csrfToken = cookieValue("csrftoken");
    if (!csrfToken) return result("login", "Kein Instagram-CSRF-Token auf der Seite");

    const response = await fetch(
      "/api/v1/web/friendships/" + encodeURIComponent(userId) + "/block/",
      {
        method: "POST",
        credentials: "include",
        redirect: "follow",
        headers: instagramHeaders(true, wwwClaim),
        body: new URLSearchParams({
          user_id: String(userId),
          container_module: "profile",
        }).toString(),
        referrer: location.href,
        referrerPolicy: "strict-origin-when-cross-origin",
      }
    );
    const parsed = await parseJsonSafe(response);

    if (looksLikeLoginResponse(response, parsed) || response.status === 401 || response.status === 403) {
      return result("login", "Instagram-Login erforderlich (HTTP " + response.status + ")");
    }
    if (isGenuineRateLimit(response) || parsed.json?.message === "feedback_required") {
      const verify = await instagramLookup(username);
      if (verify.type === "ok" && verify.alreadyBlocked) {
        return result("blocked", "@" + username + " blockiert");
      }
      const igMessage = String(parsed.json?.message || ("HTTP " + response.status));
      // Account-level Instagram hold. Continuing burns the queue and extends the ban.
      return result(
        "feedbackRequired",
        "@" + username + ": Instagram " + igMessage +
          " — Job gestoppt. Mehrere Stunden warten, Instagram-Tab neu laden, dann Liste erneut starten."
      );
    }

    const blocking = Boolean(
      parsed.json?.friendship_status?.blocking ||
        parsed.json?.blocking ||
        parsed.json?.status === "ok"
    );
    if (response.ok && blocking) return result("blocked", "@" + username + " blockiert");

    if (shouldVerifyBlock(response, parsed)) {
      const verify = await instagramLookup(username);
      if (verify.type === "login") return verify;
      if (verify.type === "ok" && verify.alreadyBlocked) {
        return result("blocked", "@" + username + " blockiert");
      }
      return result(
        "error",
        "@" + username + ": Instagram-Block nicht bestätigt (HTTP " + response.status +
          (response.type ? " " + response.type : "") + ")"
      );
    }

    return result(
      "error",
      "@" + username + ": Instagram-Block-Request fehlgeschlagen (HTTP " + response.status + ")"
    );
  }

  async function blockInstagramUser(username, userId) {
    const handle = normalizeUsername(username);
    if (!handle) return result("skipped", "Leerer Username");

    const lookup = userId
      ? result("ok", "Profil geladen", { userId: String(userId), alreadyBlocked: false })
      : await instagramLookup(handle);
    if (lookup.type !== "ok") return lookup;
    if (lookup.alreadyBlocked) return result("alreadyBlocked", "@" + handle + " war bereits blockiert");
    return instagramBlockById(handle, lookup.userId, lookup.wwwClaim);
  }

  const runtimeMessageListener = (message) => {
    if (message?.type === "smb-content-script-probe" && message.platform === "instagram") {
      return { ok: true, platform: "instagram" };
    }
    if (!message || !message.username) return undefined;
    if (message.type !== "instagram-api-action" && message.type !== "instagram-api-action-v2") {
      return undefined;
    }
    if (message.action === "block") {
      return blockInstagramUser(String(message.username), message.userId);
    }
    return result("error", "Unbekannte Instagram-API Aktion: " + String(message.action || ""));
  };
  browser.runtime.onMessage.addListener(runtimeMessageListener);

  // Diagnostic hook: dispatch "igbb-debug" in the page console and read the
  // data-igbb-debug attribute to see why a row did or did not get a badge.
  function ownButton(row) {
    if (!row) return null;
    const button = rowButtonByElement.get(row);
    if (button?.isConnected && commentButtonAnchors.get(button)?.row === row) return button;
    return null;
  }

  // Mirrors the guards in processCommentItem so the report names the exact
  // step that stopped a row instead of leaving it to guesswork.
  function explainRow(row) {
    if (ownButton(row)) return "has-badge";
    if (row.hasAttribute(PROCESSED_ATTR)) return "marked-processed-without-badge";
    if (row.tagName === "LI" && row.querySelectorAll('a[href^="/"] img').length > 1) return "li-multiple-avatars";
    if (!isInsideCommentSection(row)) return "not-comment-section";
    if (row.closest("header, nav")) return "inside-header";
    if (!findCommentAuthorUsername(row)) return "no-username";
    const target = findCommentAvatarTarget(row);
    if (!target) return "no-avatar-target";
    if (!target.media || !target.media.parentElement) return "avatar-without-parent";
    const rect = target.media.getBoundingClientRect();
    if (!rect.width || !rect.height) return "avatar-zero-size";
    return "would-mount";
  }

  function debugReport() {
    try {
      const report = [];
      const seen = new Set();
      const debugImages = new Set([
        ...document.querySelectorAll('a[href^="/"] img'),
        ...document.querySelectorAll('[role="dialog"] img, [aria-modal="true"] img')
      ]);
      for (const img of debugImages) {
        const rect = img.getBoundingClientRect();
        if (rect.width < 12 || rect.width > 90) continue;
        const link = img.closest('a[href^="/"]');
        const href = link ? link.getAttribute("href") || "" : "";
        const row = link ? findModernCommentRow(link)
          : findModernDetachedCommentRow(img) || img.closest("li");
        if (!row || seen.has(row)) continue;
        seen.add(row);
        const rowRect = row.getBoundingClientRect();
        const button = ownButton(row);
        const buttonRect = button ? button.getBoundingClientRect() : null;
        report.push({
          user: findCommentAuthorUsername(row) || usernameFromHref(href),
          avatarMode: link ? "linked" : "detached",
          rowTag: row.tagName.toLowerCase(),
          rowSize: [Math.round(rowRect.width), Math.round(rowRect.height)],
          rowPos: window.getComputedStyle(row).position,
          rowLeft: Math.round(rowRect.left),
          rowTop: Math.round(rowRect.top),
          avatar: [Math.round(rect.left), Math.round(rect.width), Math.round(rect.top), Math.round(rect.height)],
          why: explainRow(row),
          seenUser: processedUsers.has(findCommentAuthorUsername(row)),
          attempted: attemptedRows.has(row),
          processed: row.hasAttribute(PROCESSED_ATTR),
          badge: Boolean(button),
          badgeClass: button ? button.className : null,
          badgeCss: button ? [button.style.left, button.style.top] : null,
          badgeLeft: buttonRect ? Math.round(buttonRect.left) : null,
          badgeTop: buttonRect ? Math.round(buttonRect.top) : null
        });
        if (report.length >= 20) break;
      }
      const surface = document.querySelector('[role="dialog"], [aria-modal="true"]');
      const collected = surface ? collectCommentItems(surface).length : -1;
      document.documentElement.setAttribute(
        DEBUG_ATTR,
        JSON.stringify({ scans: scanCount, processCalls, users: processedUsers.size, error: lastScanError, collected, rows: report })
      );
      return report;
    } catch (error) {
      document.documentElement.setAttribute(
        DEBUG_ATTR,
        JSON.stringify({ error: String((error && error.message) || error) })
      );
      return [];
    }
  }
  const onDebug = () => debugReport();
  document.addEventListener("igbb-debug", onDebug);

  document.documentElement?.setAttribute?.("data-smb-ig-ready", String(CONTENT_SCRIPT_REVISION));
  globalThis.__SMB_IG_FORCE_SCAN__ = () => scanComments({ layout: true, full: true });
  globalThis.__SMB_IG_TEST_HELPERS__ = {
    usernameFromHref, positionButtonUnderAvatar, mountCommentButton,
    ensureLikesButton, positionLikesButton,
    findDetachedAvatarTarget, findModernDetachedCommentRow, hasUniqueCommentAvatar
  };

  const storageChangeListener = (changes, area) => {
    if (!alive || area !== "local") return;
    if (changes[BLOCK_LIST_KEY]) {
      // Storage events can overtake message replies, including an older full list.
      blockListRevision++;
      applyBlockList(changes[BLOCK_LIST_KEY].newValue || []);
    }
    if (changes[COMMENT_MODERATION_KEY]) {
      const moderate = globalThis.SocialMediaCommentModeration;
      commentModerationSettings = moderate?.parseSettings
        ? moderate.parseSettings(changes[COMMENT_MODERATION_KEY].newValue)
        : { enabled: false, terms: [] };
      if (!commentModerationSettings.enabled) {
        moderate?.clearMarks?.(document);
      } else {
        scheduleCommentScan(true, true);
      }
    }
    if (changes[LIKES_AUTO_MARK_KEY]) {
      likesCollectionGeneration++;
      likesAutoMarkEnabled = !LIKES_AUTOMARK_DISABLED && changes[LIKES_AUTO_MARK_KEY].newValue === true;
      if (!likesAutoMarkEnabled) {
        cancelLikesAutoAdd();
        stopLikesAutoMarkObserver();
        clearLikesAutoMarks(document);
      } else {
        scheduleCommentScan(true, true);
      }
    }
  };
  browser.storage.onChanged.addListener(storageChangeListener);

  const onDocumentClick = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // The injected plus buttons handle only their own clicks. Let every
      // native Instagram control, including the likes counter, run normally.
      if (target.closest?.(".igbb-add-btn[" + INJECTED_ATTR + "]")) return;

      if (
        target.closest('[aria-label="Comment" i]') ||
        target.closest('[aria-label="Kommentar" i]') ||
        target.closest('[aria-label="Comments" i]') ||
        target.closest('[aria-label="Kommentare" i]') ||
        target.closest('svg[aria-label="Comment" i]') ||
        target.closest('svg[aria-label="Comments" i]')
      ) {
        delayed(() => scheduleCommentScan(true, true), 400);
        delayed(() => scheduleCommentScan(false, false), 1200);
      }

      const control = target.closest("a, button, [role='button']");
      const label = (control?.getAttribute?.("aria-label") || control?.textContent || "").trim().toLowerCase();
      if (control && (LIKE_TITLES.has(label) || label.includes("likes") || label.includes("gefällt mir"))) {
        setCommentBadgesHidden(true);
        const scanLikes = () => {
          likesScanRoot = null;
          const dialogs = document.querySelectorAll("dialog[open], [role='dialog'], [aria-modal='true']");
          for (const dialog of dialogs) {
            const found = likesDialogOf(dialog);
            if (found?.isConnected && isVisible(found)) {
              noteActiveLikesDialog(found);
              likesScanRoot = found;
            }
          }
          if (!likesScanRoot) setCommentBadgesHidden(false);
          if (likesScanRoot) scheduleCommentScan(false, false);
          else if (likesAutoMarkEnabled) scheduleLikesAutoMarkScan();
        };
        delayed(scanLikes, 200);
        delayed(scanLikes, 700);
      }
  };
  document.addEventListener("click", onDocumentClick, true);

  const observer = new MutationObserver((records) => {
    const mutations = records.filter(isPageMutation);
    if (!mutations.length) return;

    if (observerPaused) {

      observerDropped = true;

      return;

    }

    let relevant = false;
    let queued = 0;
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        const link = mutation.target;
        const button = likesButtonLinks.get(link) || avatarButtonByLink.get(link);
        const owner = button?.isConnected
          ? commentButtonAnchors.get(button) || likesButtonOwners.get(button)
          : pendingProfileLinks.get(link);
        if (!owner || !link.isConnected) continue;
        const username = usernameFromHref(link.getAttribute("href"));
        if (button?.isConnected && username === button.getAttribute(INJECTED_ATTR)) continue;
        if (button?.isConnected) removeBadge(button);
        likesButtonLinks.delete(link);
        // Instagram can clear href for a while before binding the next account.
        if (!username) {
          pendingProfileLinks.set(link, owner);
          continue;
        }
        pendingProfileLinks.delete(link);
        if (owner.row) {
          pendingCommentRoots.add(owner.row);
          queued++;
        } else {
          if (owner.dialog === activeLikesDialog && owner.likesRow?.contains(link) &&
              owner.dialog.contains(link) && isVisible(owner.dialog) && scanFollowButtons(owner.likesRow, true)) continue;
          likesScanRoot = owner.dialog;
          relevant = true;
        }
        continue;
      }
      for (const node of mutation.addedNodes || []) {
        if (node.nodeType !== 1) {
          if (likesAutoMarkEnabled && activeLikesDialog?.contains(mutation.target)) scheduleLikesAutoMarkScan();
          continue;
        }
        if (node.matches?.(`.igbb-add-btn[${INJECTED_ATTR}], .igbb-avatar-wrap`)) continue;
        if (node.closest?.(`.igbb-add-btn[${INJECTED_ATTR}]`)) continue;
        const likesDialog = likesDialogOf(node);
        if (likesDialog?.isConnected && isVisible(likesDialog)) {
          // Most scroll updates append complete rows. Keep the dialog scan
          // for initial discovery and for rows assembled across mutations.
          if (likesDialog === activeLikesDialog && node !== likesDialog &&
              node.querySelector("img") && node.querySelector('a[href^="/"]') &&
              scanFollowButtons(node, true)) continue;
          noteActiveLikesDialog(likesDialog);
          likesScanRoot = likesDialog;
          relevant = true;
          continue;
        }
        const isFollowControl = Boolean(node.matches?.("button, [role='button']"))
          && FOLLOW_LABELS.has((node.textContent || "").trim().toLowerCase());
        const followModal = isFollowControl ? closestModalRoot(node) : null;
        if (followModal && followModal.isConnected && isVisible(followModal)) {
          noteActiveLikesDialog(followModal);
          likesScanRoot = followModal;
          // Remember it so later rows scroll the same dialog instead of
          // falling into the comment scan again.
          likesDialogCache.set(likesScanRoot, likesScanRoot);
          relevant = true;
          continue;
        }
        // Queue every comment of a batch. Stopping at the first node left the
        // rest of a freshly rendered list without a badge.
        if (node.closest?.('[role="dialog"], [aria-modal="true"]')
          || node.matches?.("img, picture, li, article, section, dialog, [role='dialog'], [aria-modal='true']")
          || node.querySelector?.("img, li")) {
          pendingCommentRoots.add(node);
          queued += 1;
        }
        if (queued >= 40 || pendingCommentRoots.size >= 80) {
          pendingCommentRoots.clear();
          commentFullScanPending = true;
          break;
        }
      }
      if (commentFullScanPending && queued) break;
    }

    // A closed likes dialog can remove many nodes without adding any.
    // Release those references promptly rather than waiting for a scroll.
    let removedCommentNodes = false;
    for (const mutation of mutations) {
      for (const node of mutation.removedNodes || []) {
        if (!releaseDetachedRows(node)) removedCommentNodes = true;
      }
    }
    if (removedCommentNodes) {
      const gone = activeLikesDialog && (!activeLikesDialog.isConnected || !isVisible(activeLikesDialog));
      const activeDialogMutated = Boolean(
        activeLikesDialog?.isConnected &&
        isVisible(activeLikesDialog) &&
        mutations.some((mutation) =>
          mutation.removedNodes?.length &&
          (mutation.target === activeLikesDialog || activeLikesDialog.contains?.(mutation.target))
        )
      );
      if (gone) {
        const old = activeLikesDialog;
        activeLikesDialog = null;
        likesScanRoot = null;
        clearLikesButtonsForDialogChange();
        setCommentBadgesHidden(false);
        stopLikesAutoMarkObserver();
        delayed(() => scheduleCommentScan(true, true), 300);
      } else {
        const missingBadges = needsLikesDialogBadgeRepair();
        const emptyDialogNeedsBadges = activeDialogMutated && likesButtonLinks.size === 0;
        if (missingBadges || emptyDialogNeedsBadges) {
          repairLikesDialogBadgesNow();
          scheduleLikesDialogRepairScan();
        }
        if (likesButtonLinks.size) scheduleLikesReposition();
      }
    }
    if (removedCommentNodes) scheduleCommentReposition();
    if (queued || relevant || removedCommentNodes) {
      if (likesAutoMarkEnabled) scheduleLikesAutoMarkScan();
      if (isScrolling) {
        scrollPendingScan = true;
      } else {
        scheduleCommentScan(removedCommentNodes, false);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["href"] });

  function onScroll() {
    if (scrollEndTimer) clearTimeout(scrollEndTimer);
    isScrolling = true;
    if (!badgeVisibilityObserver) {
      scheduleCommentReposition();
      scheduleLikesReposition();
    }
    scrollEndTimer = setTimeout(() => {
      isScrolling = false;
      scrollEndTimer = 0;
      // Inline links may not deliver a resize event. Retry only rows with no layout.
      for (const button of pendingLikesLayout) positionLikesButton(button, likesButtonOwners.get(button).dialog);
      if (scrollPendingScan) {
        scrollPendingScan = false;
        scheduleCommentScan(false, false);
      }
      if (likesAutoMarkEnabled && !activeLikesDialog?.isConnected) scheduleLikesAutoMarkScan();
    }, 120);
  }
  document.addEventListener("scroll", onScroll, true);
  globalThis.addEventListener?.("scroll", onScroll, true);

  // An avatar can acquire its dimensions after its row was first scanned.
  const pendingAvatarLoads = new Set();
  let avatarLoadFrame = 0;
  const onImageLoad = (event) => {
    const image = event.target;
    if (!alive || !(image instanceof Element) || image.tagName !== "IMG") return;
    if (!image.closest?.('[role="dialog"], [aria-modal="true"], article')) return;
    pendingAvatarLoads.add(image);
    if (avatarLoadFrame) return;
    avatarLoadFrame = requestAnimationFrame(() => {
      avatarLoadFrame = 0;
      if (!alive) return;
      for (const photo of pendingAvatarLoads) {
        if (!photo.isConnected || !isCommentSizedMedia(photo)) continue;
        const dialog = likesDialogOf(photo);
        if (dialog) {
          let row = photo.parentElement;
          for (let depth = 0; row && row !== dialog && depth < 8; depth++, row = row.parentElement) {
            const badge = row.querySelector(".igbb-likes-floating");
            if (!badge) continue;
            if (row.querySelectorAll("img").length === 1) positionLikesButton(badge, dialog);
            break;
          }
          continue;
        }
        const button = avatarButtonByMedia.get(photo);
        const owner = commentButtonAnchors.get(button);
        if (button?.isConnected && owner) {
          positionButtonUnderMedia(owner.row, photo, button);
          continue;
        }
        const link = photo.closest('a[href^="/"]');
        const row = link ? findModernCommentRow(link) : findModernDetachedCommentRow(photo);
        if (row) processCommentItem(row);
      }
      pendingAvatarLoads.clear();
    });
  };
  document.addEventListener("load", onImageLoad, true);
  const onResize = () => {
    scheduleCommentReposition();
    scheduleLikesReposition();
  };
  globalThis.addEventListener?.("resize", onResize);
  globalThis.__SMB_IG_TEARDOWN__ = () => {
    if (!alive) return;
    alive = false;
    observer.disconnect?.();
    badgeVisibilityObserver?.disconnect();
    likesLayoutObserver?.disconnect();
    pendingLikesLayout.clear();
    commentBadgeButtons.clear();
    document.removeEventListener?.("igbb-debug", onDebug);
    document.removeEventListener?.("click", onDocumentClick, true);
    document.removeEventListener?.("scroll", onScroll, true);
    document.removeEventListener?.("load", onImageLoad, true);
    globalThis.removeEventListener?.("scroll", onScroll, true);
    globalThis.removeEventListener?.("resize", onResize);
    browser.runtime.onMessage.removeListener?.(runtimeMessageListener);
    browser.storage.onChanged.removeListener?.(storageChangeListener);
    for (const timer of pendingTimers) clearTimeout(timer);
    pendingTimers.clear();
    if (scrollEndTimer) clearTimeout(scrollEndTimer);
    if (avatarLoadFrame) globalThis.cancelAnimationFrame?.(avatarLoadFrame);
    pendingAvatarLoads.clear();
    if (likesDialogRepairTimer) clearTimeout(likesDialogRepairTimer);
    likesDialogRepairTimer = 0;
    if (likesRepositionFrame) globalThis.cancelAnimationFrame?.(likesRepositionFrame);
    if (commentRepositionFrame) globalThis.cancelAnimationFrame?.(commentRepositionFrame);
    document.querySelectorAll(`.igbb-add-btn[${INJECTED_ATTR}]`).forEach((button) => button.remove());
    document.querySelectorAll(`[${PROCESSED_ATTR}]`).forEach((row) => row.removeAttribute(PROCESSED_ATTR));
    document.querySelectorAll(".igbb-comment-row-anchor").forEach((row) => row.classList.remove("igbb-comment-row-anchor"));
    document.querySelectorAll(".igbb-likes-row-anchor").forEach((row) => row.classList.remove("igbb-likes-row-anchor"));
    removeStaleBadgeLayers();
    document.querySelectorAll("." + LIKES_PASS_THROUGH_CLASS).forEach((row) => row.classList.remove(LIKES_PASS_THROUGH_CLASS));
    cancelLikesAutoAdd();
    stopLikesAutoMarkObserver();
    clearLikesAutoMarks(document);
    document.documentElement?.removeAttribute?.("data-smb-ig-ready");
    pendingCommentRoots.clear();
    likesButtonLinks.clear();
    processedUsers.clear();
    try { globalThis.SocialMediaCommentModeration?.clearMarks?.(document); } catch { /* ignore */ }
  };
  ensureBlockListLoaded().catch(() => {});
  ensureLikesAutoMarkLoaded().then(() => {
    if (!alive || !likesAutoMarkEnabled) return;
    scheduleCommentScan(true, true);
  });
  ensureCommentModerationLoaded().then(() => {
    if (!alive || !commentModerationSettings?.enabled) return;
    scheduleCommentScan(true, true);
  });
  scheduleCommentScan(true, true);
  log("Geladen (collection only, api v2)");
})();
void 0;

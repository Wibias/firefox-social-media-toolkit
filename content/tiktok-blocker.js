(function () {
  "use strict";

  const CONTENT_SCRIPT_REVISION = 2;
  const READY_ATTR = "data-smb-tiktok-ready";
  const USERNAME_PATTERN = /^[a-zA-Z0-9._]{1,24}$/;
  const BLOCK_LIST_KEY = "blockList";
  const JOB_KEY = "job";
  const FAST_MODE_KEY = "blockerFastMode";
  const INJECTED_ATTR = "data-ttbb-btn";
  const COMMENT_FLAG_CLASS = "smb-comment-flag";
  const COMMENT_FLAG_ATTR = "data-smb-comment-flag";
  const COMMENT_MODERATION_KEY = "commentModerationSettings";
  const USERNAME_WRAPPER_SELECTOR = '[data-e2e^="comment-username"]';
  const COMMENT_ROOT_SELECTORS = [
    '[data-e2e="comment-list"]',
    '[data-e2e="browse-comment-list"]',
    '[data-e2e="comments"]',
    '[data-e2e="search-comment-container"]',
    '[class*="CommentListContainer"]',
    '[class*="CommentMain"]',
    '[class*="DivCommentItemContainer"]',
    '[class*="DivCommentContentContainer"]',
  ];

  // The popup only treats TikTok as "active" when background.js:probeContentScripts finds a
  // responsive tab. The + buttons exist only while a comment list is open, so an idle feed tab
  // needs this marker to not look broken (which otherwise triggers needless tab reloads).
  document.documentElement?.setAttribute?.(READY_ATTR, String(CONTENT_SCRIPT_REVISION));

  // Repair re-injects these files into open tabs, so bail out instead of stacking observers,
  // scan timers and message listeners on the same page.
  if (globalThis.__SMB_TIKTOK_COMMENT_UI__ === CONTENT_SCRIPT_REVISION) return;
  globalThis.__SMB_TIKTOK_COMMENT_UI__ = CONTENT_SCRIPT_REVISION;

  let commentScanScheduled = false;
  let blockingInProgress = false;
  let fastMode = true;
  let commentModerationSettings = { enabled: false, terms: [] };
  let commentModerationLoading = null;

  const TIMING = {
    normal: {
      pollInterval: 200,
      closeMenus: 350,
      scroll: 400,
      invisibleRetry: 500,
      afterMoreClick: 1400,
      afterMoreClickRetry: 2200,
      moreMenuTimeout: 3500,
      actionsSubmenuTimeout: 10000,
      afterBlockClick: 1500,
      afterConfirmClick: 800,
      unblockTimeout: 2500,
      blockTimeout: 10000,
      confirmTimeout: 8000,
      profilePoll: 400,
      profileTimeout: 15000,
      moreButtonTimeout: 10000,
    },
    fast: {
      pollInterval: 100,
      closeMenus: 150,
      scroll: 200,
      invisibleRetry: 250,
      afterMoreClick: 350,
      afterMoreClickRetry: 700,
      moreMenuTimeout: 6000,
      actionsSubmenuTimeout: 8000,
      afterBlockClick: 250,
      afterConfirmClick: 250,
      unblockTimeout: 2000,
      blockTimeout: 8000,
      confirmTimeout: 6000,
      profilePoll: 120,
      profileTimeout: 15000,
      moreButtonTimeout: 8000,
    },
  };

  function t(key) {
    return TIMING[fastMode ? "fast" : "normal"][key];
  }

  async function loadBlockerSettings() {
    const stored = await browser.storage.local.get({ [FAST_MODE_KEY]: true });
    fastMode = stored[FAST_MODE_KEY] !== false;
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

  function commentText(commentItem, username) {
    if (!commentItem) return "";
    const textNodes = Array.from(commentItem.querySelectorAll?.('[data-e2e^="comment-text"]') || []);
    const chunks = [];
    for (const node of textNodes) {
      const value = (node.textContent || "").trim();
      if (value) chunks.push(value);
    }
    if (!chunks.length) {
      for (const node of commentItem.querySelectorAll?.("span, div, p") || []) {
        if (node.querySelector?.("." + COMMENT_FLAG_CLASS)) continue;
        const ownText = Array.from(node.childNodes || [])
          .filter((child) => child.nodeType === 3)
          .map((child) => child.nodeValue || "")
          .join(" ")
          .trim();
        if (ownText && ownText.length >= 2 && ownText.length <= 1000) chunks.push(ownText);
      }
    }
    let text = chunks.join(" ").replace(/\s+/g, " ").trim();
    if (username) text = text.replace(new RegExp("@" + username.replace(/[.*+?^()|[\]{}]/g, "\\$&") + "\\b", "i"), " ");
    return text;
  }

  function processCommentModeration(commentItem, username) {
    const moderate = globalThis.SocialMediaCommentModeration;
    if (!commentItem || !moderate?.markElement) return;
    if (!commentModerationSettings?.enabled) {
      moderate.unmarkElement?.(commentItem);
      return;
    }
    let result = null;
    try {
      const text = commentText(commentItem, username);
      result = text ? moderate.classify(text, commentModerationSettings) : null;
    } catch { result = null; }
    if (!result) {
      moderate.unmarkElement?.(commentItem);
      return;
    }
    const textNode = commentItem.querySelector?.('[data-e2e^="comment-text"]');
    moderate.markElement(commentItem, result, textNode?.parentElement || commentItem);
  }

  function log(...args) {
    console.log("[Social Media Toolkit/TikTok]", ...args);
  }

  function normalizeUsername(raw) {
    if (!raw || typeof raw !== "string") return null;

    let value = raw.trim();
    if (!value) return null;

    const urlMatch = value.match(/(?:tiktok\.com\/|^\/+)@?([a-zA-Z0-9._]+)/i);
    if (urlMatch) {
      value = urlMatch[1];
    }

    value = value.replace(/^@+/, "").replace(/^\/+/, "").trim();
    if (!value || !USERNAME_PATTERN.test(value)) return null;

    return value.toLowerCase();
  }

  function profileUrl(username) {
    return `https://www.tiktok.com/@${encodeURIComponent(username)}`;
  }

  function usernameFromPath(pathname) {
    const match = (pathname || "").match(/^\/@?([a-zA-Z0-9._]+)/);
    return match ? match[1].toLowerCase() : null;
  }

  async function getBlockList() {
    const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
    return stored[BLOCK_LIST_KEY] || [];
  }

  function tiktokUsernames(entries) {
    return (entries || []).filter((entry) => entry?.platform === "tiktok").map((entry) => entry.username);
  }

  async function getTikTokBlockList() {
    return tiktokUsernames(await getBlockList());
  }

  async function mutateList(rawUsername, operation) {
    const username = normalizeUsername(rawUsername);
    if (!username) return getTikTokBlockList();
    const entries = await browser.runtime.sendMessage({ type: "block-list-mutate", platform: "tiktok", username, operation });
    if (!Array.isArray(entries)) throw new Error("Block list mutation failed");
    return tiktokUsernames(entries);
  }
  async function addToBlockList(username) { return mutateList(username, "add"); }
  async function removeFromBlockList(username) { return mutateList(username, "remove"); }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function pollUntil(getValue, timeoutMs, intervalMs = null) {
    const startedAt = Date.now();
    const step = intervalMs ?? t("pollInterval");

    while (Date.now() - startedAt < timeoutMs) {
      const value = getValue();
      if (value) {
        return value;
      }
      await sleep(step);
    }

    return null;
  }

  function waitForElement(selector, timeoutMs, root = document) {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        const element = root.querySelector(selector);
        if (element) {
          clearInterval(timer);
          resolve(element);
          return;
        }

        if (Date.now() - startedAt >= timeoutMs) {
          clearInterval(timer);
          reject(new Error(`Element nicht gefunden: ${selector}`));
        }
      }, 150);
    });
  }

  async function waitForAny(selectors, timeoutMs, root = document) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      for (const selector of selectors) {
        const element = root.querySelector(selector);
        if (element) return element;
      }
      await sleep(150);
    }
    throw new Error(`Keines der Elemente gefunden: ${selectors.join(", ")}`);
  }

  function isVisible(element) {
    if (!element) return false;

    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function nodeLabel(node) {
    return (node.getAttribute("aria-label") || node.textContent || "").trim().toLowerCase();
  }

  function isUnblockLabel(label) {
    return label.includes("unblock") || label.includes("entsperr");
  }

  function isBlockLabel(label) {
    if (!label || isUnblockLabel(label)) return false;
    return (
      label.includes("blockier") ||
      label === "block" ||
      label === "block user" ||
      label.startsWith("block ") ||
      label.endsWith(" block")
    );
  }

  function getClickTarget(node) {
    return (
      node.closest('[role="menuitem"]') ||
      node.closest('[role="button"]') ||
      node.closest("button") ||
      node
    );
  }

  function getMoreButtonClickTarget(moreButton) {
    return (
      moreButton.querySelector('[role="button"]') ||
      moreButton.querySelector("button") ||
      moreButton.querySelector("svg")?.closest("button, [role='button']") ||
      moreButton
    );
  }

  function pressElement(element) {
    if (!element) return;

    const target = getClickTarget(element);
    target.scrollIntoView({ block: "center", inline: "nearest" });

    if (typeof target.focus === "function") {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }

    const rect = target.getBoundingClientRect();
    const eventInit = {
      view: window,
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      button: 0,
    };

    for (const type of [
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]) {
      const EventClass = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      target.dispatchEvent(new EventClass(type, eventInit));
    }

    if (typeof target.click === "function") {
      target.click();
    }
  }

  function clickElement(element) {
    pressElement(element);
  }

  function closeOpenMenus() {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.body.click();
  }

  let badgeUsers = null;
  let loadingBadgeUsers = false;

  function refreshButtonState(button, username) {
    const inList = badgeUsers.has(username);
    if (button.textContent && button.classList.contains("ttbb-added") === inList) return;
    button.textContent = inList ? "✓ Liste" : "+ Block";
    button.classList.toggle("ttbb-added", inList);
    button.title = inList
      ? "Aus Blockliste entfernen"
      : "Zur Blockliste hinzufügen";
  }

  function applyBadgeUsers(usernames) {
    // The shared list also changes on every Instagram plus click.
    const next = new Set(usernames);
    if (badgeUsers?.size === next.size && usernames.every((name) => badgeUsers.has(name))) return;
    badgeUsers = next;
    document.querySelectorAll(`.ttbb-add-btn[${INJECTED_ATTR}]`).forEach((button) => {
      refreshButtonState(button, button.getAttribute(INJECTED_ATTR));
    });
  }

  async function loadBadgeUsers() {
    if (loadingBadgeUsers) return;
    loadingBadgeUsers = true;
    try {
      const users = await getTikTokBlockList();
      if (!badgeUsers) applyBadgeUsers(users);
    } catch (error) {
      log("Blockliste konnte nicht geladen werden", error);
    } finally {
      loadingBadgeUsers = false;
    }
  }

  function createCommentButton(username) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ttbb-add-btn";
    button.setAttribute(INJECTED_ATTR, username);

    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();

      const list = await getTikTokBlockList();
      const previous = badgeUsers;
      const updated = list.includes(username)
        ? await removeFromBlockList(username)
        : await addToBlockList(username);
      if (badgeUsers === previous) applyBadgeUsers(updated);
    });

    if (badgeUsers) refreshButtonState(button, username);
    else loadBadgeUsers();
    return button;
  }

  function isProfileHref(href) {
    if (!href || !href.includes("/@")) return false;
    return !href.includes("/video/");
  }

  function findProfileLink(root) {
    if (!root) return null;

    const avatarLink = root.querySelector('a[data-e2e^="comment-avatar"][href*="/@"]');
    if (avatarLink && isProfileHref(avatarLink.getAttribute("href") || "")) {
      return avatarLink;
    }

    for (const link of root.querySelectorAll('a[href*="/@"]')) {
      const href = link.getAttribute("href") || "";
      if (isProfileHref(href)) {
        return link;
      }
    }

    return null;
  }

  function extractUsernameFromProfileLink(link) {
    if (!link) return null;

    const href = link.getAttribute("href") || "";
    return normalizeUsername(href) || normalizeUsername(link.textContent);
  }

  function extractUsernameFromWrapper(wrapper, commentItem = null) {
    const link = findProfileLink(wrapper) || findProfileLink(commentItem);
    return extractUsernameFromProfileLink(link);
  }

  function isInsideCommentSection(element) {
    if (element.closest(USERNAME_WRAPPER_SELECTOR)) return true;

    for (const selector of COMMENT_ROOT_SELECTORS) {
      if (element.closest(selector)) return true;
    }

    return Boolean(
      element.closest('[data-e2e^="comment-"]') ||
        element.closest('[class*="Comment"]')
    );
  }

  function shouldSkipUsername(username, link, contextElement = link) {
    if (!username || !link) return true;

    const href = (link.getAttribute("href") || "").toLowerCase();
    if (!isProfileHref(href)) return true;
    if (link.closest('[data-e2e="nav-profile"]')) return true;

    return !isInsideCommentSection(contextElement || link);
  }

  function getCommentItem(element) {
    // Profile-video modals nest every expanded reply of a thread inside one
    // DivReplyContainer, so the nearest DivCommentItemContainer is the parent comment.
    // Deduping against that item would let the parent's "+ Block" button hide all
    // replies; each reply is scoped to its own content container instead.
    const replyContainer = element.closest('[class*="DivReplyContainer"]');
    if (replyContainer) {
      const replyContent = element.closest('[class*="DivCommentContentContainer"]');
      if (replyContent && replyContent !== replyContainer) {
        return replyContent;
      }
    }

    return (
      element.closest('[class*="CommentItemWrapper"]') ||
      element.closest('[class*="DivCommentItemContainer"]') ||
      element.closest('[data-e2e="comment-item"]') ||
      element.closest('[class*="CommentObjectWrapper"]')
    );
  }

  function getCommentE2e(element) {
    return element?.getAttribute?.("data-e2e") || "";
  }

  function isUsernameHeaderElement(element) {
    if (!(element instanceof Element)) return false;

    const e2e = getCommentE2e(element);
    return (
      e2e.startsWith("comment-username") ||
      e2e.startsWith("comment-bluev") ||
      e2e.startsWith("comment-creator") ||
      e2e.startsWith("comment-level") ||
      element.matches('[class*="VerifyBadge"]') ||
      element.matches('[class*="CreatorBadge"]') ||
      element.matches('[class*="LevelBadge"]')
    );
  }

  function isCommentFooterOrBodyElement(element) {
    if (!(element instanceof Element)) return false;

    const e2e = getCommentE2e(element);
    return (
      e2e.startsWith("comment-text") ||
      e2e === "comment-thumbnail" ||
      e2e.startsWith("comment-time") ||
      e2e.startsWith("comment-reply") ||
      e2e.startsWith("comment-like") ||
      e2e.startsWith("comment-more")
    );
  }

  function containsCommentFooterOrBody(element) {
    if (!element) return false;

    for (const node of element.querySelectorAll("[data-e2e]")) {
      if (isCommentFooterOrBodyElement(node)) {
        return true;
      }
    }

    return false;
  }

  function collectHeaderSiblings(wrapper) {
    const parent = wrapper.parentElement;
    if (!parent) return [wrapper];

    const children = Array.from(parent.children);
    const index = children.indexOf(wrapper);
    if (index < 0) return [wrapper];

    const headers = [];
    for (let i = index; i < children.length; i += 1) {
      const child = children[i];
      if (!isUsernameHeaderElement(child)) break;
      headers.push(child);
    }

    return headers.length ? headers : [wrapper];
  }

  function ensureUsernameHeaderRow(wrapper) {
    const preset =
      wrapper.closest(".ttbb-comment-header") ||
      wrapper.closest('[class*="CommentHeaderWrapper"]') ||
      wrapper.closest('[class*="DivCommentHeader"]');
    if (preset) return preset;

    const parent = wrapper.parentElement;
    if (!parent) return wrapper;

    const headers = collectHeaderSiblings(wrapper);
    const firstHeader = headers[0];
    if (firstHeader.parentElement?.classList.contains("ttbb-comment-header")) {
      return firstHeader.parentElement;
    }

    if (headers.length === 1 && !containsCommentFooterOrBody(parent)) {
      parent.classList.add("ttbb-comment-header");
      return parent;
    }

    const row = document.createElement("div");
    row.className = "ttbb-comment-header";
    parent.insertBefore(row, firstHeader);
    for (const header of headers) {
      row.appendChild(header);
    }

    return row;
  }

  function mountCommentButton(wrapper, username) {
    const row = ensureUsernameHeaderRow(wrapper);
    row.classList.add("ttbb-comment-header");
    row.appendChild(createCommentButton(username));
  }

  function processUsernameWrapper(wrapper) {
    if (wrapper.parentElement?.closest(USERNAME_WRAPPER_SELECTOR)) {
      return;
    }

    const commentItem = getCommentItem(wrapper);
    const link = findProfileLink(wrapper) || findProfileLink(commentItem);
    const username = extractUsernameFromWrapper(wrapper, commentItem);

    if (shouldSkipUsername(username, link, wrapper)) return;

    if (!commentItem) return;

    if (!commentItem.querySelector(`[${INJECTED_ATTR}]`)) {
      mountCommentButton(wrapper, username);
    }

    processCommentModeration(commentItem, username);
  }

  function scanComments() {
    document.querySelectorAll(USERNAME_WRAPPER_SELECTOR).forEach(processUsernameWrapper);
  }

  function scheduleCommentScan() {
    if (commentScanScheduled) return;
    commentScanScheduled = true;
    requestAnimationFrame(() => {
      commentScanScheduled = false;
      scanComments();
    });
  }

  function profileLoaded() {
    return Boolean(
      document.querySelector('[data-e2e="user-post-item"]') ||
        document.querySelector('[data-e2e="user-tab-bar"]') ||
        document.querySelector('[data-e2e="user-info"]') ||
        document.querySelector('[data-e2e="user-avatar"]') ||
        document.querySelector('[data-e2e="user-title"]') ||
        document.querySelector('[data-e2e="user-bio"]') ||
        document.querySelector('h1[data-e2e="user-title"]') ||
        document.querySelector('[data-e2e="follow-button"]') ||
        document.querySelector('[data-e2e="user-follow"]')
    );
  }

  function explicitAccountNotFound() {
    const notFoundSelectors = [
      '[data-e2e="user-not-found"]',
      '[data-e2e="browse-user-not-found"]',
      '[class*="NotFoundContainer"]',
    ];

    for (const selector of notFoundSelectors) {
      if (document.querySelector(selector)) {
        return true;
      }
    }

    const headings = document.querySelectorAll("h1, h2, p");
    for (const heading of headings) {
      const text = (heading.textContent || "").trim().toLowerCase();
      if (!text) continue;

      if (
        text.includes("couldn't find this account") ||
        text.includes("couldnt find this account") ||
        text.includes("account not found") ||
        text.includes("user not found") ||
        text.includes("konto nicht gefunden") ||
        text.includes("nutzer nicht gefunden") ||
        text.includes("dieses konto wurde nicht gefunden")
      ) {
        return heading.offsetParent !== null;
      }
    }

    return false;
  }

  async function waitForProfile(timeoutMs = 15000) {
    const startedAt = Date.now();

    while (Date.now() - startedAt < timeoutMs) {
      if (profileLoaded()) {
        return true;
      }

      if (explicitAccountNotFound()) {
        return false;
      }

      await sleep(t("profilePoll"));
    }

    return profileLoaded();
  }

  async function findMoreButton() {
    return waitForAny(
      [
        '[data-e2e="user-more"]',
        'button[data-e2e="user-more"]',
        '[data-e2e="browse-more"]',
        'button[aria-label*="more actions" i]',
        'button[aria-label*="weitere aktionen" i]',
        'button[aria-label*="mehr" i][aria-haspopup="true"]',
      ],
      t("moreButtonTimeout")
    );
  }

  async function appendJobLog(message) { log(message); }

  function directLabel(node) {
    const aria = node.getAttribute?.("aria-label");
    if (aria) {
      return aria.trim().toLowerCase();
    }

    const inner = (node.innerText || "").trim().toLowerCase();
    if (inner && inner.length <= 40 && !inner.includes("\n")) {
      return inner;
    }

    for (const child of node.querySelectorAll("span, p, div")) {
      const childText = (child.innerText || child.textContent || "").trim().toLowerCase();
      if (childText && childText.length <= 40 && !childText.includes("\n")) {
        return childText;
      }
    }

    return "";
  }

  function getPopoverMenuItems(root) {
    if (!root) {
      return [];
    }

    const entries = [];
    const seen = new Set();
    const nodes = root.querySelectorAll(
      '[role="menuitem"], p[role="button"], div[role="button"], [tabindex="0"], button, [class*="ActionItem"], [class*="MenuItem"]'
    );

    for (const node of nodes) {
      if (!isVisible(node)) {
        continue;
      }

      const label = directLabel(node);
      if (!label || label.length > 40 || label.includes("\n")) {
        continue;
      }

      const target = getClickTarget(node);
      if (seen.has(target)) {
        continue;
      }

      seen.add(target);
      entries.push({ label, node: target });
    }

    return entries;
  }

  function clickPopoverLabel(root, labels) {
    const wanted = labels.map((entry) => entry.toLowerCase());
    const nodes = root.querySelectorAll("*");

    for (const node of nodes) {
      if (!isVisible(node)) {
        continue;
      }

      const text = (node.innerText || node.textContent || "").trim().toLowerCase();
      if (!wanted.includes(text)) {
        continue;
      }

      pressElement(getClickTarget(node));
      return true;
    }

    return false;
  }

  function findAllVisiblePopovers() {
    const popovers = [];
    const seen = new Set();
    const selectors = [
      '[data-tux-portal="true"]',
      '[class*="PopoverContainer"]',
      '[class*="DivPopover"]',
      '[class*="PopoverWrapper"]',
      '[class*="MenuContainer"]',
      '[class*="PopupContainer"]',
      '[role="menu"]',
      '[role="dialog"]',
    ];

    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        if (!isVisible(node) || seen.has(node)) {
          return;
        }
        seen.add(node);
        popovers.push(node);
      });
    }

    return popovers;
  }

  function isShareLabel(label) {
    if (!label) return false;
    return (
      label === "share" ||
      label === "teilen" ||
      label === "partager" ||
      label === "compartir" ||
      label.startsWith("share ") ||
      label.startsWith("teilen ")
    );
  }

  function isActionsLabel(label) {
    if (!label) return false;
    return label === "actions" || label === "action" || label === "aktionen" || label === "aktion";
  }

  function popoverTextHasShare(text) {
    return /\b(share|teilen|partager|compartir)\b/.test(text);
  }

  function popoverTextHasActions(text) {
    return /\b(actions|aktionen)\b/.test(text);
  }

  function isReportLabel(label) {
    if (!label) return false;
    return label === "report" || label === "melden" || label.startsWith("report ");
  }

  function isDirectProfileMenu(entries) {
    const labels = entries.map((entry) => entry.label);
    const hasBlock = labels.some((label) => isBlockLabel(label) || isUnblockLabel(label));
    const hasReport = labels.some(isReportLabel);
    const hasShare = labels.some(isShareLabel);
    const hasActions = labels.some(isActionsLabel);

    if (hasBlock) {
      return true;
    }

    if (hasReport && entries.length <= 6) {
      return true;
    }

    if (hasShare && hasActions) {
      return true;
    }

    return hasActions && entries.length >= 2;
  }

  function isNearMoreButton(popover, moreButton) {
    if (!moreButton) return false;

    const popRect = popover.getBoundingClientRect();
    const btnRect = moreButton.getBoundingClientRect();
    if (popRect.width <= 0 || popRect.height <= 0) {
      return false;
    }

    const horizontalOverlap =
      popRect.left <= btnRect.right + 120 && popRect.right >= btnRect.left - 120;
    const verticalNear =
      popRect.top >= btnRect.top - 80 && popRect.top <= btnRect.bottom + 320;

    return horizontalOverlap && verticalNear;
  }

  async function waitForMoreMenuPopover(timeoutMs = null, moreButton = null) {
    return pollUntil(
      () => findMoreMenuPopover(moreButton),
      timeoutMs ?? t("moreMenuTimeout")
    );
  }

  function findByExactTextInPopovers(texts) {
    const wanted = texts.map((entry) => entry.toLowerCase());

    for (const popover of findAllVisiblePopovers()) {
      const walker = document.createTreeWalker(popover, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();

      while (node) {
        const value = (node.textContent || "").trim().toLowerCase();
        if (wanted.includes(value)) {
          const element = node.parentElement;
          if (element && isVisible(element)) {
            const clickable = getClickTarget(element);
            if (isVisible(clickable)) {
              return clickable;
            }
          }
        }
        node = walker.nextNode();
      }
    }

    return null;
  }

  function listMoreMenuEntries() {
    const popover = findMoreMenuPopover();
    return popover ? getPopoverMenuItems(popover) : [];
  }

  function listActionsMenuEntries() {
    for (const popover of findAllVisiblePopovers()) {
      const entries = getPopoverMenuItems(popover);
      if (entries.some((entry) => isBlockLabel(entry.label) || isUnblockLabel(entry.label))) {
        return entries;
      }
      if (
        entries.some((entry) => entry.label === "report" || entry.label === "melden") &&
        !entries.some((entry) => isShareLabel(entry.label))
      ) {
        return entries;
      }
    }
    return [];
  }

  function popoverHasLabels(entries, labels) {
    const found = new Set(entries.map((entry) => entry.label));
    return labels.every((label) => found.has(label));
  }

  function findVisiblePopovers() {
    const popovers = [];
    const selectors = [
      '[data-tux-portal="true"]',
      '[class*="PopoverContainer"]',
      '[class*="DivPopover"]',
    ];

    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        if (isVisible(node)) {
          popovers.push(node);
        }
      });
    }

    return popovers;
  }

  function findMoreMenuPopover(moreButton = null) {
    const more = moreButton || document.querySelector('[data-e2e="user-more"]');
    let shareActionsFallback = null;
    let actionsFallback = null;
    let directMenuFallback = null;
    let nearButtonFallback = null;

    for (const popover of findAllVisiblePopovers()) {
      const entries = getPopoverMenuItems(popover);
      const labels = entries.map((entry) => entry.label);
      const text = (popover.innerText || "").toLowerCase();
      const hasShare = labels.some(isShareLabel) || popoverTextHasShare(text);
      const hasActions =
        labels.some((label) => isActionsLabel(label)) || popoverTextHasActions(text);
      const rect = popover.getBoundingClientRect();
      const compact = rect.height <= 500 && rect.width <= 500;
      const nearButton = isNearMoreButton(popover, more);

      if (isDirectProfileMenu(entries)) {
        if (compact) {
          return popover;
        }
        directMenuFallback = popover;
        continue;
      }

      if (hasShare && hasActions) {
        if (compact) {
          return popover;
        }
        shareActionsFallback = popover;
        continue;
      }

      if (hasActions && entries.length >= 2 && entries.length <= 10 && compact) {
        actionsFallback = popover;
        continue;
      }

      if (nearButton && entries.length >= 1 && entries.length <= 12 && compact) {
        nearButtonFallback = popover;
      }
    }

    return directMenuFallback || shareActionsFallback || actionsFallback || nearButtonFallback;
  }

  function findBlockOptionInRoot(root) {
    for (const entry of getPopoverMenuItems(root)) {
      if (isBlockLabel(entry.label)) {
        return entry.node;
      }
    }

    const nodes = root.querySelectorAll("*");
    for (const node of nodes) {
      if (!isVisible(node)) {
        continue;
      }

      const text = (node.innerText || node.textContent || "").trim().toLowerCase();
      if (isBlockLabel(text)) {
        return getClickTarget(node);
      }
    }

    return null;
  }

  async function openActionsSubmenu() {
    const popover = findMoreMenuPopover();
    if (!popover) {
      throw new Error("More-Menü nicht gefunden");
    }

    const entries = getPopoverMenuItems(popover);
    await appendJobLog(`More-Menü: ${entries.map((entry) => entry.label).join(", ") || "leer"}`);

    const clicked =
      clickPopoverLabel(popover, ["Actions", "Aktionen", "actions", "aktionen"]) ||
      (() => {
        const actionsOption = entries.find((entry) => isActionsLabel(entry.label))?.node;
        if (!actionsOption) {
          return false;
        }
        pressElement(actionsOption);
        return true;
      })();

    if (!clicked) {
      throw new Error("Actions nicht klickbar");
    }

    await appendJobLog("Actions geklickt…");

    const submenuReady = await pollUntil(() => {
      if (findBlockOption() || findUnblockOption()) {
        return true;
      }

      for (const overlay of findAllVisiblePopovers()) {
        const labels = getPopoverMenuItems(overlay).map((entry) => entry.label);
        if (
          labels.some((label) => isBlockLabel(label) || isUnblockLabel(label)) ||
          labels.includes("report") ||
          labels.includes("melden")
        ) {
          return true;
        }
      }

      return null;
    }, t("actionsSubmenuTimeout"));

    if (submenuReady) {
      return;
    }

    const debug = findAllVisiblePopovers().map((overlay) =>
      getPopoverMenuItems(overlay).map((entry) => entry.label)
    );
    await appendJobLog(`Kein Untermenü: ${JSON.stringify(debug)}`);
    throw new Error("Actions-Untermenü nicht geöffnet");
  }

  function findBlockOption() {
    const selectors = [
      '[data-e2e="block"]',
      'div[role="button"][aria-label="Block"]',
      'div[role="button"][aria-label="Block user"]',
      'div[role="button"][aria-label="Blockieren"]',
      'div[role="button"][aria-label="Nutzer blockieren"]',
      'div[role="button"][aria-label="Benutzer blockieren"]',
      'p[role="button"][aria-label="Block"]',
      'p[role="button"][aria-label="Blockieren"]',
    ];

    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (node && isVisible(node)) {
        return getClickTarget(node);
      }
    }

    for (const popover of findAllVisiblePopovers()) {
      const match = findBlockOptionInRoot(popover);
      if (match) {
        return match;
      }
    }

    return findByExactTextInPopovers(["Block", "Block user", "Blockieren", "Nutzer blockieren"]);
  }

  function findUnblockOptionInRoot(root) {
    for (const entry of getPopoverMenuItems(root)) {
      if (isUnblockLabel(entry.label)) {
        return entry.node;
      }
    }

    const nodes = root.querySelectorAll("*");
    for (const node of nodes) {
      if (!isVisible(node)) {
        continue;
      }

      const text = (node.innerText || node.textContent || "").trim().toLowerCase();
      if (isUnblockLabel(text)) {
        return getClickTarget(node);
      }
    }

    return null;
  }

  function findUnblockOption() {
    const selectors = [
      '[data-e2e="unblock"]',
      'div[role="button"][aria-label="Unblock"]',
      'div[role="button"][aria-label="Unblock user"]',
      'div[role="button"][aria-label="Entsperren"]',
      'div[role="button"][aria-label="Nutzer entsperren"]',
    ];

    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (node && isVisible(node)) {
        return getClickTarget(node);
      }
    }

    for (const popover of findAllVisiblePopovers()) {
      const match = findUnblockOptionInRoot(popover);
      if (match) {
        return match;
      }
    }

    return findByExactTextInPopovers(["Unblock", "Unblock user", "Entsperren", "Nutzer entsperren"]);
  }

  async function waitForBlockOption(timeoutMs = null) {
    return pollUntil(findBlockOption, timeoutMs ?? t("blockTimeout"));
  }

  async function waitForUnblockOption(timeoutMs = null) {
    return pollUntil(findUnblockOption, timeoutMs ?? t("unblockTimeout"));
  }

  function findConfirmButton() {
    let confirmButton = document.querySelector('button[data-e2e="block-popup-block-btn"]');
    if (confirmButton && isVisible(confirmButton)) {
      return confirmButton;
    }

    confirmButton = document.querySelector('button[class*="Button-StyledButtonBlock"]');
    if (confirmButton && isVisible(confirmButton)) {
      return confirmButton;
    }

    for (const button of document.querySelectorAll("button")) {
      if (!isVisible(button)) continue;
      if (isBlockLabel(nodeLabel(button))) {
        return button;
      }
    }

    return null;
  }

  function logMenuDebug(context) {
    const more = listMoreMenuEntries().map((entry) => entry.label);
    const actions = listActionsMenuEntries().map((entry) => entry.label);
    log(context ? `Menü (${context}):` : "Menü:", { more, actions });
  }

  async function openMoreMenu() {
    const moreButton = await findMoreButton();
    const clickTarget = getMoreButtonClickTarget(moreButton);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      closeOpenMenus();
      await sleep(t("closeMenus"));

      clickTarget.scrollIntoView({ block: "center", inline: "nearest" });
      await sleep(t("scroll"));

      if (!isVisible(clickTarget)) {
        await sleep(t("invisibleRetry"));
        continue;
      }

      pressElement(clickTarget);
      await sleep(attempt === 0 ? t("afterMoreClick") : t("afterMoreClickRetry"));

      let popover = await waitForMoreMenuPopover(null, moreButton);
      if (popover) {
        return moreButton;
      }

      if (typeof clickTarget.click === "function") {
        clickTarget.click();
        await sleep(t("afterMoreClickRetry"));
        popover = await waitForMoreMenuPopover(null, moreButton);
        if (popover) {
          return moreButton;
        }
      }
    }

    const debug = findAllVisiblePopovers().map((overlay) => ({
      labels: getPopoverMenuItems(overlay).map((entry) => entry.label),
      text: (overlay.innerText || "").slice(0, 120),
    }));
    await appendJobLog(`Popover-Debug: ${JSON.stringify(debug)}`);
    throw new Error("More-Menü-Popover nicht gefunden");
  }

  async function blockCurrentUser(username) {
    await appendJobLog(`Blockiere @${username}…`);
    await openMoreMenu();

    const moreEntries = listMoreMenuEntries();
    await appendJobLog(`More-Menü: ${moreEntries.map((entry) => entry.label).join(", ") || "leer"}`);

    const needsActionsSubmenu =
      moreEntries.some((entry) => isActionsLabel(entry.label)) &&
      !moreEntries.some(
        (entry) => isBlockLabel(entry.label) || isUnblockLabel(entry.label)
      );

    if (needsActionsSubmenu) {
      await openActionsSubmenu();
      const submenu = listActionsMenuEntries().map((entry) => entry.label);
      await appendJobLog(`Untermenü: ${submenu.join(", ") || "leer"}`);
    }

    const unblockOption = await waitForUnblockOption();
    if (unblockOption) {
      closeOpenMenus();
      throw new Error("ALREADY_BLOCKED");
    }

    const blockOption = await waitForBlockOption();
    if (!blockOption) {
      await appendJobLog("Block-Option nicht gefunden");
      closeOpenMenus();
      throw new Error("Blockieren-Option nicht gefunden");
    }

    await appendJobLog("Klicke Block…");
    pressElement(blockOption);

    let confirmButton = await pollUntil(findConfirmButton, t("confirmTimeout"));
    if (!confirmButton) {
      await sleep(t("afterBlockClick"));
      confirmButton = findConfirmButton();
    }
    if (!confirmButton) {
      throw new Error("Blockieren-Bestätigung nicht gefunden");
    }

    pressElement(confirmButton);
    await sleep(t("afterConfirmClick"));
    await appendJobLog(`@${username} blockiert`);
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === "smb-content-script-probe" && message.platform === "tiktok") {
      return { ok: true, platform: "tiktok" };
    }
    return undefined;
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;

    if (changes[FAST_MODE_KEY]) {
      fastMode = changes[FAST_MODE_KEY].newValue !== false;
    }

    if (changes[COMMENT_MODERATION_KEY]) {
      const moderate = globalThis.SocialMediaCommentModeration;
      commentModerationSettings = moderate?.parseSettings
        ? moderate.parseSettings(changes[COMMENT_MODERATION_KEY].newValue)
        : { enabled: false, terms: [] };
      if (!commentModerationSettings.enabled) {
        moderate?.clearMarks?.(document);
      } else {
        scheduleCommentScan();
      }
    }

    if (changes[BLOCK_LIST_KEY]) {
      applyBadgeUsers(tiktokUsernames(changes[BLOCK_LIST_KEY].newValue));
    }
  });

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (
        target.closest('[data-e2e="comment-icon"]') ||
        target.closest('[data-e2e="comment-count"]') ||
        target.closest('[data-e2e="browse-comment-icon"]') ||
        target.closest('[data-e2e="browse-comment-count"]') ||
        target.closest('button[aria-label*="comment" i]') ||
        target.closest('button[aria-label*="Kommentar" i]')
      ) {
        setTimeout(scheduleCommentScan, 400);
        setTimeout(scheduleCommentScan, 1200);
      }
    },
    true
  );

  const observer = new MutationObserver(() => scheduleCommentScan());
  observer.observe(document.body, { childList: true, subtree: true });

  // MutationObserver handles normal comment updates. Slow safety sweep only
  // while a comment surface exists; no scanning idle feed every two seconds.
  setInterval(() => {
    if (document.hidden) return;
    const commentsOpen = COMMENT_ROOT_SELECTORS.some((selector) => document.querySelector(selector));
    if (commentsOpen) scheduleCommentScan();
  }, 5000);
  scheduleCommentScan();

  loadBlockerSettings().then(() => {
    log("Geladen", fastMode ? "(Fast Mode)" : "");
  });
  ensureCommentModerationLoaded().then(() => {
    if (commentModerationSettings?.enabled) scheduleCommentScan();
  });
})();

(function () {
  "use strict";

  if (window.__SMB_TIKTOK_BRIDGE_LOADED__) return;
  window.__SMB_TIKTOK_BRIDGE_LOADED__ = true;

  let csrfToken = "";
  let csrfDiagnostic = null;

  function universalData() {
    try {
      const node = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      return JSON.parse(node?.textContent || "{}");
    } catch {
      return {};
    }
  }

  function pageCsrfToken() {
    const scope = universalData()?.__DEFAULT_SCOPE__;
    const token =
      scope?.["webapp.app-context"]?.csrfToken ||
      scope?.["webapp.biz-context"]?.csrfToken ||
      scope?.webapp?.["app-context"]?.csrfToken ||
      scope?.webapp?.appContext?.csrfToken ||
      "";
    return token;
  }

  function requestPageApi(action, username, csrf, timeoutMs) {
    return new Promise((resolve, reject) => {
      const requestId = "smb-tt-" + Date.now() + "-" + Math.random().toString(16).slice(2);
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMessage);
        reject(new Error("MAIN timeout"));
      }, timeoutMs);
      function onMessage(event) {
        const data = event.data;
        if (!data || data.source !== "smb-tiktok-result" || data.requestId !== requestId) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(data.result);
      }
      window.addEventListener("message", onMessage);
      window.postMessage({
        source: "smb-tiktok",
        action,
        username,
        csrfToken: csrf,
        requestId,
      }, "*");
    });
  }

  let mainReady = false;
  async function pageApiAvailable() {
    if (mainReady) return true;
    try {
      const ping = await requestPageApi("ping", "", "", 800);
      mainReady = ping?.type === "pong";
    } catch {
      mainReady = false;
    }
    return mainReady;
  }

  async function callMainWorld(action, username) {
    const csrf = csrfToken;
    if (!csrf) {
      return {
        type: "login",
        message: "TikTok-Session-CSRF fehlt" + (csrfDiagnostic ? " (" + JSON.stringify(csrfDiagnostic) + ")" : ""),
      };
    }

    if (await pageApiAvailable()) {
      try {
        const fromPage = await requestPageApi(action, username, csrf, 20000);
        if (fromPage?.type) return fromPage;
      } catch (error) {
        return { type: "error", message: error?.message || String(error) };
      }
    }

    const core = globalThis.__SMB_TIKTOK_CORE__;
    if (!core) return { type: "error", message: "TikTok-Block-Core fehlt" };
    return action === "lookup" ? core.lookup(username, csrf) : core.block(username, csrf);
  }

  async function refreshCsrf() {
    try {
      const response = await browser.runtime.sendMessage({ type: "tiktok-get-csrf" });
      csrfToken = pageCsrfToken() || response?.csrfToken || "";
      csrfDiagnostic = response?.debug || null;
    } catch {
      csrfToken = pageCsrfToken();
      csrfDiagnostic = null;
    }
  }

  browser.runtime.onMessage.addListener((message) => {
    if (!message) return undefined;
    if (message.type !== "tiktok-api-action") return undefined;

    return (async () => {
      await refreshCsrf();
      const action = message.action === "lookup" ? "lookup" : "block";
      return callMainWorld(action, String(message.username || ""));
    })();
  });

  console.log("[Social Media Toolkit/TikTok]", "ISOLATED-Bridge geladen");
})();

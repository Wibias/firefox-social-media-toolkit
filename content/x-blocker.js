(function () {
  "use strict";

  const USERNAME_PATTERN = /^[a-zA-Z0-9_]{1,15}$/;
  const BLOCK_LIST_KEY = "blockList";
  const INJECTED_ATTR = "data-smb-x-btn";
  const PROCESSED_ATTR = "data-smb-x-processed";
  const AVATAR_LINK_CLASS = "smb-x-avatar-link";
  const COMMENT_FLAG_CLASS = "smb-comment-flag";
  const COMMENT_FLAG_ATTR = "data-smb-comment-flag";
  const COMMENT_MODERATION_KEY = "commentModerationSettings";
  const TWEET_SELECTOR = '[data-testid="tweet"], article';

  const RESERVED_PATHS = new Set([
    "home", "explore", "notifications", "messages", "i", "settings", "search",
    "bookmarks", "lists", "jobs", "grok", "events", "communities", "premium",
    "tos", "privacy", "about", "help", "compose", "intent", "share", "status",
    "hashtag", "who_to_follow", "account", "oauth", "signup", "login",
    "download", "en", "de",
  ]);

  let commentScanScheduled = false;
  let scanTimer = 0;
  const pendingTweets = new Set();
  let allEntries = [];
  let xBlockedUsers = new Set();
  let blockListLoading = null;
  let commentModerationSettings = { enabled: false, terms: [] };
  let commentModerationLoading = null;

  function log(...args) {
    console.log("[Social Media Blocker/X]", ...args);
  }

  function normalizeUsername(raw) {
    if (!raw || typeof raw !== "string") return null;
    let value = raw.trim();
    if (!value) return null;
    const urlMatch = value.match(/(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]+)/i);
    if (urlMatch) value = urlMatch[1];
    value = value.replace(/^@+/, "").replace(/^\/+/, "").trim();
    if (!value || !USERNAME_PATTERN.test(value)) return null;
    if (RESERVED_PATHS.has(value.toLowerCase())) return null;
    return value.toLowerCase();
  }

  function isProfileHref(href) {
    if (!href || !href.startsWith("/")) return false;
    const segment = href.split("/").filter(Boolean)[0];
    if (!segment) return false;
    if (RESERVED_PATHS.has(segment.toLowerCase())) return false;
    return USERNAME_PATTERN.test(segment);
  }

  function usernameFromHref(href) {
    if (!href) return null;
    const match = href.match(/^\/([a-zA-Z0-9_]+)/);
    return match ? normalizeUsername(match[1]) : null;
  }

  async function getBlockList() {
    const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
    return stored[BLOCK_LIST_KEY] || [];
  }

  function currentPlatformEntries(entries) {
    return entries.filter((entry) => entry.platform === "x");
  }

  function applyBlockList(entries) {
    allEntries = Array.isArray(entries) ? entries.slice() : [];
    xBlockedUsers = new Set(
      currentPlatformEntries(allEntries)
        .map((entry) => normalizeUsername(entry.username))
        .filter(Boolean)
    );
  }

  function ensureBlockListLoaded() {
    if (!blockListLoading) {
      blockListLoading = getBlockList().then((entries) => {
        applyBlockList(entries);
        updateButtonStates();
        return allEntries;
      }).catch(() => {
        applyBlockList([]);
        updateButtonStates();
        return allEntries;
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

  function tweetText(tweet, username) {
    const textNode = tweet.querySelector?.('[data-testid="tweetText"]');
    let text = textNode ? (textNode.textContent || "").trim() : "";
    if (!text) {
      const chunks = [];
      for (const node of tweet.querySelectorAll?.("span, div") || []) {
        const value = (node.textContent || "").trim();
        if (!value || value.length > 1000) continue;
        if (node.querySelector?.("." + COMMENT_FLAG_CLASS)) continue;
        const ownText = Array.from(node.childNodes || [])
          .filter((child) => child.nodeType === 3)
          .map((child) => child.nodeValue || "")
          .join(" ")
          .trim();
        chunks.push(ownText || value);
      }
      text = chunks.join(" ");
    }
    if (username) text = text.replace(new RegExp("@" + username.replace(/[.*+?^()|[\]{}]/g, "\\$&") + "\\b", "i"), " ");
    return text.replace(/\s+/g, " ").trim();
  }

  function processCommentModeration(tweet, username) {
    const moderate = globalThis.SocialMediaCommentModeration;
    if (!tweet || !moderate?.markElement) return;
    if (!commentModerationSettings?.enabled) {
      moderate.unmarkElement?.(tweet);
      return;
    }
    let result = null;
    try {
      const text = tweetText(tweet, username);
      result = text ? moderate.classify(text, commentModerationSettings) : null;
    } catch { result = null; }
    if (!result) {
      moderate.unmarkElement?.(tweet);
      return;
    }
    const textNode = tweet.querySelector?.('[data-testid="tweetText"]');
    moderate.markElement(tweet, result, textNode?.parentElement || tweet);
  }

  async function getXBlockList() {
    await ensureBlockListLoaded();
    return Array.from(xBlockedUsers);
  }

  async function mutateList(rawUsername, operation) {
    const username = normalizeUsername(rawUsername);
    if (!username) return Array.from(xBlockedUsers);
    const entries = await browser.runtime.sendMessage({ type: "block-list-mutate", platform: "x", username, operation });
    if (!Array.isArray(entries)) throw new Error("Block list mutation failed");
    applyBlockList(entries); return Array.from(xBlockedUsers);
  }
  async function addToBlockList(username) { return mutateList(username, "add"); }
  async function removeFromBlockList(username) { return mutateList(username, "remove"); }

  function refreshButtonState(button, username) {
    const inList = xBlockedUsers.has(username);
    button.textContent = inList ? "\u2713" : "+";
    button.classList.toggle("smb-x-added", inList);
    button.title = inList ? "Aus Blockliste entfernen" : "Zur Blockliste hinzufügen";
  }

  function updateButtonStates() {
    document.querySelectorAll(`[${INJECTED_ATTR}]`).forEach((button) => {
      const username = normalizeUsername(button.getAttribute(INJECTED_ATTR) || "");
      if (username) refreshButtonState(button, username);
    });
  }

  function createCommentButton(username) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "smb-x-add-btn";
    button.setAttribute(INJECTED_ATTR, username);
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const list = await getXBlockList();
      if (list.includes(username)) {
        await removeFromBlockList(username);
      } else {
        await addToBlockList(username);
      }
      await refreshButtonState(button, username);
    });
    refreshButtonState(button, username);
    return button;
  }

  function findProfileLinks(root) {
    if (!root) return [];
    const links = [];
    const seen = new Set();
    for (const link of root.querySelectorAll('a[href^="/"][role="link"], a[href^="/"]')) {
      const href = link.getAttribute("href") || "";
      if (!isProfileHref(href)) continue;
      const username = usernameFromHref(href);
      if (!username || seen.has(username)) continue;
      seen.add(username);
      links.push(link);
    }
    return links;
  }

  function findUsernameLinkInTweet(tweet) {
    const links = findProfileLinks(tweet);
    if (!links.length) return null;

    const authorCell = tweet.querySelector('[data-testid="User-Name"]');
    if (authorCell) {
      for (const link of authorCell.querySelectorAll('a[href^="/"]')) {
        const href = link.getAttribute("href") || "";
        if (isProfileHref(href)) {
          const username = usernameFromHref(href);
          if (username) return { link, username };
        }
      }
    }

    for (const link of links) {
      const username = usernameFromHref(link.getAttribute("href") || "");
      if (username) return { link, username };
    }
    return null;
  }

  function findAuthorUsername(tweet) {
    const found = findUsernameLinkInTweet(tweet);
    return found ? found.username : null;
  }

  function mountBlockButton(tweet, username) {
    if (tweet.querySelector(`[${INJECTED_ATTR}]`)) return;

    const button = createCommentButton(username);

    const avatar = tweet.querySelector('[data-testid="Tweet-User-Avatar"]');
    if (avatar) {
      const avatarLink = avatar.closest('a[href^="/"]');
      if (avatarLink) avatarLink.classList.add(AVATAR_LINK_CLASS);
      const preferredColumn = avatarLink ? avatarLink.parentElement : avatar.parentElement;
      if (preferredColumn && preferredColumn.isConnected) {
        const reference = avatarLink || avatar;
        if (reference && reference.parentElement === preferredColumn) {
          preferredColumn.insertBefore(button, reference.nextSibling);
          if (button.closest("a")) button.remove();
          else return;
        }
      }
    }

    const usernameLink = findUsernameLinkInTweet(tweet)?.link;
    let anchor = null;
    if (usernameLink) {
      anchor = usernameLink.closest('[data-testid="User-Name"]') || usernameLink.parentElement;
    }
    if (!anchor) {
      const header = tweet.querySelector('[data-testid="User-Name"]');
      if (header) anchor = header;
    }

    if (anchor) {
      anchor.appendChild(button);
    } else {
      const nameContainer =
        tweet.querySelector('[data-testid="User-Name"]') || tweet.querySelector('[dir="auto"] span');
      if (nameContainer) nameContainer.appendChild(button);
      else tweet.appendChild(button);
    }
    if (button.closest("a")) button.remove();
  }

  function badgeBlocksAvatarLink(button) {
    if (!button || !button.isConnected || button.closest("a")) return true;
    if (typeof button.getBoundingClientRect !== "function") return false;
    const rect = button.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const tweet = button.closest("article") || button.closest('[data-testid="tweet"]');
    if (!tweet) return false;
    const authorCell = tweet.querySelector('[data-testid="User-Name"]');
    if (authorCell && authorCell.getBoundingClientRect().width > 0 && authorCell.getBoundingClientRect().height > 0) {
      return false;
    }
    for (const link of tweet.querySelectorAll('a[href^="/"]')) {
      if (link.contains(button)) return true;
      const linkRect = link.getBoundingClientRect();
      if (!linkRect.width || !linkRect.height) continue;
      const overlaps =
        rect.left < linkRect.right &&
        rect.right > linkRect.left &&
        rect.top < linkRect.bottom &&
        rect.bottom > linkRect.top;
      const points = overlaps
        ? [
            [rect.left + rect.width / 2, rect.top + rect.height / 2],
            [rect.left + 1, rect.top + 1],
            [rect.right - 1, rect.top + 1],
            [rect.left + 1, rect.bottom - 1],
            [rect.right - 1, rect.bottom - 1],
          ]
        : [
            [linkRect.left + linkRect.width / 2, linkRect.top + linkRect.height / 2],
          ];
      for (const [x, y] of points) {
        if (x < linkRect.left || x > linkRect.right || y < linkRect.top || y > linkRect.bottom) continue;
        const stack = document.elementsFromPoint(x, y);
        if (stack[0] === button) return true;
      }
    }
    return false;
  }

  function pruneBlockingBadges() {
    for (const button of document.querySelectorAll(`[${INJECTED_ATTR}]`)) {
      if (badgeBlocksAvatarLink(button)) button.remove();
    }
  }

  function processTweet(tweet) {
    const alreadyProcessed = tweet.hasAttribute(PROCESSED_ATTR);
    const username = findAuthorUsername(tweet);
    if (!username) return;
    if (!alreadyProcessed) {
      mountBlockButton(tweet, username);
      tweet.setAttribute(PROCESSED_ATTR, "1");
    }
    const mounted = tweet.querySelector(`[${INJECTED_ATTR}]`);
    if (mounted && badgeBlocksAvatarLink(mounted)) mounted.remove();
    processCommentModeration(tweet, username);
  }

  function scanTweets(root = document) {
    const tweets = [];
    if (root.matches?.(TWEET_SELECTOR)) tweets.push(root);
    for (const tweet of root.querySelectorAll?.(TWEET_SELECTOR) || []) tweets.push(tweet);
    for (const tweet of tweets) processTweet(tweet);
    pruneBlockingBadges();
  }

  function scheduleCommentScan(delay = 100) {
    if (commentScanScheduled) return;
    commentScanScheduled = true;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      commentScanScheduled = false;
      scanTimer = 0;
      const roots = Array.from(pendingTweets);
      pendingTweets.clear();
      for (const root of roots) {
        if (root.isConnected) scanTweets(root);
      }
      pruneBlockingBadges();
    }, delay);
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[BLOCK_LIST_KEY]) {
      applyBlockList(changes[BLOCK_LIST_KEY].newValue || []);
      updateButtonStates();
    }
    if (changes[COMMENT_MODERATION_KEY]) {
      const moderate = globalThis.SocialMediaCommentModeration;
      commentModerationSettings = moderate?.parseSettings
        ? moderate.parseSettings(changes[COMMENT_MODERATION_KEY].newValue)
        : { enabled: false, terms: [] };
      if (!commentModerationSettings.enabled) {
        moderate?.clearMarks?.(document);
      } else {
        scanTweets();
      }
    }
  });

  document.addEventListener(
    "click",
    () => {
      scheduleCommentScan(300);
    },
    true
  );

  let pruneFrame = 0;
  document.addEventListener(
    "scroll",
    () => {
      if (pruneFrame) return;
      pruneFrame = requestAnimationFrame(() => {
        pruneFrame = 0;
        pruneBlockingBadges();
      });
    },
    true
  );

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.(`[${INJECTED_ATTR}]`)) continue;
        if (node.matches?.(TWEET_SELECTOR)) pendingTweets.add(node);
        for (const tweet of node.querySelectorAll?.(TWEET_SELECTOR) || []) {
          pendingTweets.add(tweet);
        }
      }
    }
    if (pendingTweets.size) scheduleCommentScan(100);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  ensureBlockListLoaded();
  ensureCommentModerationLoaded().then(() => {
    if (commentModerationSettings?.enabled) scanTweets();
  });
  scanTweets();
  const X_BEARER =
    "Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

  function result(type, message, extra) {
    return Object.assign({ type, message }, extra || {});
  }

  function csrfFromPage() {
    return document.cookie.match(/(?:^|; )ct0=([^;]+)/)?.[1] || "";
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

  function xErrorCode(parsed) {
    return Number(parsed?.json?.errors?.[0]?.code || 0);
  }

  function xHeaders(includeContentType) {
    const csrf = csrfFromPage();
    const headers = {
      authorization: X_BEARER,
      "x-csrf-token": csrf,
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-active-user": "yes",
      "x-twitter-client-language": "en",
      Accept: "*/*",
    };
    if (includeContentType !== false) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
    return headers;
  }

  async function pageBlockUser(username, userId) {
    const csrf = csrfFromPage();
    if (!csrf) return result("login", "Kein X-CSRF-Token auf der Seite");

    const body = new URLSearchParams();
    if (userId) body.set("user_id", String(userId));
    else body.set("screen_name", username);

    const response = await fetch("/i/api/1.1/blocks/create.json", {
      method: "POST",
      credentials: "include",
      headers: xHeaders(true),
      body: body.toString(),
    });
    const parsed = await parseJsonSafe(response);
    const code = xErrorCode(parsed);

    if (response.status === 429 || code === 88) {
      return result("rateLimited", "X Rate-Limit", { retryAfterMs: 45000 });
    }
    if (response.status === 401 || response.status === 403 || code === 32 || code === 89) {
      return result("login", "X-Session ungueltig (HTTP " + response.status + ")");
    }
    if (response.ok) {
      return result("blocked", "@" + username + " blockiert");
    }
    if (response.status === 404 || code === 50 || code === 63) {
      return result("skipped", "@" + username + " nicht gefunden");
    }
    return result(
      "error",
      "@" +
        username +
        ": HTTP " +
        response.status +
        (parsed.json?.errors?.[0]?.message ? " " + parsed.json.errors[0].message : "")
    );
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === "smb-content-script-probe" && message.platform === "x") {
      return { ok: true, platform: "x" };
    }
    if (!message || !message.username) return undefined;

    if (message.type === "x-api-block") {
      return pageBlockUser(String(message.username), message.userId);
    }

    if (message.type === "x-api-action") {
      if (message.action === "block") {
        return pageBlockUser(String(message.username), message.userId);
      }
      if (message.action === "lookup") {
        return result("ok", "Lookup uebersprungen", { userId: null, alreadyBlocked: false });
      }
      return result("error", "Unbekannte X-API Aktion: " + String(message.action || ""));
    }

    return undefined;
  });

  log("Geladen (Sammelmodus + API)");
})();

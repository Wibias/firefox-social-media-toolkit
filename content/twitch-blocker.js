(function () {
  "use strict";

  const CONTENT_SCRIPT_REVISION = 1;
  const READY_ATTR = "data-smb-twitch-ready";
  const BLOCK_LIST_KEY = "blockList";
  const INJECTED_ATTR = "data-smb-twitch-btn";
  const PROCESSED_ATTR = "data-smb-twitch-processed";
  const MESSAGE_SELECTOR = [
    '[data-a-target="chat-line-message"]',
    ".chat-line__message",
    "[data-test-selector='chat-line-message']",
  ].join(", ");
  const USERNAME_SELECTOR = [
    '[data-a-target="chat-message-username"]',
    ".chat-author__display-name",
    ".chat-line__username",
  ].join(", ");
  const USERNAME_PATTERN = /^[a-z0-9_]{1,25}$/i;

  if (globalThis.__SMB_TWITCH_BLOCKER__ === CONTENT_SCRIPT_REVISION) return;
  if (typeof globalThis.__SMB_TWITCH_TEARDOWN__ === "function") {
    globalThis.__SMB_TWITCH_TEARDOWN__();
  }

  let allEntries = [];
  let twitchUsers = new Set();
  let blockListLoading = null;
  let scanTimer = 0;
  const pendingMessages = new Set();

  function log(...args) {
    console.log("[Social Media Toolkit/Twitch]", ...args);
  }

  function normalizeUsername(raw) {
    if (!raw || typeof raw !== "string") return null;
    let value = raw.trim();
    if (!value) return null;
    const urlMatch = value.match(/(?:^|\/)(?:@)?([a-z0-9_]{1,25})(?:[/?#]|$)/i);
    if (/^(?:https?:)?\/\//i.test(value) && urlMatch) value = urlMatch[1];
    value = value.replace(/^@+/, "").replace(/^\/+|\/+$/g, "").trim();
    if (!USERNAME_PATTERN.test(value)) return null;
    return value.toLowerCase();
  }

  async function getBlockList() {
    const stored = await browser.storage.local.get(BLOCK_LIST_KEY);
    return stored[BLOCK_LIST_KEY] || [];
  }

  function applyBlockList(entries) {
    allEntries = Array.isArray(entries) ? entries.slice() : [];
    twitchUsers = new Set(
      allEntries
        .filter((entry) => entry && entry.platform === "twitch")
        .map((entry) => normalizeUsername(entry.username))
        .filter(Boolean)
    );
  }

  function ensureBlockListLoaded() {
    if (!blockListLoading) {
      blockListLoading = getBlockList()
        .then((entries) => {
          applyBlockList(entries);
          updateButtonStates();
          return allEntries;
        })
        .catch(() => {
          applyBlockList([]);
          updateButtonStates();
          return allEntries;
        });
    }
    return blockListLoading;
  }

  async function mutateList(rawUsername, operation) {
    const username = normalizeUsername(rawUsername);
    if (!username) return Array.from(twitchUsers);
    const entries = await browser.runtime.sendMessage({ type: "block-list-mutate", platform: "twitch", username, operation });
    if (!Array.isArray(entries)) throw new Error("Block list mutation failed");
    applyBlockList(entries); return Array.from(twitchUsers);
  }
  async function addToBlockList(username) { return mutateList(username, "add"); }
  async function removeFromBlockList(username) { return mutateList(username, "remove"); }

  function refreshButtonState(button, username) {
    const inList = twitchUsers.has(username);
    button.textContent = inList ? "\u2713" : "+";
    button.classList.toggle("smb-twitch-added", inList);
    button.title = inList
      ? "@" + username + " aus der Blockliste entfernen"
      : "@" + username + " zur Blockliste hinzuf\u00FCgen";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(inList));
  }

  function updateButtonStates() {
    document.querySelectorAll("[" + INJECTED_ATTR + "]").forEach((button) => {
      const username = normalizeUsername(button.getAttribute(INJECTED_ATTR) || "");
      if (username) refreshButtonState(button, username);
    });
  }

  function createButton(username) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "smb-twitch-add-btn";
    button.setAttribute(INJECTED_ATTR, username);
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await ensureBlockListLoaded();
      if (twitchUsers.has(username)) await removeFromBlockList(username);
      else await addToBlockList(username);
      updateButtonStates();
    });
    refreshButtonState(button, username);
    return button;
  }

  function usernameNodeFor(root) {
    const nodes = Array.from(root.querySelectorAll(USERNAME_SELECTOR));
    if (!nodes.length) return null;
    // Reply headers may contain another name; the author carries data-a-user.
    return nodes.find((node) => node.hasAttribute("data-a-user")) || nodes[0];
  }

  function loginFromMessage(root) {
    const usernameNode = usernameNodeFor(root);
    const candidates = [
      root.getAttribute("data-a-user"),
      root.getAttribute("data-user"),
    ];

    const userAttrNode = root.querySelector("[data-a-user]");
    if (userAttrNode) candidates.push(userAttrNode.getAttribute("data-a-user"));

    if (usernameNode) {
      candidates.push(
        usernameNode.getAttribute("data-a-user"),
        usernameNode.getAttribute("data-user")
      );
      const link = usernameNode.closest("a[href]");
      if (link) candidates.push(link.getAttribute("href"));
    }

    for (const candidate of candidates) {
      const username = normalizeUsername(candidate);
      if (username) return username;
    }

    // Display names may differ from the login. Only use the visible text when
    // it is still a valid login, so a renamed account is never guessed wrongly.
    if (usernameNode) {
      const username = normalizeUsername(usernameNode.textContent);
      if (username) return username;
    }
    return null;
  }

  function processMessage(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.hasAttribute(PROCESSED_ATTR)) {
      // Twitch re-renders chat rows in place. Keep a mounted button, but allow
      // a fresh mount when the previous node was replaced.
      if (root.querySelector("[" + INJECTED_ATTR + "]")) return;
      root.removeAttribute(PROCESSED_ATTR);
    }

    const username = loginFromMessage(root);
    if (!username) return;
    const usernameNode = usernameNodeFor(root);
    if (!usernameNode) return;

    usernameNode.insertAdjacentElement("afterend", createButton(username));
    root.setAttribute(PROCESSED_ATTR, "1");
  }

  function collectMessages(root, out) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches?.(MESSAGE_SELECTOR)) out.add(root);
    for (const message of root.querySelectorAll?.(MESSAGE_SELECTOR) || []) out.add(message);
  }

  function scheduleScan(delay = 120) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      const messages = Array.from(pendingMessages);
      pendingMessages.clear();
      for (const message of messages) {
        if (message.isConnected) processMessage(message);
      }
    }, delay);
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        collectMessages(node, pendingMessages);
      }
    }
    if (pendingMessages.size) scheduleScan();
  });

  observer.observe(document.body || document.documentElement, { childList: true, subtree: true });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[BLOCK_LIST_KEY]) return;
    applyBlockList(changes[BLOCK_LIST_KEY].newValue || []);
    updateButtonStates();
  });

  const runtimeMessageListener = (message) => {
    if (message?.type === "smb-content-script-probe" && message.platform === "twitch") {
      return { ok: true, platform: "twitch" };
    }
    return undefined;
  };
  browser.runtime.onMessage.addListener(runtimeMessageListener);

  globalThis.__SMB_TWITCH_TEARDOWN__ = () => {
    observer.disconnect();
    clearTimeout(scanTimer);
    scanTimer = 0;
    pendingMessages.clear();
    browser.runtime.onMessage.removeListener?.(runtimeMessageListener);
    document.querySelectorAll("[" + INJECTED_ATTR + "]").forEach((button) => button.remove());
    document.querySelectorAll("[" + PROCESSED_ATTR + "]").forEach((message) =>
      message.removeAttribute(PROCESSED_ATTR)
    );
    document.documentElement?.removeAttribute?.(READY_ATTR);
  };

  ensureBlockListLoaded();
  collectMessages(document.body || document.documentElement, pendingMessages);
  if (pendingMessages.size) scheduleScan(0);
  document.documentElement?.setAttribute?.(READY_ATTR, String(CONTENT_SCRIPT_REVISION));
  globalThis.__SMB_TWITCH_BLOCKER__ = CONTENT_SCRIPT_REVISION;

  log("Geladen (Chat-Sammelmodus)");
})();

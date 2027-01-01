(function () {
  "use strict";

  if (globalThis.__SMB_IG_MANUAL_V1__) return;
  globalThis.__SMB_IG_MANUAL_V1__ = true;

  const CLICKABLE_SELECTOR = [
    "button",
    '[role="button"]',
    '[role="menuitem"]',
    "a[href]",
    "div[tabindex]",
    "span[tabindex]",
  ].join(", ");

  const MENU_ROOT_SELECTOR = [
    'div[role="dialog"]',
    'div[role="menu"]',
    'ul[role="menu"]',
    'div[role="listbox"]',
  ].join(", ");

  const OPTIONS_BUTTON_SELECTORS = [
    'button[aria-label="Options"]',
    'button[aria-label="Optionen"]',
    '[role="button"][aria-label="Options"]',
    '[role="button"][aria-label="Optionen"]',
    'button[aria-label="More options"]',
    'button[aria-label="Mehr Optionen"]',
    'svg[aria-label="Options"]',
    'svg[aria-label="Optionen"]',
  ].join(", ");

  const PROFILE_READY_SELECTORS = [
    "main header",
    "header section img",
    'button[aria-label="Options"]',
    'button[aria-label="Optionen"]',
    'button[aria-label="Unblock"]',
  ].join(", ");

  const OPTIONS_LABELS = new Set(["options", "optionen", "more options", "mehr optionen"]);
  const BLOCK_LABELS = new Set([
    "block",
    "blockieren",
    "block user",
    "block account",
    "nutzer blockieren",
    "account blockieren",
  ]);
  const UNBLOCK_LABELS = new Set([
    "unblock",
    "entsperren",
    "blockierung aufheben",
    "entblocken",
  ]);
  const CANCEL_LABELS = new Set(["cancel", "abbrechen", "zurück", "zurueck"]);

  const MISSING_PROFILE = /\b(?:page|account|profile|user)\s+(?:isn'?t available|(?:is )?not available|doesn'?t exist|does not exist|not found|is unavailable)\b/;
  const MISSING_PROFILE_DE = /\b(?:seite|konto|account|profil|benutzer)\s+(?:existiert nicht|(?:ist )?(?:derzeit |aktuell |leider )?nicht (?:mehr )?verf(?:ü|ue)gbar|wurde nicht gefunden)\b/;
  const MISSING_NOTICE = /^(?:not available|doesn'?t exist|does not exist|nicht verf(?:ü|ue)gbar|existiert nicht)[.!]?$/m;

  const LOGIN_MARKERS = ["log in", "einloggen", "anmelden"];

  const timings = {
    stepFast: 35,
    stepSlow: 120,
    fastPhaseMs: 1500,
    profileTimeout: 15000,
    menuTimeout: 4000,
    confirmTimeout: 4000,
    verifyTimeout: 5000,
    menuAttempts: 2,
    confirmAttempts: 2,
  };

  function result(type, message, extra) {
    return Object.assign({ type, message }, extra || {});
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function log(...args) {
    console.log("[Instagram Manual Block]", ...args);
  }

  function nodeText(node) {
    if (!node) return "";
    const raw = node.innerText != null ? node.innerText : node.textContent;
    return String(raw || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  // The tab may still be on the previous profile right after a navigation. Clicking
  // there would block the wrong account, so callers wait for the right URL instead.
  function pageHandle() {
    try {
      return String(location.pathname || "").split("/").filter(Boolean)[0]?.toLowerCase() || "";
    } catch {
      return "";
    }
  }

  // Poll tightly while the page warms up, then back off to stay cheap on slow loads.
  function pollDelay(startedAt) {
    return Date.now() - startedAt < timings.fastPhaseMs ? timings.stepFast : timings.stepSlow;
  }

  function clickablesIn(root) {
    if (!root?.querySelectorAll) return [];
    return Array.from(root.querySelectorAll(CLICKABLE_SELECTOR));
  }

  function rectOf(node) {
    try {
      const rect = node.getBoundingClientRect?.();
      if (rect && (rect.width || rect.height)) return rect;
    } catch {}
    return { left: 0, top: 0, width: node?.offsetWidth || 0, height: node?.offsetHeight || 0 };
  }

  function isVisible(node) {
    if (!node) return false;
    const rect = rectOf(node);
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  }

  function clickTargetFor(node) {
    if (!node) return null;
    return (
      node.closest?.('button, [role="button"], [role="menuitem"], a[href]') || node
    );
  }

  function descendantCount(node) {
    if (!node?.querySelectorAll) return 0;
    return node.querySelectorAll("*").length;
  }

  // Menu items are usually a role=button wrapper around a text span. Matching on the
  // wrapper's full text keeps containers (which hold every item) from qualifying.
  function entriesIn(root) {
    const entries = [];
    for (const node of clickablesIn(root)) {
      if (!isVisible(node)) continue;
      const label = nodeText(node);
      if (!label || label.length > 40) continue;
      entries.push({ node, label, target: clickTargetFor(node), size: descendantCount(node) });
    }
    return entries;
  }

  function pickEntry(entries, labels) {
    const matches = entries.filter((entry) => labels.has(entry.label));
    if (!matches.length) return null;
    matches.sort((a, b) => a.size - b.size);
    return matches[0];
  }

  function visibleRoots(selector) {
    const roots = [];
    try {
      for (const node of document.querySelectorAll(selector)) {
        if (isVisible(node)) roots.push(node);
      }
    } catch {}
    return roots;
  }

  function findOptionsButton() {
    for (const node of visibleRoots(OPTIONS_BUTTON_SELECTORS)) {
      return clickTargetFor(node) || node;
    }
    for (const node of clickablesIn(document.body)) {
      if (!isVisible(node)) continue;
      const aria = String(node.getAttribute?.("aria-label") || "").trim().toLowerCase();
      if (OPTIONS_LABELS.has(aria)) return clickTargetFor(node) || node;
    }
    return null;
  }

  function findMenu() {
    let seen = [];
    for (const root of visibleRoots(MENU_ROOT_SELECTOR)) {
      const entries = entriesIn(root);
      if (!entries.length) continue;
      const block = pickEntry(entries, BLOCK_LABELS);
      const unblock = pickEntry(entries, UNBLOCK_LABELS);
      if (!block && !unblock) continue;
      seen = entries.map((entry) => entry.label);
      return { block, unblock, labels: seen };
    }
    return null;
  }

  function findConfirmBlock() {
    for (const dialog of visibleRoots(MENU_ROOT_SELECTOR)) {
      const entries = entriesIn(dialog);
      const block = pickEntry(entries, BLOCK_LABELS);
      if (!block) continue;
      const text = nodeText(dialog);
      // The options menu lists actions; only the confirmation sheet asks a question.
      const asksConfirmation =
        text.includes("?") ||
        text.includes("won't be able") ||
        text.includes("block this account") ||
        text.includes("account blockieren") ||
        text.includes("kannst");
      if (asksConfirmation) return block;
    }
    return null;
  }

  function blockedStateVisible() {
    return visibleRoots('main header, [role="main"] header').some(header =>
      Boolean(pickEntry(entriesIn(header), UNBLOCK_LABELS)));
  }

  const rateLimit = result("rateLimited", "Instagram-Limit im Profil angezeigt");

  function checkRateLimit() {
    const notices = visibleRoots(MENU_ROOT_SELECTOR + ', [role="alert"], [role="status"], h1, h2, h3');
    for (const node of notices) {
      const text = nodeText(node);
      if (/try again later|please wait a few minutes|we (?:restrict|limit) how often|too many requests|try again in a few minutes|limit erreicht|später (?:noch einmal |erneut |nochmal )?versuchen|versuch(?:e)? es (?:bitte )?später|wir (?:beschränken|schränken ein|begrenzen),? wie oft|warte (?:bitte )?ein paar minuten/.test(text)) {
        throw rateLimit;
      }
    }
  }

  function pageMarkerText() {
    const parts = [];
    try {
      for (const node of document.querySelectorAll("h1, h2, h3, p")) {
        const text = nodeText(node);
        if (text) parts.push(text);
      }
    } catch {}
    return parts.join(" | ");
  }

  function looksLikeNotFound() {
    // Error pages also use plain divs and spans. Never interpret a loaded
    // profile's bio or captions as a missing account.
    if (document.querySelector(PROFILE_READY_SELECTORS)) return false;
    const root = document.querySelector('main, [role="main"]') || document.body;
    const lines = (root?.innerText || "").toLowerCase().replace(/[’‘]/g, "'");
    const text = lines.replace(/\s+/g, " ");
    return MISSING_PROFILE.test(text) || MISSING_PROFILE_DE.test(text) ||
      MISSING_NOTICE.test(lines.trim()) || text.includes("the link you followed may be broken");
  }

  function looksLikeLoginWall() {
    if (String(location.pathname || "").startsWith("/accounts/login")) return true;
    const text = pageMarkerText();
    return LOGIN_MARKERS.some((marker) => text.includes(marker));
  }

  async function waitForProfile() {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timings.profileTimeout) {
      checkRateLimit();
      if (looksLikeLoginWall()) return "login";
      if (looksLikeNotFound()) return "missing";
      let ready = false;
      try {
        ready = Boolean(document.querySelector(PROFILE_READY_SELECTORS));
      } catch {}
      if (ready) return "ready";
      await sleep(pollDelay(startedAt));
    }
    if (looksLikeLoginWall()) return "login";
    if (looksLikeNotFound()) return "missing";
    return "timeout";
  }

  function pressElement(element) {
    if (!element) return false;
    try {
      element.scrollIntoView?.({ block: "center", inline: "nearest" });
    } catch {}

    const rect = rectOf(element);
    const clientX = Math.round(rect.left + Math.max(rect.width / 2, 1));
    const clientY = Math.round(rect.top + Math.max(rect.height / 2, 1));
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX,
      clientY,
      button: 0,
      buttons: 1,
    };

    const fire = (name, PointerCtor, MouseCtor) => {
      let event = null;
      try {
        event = new PointerCtor(name, { ...base, pointerType: "mouse" });
      } catch {
        try {
          event = new MouseCtor(name, base);
        } catch {
          event = null;
        }
      }
      if (!event) return;
      try {
        element.dispatchEvent(event);
      } catch {}
    };

    fire("pointerdown", PointerEvent, MouseEvent);
    fire("mousedown", MouseEvent, MouseEvent);
    fire("pointerup", PointerEvent, MouseEvent);
    fire("mouseup", MouseEvent, MouseEvent);
    fire("click", MouseEvent, MouseEvent);
    return true;
  }

  async function openOptionsMenu() {
    for (let attempt = 0; attempt < timings.menuAttempts; attempt += 1) {
      const button = findOptionsButton();
      if (!button) {
        await sleep(timings.stepFast);
        continue;
      }

      pressElement(button);
      const opened = await waitFor(findMenu, timings.menuTimeout);
      if (opened) return opened;

      try {
        button.click();
      } catch {}
      const retried = await waitFor(findMenu, timings.menuTimeout);
      if (retried) return retried;

      await sleep(timings.stepFast * 3);
    }
    return null;
  }

  function closeOpenMenus() {
    for (const root of visibleRoots(MENU_ROOT_SELECTOR)) {
      const cancel = pickEntry(entriesIn(root), CANCEL_LABELS);
      if (cancel?.target) pressElement(cancel.target);
    }
  }

  async function waitFor(getValue, timeoutMs) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      checkRateLimit();
      const value = getValue();
      if (value) return value;
      await sleep(pollDelay(startedAt));
    }
    checkRateLimit();
    return getValue() || null;
  }

  async function blockCurrentProfile(rawUsername) {
    try {
      return await attemptBlock(rawUsername);
    } catch (error) {
      if (error === rateLimit) return rateLimit;
      throw error;
    }
  }

  async function attemptBlock(rawUsername) {
    const handle = String(rawUsername || "").replace(/^@+/, "").trim().toLowerCase();
    if (!handle) return result("skipped", "Leerer Username");

    if (looksLikeLoginWall()) return result("login", "Instagram-Login erforderlich (manueller Modus)");

    const current = pageHandle();
    if (current !== handle) {
      return result(
        "notReady",
        "Instagram-Tab ist noch auf @" + (current || "?") + " statt @" + handle
      );
    }

    const profileState = await waitForProfile();
    if (pageHandle() !== handle) return result("error", "Profil gewechselt");
    if (profileState === "login") return result("login", "Instagram-Login erforderlich (manueller Modus)");
    if (profileState === "missing") return result("skipped", "@" + handle + " nicht gefunden");
    if (profileState !== "ready") {
      return result("error", "@" + handle + ": Profilseite nicht geladen (manueller Modus)");
    }

    if (blockedStateVisible()) {
      return result("alreadyBlocked", "@" + handle + " war bereits blockiert");
    }

    const menu = await openOptionsMenu();
    if (pageHandle() !== handle) return result("error", "Profil gewechselt");
    if (!menu) {
      return result(
        "error",
        "@" + handle + ": Instagram-Menü (\"...\") ließ sich nicht öffnen (manueller Modus)"
      );
    }

    if (menu.unblock) {
      closeOpenMenus();
      return result("alreadyBlocked", "@" + handle + " war bereits blockiert");
    }
    if (!menu.block?.target) {
      closeOpenMenus();
      return result(
        "error",
        "@" + handle + ": Blockieren-Eintrag fehlt (Menue: " + menu.labels.join(", ") + ")"
      );
    }

    let confirm = null;
    for (let attempt = 0; attempt < timings.confirmAttempts; attempt += 1) {
      pressElement(menu.block.target);
      confirm = await waitFor(findConfirmBlock, timings.confirmTimeout);
      if (confirm) break;
      const alreadyDone = await waitFor(blockedStateVisible, 2000);
      if (pageHandle() !== handle) return result("error", "Profil gewechselt");
      if (alreadyDone) return result("blocked", "@" + handle + " blockiert");
    }

    if (!confirm?.target) {
      return result(
        "error",
        "@" + handle + ": Blockieren-Bestätigung nicht gefunden (Menü: " + menu.labels.join(", ") + ")"
      );
    }

    if (pageHandle() !== handle) return result("error", "Profil gewechselt");
    pressElement(confirm.target);
    const verified = await waitFor(blockedStateVisible, timings.verifyTimeout);
    if (!verified || pageHandle() !== handle) {
      return result("error", "@" + handle + ": Blockierung nicht bestätigt");
    }
    return result("blocked", "@" + handle + " blockiert");
  }

  browser.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "instagram-manual-action") return undefined;
    if (message.action !== "block") {
      return result("error", "Unbekannte Instagram-Manual-Aktion: " + String(message.action || ""));
    }
    return blockCurrentProfile(message.username);
  });

  globalThis.__SMB_IG_MANUAL__ = {
    labels: { BLOCK_LABELS, UNBLOCK_LABELS, CANCEL_LABELS, OPTIONS_LABELS },
    timings,
    nodeText,
    pickEntry,
    entriesIn,
    findMenu,
    findConfirmBlock,
    findOptionsButton,
    blockedStateVisible,
    pageHandle,
    looksLikeNotFound,
    looksLikeLoginWall,
    blockCurrentProfile,
  };

  log("Geladen (manueller Modus via Menü-Klicks)");
})();
void 0;

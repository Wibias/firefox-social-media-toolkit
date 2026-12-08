(function () {
  "use strict";

  const ORIGINS = {
    instagram: ["*://*.instagram.com/*", "*://instagram.com/*"],
    x: ["*://*.x.com/*", "*://x.com/*", "*://*.twitter.com/*", "*://twitter.com/*"],
    tiktok: ["*://*.tiktok.com/*", "*://tiktok.com/*"],
    twitch: ["*://*.twitch.tv/*", "*://twitch.tv/*"],
  };

  const TAB_PATTERNS = {
    instagram: ["*://*.instagram.com/*", "*://instagram.com/*"],
    x: ["*://*.x.com/*", "*://x.com/*", "*://*.twitter.com/*", "*://twitter.com/*"],
    tiktok: ["*://*.tiktok.com/*", "*://tiktok.com/*"],
    twitch: ["*://*.twitch.tv/*", "*://twitch.tv/*"],
  };

  function withTimeout(promise, timeoutMs) {
    return Promise.race([
      promise,
      new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
  }

  async function isGranted(platform) {
    const origins = Object.hasOwn(ORIGINS, platform) ? ORIGINS[platform] : null;
    if (!origins || !browser.permissions?.contains) return false;
    try {
      return Boolean(await browser.permissions.contains({ origins }));
    } catch {
      return false;
    }
  }

  async function reloadOpenTabs(platform) {
    const patterns = TAB_PATTERNS[platform] || [];
    if (!patterns.length || !browser.tabs?.query || !browser.tabs?.reload) return 0;

    let tabs;
    try {
      tabs = await browser.tabs.query({ url: patterns });
    } catch {
      return 0;
    }
    await Promise.all(tabs.map((tab) => browser.tabs.reload(tab.id)));
    return tabs.length;
  }

  async function probeOpenTabs(platform) {
    const patterns = TAB_PATTERNS[platform] || [];
    if (!patterns.length) {
      return { supported: false, tabCount: 0, responsive: 0 };
    }
    if (!browser.tabs?.query) {
      return { supported: false, tabCount: 0, responsive: 0 };
    }

    let tabs;
    try {
      tabs = await browser.tabs.query({ url: patterns });
    } catch {
      return { supported: true, tabCount: 0, responsive: 0 };
    }

    // Ask the content scripts directly first. Waterfox can reject
    // scripting.executeScript with a generic "An unexpected error occurred"
    // even when the manifest content scripts are alive.
    let responsive = 0;
    if (tabs.length && browser.tabs?.sendMessage) {
      await Promise.all(
        tabs.map(async (tab) => {
          try {
            const response = await withTimeout(
              browser.tabs.sendMessage(tab.id, {
                type: "smb-content-script-probe",
                platform,
              }),
              700
            );
            if (response?.ok) responsive += 1;
          } catch {}
        })
      );
      if (responsive > 0) {
        return { supported: true, tabCount: tabs.length, responsive };
      }
    }

    let backgroundProbe = null;
    if (browser.runtime?.sendMessage) {
      try {
        const probed = await browser.runtime.sendMessage({
          type: "probe-content-scripts",
          platform,
        });
        if (probed?.supported) backgroundProbe = probed;
      } catch {}
    }

    if (backgroundProbe?.responsive > 0) return backgroundProbe;
    return { supported: true, tabCount: tabs.length, responsive };
  }

  async function waitForPlatformScripts(platform, timeoutMs = 10000) {
    const startedAt = Date.now();
    let result = await probeOpenTabs(platform);
    while (result.tabCount > 0 && result.responsive === 0 && Date.now() - startedAt < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      result = await probeOpenTabs(platform);
    }
    return result;
  }

  async function injectContentScripts(platform) {
    if (!browser.runtime?.sendMessage) {
      return { injected: 0, errors: ["Background messaging unavailable"] };
    }
    try {
      return await browser.runtime.sendMessage({
        type: "repair-content-scripts",
        platform,
      });
    } catch (error) {
      return { injected: 0, errors: [error?.message || String(error)] };
    }
  }

  async function repairOpenTabs(platform, repairTimeoutMs = 10000) {
    const before = await probeOpenTabs(platform);
    if (!before.supported || before.tabCount === 0 || before.responsive > 0) return before;

    const injection = await injectContentScripts(platform);
    let after = await probeOpenTabs(platform);
    if (after.responsive > 0) {
      return { ...after, injected: injection.injected, error: injection.errors.join(" | ") };
    }

    if (after.tabCount > 0) {
      await reloadOpenTabs(platform);
      after = await waitForPlatformScripts(platform, repairTimeoutMs);
    }
    return {
      ...after,
      injected: injection.injected,
      error: injection.errors.join(" | "),
    };
  }

  let lastRequestError = "";

  function requestHostPermission(platform, options = {}) {
    const origins = Object.hasOwn(ORIGINS, platform) ? ORIGINS[platform] : null;
    lastRequestError = "";
    if (!origins) {
      lastRequestError = "Unbekannte Plattform";
      return Promise.resolve(false);
    }
    if (!browser.permissions?.request) {
      lastRequestError = "Firefox-Berechtigungs-API nicht verfügbar.";
      return Promise.resolve(false);
    }

    // Start both calls in this turn. Firefox requires permissions.request to
    // run from the user's click; an awaited contains() before it can drop the
    // gesture and make the button appear to do nothing.
    let beforePromise;
    try {
      beforePromise = browser.permissions?.contains
        ? browser.permissions.contains({ origins })
        : Promise.resolve(true);
    } catch {
      beforePromise = Promise.resolve(null);
    }
    beforePromise = Promise.resolve(beforePromise).catch(() => null);

    let requestPromise;
    try {
      requestPromise = browser.permissions.request({ origins });
    } catch (error) {
      lastRequestError = error?.message || String(error);
      return Promise.resolve(false);
    }

    return Promise.all([Promise.resolve(requestPromise), beforePromise])
      .then(async ([granted, before]) => {
        if (!granted) {
          lastRequestError = lastRequestError || "Die Freigabe wurde nicht erteilt.";
          return false;
        }
        if (options.forceReload || before !== true) {
          await reloadOpenTabs(platform);
        }
        return true;
      })
      .catch((error) => {
        lastRequestError = error?.message || String(error);
        return false;
      });
  }

  // Request directly from the click; already-granted origins are granted silently.
  function requestAccess(platform) {
    return requestHostPermission(platform, { forceReload: false });
  }

  // The permission banner calls this directly from the click. It must not
  // await a permission probe first, or Firefox may discard the user gesture.
  function requestHostAccess(platform) {
    return requestHostPermission(platform, { forceReload: true });
  }

  function grantAndReload(platform) {
    return requestHostPermission(platform, { forceReload: true });
  }

  function getLastRequestError() {
    return lastRequestError;
  }

  globalThis.SocialMediaPermissions = {
    ORIGINS,
    TAB_PATTERNS,
    isGranted,
    probeOpenTabs,
    injectContentScripts,
    repairOpenTabs,
    requestAccess,
    requestHostAccess,
    grantAndReload,
    getLastRequestError,
    reloadOpenTabs,
  };
})();

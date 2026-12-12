"use strict";

(() => {
  const sitesApi = globalThis.BlobViewerSites;
  const summary = document.querySelector("#summary");
  const openAll = document.querySelector("#open-all");
  const openGallery = document.querySelector("#open-gallery");
  const refresh = document.querySelector("#refresh");
  const siteHostEl = document.querySelector("#site-host");
  const siteNoteEl = document.querySelector("#site-note");
  const enabledInput = document.querySelector("#site-enabled");
  const allSitesInput = document.querySelector("#all-sites");
  const subdomainsInput = document.querySelector("#include-subdomains");
  const enabledListEl = document.querySelector("#enabled-list");
  const enabledListWrap = document.querySelector("#enabled-list-wrap");
  const excludedListEl = document.querySelector("#excluded-list");
  const excludedListWrap = document.querySelector("#excluded-list-wrap");
  const extractDebugInput = document.querySelector("#extract-debug");
  const tiktokEarlyInput = document.querySelector("#tiktok-early-tracing");
  const TIKTOK_EARLY_KEY = "viewerTikTokEarlyTracing";
  const scanTimeoutMs = 3000;
  const openAllTimeoutMs = 90000;
  let activeTab = null;
  let scanInFlight = false;
  let sites = [];
  let excludedSites = [];
  let extractDebug = false;
  let allSites = false;
  let uiBusy = false;

  function setSummary(message) {
    summary.textContent = message;
  }

  function pageHost(tab) {
    try {
      const url = new URL(tab?.url || "");
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return "";
      }
      return sitesApi.normalizeHost(url.hostname);
    } catch {
      return "";
    }
  }

  async function loadSites() {
    const stored = await browser.storage.local.get([
      sitesApi.STORAGE_KEY, sitesApi.EXCLUDED_SITES_KEY,
      sitesApi.DEBUG_STORAGE_KEY, sitesApi.ALL_SITES_KEY, TIKTOK_EARLY_KEY
    ]);
    sites = sitesApi.normalizeSites(stored[sitesApi.STORAGE_KEY]);
    excludedSites = sitesApi.normalizeSites(stored[sitesApi.EXCLUDED_SITES_KEY]);
    extractDebug = stored[sitesApi.DEBUG_STORAGE_KEY] === true;
    allSites = stored[sitesApi.ALL_SITES_KEY] === true;
    allSitesInput.checked = allSites;
    extractDebugInput.checked = extractDebug;
    tiktokEarlyInput.checked = stored[TIKTOK_EARLY_KEY] === true;
  }

  async function saveSites(next, inject) {
    sites = sitesApi.normalizeSites(next);
    await browser.storage.local.set({ [sitesApi.STORAGE_KEY]: sites });
    await browser.runtime.sendMessage({
      type: "blobViewerSitesChanged",
      tabId: activeTab?.id ?? null,
      inject: Boolean(inject)
    }).catch(() => undefined);
  }

  async function saveExcludedSites(next) {
    excludedSites = sitesApi.normalizeSites(next);
    await browser.storage.local.set({ [sitesApi.EXCLUDED_SITES_KEY]: excludedSites });
    await browser.runtime.sendMessage({
      type: "blobViewerSitesChanged",
      tabId: activeTab?.id ?? null,
      inject: false
    }).catch(() => undefined);
  }

  function renderSiteList(listEl, wrapEl, list, removeLabel, onRemove) {
    listEl.innerHTML = "";
    wrapEl.hidden = list.length === 0;
    for (const site of list) {
      const item = document.createElement("li");
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = site.includeSubdomains ? `${site.host} + subdomains` : site.host;
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "remove-site";
      removeBtn.textContent = removeLabel;
      removeBtn.addEventListener("click", () => {
        void onRemove(site);
      });
      item.append(meta, removeBtn);
      listEl.append(item);
    }
  }

  function renderSites() {
    const host = pageHost(activeTab);
    const excluded = host ? sitesApi.isExcluded(host, excludedSites) : false;
    const enabled = host ? sitesApi.isEnabled(host, sites, allSites, excludedSites) : false;
    const matching = host ? sitesApi.matchingSites(host, sites) : [];
    const includeSubs = matching.some((site) => site.includeSubdomains)
      || Boolean(subdomainsInput.checked && !enabled);

    siteHostEl.textContent = host || "This page cannot be enabled";
    enabledInput.disabled = uiBusy || !host;
    enabledInput.checked = enabled;
    subdomainsInput.disabled = uiBusy || !host || allSites || !sitesApi.canIncludeSubdomains(host);
    if (!subdomainsInput.disabled) {
      subdomainsInput.checked = includeSubs;
    } else {
      subdomainsInput.checked = false;
    }

    siteNoteEl.textContent = allSites
      ? (excluded
        ? `Off for ${host} by exclusion, even though “All websites” is on. Turn this site back on to include it again.`
        : "On for all websites. Turn this site off to exclude just this domain.")
      : !host
      ? "Open an http(s) page to turn the viewer on for that domain."
      : enabled
        ? (matching.some((site) => site.includeSubdomains)
          ? `On for ${matching[0].host} and its subdomains.`
          : `On for ${host} only.`)
        : "Off on this domain. Enable it to inject the viewer.";

    renderSiteList(enabledListEl, enabledListWrap, sites, "Remove",
      (site) => removeSite(site.host));
    renderSiteList(excludedListEl, excludedListWrap, excludedSites, "Include",
      (site) => includeExcludedSite(site.host));
  }

  async function requestOrigins(host, includeSubdomains) {
    const origins = sitesApi.permissionOrigins(host, includeSubdomains);
    if (!origins.length || !browser.permissions?.request) {
      return true;
    }
    return browser.permissions.request({ origins });
  }

  async function enableCurrent(includeSubdomains) {
    const host = pageHost(activeTab);
    if (!host) {
      return;
    }
    uiBusy = true;
    renderSites();
    try {
      if (allSites) {
        // Including a domain again only drops its exclusion; the global
        // switch already covers it, so no per-domain permission is needed.
        await saveExcludedSites(sitesApi.removeMatching(excludedSites, host));
        return;
      }
      const granted = await requestOrigins(host, includeSubdomains);
      if (!granted) {
        return;
      }
      await saveSites(sitesApi.upsertSite(sites, host, includeSubdomains), true);
    } finally {
      uiBusy = false;
      renderSites();
    }
  }

  async function disableCurrent() {
    const host = pageHost(activeTab);
    if (!host) {
      return;
    }
    uiBusy = true;
    renderSites();
    try {
      if (allSites) {
        await saveExcludedSites(sitesApi.upsertSite(excludedSites, host, false));
        return;
      }
      await saveSites(sitesApi.removeMatching(sites, host), false);
    } finally {
      uiBusy = false;
      renderSites();
    }
  }

  async function removeSite(host) {
    uiBusy = true;
    renderSites();
    try {
      await saveSites(sites.filter((site) => site.host !== host), false);
    } finally {
      uiBusy = false;
      renderSites();
    }
  }

  async function includeExcludedSite(host) {
    uiBusy = true;
    renderSites();
    try {
      await saveExcludedSites(sitesApi.removeMatching(excludedSites, host));
    } finally {
      uiBusy = false;
      renderSites();
      void scanPage();
    }
  }

  async function scanPage() {
    if (scanInFlight) {
      return;
    }

    scanInFlight = true;
    openAll.disabled = true;
    if (openGallery) openGallery.disabled = true;
    refresh.disabled = true;

    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      activeTab = tab || null;
      document.documentElement.dataset.viewerPlatform = globalThis.SocialMediaPlatforms.forUrl(activeTab?.url) ?? "";
      const host = pageHost(activeTab);
      renderSites();

      if (!host) {
        setSummary("This page cannot use the blob viewer.");
        return;
      }

      if (!sitesApi.isEnabled(host, sites, allSites, excludedSites)) {
        setSummary("Viewer is off for this domain.");
        return;
      }

      if (!tab?.id) {
        throw new Error("No active tab");
      }

      setSummary("Scanning the current page…");
      const result = await globalThis.BlobImageViewerUtils.withTimeout(
        browser.tabs.sendMessage(tab.id, { type: "getBlobImages" }),
        scanTimeoutMs
      );
      const count = result?.images?.length || 0;
      setSummary(count === 0
        ? "No blob: images or videos found on this page."
        : `${count} blob media item${count === 1 ? "" : "s"} ready to open at full size.`);
      openAll.disabled = count === 0;
      if (openGallery) openGallery.disabled = count === 0;
    } catch {
      setSummary("The page did not respond. Enable the site, reload it, then rescan.");
    } finally {
      scanInFlight = false;
      refresh.disabled = false;
    }
  }

  tiktokEarlyInput.addEventListener("change", async () => {
    try {
      await browser.storage.local.set({ [TIKTOK_EARLY_KEY]: tiktokEarlyInput.checked });
      await browser.runtime.sendMessage({ type: "blobViewerSitesChanged" });
      setSummary("TikTok tracing updated. Reload TikTok to apply.");
    } catch (error) {
      await loadSites();
      setSummary("Could not change TikTok tracing: " + String(error.message || error));
    }
  });

  enabledInput.addEventListener("change", () => {
    void (enabledInput.checked
      ? enableCurrent(subdomainsInput.checked)
      : disableCurrent()).then(() => scanPage());
  });

  subdomainsInput.addEventListener("change", () => {
    if (!enabledInput.checked) {
      return;
    }
    void enableCurrent(subdomainsInput.checked).then(() => scanPage());
  });

  allSitesInput.addEventListener("change", async () => {
    const next = allSitesInput.checked;
    uiBusy = true;
    renderSites();
    try {
      if (next && browser.permissions?.request) {
        const granted = await browser.permissions.request({
          origins: sitesApi.ALL_SITES_ORIGINS
        });
        if (!granted) {
          allSitesInput.checked = allSites;
          return;
        }
      }
      allSites = next;
      await browser.storage.local.set({ [sitesApi.ALL_SITES_KEY]: allSites });
      await browser.runtime.sendMessage({
        type: "blobViewerSitesChanged",
        tabId: activeTab?.id ?? null,
        inject: allSites
      }).catch(() => undefined);
      setSummary(allSites
        ? "Viewer enabled on all websites."
        : "Global mode off; per-domain settings apply.");
    } catch (error) {
      allSitesInput.checked = allSites;
      setSummary("Could not change all-websites mode: " + String(error.message || error));
    } finally {
      uiBusy = false;
      renderSites();
      void scanPage();
    }
  });

  openAll.addEventListener("click", async () => {
    if (!activeTab?.id) {
      return;
    }

    openAll.disabled = true;
    setSummary("Opening blob media in full-size tabs…");
    try {
      const result = await globalThis.BlobImageViewerUtils.withTimeout(
        browser.tabs.sendMessage(activeTab.id, {
          type: "openAllBlobImages"
        }),
        openAllTimeoutMs
      );
      const count = result?.opened || 0;
      const requested = result?.requested || 0;
      setSummary(count === 0 && requested > 0
        ? "The blob media could not be extracted from this page."
        : count === 0
          ? "No blob: images or videos found on this page."
          : count === requested
            ? `Opened ${count} full-size tab${count === 1 ? "" : "s"}.`
            : `Opened ${count} of ${requested} full-size tabs.`);
    } catch {
      setSummary("Opening timed out or the page stopped responding. Try one item at a time.");
    } finally {
      openAll.disabled = false;
    }
  });

  openGallery?.addEventListener("click", async () => {
    if (!activeTab?.id) return;
    openGallery.disabled = true;
    setSummary("Loading first gallery item…");
    try {
      const result = await globalThis.BlobImageViewerUtils.withTimeout(
        browser.tabs.sendMessage(activeTab.id, {type:"openMediaGallery"}), openAllTimeoutMs);
      setSummary(result?.opened ? "Gallery opened." : result?.error || "No gallery item could be opened.");
    } catch {
      setSummary("Gallery unavailable. The source page may no longer be reachable.");
    } finally { openGallery.disabled = false; }
  });

  refresh.addEventListener("click", () => {
    void scanPage();
  });

  extractDebugInput.addEventListener("change", () => {
    extractDebug = extractDebugInput.checked;
    void browser.storage.local.set({
      [sitesApi.DEBUG_STORAGE_KEY]: extractDebug
    });
  });

  const migrationText = document.querySelector("#migration-json");
  const migrationStatus = document.querySelector("#migration-status");
  document.querySelector("#migration-export").addEventListener("click", async () => {
    await loadSites();
    migrationText.value = JSON.stringify({ enabledSites: sites, excludedSites, extractDebug, allSites }, null, 2);
    migrationStatus.textContent = "Settings ready to copy.";
  });
  document.querySelector("#migration-import").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    if (uiBusy) return;
    button.disabled = true;
    uiBusy = true;
    renderSites();
    try {
      const data = sitesApi.parseMigration(migrationText.value);
      const origins = data.allSites
        ? sitesApi.ALL_SITES_ORIGINS
        : sitesApi.contentMatches(data.enabledSites);
      // Permission request must run directly in the user gesture, before any await.
      if (origins.length && !await browser.permissions.request({ origins })) {
        throw new Error("Permission denied. No settings imported.");
      }
      await loadSites();
      const next = sitesApi.normalizeSites([...sites, ...data.enabledSites]);
      const nextExcluded = sitesApi.normalizeSites([
        ...excludedSites,
        ...data.excludedSites
      ].filter((site) => !next.some((enabled) => sitesApi.hostMatches(site.host, enabled))));
      await browser.storage.local.set({ [sitesApi.ALL_SITES_KEY]: data.allSites === true });
      allSites = data.allSites === true;
      allSitesInput.checked = allSites;
      excludedSites = nextExcluded;
      await saveSites(next, sitesApi.isEnabled(pageHost(activeTab), next, allSites));
      await browser.storage.local.set({ [sitesApi.EXCLUDED_SITES_KEY]: excludedSites });
      if (typeof data.extractDebug === "boolean") {
        await browser.storage.local.set({ [sitesApi.DEBUG_STORAGE_KEY]: data.extractDebug });
        extractDebug = data.extractDebug;
        extractDebugInput.checked = extractDebug;
      }
      migrationStatus.textContent = "Settings imported. Reload enabled pages if necessary.";
      await scanPage();
    } catch (error) {
      migrationStatus.textContent = error.message || "Import failed.";
    } finally {
      uiBusy = false;
      button.disabled = false;
      renderSites();
    }
  });

  void loadSites().then(() => scanPage());
})();

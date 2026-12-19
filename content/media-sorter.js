(() => {
  "use strict";

  const api = globalThis.InstagramMediaSorter;
  if (!api || window !== window.top) return;
  if (globalThis.__SMB_IG_MEDIA_SORTER__) return;
  globalThis.__SMB_IG_MEDIA_SORTER__ = true;
  document.documentElement?.setAttribute?.("data-smb-media-sorter-ready", "1");

  const STORAGE_KEY = "instagramMediaSorterSettings";
  const BAR_CLASS = "igsv-bar";
  const HIDDEN_CLASS = "igsv-hidden";
  const GRID_CLASS = "igsv-grid";
  const ROW_CLASS = "igsv-row";
  const ITEM_CLASS = "igsv-item";
  const AUX_CLASS = "igsv-aux";
  const OVERLAY_CLASS = "igsv-overlay";
  const VIEW_BADGE_CLASS = "igsv-view-badge";
  const viewFormatter = new Intl.NumberFormat("de-DE");
  const POST_LINK_SELECTOR = 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"], a[href*="/tv/"]';
  const FILTERS = new Set(["all", "photo", "video", "carousel"]);
  const RESERVED_PATHS = new Set([
    "about", "accounts", "activity", "ads", "api", "audio", "business",
    "challenge", "creators", "developer", "developers", "direct", "directory",
    "download", "emails", "explore", "graphql", "help", "instagram", "invites",
    "legal", "lite", "locations", "nametag", "oauth", "p", "popular", "press",
    "privacy", "reel", "reels", "reposts", "saved", "session", "settings",
    "stories", "tags", "terms", "topics", "tv", "web", "your_activity"
  ]);
  const DEFAULT_SETTINGS = { enabled: true, filter: "all", sort: "newest" };

  let settings = { ...DEFAULT_SETTINGS };
  let layout = null;
  let bar = null;
  const postMetadata = new Map();
  const scannedScripts = new WeakMap();
  let metricsDirty = true;
  let hrefCache = new Map();
  let structureDirty = false;
  let appliedSort = "";
  let appliedFilter = "";
  let applyFrame = 0;
  let syncTimer = 0;
  let lastSyncAt = 0;
  let fastSyncFrame = 0;
  let lastScrollAt = 0;
  let currentPath = location.pathname;
  function shouldWatchGrid() {
    return isProfilePath(location.pathname) || (Boolean(layout) && isPostPath(location.pathname));
  }
  let loading = null;
  let metricTask = null;
  let metricStatus = "";
  let metricProfile = "";
  let profileAttempted = false;
  let metricBlocked = false;
  let metricActivated = false;
  let metricPaused = false;
  const METRIC_REQUEST_INTERVAL_MS = 750;
  let nextMetricRequestAt = 0;
  const metricAttempts = new Map();
  const metricLoader = globalThis.InstagramMetricLoader;
  const metricSource = "igsv-metrics-v1";
  const ownInstagram = window.location.protocol === "https:" && /^(?:www\.)?instagram\.com$/i.test(window.location.hostname);

  function mergeMetadata(code, meta) {
    if (api.decodeShortcode(code) === null || !meta || typeof meta !== "object") return false;
    const clean = {};
    for (const key of api.METRICS) {
      if (meta[key] === null || (Number.isSafeInteger(meta[key]) && meta[key] >= 0)) clean[key] = meta[key];
    }
    if (Number.isSafeInteger(meta.timestamp) && meta.timestamp >= Date.UTC(2010,9,6) && meta.timestamp <= Date.now()+604800000) clean.timestamp = meta.timestamp;
    if (!Object.keys(clean).length) return false;
    const next = {...postMetadata.get(code), ...clean};
    if (JSON.stringify(postMetadata.get(code)) === JSON.stringify(next)) return false;
    postMetadata.set(code, next);
    if (postMetadata.size > 10000) postMetadata.delete(postMetadata.keys().next().value);
    return true;
  }
  if (ownInstagram) {
    window.addEventListener("message", e => {
      if (e.source !== window || e.origin !== window.location.origin || e.data?.source !== metricSource || e.data?.type !== "metrics" || !Array.isArray(e.data.rows) || e.data.rows.length > 200) return;
      let changed = false;
      for (const row of e.data.rows) if (Array.isArray(row) && row.length === 2) changed = mergeMetadata(row[0], row[1]) || changed;
      if (changed && settings.enabled && shouldWatchGrid()) scheduleSync(300);
    });
    window.postMessage({source:metricSource,type:"replay"},window.location.origin);
  }

  function syncMetricProfile() {
    if (!isProfilePath(location.pathname)) return;
    const name = location.pathname.split("/")[1].toLowerCase();
    if (name === metricProfile) return;
    cancelMetricLoad();
    cancelLoadAll();
    metricProfile = name;
    if (!metricBlocked) metricStatus = "";
    profileAttempted = false;
    metricActivated = false;
    metricPaused = false;
    metricAttempts.clear();
  }
  function cancelMetricLoad() {
    if (!metricTask) return;
    const task = metricTask;
    metricTask = null;
    task.abort();
    metricStatus = "Abgebrochen";
  }
  function needsMetric(item) {
    return api.METRICS.some(metric => item[metric] === undefined);
  }
  function pendingMetricItems(items) {
    return items.filter(item => item.code && needsMetric(item) && !metricAttempts.has(item.code));
  }
  async function loadMetricValues(items, manual = false) {
    if (metricBlocked || !ownInstagram || !metricLoader || !isProfilePath(location.pathname) || metricTask || !settings.enabled) return;
    syncMetricProfile();
    if (manual) { metricActivated = true; metricPaused = false; }
    if (api.METRICS.includes(settings.sort)) metricActivated = true;
    if (!metricActivated || metricPaused || !pendingMetricItems(items).length) return;
    const task = new AbortController();
    metricTask = task;
    const name = metricProfile;
    const current = () => metricTask === task && !task.signal.aborted && settings.enabled && isProfilePath(location.pathname) && location.pathname.split("/")[1].toLowerCase() === name;
    const merge = data => { if (current()) {for (const [code,meta] of data) mergeMetadata(code,meta); scheduleSync(0);} };
    metricStatus = "Lade Werte …";
    updateBar(items);
    try {
      if (!profileAttempted) {
        try {
          merge(await metricLoader.profile(name,task.signal));
        } catch (error) {
          if (!current() || error?.status !== 404) throw error;
        }
        if (current()) profileAttempted = true;
      }
      if (current()) {
        const batch = [...new Set(pendingMetricItems(collectItems()).map(item=>item.code))].slice(0,12);
        for (let i=0;i<batch.length && current();i++) {
          const delay = Math.max(0,nextMetricRequestAt-Date.now());
          if (delay) await sleep(delay);
          if (!current()) break;
          if (!pendingMetricItems(collectItems()).some(item=>item.code===batch[i])) continue;
          metricStatus = `Lade Werte ${i+1}/${batch.length}`;
          updateBar();
          nextMetricRequestAt = Date.now() + METRIC_REQUEST_INTERVAL_MS;
          try {
            merge(await metricLoader.post(batch[i],task.signal));
          } catch (error) {
            if (!current() || error?.status !== 404) throw error;
          }
          if (current()) metricAttempts.set(batch[i],true);
        }
      }
      if (current()) metricStatus = "";
    } catch (error) {
      if (current()) {
        metricStatus = String(error?.message || "Abruf fehlgeschlagen").slice(0,100);
        metricPaused = true;
        if (/HTTP (?:401|403|429)|verweigert/.test(metricStatus)) metricBlocked = true;
      }
    } finally {
      if (metricTask === task) {metricTask = null; scheduleSync(0); updateBar();}
    }
  }
  let overlay = null;

  function normalizeSettings(value) {
    const source = value && typeof value === "object" ? value : {};
    const filter = source.filter === "carousel" ? "photo" : source.filter;
    return {
      enabled: source.enabled !== false,
      filter: FILTERS.has(filter) ? filter : "all",
      sort: api.normalizeSort(source.sort)
    };
  }

  function isProfilePath(pathname) {
    if (!/^\/[A-Za-z0-9._]{1,30}(?:\/(?:reels|tagged))?\/?$/.test(pathname)) return false;
    const name = pathname.split("/")[1] || "";
    return name.length > 0 && !RESERVED_PATHS.has(name.toLowerCase());
  }

  // Opening a post on a profile switches the URL to /p/… or /reel/… while the
  // sorted grid is still mounted behind the dialog. Tearing down there shows
  // Instagram's unsorted order and looks like the tiles jumping.
  function isPostPath(pathname) {
    return /\/(?:p|reel|reels|tv)\//i.test(pathname);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isPostAnchor(anchor) {
    if (!anchor) return false;
    const href = anchor.getAttribute("href") || "";
    let result = hrefCache.get(href);
    if (result === undefined) {
      result = api.isPostHref(href);
      if (hrefCache.size > 4000) hrefCache.clear();
      hrefCache.set(href, result);
    }
    return result;
  }

  function isItemChild(child) {
    return Boolean(child) && Boolean(child.matches?.(POST_LINK_SELECTOR) || child.querySelector(POST_LINK_SELECTOR));
  }

  function findLayout() {
    const main = document.querySelector("main");
    if (!main) return null;

    const groups = new Map();
    for (const anchor of main.querySelectorAll(POST_LINK_SELECTOR)) {
      if (!isPostAnchor(anchor) || anchor.closest?.('[role="dialog"], [aria-modal="true"]')) continue;
      for (const wrapper of [anchor, anchor.parentElement]) {
        const row = wrapper?.parentElement;
        const root = row?.parentElement;
        if (!row || row === main || !root) continue;
        let rows = groups.get(root);
        if (!rows) groups.set(root, rows = new Map());
        let items = rows.get(row);
        if (!items) rows.set(row, items = new Set());
        items.add(wrapper);
      }
    }
    let best = null;
    for (const [root, candidates] of groups) {
      const rows = [...candidates].filter(([row, items]) => row.isConnected && items.size >= 1);
      const count = rows.reduce((n, [, items]) => n + items.size, 0);
      // A group of individual anchor wrappers is not a row grid. Prefer
      // actual sibling tiles (including an incomplete last row).
      if (count < 2 || !rows.some(([, items]) => items.size >= 2)) continue;
      if (!best || count > best.count) best = { root, rows, count };
    }
    if (!best) return null;
    const rows = best.rows.map(([row]) => row);
    return rows.length >= 2 ? { mode: "rows", root: best.root, rows } :
      { mode: "single", grid: rows[0], root: rows[0].parentElement, rows };
  }

  function refreshMetadata() {
    if (!metricsDirty) return;
    metricsDirty = false;
    // Instagram's embedded JSON is optional. No private API calls, no
    // interception, and no new permissions. Bound work on large documents.
    let budget = 12 * 1024 * 1024;
    for (const script of document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"]')) {
      const text = script.textContent || "";
      if (!text || text.length > 4 * 1024 * 1024 || scannedScripts.get(script) === text) continue;
      if (text.length > budget) { metricsDirty = true; break; }
      budget -= text.length;
      scannedScripts.set(script, text);
      try {
        for (const [code, meta] of api.readMetadataText(text)) mergeMetadata(code, meta);
      } catch { /* not a JSON metadata payload */ }
    }
  }

  function readMeta(element) {
    const anchor = element.matches?.(POST_LINK_SELECTOR) ? element : element.querySelector(POST_LINK_SELECTOR);
    const href = anchor?.getAttribute("href") || "";
    const code = api.shortcodeFromHref(href);
    const meta = postMetadata.get(code) || {};
    const tile = api.readTileMetrics(element);
    return {
      code,
      type: api.classify({ href, labels: api.collectLabels(element) }),
      timestamp: meta.timestamp ?? api.decodeShortcode(code),
      ...tile,
      ...meta
    };
  }

  function itemRows() {
    if (!layout) return [];
    return layout.mode === "rows" ? layout.rows.filter((row) => row.isConnected) : [layout.grid];
  }

  function collectItems() {
    refreshMetadata();
    const items = [];
    for (const row of itemRows()) {
      for (const element of row.children) {
        if (!isItemChild(element)) continue;
        const meta = readMeta(element);
        if (meta.code) items.push({ el: element, ...meta });
      }
    }
    return items;
  }

  function updateViewBadge(item) {
    const element = item.el;
    let badge = element.querySelector(":scope > ." + VIEW_BADGE_CLASS);
    if (!badge) {
      badge = document.createElement("span");
      badge.className = VIEW_BADGE_CLASS;
      element.appendChild(badge);
    }
    // Never invent a count or treat a missing/hidden count as zero.
    const known = Number.isFinite(item.views);
    const text = known ? "Views: " + viewFormatter.format(item.views) : "Views: n/v";
    setText(badge, text);
    const label = known ? viewFormatter.format(item.views) + " Aufrufe" : "Aufrufzahl nicht verfügbar";
    if (badge.getAttribute("aria-label") !== label) badge.setAttribute("aria-label", label);
  }

  function applyGrid(items) {
    const root = layout.mode === "rows" ? layout.root : layout.grid;
    if (!root) return;
    if (!root.classList.contains(GRID_CLASS)) root.classList.add(GRID_CLASS);
    const viewport = window.innerWidth || root.clientWidth || 0;
    // Measured from the profile grid: 4 columns begin at 1386px and end at
    // 1729px. Narrower windows use 3, wider ones the normal 5.
    const columns = viewport < 1386 ? 3 : viewport <= 1729 ? 4 : 5;
    const columnValue = String(columns);
    if (root.style.getPropertyValue("--igsv-cols") !== columnValue) {
      root.style.setProperty("--igsv-cols", columnValue);
    }

    // Column width. CSS turns it into the 3:4 row height Instagram uses on profile grids.
    const width = root.clientWidth;
    if (width > 0) {
      const gaps = (columns - 1) * 2;
      const tile = Math.max(1, Math.round(((width - gaps) / columns) * 100) / 100) + "px";
      if (root.style.getPropertyValue("--igsv-tile") !== tile) {
        root.style.setProperty("--igsv-tile", tile);
      }
    }

    const rows = itemRows();
    const activeItems = new Set(items.map(item => item.el));
    const activeRows = new Set(layout.mode === "rows" ? rows : []);
    // Remove stale markers if Instagram recycles a post wrapper or a row.
    // Auxiliary nodes stay mounted so native pagination/lazy loading can run.
    for (const row of root.querySelectorAll("." + ROW_CLASS)) {
      if (!activeRows.has(row)) row.classList.remove(ROW_CLASS);
    }
    for (const element of root.querySelectorAll("." + ITEM_CLASS)) {
      if (activeItems.has(element)) continue;
      element.classList.remove(ITEM_CLASS, HIDDEN_CLASS);
      element.querySelector(":scope > ." + VIEW_BADGE_CLASS)?.remove();
      if (element.dataset.igsvOrdered === "1") {
        element.style.order = "";
        delete element.dataset.igsvOrdered;
      }
    }
    for (const node of root.querySelectorAll("." + AUX_CLASS)) {
      if (!activeRows.has(node.parentElement) || activeItems.has(node)) node.classList.remove(AUX_CLASS);
    }
    for (const row of activeRows) {
      row.classList.add(ROW_CLASS);
      for (const child of row.children) child.classList.toggle(AUX_CLASS, !activeItems.has(child));
    }
    // Always compute a global ranking. Only write changed DOM values. New
    // rows, recycled tiles, late metrics and explicit clicks use the same path.
    const sorted = api.sortItems(items, { sort: settings.sort });
    for (let index = 0; index < sorted.length; index += 1) {
      const item = sorted[index];
      const element = item.el;
      if (!element.classList.contains(ITEM_CLASS)) element.classList.add(ITEM_CLASS);
      updateViewBadge(item);
      const order = String(index);
      if (element.style.order !== order) element.style.order = order;
      if (element.dataset.igsvOrdered !== "1") element.dataset.igsvOrdered = "1";
      const hidden = !api.isVisible(item.type, settings.filter);
      if (element.classList.contains(HIDDEN_CLASS) !== hidden) element.classList.toggle(HIDDEN_CLASS, hidden);
    }

    appliedSort = settings.sort;
    appliedFilter = settings.filter;
  }

  // During "Alle laden" the full sort is deferred, but freshly inserted rows
  // still need the grid classes so the page keeps a stable height.
  function ensureGridClasses() {
    if (!layout) return;
    const root = layout.mode === "rows" ? layout.root : layout.grid;
    if (root && !root.classList.contains(GRID_CLASS)) root.classList.add(GRID_CLASS);
    if (layout.mode !== "rows") return;
    for (const row of itemRows()) {
      if (!row.classList.contains(ROW_CLASS)) row.classList.add(ROW_CLASS);
    }
  }

  function apply() {
    if (!settings.enabled || !layout || !layout.root.isConnected || loading) return;
    const items = collectItems();
    if (!items.length) {
      updateBar(items);
      return;
    }
    const root = layout.mode === "rows" ? layout.root : layout.grid;
    const hasSorterLayout = Boolean(root?.classList?.contains(GRID_CLASS)
      || layout.root?.querySelector?.("." + ITEM_CLASS));
    if (api.isNativeOrder(settings)) {
      if (hasSorterLayout) {
        const anchor = captureScrollAnchor(items);
        clearLayout();
        if (!isPostOverlayOpen()) restoreScrollAnchor(anchor);
      }
      appliedSort = settings.sort;
      appliedFilter = settings.filter;
      updateBar(items);
      void loadMetricValues(items);
      return;
    }
    const preserveScroll = settings.sort === appliedSort && settings.filter === appliedFilter;
    const anchor = preserveScroll ? captureScrollAnchor(items) : null;
    applyGrid(items);
    // While a post is open Instagram owns the wheel position. Writing scroll
    // there fights its own restore and shows up as the grid bouncing.
    if (!isPostOverlayOpen()) restoreScrollAnchor(anchor);
    updateBar(items);
    void loadMetricValues(items);
  }

  function captureScrollAnchor(items) {
    const target = scrollContainer();
    if (scrollState(target).value <= 1) return null;

    const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 0;
    let anchor = null;
    for (const item of items) {
      const rect = item.el.getBoundingClientRect?.();
      if (!rect || rect.bottom <= 0 || rect.top >= viewportHeight) continue;
      if (!anchor || rect.top < anchor.beforeTop) {
        anchor = { target, element: item.el, code: item.code, beforeTop: rect.top };
      }
    }
    return anchor;
  }

  function restoreScrollAnchor(anchor) {
    if (!anchor) return;
    let element = anchor.element;
    if (!element?.isConnected) {
      // Instagram rebuilds the grid when a post closes. Match the tile by its
      // shortcode so the viewport keeps the same post instead of jumping.
      if (!anchor.code) return;
      const match = collectItems().find((item) => item.code === anchor.code);
      if (!match) return;
      element = match.el;
    }
    if (element.classList.contains(HIDDEN_CLASS)) return;

    const afterTop = element.getBoundingClientRect?.().top;
    const current = scrollState(anchor.target).value;
    const next = api.scrollTopForAnchor(current, anchor.beforeTop, afterTop);
    if (Math.abs(next - current) >= 2) scrollToPosition(anchor.target, next);
  }

  function scheduleApply() {
    if (applyFrame) return;
    applyFrame = requestAnimationFrame(() => {
      applyFrame = 0;
      apply();
    });
  }

  function parseColor(value) {
    const match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(value || "");
    if (!match) return null;
    if (match[4] !== undefined && Number(match[4]) === 0) return null;
    return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
  }

  function detectTheme() {
    const color = parseColor(getComputedStyle(document.body).backgroundColor)
      || parseColor(getComputedStyle(document.documentElement).backgroundColor);
    if (!color) {
      return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    const luminance = (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255;
    return luminance < 0.5 ? "dark" : "light";
  }

  function buildBar() {
    const element = document.createElement("div");
    element.className = BAR_CLASS;
    element.dataset.theme = detectTheme();
    element.setAttribute("role", "toolbar");
    element.setAttribute("aria-label", "Instagram-Beiträge sortieren");
    const title = document.createElement("span");
    title.className = "igsv-title";
    title.textContent = "Sortieren";
    element.append(title);

    function addGroup(label, key, buttons) {
      const group = document.createElement("span");
      group.className = "igsv-group";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", label);
      for (const [value, caption, pressed] of buttons) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "igsv-btn";
        button.dataset[key] = value;
        button.setAttribute("aria-pressed", String(pressed));
        button.textContent = caption;
        group.append(button);
      }
      element.append(group);
    }

    addGroup("Nach Medientyp filtern", "filter", [
      ["all", "Alle", true], ["photo", "Fotos", false], ["video", "Videos", false]
    ]);
    addGroup("Sortierreihenfolge", "sort", [
      ["newest", "Neueste", true], ["oldest", "Älteste", false],
      ["likes", "Likes", false], ["comments", "Kommentare", false], ["views", "Views", false]
    ]);

    const count = document.createElement("span");
    count.className = "igsv-count";
    count.setAttribute("role", "status");
    count.setAttribute("aria-live", "polite");
    const metrics = document.createElement("button");
    metrics.type = "button";
    metrics.className = "igsv-load igsv-metrics";
    metrics.hidden = true;
    metrics.textContent = "Werte laden";
    const load = document.createElement("button");
    load.type = "button";
    load.className = "igsv-load igsv-all";
    load.textContent = "Alle laden";
    const exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.className = "igsv-btn igsv-export";
    exportButton.textContent = "Geladene Beiträge als CSV";
    element.append(count, metrics, load, exportButton);
    element.addEventListener("click", handleBarClick);
    return element;
  }

  function ensureBar() {
    const anchor = layout?.mode === "rows" ? layout.root : layout?.grid;
    const parent = anchor?.parentElement;
    if (!parent) return;
    if (bar && bar.isConnected && bar.parentElement === parent && bar.nextElementSibling === anchor) return;
    removeBar();
    const element = buildBar();
    parent.insertBefore(element, anchor);
    bar = element;
  }

  function removeBar() {
    if (bar) bar.remove();
    bar = null;
  }

  function setText(element, text) {
    if (element && element.textContent !== text) element.textContent = text;
  }

  function updateBar(items = null) {
    if (!bar) return;

    for (const button of bar.querySelectorAll("[data-filter]")) {
      const pressed = String(button.dataset.filter === settings.filter);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    }
    for (const button of bar.querySelectorAll("[data-sort]")) {
      const pressed = String(button.dataset.sort === settings.sort);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    }

    const loadButton = bar.querySelector(".igsv-all");
    if (loadButton) {
      setText(loadButton, loading ? "Abbrechen" : "Alle laden");
      const value = loading ? "true" : "false";
      if (loadButton.dataset.loading !== value) loadButton.dataset.loading = value;
    }

    const count = bar.querySelector(".igsv-count");
    if (!count) return;
    const list = items || (layout ? collectItems() : []);
    if (loading) {
      const mb = bar.querySelector(".igsv-metrics");
      if (mb) mb.hidden = true;
      const text = "Lade alle Beiträge … " + countLoadedItems() + " · Views " +
        list.filter(item => Number.isFinite(item.views)).length + "/" + list.length +
        (metricStatus ? " · " + metricStatus : "");
      setText(count, text);
      setText(overlay?.querySelector(".igsv-overlay__text"), text);
      return;
    }
    const summary = api.summarize(list);
    const visible = list.filter(item => api.isVisible(item.type, settings.filter));
    const metric = api.METRICS.includes(settings.sort) ? settings.sort : null;
    const known = metric ? visible.filter(item => Number.isFinite(item[metric])).length : 0;
    setText(count, api.describeCounts(summary, settings.filter) + (metric ? ` · ${known}/${visible.length} mit Wert${metricStatus ? " · "+metricStatus : known === 0 ? " · Keine Werte verfügbar" : ""}` : (metricActivated ? ` · Views ${list.filter(item => Number.isFinite(item.views)).length}/${list.length}` : "") + (metricStatus ? " · "+metricStatus : "")));
    const metricButton = bar.querySelector(".igsv-metrics");
    if (metricButton) {
      const available = (metric || metricActivated) && pendingMetricItems(list).length > 0;
      metricButton.hidden = metricBlocked || !ownInstagram || !metricLoader || (!metricTask && !available);
      setText(metricButton, metricTask ? "Werte stoppen" : "Werte laden");
      metricButton.title = "Fehlende Werte geladener Beiträge im Hintergrund abrufen; stoppt bei Zugriffsverweigerung, Rate-Limits und anderen Abruffehlern.";
    }
    count.title = metric ? "Nur geladene Beiträge. Unbekannte Werte stehen am Ende." : "Sortiert die geladenen Beiträge. Weitere Beiträge mit Alle laden abrufen.";
  }

  function countLoadedItems() {
    const root = layout?.root;
    if (!root) return 0;
    return new Set([...root.querySelectorAll(POST_LINK_SELECTOR)].filter(isPostAnchor).map(anchor => api.shortcodeFromHref(anchor.getAttribute("href")))).size;
  }

  function cancelLoadAll(stopMetrics = false) {
    if (!loading) return;
    loading.cancelled = true;
    if (stopMetrics) {
      metricPaused = true;
      cancelMetricLoad();
      if (!metricBlocked) metricStatus = "Abgebrochen";
    }
  }

  function scrollContainer() {
    let element = layout?.root?.parentElement || null;
    while (element && element !== document.body && element !== document.documentElement) {
      const style = getComputedStyle(element);
      const overflowY = style.overflowY;
      if ((overflowY === "auto" || overflowY === "scroll")
        && element.scrollHeight > element.clientHeight + 24) {
        return { element, viewport: false };
      }
      element = element.parentElement;
    }
    return { element: document.scrollingElement || document.documentElement, viewport: true };
  }

  function scrollState(target) {
    if (target.viewport) {
      const scroller = document.scrollingElement || document.documentElement;
      return {
        value: window.scrollY || scroller.scrollTop || 0,
        max: Math.max(0, scroller.scrollHeight - window.innerHeight)
      };
    }
    return {
      value: target.element.scrollTop,
      max: Math.max(0, target.element.scrollHeight - target.element.clientHeight)
    };
  }

  function scrollToPosition(target, value) {
    if (target.viewport) {
      window.scrollTo({ top: value, behavior: "auto" });
      return;
    }
    target.element.scrollTop = value;
  }

  function showOverlay() {
    if (overlay) return overlay;
    const element = document.createElement("div");
    element.className = OVERLAY_CLASS;
    element.dataset.theme = detectTheme();
    const panel = document.createElement("div");
    panel.className = "igsv-overlay__panel";
    panel.setAttribute("role", "status");
    panel.setAttribute("aria-live", "polite");
    const spinner = document.createElement("span");
    spinner.className = "igsv-overlay__spinner";
    spinner.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "igsv-overlay__text";
    label.textContent = "Lade alle Beiträge …";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "igsv-overlay__cancel";
    cancel.textContent = "Abbrechen";
    cancel.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancelLoadAll(true);
    });
    panel.append(spinner, label, cancel);
    element.append(panel);
    document.body.appendChild(element);
    overlay = element;
    return element;
  }

  function hideOverlay() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
  }

  async function startLoadAll() {
    if (loading || !layout) return;
    syncMetricProfile();
    // Explicit bulk load requests all available engagement values too.
    metricActivated = true;
    if (!metricBlocked) metricPaused = false;
    const controller = { cancelled: false };
    const target = scrollContainer();
    const home = scrollState(target).value;
    loading = controller;
    showOverlay();
    updateBar();
    void loadMetricValues(collectItems());

    let stableRounds = 0;
    let rounds = 0;
    try {
      while (!controller.cancelled && rounds < 400 && stableRounds < 3) {
        const before = countLoadedItems();
        const deadline = Date.now() + (rounds === 0 ? 2500 : 1600);
        let grew = false;
        while (!controller.cancelled && Date.now() < deadline) {
          // Instagram loads the next page when its sentinel enters the
          // viewport; the overlay hides that jump until the run finishes.
          scrollToPosition(target, scrollState(target).max);
          await sleep(140);
          if (countLoadedItems() > before) {
            grew = true;
            break;
          }
        }
        if (controller.cancelled) break;
        stableRounds = grew ? 0 : stableRounds + 1;
        rounds += 1;
        updateBar();
        void loadMetricValues(collectItems());
      }
    } finally {
      const cancelled = controller.cancelled;
      if (loading === controller) loading = null;
      structureDirty = true;
      lastSyncAt = 0;
      lastScrollAt = 0;
      if (settings.enabled && shouldWatchGrid()) sync();
      scrollToPosition(target, cancelled ? home : 0);
      hideOverlay();
      updateBar();
      scheduleSync();
    }
  }

  function exportVisiblePosts() {
    if (!ownInstagram) return;
    const rows = api.sortItems(collectItems(), {sort:settings.sort})
      .filter(item => api.isVisible(item.type,settings.filter));
    const seen = new Set();
    const lines = ["URL,Typ,Likes,Kommentare,Views"];
    for (const item of rows) {
      if (seen.has(item.code) || !/^[\w-]{8,64}$/.test(item.code)) continue;
      seen.add(item.code);
      const type = ["photo","video","carousel"].includes(item.type) ? item.type : "";
      const number = value => Number.isFinite(value) && value >= 0 ? Math.trunc(value) : "";
      lines.push([new URL("/p/" + item.code + "/", location.origin).href,type,number(item.likes),
        number(item.comments),number(item.views)].join(","));
    }
    if (lines.length < 2) return;
    const url = URL.createObjectURL(new Blob([lines.join("\r\n") + "\r\n"],{type:"text/csv;charset=utf-8"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = "instagram-sortierte-beitraege.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleBarClick(event) {
    const button = event.target.closest("button");
    if (!button || !bar || !bar.contains(button)) return;

    if (button.classList.contains("igsv-export")) {
      exportVisiblePosts();
      return;
    }
    if (button.dataset.filter) {
      cancelLoadAll();
      settings.filter = button.dataset.filter;
      saveSettings();
      queueFastSync();
      return;
    }
    if (button.dataset.sort) {
      cancelLoadAll();
      settings.sort = api.normalizeSort(button.dataset.sort);
      metricsDirty = true;
      structureDirty = true;
      saveSettings();
      queueFastSync();
      return;
    }
    if (button.classList.contains("igsv-metrics")) {
      if (metricTask) { metricPaused = true; cancelMetricLoad(); updateBar(); }
      else void loadMetricValues(collectItems(),true);
      return;
    }
    if (button.classList.contains("igsv-all")) {
      if (loading) cancelLoadAll(true);
      else void startLoadAll();
    }
  }

  function clearLayout() {
    if (layout) {
      for (const element of [layout.root, layout.grid]) {
        if (!element) continue;
        element.classList.remove(GRID_CLASS);
        if (element.style.getPropertyValue("--igsv-cols")) element.style.removeProperty("--igsv-cols");
        if (element.style.getPropertyValue("--igsv-tile")) element.style.removeProperty("--igsv-tile");
      }
      for (const row of layout.rows || []) row.classList.remove(ROW_CLASS);
      for (const node of layout.root.querySelectorAll("." + AUX_CLASS)) node.classList.remove(AUX_CLASS);
      for (const item of layout.root.querySelectorAll("." + ITEM_CLASS)) {
        item.classList.remove(ITEM_CLASS, HIDDEN_CLASS);
        item.querySelector(":scope > ." + VIEW_BADGE_CLASS)?.remove();
        if (item.dataset.igsvOrdered === "1") item.style.order = "";
        delete item.dataset.igsvOrdered;
      }
      for (const row of layout.rows || []) {
        for (const child of row.children) child.classList.remove(HIDDEN_CLASS);
      }
    }
  }

  function teardown() {
    cancelMetricLoad();
    cancelLoadAll();
    hideOverlay();
    if (applyFrame) {
      cancelAnimationFrame(applyFrame);
      applyFrame = 0;
    }
    clearLayout();
    layout = null;
    structureDirty = true;
    appliedSort = "";
    appliedFilter = "";
    removeBar();
  }

  function scheduleSync(delay = 300) {
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
      syncTimer = 0;
      sync();
    }, delay);
  }

  // A re-render removes and re-inserts every tile, which drops the stored
  // order. Re-applying before the next paint avoids showing the unsorted grid
  // for a moment after a post opens or closes.
  function queueFastSync() {
    if (fastSyncFrame) return;
    fastSyncFrame = requestAnimationFrame(() => {
      fastSyncFrame = 0;
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = 0;
      }
      lastSyncAt = 0;
      sync();
    });
  }

  // Instagram opens posts and reels in a dialog above the profile grid. Any
  // reorder while it opens or closes moves the tiles under the viewport.
  function isPostOverlayOpen() {
    return Boolean(document.querySelector('[role="dialog"], [aria-modal="true"]'));
  }

  function sync() {
    const now = Date.now();
    if (!loading && api.shouldDeferLayout(now, lastScrollAt)) {
      scheduleSync(300);
      return;
    }
    if (now - lastSyncAt < 400) {
      scheduleSync(420);
      return;
    }
    lastSyncAt = now;

    if (!settings.enabled) {
      if (layout || bar) teardown();
      return;
    }

    if (!shouldWatchGrid()) {
      teardown();
      return;
    }

    if (!layout || !layout.root.isConnected || structureDirty) {
      const nextLayout = findLayout();
      if (!nextLayout) {
        if (!layout || !layout.root.isConnected || !isPostOverlayOpen()) teardown();
        return;
      }
      if (layout && (layout.root !== nextLayout.root || layout.grid !== nextLayout.grid || layout.mode !== nextLayout.mode)) clearLayout();
      layout = nextLayout;
      structureDirty = false;
    }
    syncMetricProfile();
    ensureBar();

    if (loading) {
      // Pagination must respect the same native-order guard as apply().
      if (!api.isNativeOrder(settings)) ensureGridClasses();
      const items = collectItems();
      updateBar(items);
      void loadMetricValues(items);
      return;
    }
    apply();
  }

  async function loadSettings() {
    try {
      const stored = await browser.storage.local.get(STORAGE_KEY);
      settings = normalizeSettings(stored?.[STORAGE_KEY]);
    } catch {
      settings = { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      void browser.storage.local.set({ [STORAGE_KEY]: settings });
    } catch {
      // Storage is optional; the in-page controls keep working.
    }
  }

  function handleStorageChange(changes, area) {
    if (area !== "local" || !changes[STORAGE_KEY]) return;
    const next = normalizeSettings(changes[STORAGE_KEY].newValue);
    if (!next.enabled) cancelMetricLoad();
    settings = next;
    metricsDirty = true;
    scheduleSync(0);
  }

  loadSettings().then(() => scheduleSync(0));

  function noteScroll() {
    lastScrollAt = Date.now();
  }

  window.addEventListener("scroll", noteScroll, { passive: true });
  window.addEventListener("resize", () => {
    // Opening a post hides the page scrollbar, which fires a resize with a
    // different width. Recomputing then resizes every tile and shifts the grid.
    if (isPostOverlayOpen()) return;
    scheduleApply();
  }, { passive: true });
  document.addEventListener("scroll", noteScroll, { passive: true, capture: true });

  try {
    browser.storage.onChanged.addListener(handleStorageChange);
  } catch {
    // Older builds without storage events still get the initial settings.
  }

  function nodeHasPostLink(node) {
    if (!node || node.nodeType !== 1) return false;
    if (typeof node.matches === "function" && node.matches(POST_LINK_SELECTOR)) return true;
    return typeof node.querySelector === "function" && Boolean(node.querySelector(POST_LINK_SELECTOR));
  }

  new MutationObserver((mutations) => {
    let changed = false;
    if (!settings.enabled || !shouldWatchGrid()) return;
    for (const mutation of mutations) {
      const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
      if (!target || target.closest?.("." + BAR_CLASS + ", ." + OVERLAY_CLASS + ", ." + VIEW_BADGE_CLASS)) continue;
      if (target.matches?.('script[type="application/json"], script[type="application/ld+json"]')) {
        metricsDirty = true;
        changed = true;
      }
      if (mutation.type === "attributes" && mutation.attributeName === "href") {
        if (target.matches?.("a") && (nodeHasPostLink(target) || api.isPostHref(mutation.oldValue))) changed = true;
      } else if (mutation.type === "attributes" || mutation.type === "characterData") {
        if (layout?.root.contains(target) && target.closest?.("." + ITEM_CLASS)) changed = true;
      } else {
        if ([...mutation.addedNodes, ...mutation.removedNodes].some(nodeHasPostLink)) changed = true;
        if ([...mutation.addedNodes].some(node => node.nodeType === 1 && (node.matches?.('script[type="application/json"], script[type="application/ld+json"]') || node.querySelector?.('script[type="application/json"], script[type="application/ld+json"]')))) {
          metricsDirty = true;
          changed = true;
        }
        if (layout?.root.contains(target) && target.closest?.("." + ITEM_CLASS)) changed = true;
      }
    }
    if (changed && shouldWatchGrid()) {
      structureDirty = true;
        queueFastSync();
      scheduleSync(600);
    } else if (shouldWatchGrid() && (!layout || !layout.root.isConnected || !bar?.isConnected)) scheduleSync(400);
  }).observe(document.documentElement, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeOldValue: true,
    attributeFilter: ["href", "aria-label", "alt", "title"]
  });

  function watchNavigation() {
    if (location.pathname !== currentPath) {
      currentPath = location.pathname;
      if (isProfilePath(currentPath)) {
        metricsDirty = true;
        structureDirty = true;
        scheduleSync(0);
      }
      // A post or reel opened over the profile keeps the sorted grid alive.
      if (!isProfilePath(currentPath) && !isPostPath(currentPath)) {
        teardown();
        structureDirty = true;
        scheduleSync(0);
      }
    }
    if (shouldWatchGrid() && (!layout || !layout.root.isConnected)) {
      structureDirty = true;
      scheduleSync(300);
    }
    setTimeout(watchNavigation, shouldWatchGrid() ? 2500 : 10000);
  }
  setTimeout(watchNavigation, 2500);
})();

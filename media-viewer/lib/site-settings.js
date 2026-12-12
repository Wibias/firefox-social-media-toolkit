(function exposeBlobViewerSites(root) {
  "use strict";

  const STORAGE_KEY = "enabledSites";
  const DEBUG_STORAGE_KEY = "extractDebug";
  const ALL_SITES_KEY = "viewerAllSites";
  const EXCLUDED_SITES_KEY = "viewerExcludedSites";
  const ALL_SITES_ORIGINS = ["*://*/*"];

  function normalizeHost(hostname) {
    const host = String(hostname || "")
      .trim()
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^\[|\]$/g, "");
    if (!host || host === "localhost") {
      return host;
    }
    return host;
  }

  function isIpHost(host) {
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
  }

  function canIncludeSubdomains(host) {
    return Boolean(host) && host.includes(".") && !isIpHost(host) && host !== "localhost";
  }

  function canonicalHost(hostname, includeSubdomains) {
    const host = normalizeHost(hostname);
    if (includeSubdomains && canIncludeSubdomains(host) && host.startsWith("www.")) {
      return host.slice(4);
    }
    return host;
  }

  function normalizeSites(sites) {
    const seen = new Set();
    const next = [];
    for (const site of Array.isArray(sites) ? sites : []) {
      const includeSubdomains = Boolean(site?.includeSubdomains);
      const host = canonicalHost(site?.host, includeSubdomains);
      if (!host) {
        continue;
      }
      const key = `${host}|${includeSubdomains ? "1" : "0"}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      next.push({
        host,
        includeSubdomains: includeSubdomains && canIncludeSubdomains(host)
      });
    }
    return next;
  }

  function hostMatches(hostname, site) {
    const host = normalizeHost(hostname);
    if (!host || !site?.host) {
      return false;
    }
    if (host === site.host) {
      return true;
    }
    return Boolean(site.includeSubdomains) && host.endsWith("." + site.host);
  }

  function matchingSites(hostname, sites) {
    return normalizeSites(sites).filter((site) => hostMatches(hostname, site));
  }

  function isExcluded(hostname, excludedSites) {
    return matchingSites(hostname, excludedSites).length > 0;
  }

  // Exclusions only apply in all-websites mode. With the global switch off,
  // the per-domain enabled list alone decides, so a previously excluded
  // domain that is manually enabled stays on until all-websites is used again.
  function isEnabled(hostname, sites, allSites, excludedSites) {
    if (allSites === true) {
      return !isExcluded(hostname, excludedSites);
    }
    return normalizeSites(sites).some((site) => hostMatches(hostname, site));
  }

  function permissionOrigins(host, includeSubdomains) {
    const normalized = canonicalHost(host, includeSubdomains);
    if (!normalized) {
      return [];
    }
    const origins = [`*://${normalized}/*`];
    if (includeSubdomains && canIncludeSubdomains(normalized)) {
      origins.push(`*://*.${normalized}/*`);
    }
    return origins;
  }

  function contentMatches(sites, allSites) {
    if (allSites === true) {
      return ALL_SITES_ORIGINS.slice();
    }
    const matches = new Set();
    for (const site of normalizeSites(sites)) {
      permissionOrigins(site.host, site.includeSubdomains).forEach((origin) => matches.add(origin));
    }
    return Array.from(matches);
  }

  // Match patterns are not enough to keep excluded domains out while
  // all-websites mode registers *://*/*, so registration needs the
  // excluded origins as excludeMatches alongside the all-sites match.
  function contentExcludeMatches(excludedSites, allSites) {
    if (allSites !== true) {
      return [];
    }
    const matches = new Set();
    for (const site of normalizeSites(excludedSites)) {
      permissionOrigins(site.host, site.includeSubdomains).forEach((origin) => matches.add(origin));
    }
    return Array.from(matches);
  }

  function upsertSite(sites, hostname, includeSubdomains) {
    const host = canonicalHost(hostname, includeSubdomains);
    if (!host) {
      return normalizeSites(sites);
    }
    const next = {
      host,
      includeSubdomains: Boolean(includeSubdomains) && canIncludeSubdomains(host)
    };
    const without = normalizeSites(sites).filter((site) => {
      if (site.host === next.host) {
        return false;
      }
      if (next.includeSubdomains && hostMatches(site.host, next)) {
        return false;
      }
      if (site.includeSubdomains && hostMatches(next.host, site)) {
        return false;
      }
      return true;
    });
    without.push(next);
    return normalizeSites(without);
  }

  function removeMatching(sites, hostname) {
    const host = normalizeHost(hostname);
    return normalizeSites(sites).filter((site) => !hostMatches(host, site));
  }

  function parseMigration(text) {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.enabledSites) || data.enabledSites.length > 1000 ||
        (data.excludedSites !== undefined &&
          (!Array.isArray(data.excludedSites) || data.excludedSites.length > 1000)) ||
        (data.extractDebug !== undefined && typeof data.extractDebug !== "boolean") ||
        (data.allSites !== undefined && typeof data.allSites !== "boolean")) {
      throw new Error("Invalid Viewer settings JSON.");
    }
    for (const site of [...data.enabledSites, ...(data.excludedSites || [])]) {
      if (!site || typeof site.host !== "string" || typeof site.includeSubdomains !== "boolean" ||
          !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(site.host) || site.host.includes("..")) {
        throw new Error("Invalid domain in settings.");
      }
      const url = new URL("https://" + site.host);
      if (url.hostname !== site.host.toLowerCase()) throw new Error("Invalid domain in settings.");
    }
    return {
      enabledSites: normalizeSites(data.enabledSites),
      excludedSites: normalizeSites(data.excludedSites || []),
      extractDebug: data.extractDebug,
      allSites: data.allSites === true
    };
  }

  root.BlobViewerSites = {
    parseMigration,
    STORAGE_KEY,
    DEBUG_STORAGE_KEY,
    ALL_SITES_KEY,
    EXCLUDED_SITES_KEY,
    ALL_SITES_ORIGINS,
    normalizeHost,
    canIncludeSubdomains,
    canonicalHost,
    normalizeSites,
    hostMatches,
    isEnabled,
    isExcluded,
    matchingSites,
    permissionOrigins,
    contentMatches,
    contentExcludeMatches,
    upsertSite,
    removeMatching
  };

  if (typeof module === "object" && module.exports) {
    module.exports = root.BlobViewerSites;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

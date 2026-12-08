(() => {
  "use strict";

  const app_id = "936619743392459";

  function normalizeUrl(value) {
    if (typeof value !== "string") {
      return "";
    }

    return value
      .trim()
      .replace(/\\u0022/gi, '"')
      .replace(/&quot;/gi, '"')
      .replace(/\\u0026/gi, "&")
      .replace(/\\u002f/gi, "/")
      .replace(/\\\//g, "/")
      .replace(/&amp;/gi, "&");
  }

  function isHttpUrl(value) {
    try {
      const url = new URL(normalizeUrl(value));
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }

  function addCandidate(candidates, seen, url, width, height, rank) {
    const normalized = normalizeUrl(url);
    if (!isHttpUrl(normalized) || seen.has(normalized)) {
      return;
    }

    seen.add(normalized);
    candidates.push({
      url: normalized,
      width: Number(width) || 0,
      height: Number(height) || 0,
      rank: Number(rank) || 1
    });
  }

  function candidatesFromUser(user) {
    const candidates = [];
    const seen = new Set();
    const push = (url, width, height, rank) => addCandidate(candidates, seen, url, width, height, rank);

    const info = user?.hd_profile_pic_url_info;
    push(info?.url, info?.width, info?.height, 4);
    push(user?.profile_pic_url_hd, 0, 0, 4);

    const versions = Array.isArray(user?.hd_profile_pic_versions) ? user.hd_profile_pic_versions : [];
    versions.forEach((version) => {
      push(version?.url, version?.width, version?.height, 3);
    });
    push(user?.profile_pic_url, 0, 0, 2);
    return candidates;
  }

  function isProfileUser(user) {
    return Boolean(
      user
      && typeof user === "object"
      && (
        user.hd_profile_pic_url_info
        || user.profile_pic_url_hd
        || user.hd_profile_pic_versions
        || user.profile_pic_url
      )
    );
  }

  function userMatches(user, username, profileId) {
    const wantedUsername = String(username || "").toLowerCase();
    const wantedId = String(profileId || "");
    const actualUsername = String(user?.username || "").toLowerCase();
    const actualId = String(user?.id ?? user?.pk ?? "");
    if (wantedUsername && actualUsername && actualUsername !== wantedUsername) {
      return false;
    }
    if (wantedId && actualId && actualId !== wantedId) {
      return false;
    }
    return isProfileUser(user);
  }

  function usersFromPayload(value) {
    return [
      value?.data?.user,
      value?.data?.xdt_user_info,
      value?.user,
      value
    ].filter(isProfileUser);
  }

  function extractCandidatesFromJson(value, username, profileId) {
    let payload = value;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload);
      } catch {
        return [];
      }
    }

    return usersFromPayload(payload)
      .filter((user) => userMatches(user, username, profileId))
      .flatMap(candidatesFromUser);
  }

  function jsonObjectEnd(text, start, limit = 30000) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    const end = Math.min(text.length, start + limit);
    for (let index = start; index < end; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (char === "\\") {
          escaped = true;
        } else if (char === '"') {
          inString = false;
        }
        continue;
      }

      if (char === '"') {
        inString = true;
      } else if (char === "{") {
        depth += 1;
      } else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          return index;
        }
      }
    }
    return -1;
  }

  function smallestJsonObjectContaining(text, index) {
    let best = "";
    let attempts = 0;
    for (
      let start = text.lastIndexOf("{", index);
      start >= 0 && attempts < 80;
      start = text.lastIndexOf("{", start - 1), attempts += 1
    ) {
      const end = jsonObjectEnd(text, start);
      if (end < index) {
        continue;
      }

      const candidate = text.slice(start, end + 1);
      if (!best || candidate.length < best.length) {
        best = candidate;
      }
    }
    return best;
  }

  function extractCandidatesFromText(value, options = {}) {
    const text = typeof value === "string" ? normalizeUrl(value) : "";
    const username = String(options.username || "").trim();
    const profileId = String(options.profileId || "").trim();
    if (!text || (!username && !/^\d+$/.test(profileId))) {
      return [];
    }

    const escapedUsername = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const anchors = [];
    const addPattern = (pattern) => {
      for (const match of text.matchAll(pattern)) {
        anchors.push(match.index + (match[0].length / 2));
      }
    };
    if (escapedUsername) {
      addPattern(new RegExp(`"username"\\s*:\\s*"${escapedUsername}"`, "gi"));
    }
    if (/^\d+$/.test(profileId)) {
      addPattern(new RegExp(`"(?:profile_id|id|pk)"\\s*:\\s*"?${profileId}"?`, "gi"));
      addPattern(new RegExp(`profilePage_${profileId}`, "gi"));
    }
    if (!anchors.length) {
      return [];
    }

    const searchText = anchors
      .map((anchor) => smallestJsonObjectContaining(text, Math.floor(anchor)))
      .filter(Boolean)
      .join("\n");
    if (!searchText) {
      return [];
    }
    const candidates = [];
    const seen = new Set();
    const push = (url, width, height, rank) => addCandidate(candidates, seen, url, width, height, rank);
    const hdInfoPattern = /"hd_profile_pic_url_info"\s*:\s*\{([\s\S]{0,800}?)\}/i;
    const hdInfo = hdInfoPattern.exec(searchText);
    if (hdInfo) {
      const body = hdInfo[1];
      const url = /"url"\s*:\s*"([^"]+)"/i.exec(body)?.[1] || "";
      const width = /"width"\s*:\s*(\d+)/i.exec(body)?.[1] || 0;
      const height = /"height"\s*:\s*(\d+)/i.exec(body)?.[1] || 0;
      push(url, width, height, 4);
    }

    for (const match of searchText.matchAll(/"profile_pic_url_hd"\s*:\s*"([^"]+)"/gi)) {
      push(match[1], 0, 0, 4);
    }

    const versionsPattern = /"hd_profile_pic_versions"\s*:\s*\[([\s\S]{0,4000}?)\]/i;
    const versions = versionsPattern.exec(searchText)?.[1] || "";
    for (const match of versions.matchAll(/"url"\s*:\s*"([^"]+)"([\s\S]{0,300}?)/gi)) {
      const tail = match[2];
      const width = /"width"\s*:\s*(\d+)/i.exec(tail)?.[1] || 0;
      const height = /"height"\s*:\s*(\d+)/i.exec(tail)?.[1] || 0;
      push(match[1], width, height, 3);
    }

    for (const match of searchText.matchAll(/"profile_pic_url"\s*:\s*"([^"]+)"/gi)) {
      push(match[1], 0, 0, 2);
    }
    return candidates;
  }

  function sortCandidates(candidates) {
    return candidates.slice().sort((left, right) =>
      (right.rank - left.rank)
      || (right.width - left.width)
      || (right.height - left.height)
    );
  }

  function hasHdCandidate(candidates) {
    return candidates.some((candidate) => candidate.rank >= 3);
  }

  function requestOutcome(status) {
    if (status === 429) return "rate-limited";
    if (status === 403) return "forbidden";
    if (status >= 400) return `http-${status}`;
    return "no-hd";
  }

  function extractProfileIdFromText(value, username) {
    const text = typeof value === "string" ? normalizeUrl(value) : "";
    const escapedUsername = String(username || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      /"profile_id"\s*:\s*"(\d+)"/i,
      /"profilePage_(\d+)"/i,
      escapedUsername
        ? new RegExp(`"id"\\s*:\\s*"(\\d+)"[\\s\\S]{0,300}?"username"\\s*:\\s*"${escapedUsername}"`, "i")
        : null,
      escapedUsername
        ? new RegExp(`"username"\\s*:\\s*"${escapedUsername}"[\\s\\S]{0,300}?"id"\\s*:\\s*"(\\d+)"`, "i")
        : null
    ];

    for (const pattern of patterns) {
      const match = pattern?.exec(text);
      if (match) {
        return match[1];
      }
    }
    return "";
  }

  async function fetchCandidatesDetailed(fetchImpl, url, options = {}) {
    const headers = {
      "X-IG-App-ID": app_id,
      "X-ASBD-ID": "129477",
      "X-IG-WWW-Claim": "0",
      "X-Requested-With": "XMLHttpRequest"
    };

    const response = await fetchImpl(url, {
      credentials: "include",
      headers,
      referrer: typeof location !== "undefined" ? location.href : undefined
    });
    if (!response || response.ok === false) {
      return { status: Number(response?.status) || 0, candidates: [] };
    }

    const text = await response.text();
    const jsonCandidates = extractCandidatesFromJson(text, options.username, options.profileId);
    const candidates = sortCandidates(jsonCandidates.length
      ? jsonCandidates
      : extractCandidatesFromText(text, options));
    return {
      status: Number(response.status) || 200,
      candidates: hasHdCandidate(candidates) ? candidates : []
    }
  }

  async function fetchCandidates(fetchImpl, url, options = {}) {
    return (await fetchCandidatesDetailed(fetchImpl, url, options)).candidates;
  }

  async function resolveCandidates(options) {
    const username = String(options?.username || "").trim();
    const profileId = String(options?.profileId || "").trim();
    const fetchImpl = typeof options?.fetchImpl === "function" ? options.fetchImpl : fetch;
    const onDebug = typeof options?.onDebug === "function" ? options.onDebug : null;

    const networkPayloads = (Array.isArray(options?.networkPayloads) ? options.networkPayloads : [])
      .map((payload) => typeof payload === "string" ? payload : payload?.text || "")
      .filter(Boolean);
    const capturedCandidates = networkPayloads.length
      ? extractCandidatesFromText(networkPayloads.join("\n"), { username, profileId })
      : [];
    const capturedHd = sortCandidates(capturedCandidates).filter((candidate) => candidate.rank >= 3);
    if (capturedHd.length) {
      onDebug?.({ endpoint: "page network capture", outcome: "hd", candidates: capturedHd.length });
      return capturedHd;
    }

    const pageCandidates = sortCandidates(
      extractCandidatesFromText(options?.pageHtml || "", { username, profileId })
    );
    const pageHd = pageCandidates.filter((candidate) => candidate.rank >= 3);
    if (pageHd.length) {
      onDebug?.({ endpoint: "current page DOM", outcome: "hd", candidates: pageHd.length });
      return pageHd;
    }

    const endpoints = [];
    if (/^[a-z0-9._]{1,30}$/i.test(username)) {
      endpoints.push(`https://i.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
      endpoints.push(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
    }
    if (/^\d+$/.test(profileId)) {
      endpoints.push(`/api/v1/users/${encodeURIComponent(profileId)}/info/`);
    }

    for (const endpoint of endpoints) {
      try {
        const result = await fetchCandidatesDetailed(fetchImpl, endpoint, { username, profileId });
        if (result.candidates.length) {
          onDebug?.({ endpoint, outcome: "hd", status: result.status, candidates: result.candidates.length });
          return result.candidates;
        }
        onDebug?.({ endpoint, outcome: requestOutcome(result.status), status: result.status });
        if (result.status === 429) {
          break;
        }
      } catch {
        onDebug?.({ endpoint, outcome: "request-failed", status: 0 });
        // Try the next Instagram response shape or the DOM fallback.
      }
    }

    onDebug?.({ endpoint: "current page DOM", outcome: "fallback-small", candidates: 0 });
    return [];
  }

  const api = {
    candidatesFromUser,
    extractCandidatesFromJson,
    extractCandidatesFromText,
    extractProfileIdFromText,
    normalizeUrl,
    resolveCandidates,
    sortCandidates
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    globalThis.BlobImageViewerProfileImages = api;
  }
})();

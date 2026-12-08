(() => {
  "use strict";

  // Instagram ships every rendition of a post in its API payloads:
  // image_versions2.candidates and video_versions each carry width, height and
  // a signed CDN URL. The DOM only exposes the variant chosen for the current
  // layout, so these payloads are the reliable route to the original file.
  const maxPayloadChars = 8 * 1024 * 1024;
  const maxWalkDepth = 24;
  const shortcodePathPattern = /^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/;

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

  function urlPath(value) {
    try {
      return new URL(normalizeUrl(value)).pathname;
    } catch {
      return "";
    }
  }

  // Some payload URLs carry byte-range markers from the media pipeline. Those
  // partial URLs are not standalone files, so request the whole asset.
  function mediaUrl(value) {
    const normalized = normalizeUrl(value);
    try {
      const url = new URL(normalized);
      ["bytestart", "byteend", "range"].forEach((key) => {
        url.searchParams.delete(key);
      });
      return url.href;
    } catch {
      return normalized;
    }
  }

  function addVersion(list, seen, entry) {
    const url = mediaUrl(entry?.url);
    if (!isHttpUrl(url) || seen.has(url)) {
      return;
    }

    seen.add(url);
    list.push({
      url,
      width: Number(entry?.width) || 0,
      height: Number(entry?.height) || 0,
      bitrate: Number(entry?.bitrate) || 0
    });
  }

  function dashAttribute(attributes, name) {
    const doubleQuoted = new RegExp(name + '\\s*=\\s*"([^"]*)"', "i").exec(attributes);
    if (doubleQuoted) {
      return doubleQuoted[1];
    }
    const singleQuoted = new RegExp(name + "\\s*=\\s*'([^']*)'", "i").exec(attributes);
    return singleQuoted ? singleQuoted[1] : "";
  }

  // DASH posts ship video and audio as separate files. Only standalone
  // BaseURL files are usable; segment templates need the manifest to play.
  function dashRepresentations(xml) {
    const videos = [];
    const audios = [];
    const seen = new Set();
    const pattern = /<Representation\b([^>]*)>([\s\S]*?)<\/Representation>/gi;
    let match;
    while ((match = pattern.exec(xml))) {
      const attributes = match[1] || "";
      const base = /<BaseURL>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/BaseURL>/i.exec(match[2] || "");
      const url = base ? normalizeUrl(base[1].trim()) : "";
      if (!url || url.includes("$") || !isHttpUrl(url)) {
        continue;
      }
      const normalized = mediaUrl(url);
      if (seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      const mime = String(dashAttribute(attributes, "mimeType") || "").toLowerCase();
      const codecs = String(dashAttribute(attributes, "codecs") || "").toLowerCase();
      const isAudio = mime.startsWith("audio/")
        || (/mp4a|opus|aac|ac-3|ec-3/.test(codecs) && !/avc|hvc|hev|vp0?9|av01/.test(codecs));
      (isAudio ? audios : videos).push({
        url: normalized,
        width: Number(dashAttribute(attributes, "width")) || 0,
        height: Number(dashAttribute(attributes, "height")) || 0,
        bitrate: Number(dashAttribute(attributes, "bandwidth")) || 0
      });
    }
    return { videos, audios };
  }

  function versionsFrom(media) {
    const videos = [];
    const images = [];
    const audios = [];
    const videoSeen = new Set();
    const imageSeen = new Set();
    const audioSeen = new Set();
    if (Array.isArray(media?.video_versions)) {
      media.video_versions.forEach((entry) => addVersion(videos, videoSeen, entry));
    }
    if (typeof media?.video_dash_manifest === "string" && media.video_dash_manifest) {
      const dash = dashRepresentations(media.video_dash_manifest);
      dash.videos.forEach((entry) => addVersion(videos, videoSeen, entry));
      dash.audios.forEach((entry) => addVersion(audios, audioSeen, entry));
    }
    const candidates = media?.image_versions2?.candidates;
    if (Array.isArray(candidates)) {
      candidates.forEach((entry) => addVersion(images, imageSeen, entry));
    }
    return { videos, images, audios };
  }

  function entryFromMedia(media) {
    const versions = versionsFrom(media);
    // Carousel children carry their own renditions but not the post code that
    // the URL exposes, so keep them with the parent entry.
    if (Array.isArray(media.carousel_media)) {
      media.carousel_media.forEach((item) => {
        const childVersions = versionsFrom(item);
        versions.videos.push(...childVersions.videos);
        versions.images.push(...childVersions.images);
        versions.audios.push(...childVersions.audios);
      });
    }
    if (!versions.videos.length && !versions.images.length && !versions.audios.length) {
      return null;
    }

    return {
      shortcode: typeof media.code === "string" && media.code
        ? media.code
        : (typeof media.shortcode === "string" ? media.shortcode : ""),
      mediaId: media.pk != null
        ? String(media.pk)
        : (media.media_id != null ? String(media.media_id) : ""),
      videos: versions.videos,
      images: versions.images,
      audios: versions.audios
    };
  }

  function walk(value, entries, depth) {
    if (!value || typeof value !== "object" || depth > maxWalkDepth) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => walk(item, entries, depth + 1));
      return;
    }

    const entry = entryFromMedia(value);
    if (entry) {
      entries.push(entry);
    }
    Object.keys(value).forEach((key) => {
      const child = value[key];
      if (child && typeof child === "object") {
        walk(child, entries, depth + 1);
      }
    });
  }

  function closeIndex(text, start, openChar, closeChar) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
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
      } else if (char === openChar) {
        depth += 1;
      } else if (char === closeChar) {
        depth -= 1;
        if (depth === 0) {
          return index;
        }
      }
    }
    return -1;
  }

  function versionsInBlock(block) {
    const list = [];
    const seen = new Set();
    let from = 0;
    while (from < block.length) {
      const urlIndex = block.indexOf('"url"', from);
      if (urlIndex === -1) {
        break;
      }

      const objectStart = block.lastIndexOf("{", urlIndex);
      const objectStop = objectStart === -1 ? -1 : closeIndex(block, objectStart, "{", "}");
      if (objectStop === -1) {
        break;
      }

      const objectText = block.slice(objectStart, objectStop + 1);
      const url = /"url"\s*:\s*"([^"]+)"/.exec(objectText)?.[1] || "";
      const width = Number(/"width"\s*:\s*(\d+)/.exec(objectText)?.[1]) || 0;
      const height = Number(/"height"\s*:\s*(\d+)/.exec(objectText)?.[1]) || 0;
      addVersion(list, seen, { url, width, height });
      from = objectStop + 1;
    }
    return list;
  }

  function shortcodeBefore(text, index) {
    const window = text.slice(Math.max(0, index - 8000), index);
    let found = "";
    const pattern = /"code"\s*:\s*"([A-Za-z0-9_-]{5,})"/g;
    let match;
    while ((match = pattern.exec(window))) {
      found = match[1];
    }
    return found;
  }

  function extractFromText(text, entries) {
    const normalized = normalizeUrl(text);
    const collect = (marker, key) => {
      const pattern = new RegExp(marker, "g");
      let match;
      while ((match = pattern.exec(normalized))) {
        const start = normalized.indexOf("[", match.index);
        if (start === -1) {
          continue;
        }

        const end = closeIndex(normalized, start, "[", "]");
        if (end === -1) {
          continue;
        }

        const list = versionsInBlock(normalized.slice(start, end + 1));
        if (!list.length) {
          continue;
        }

        entries.push({
          shortcode: shortcodeBefore(normalized, match.index),
          mediaId: "",
          videos: key === "videos" ? list : [],
          images: key === "images" ? list : [],
          audios: []
        });
      }
    };

    collect('"video_versions"\\s*:\\s*', "videos");
    collect('"image_versions2"\\s*:\\s*\\{\\s*"candidates"\\s*:\\s*', "images");

    const dashPattern = /"video_dash_manifest"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let dashMatch;
    while ((dashMatch = dashPattern.exec(normalized))) {
      let xml = "";
      try {
        xml = JSON.parse('"' + dashMatch[1] + '"');
      } catch {
        continue;
      }
      const dash = dashRepresentations(xml);
      if (!dash.videos.length && !dash.audios.length) {
        continue;
      }
      entries.push({
        shortcode: shortcodeBefore(normalized, dashMatch.index),
        mediaId: "",
        videos: dash.videos,
        images: [],
        audios: dash.audios
      });
    }
  }

  function mergeEntries(entries) {
    const merged = new Map();
    const add = (list, versions) => {
      versions.forEach((version) => {
        if (!list.some((existing) => existing.url === version.url)) {
          list.push(version);
        }
      });
    };

    entries.forEach((entry) => {
      const key = entry.shortcode + "|" + entry.mediaId;
      if (!merged.has(key)) {
        merged.set(key, {
          shortcode: entry.shortcode,
          mediaId: entry.mediaId,
          videos: [],
          images: [],
          audios: []
        });
      }

      const target = merged.get(key);
      add(target.videos, entry.videos);
      add(target.images, entry.images);
      add(target.audios, entry.audios);
    });
    return Array.from(merged.values());
  }

  function extractMediaVersions(input) {
    const entries = [];
    if (input && typeof input === "object") {
      walk(input, entries, 0);
      return mergeEntries(entries);
    }
    if (typeof input !== "string" || !input || input.length > maxPayloadChars) {
      return entries;
    }

    let parsed = null;
    try {
      parsed = JSON.parse(input);
    } catch {
      parsed = null;
    }
    if (parsed) {
      walk(parsed, entries, 0);
    } else {
      extractFromText(input, entries);
    }
    return mergeEntries(entries);
  }

  function area(version) {
    return (Number(version?.width) || 0) * (Number(version?.height) || 0);
  }

  function sortedBySize(versions) {
    return (Array.isArray(versions) ? versions : [])
      .filter((version) => version && version.url)
      .slice()
      .sort((left, right) =>
        (area(right) - area(left))
        || ((right.width || 0) - (left.width || 0))
      );
  }

  function pickLargest(versions) {
    return sortedBySize(versions)[0] || null;
  }

  function shortcodeFromPath(pathname) {
    const match = shortcodePathPattern.exec(String(pathname || ""));
    return match ? match[1] : "";
  }

  // /stories/<user>/<mediaId>/ — the trailing segment is the story media id,
  // which the payload exposes as pk. A story has no shortcode, so this is the
  // only exact identifier the URL carries.
  function storyMediaIdFromPath(pathname) {
    const match = /^\/stories\/[^/]+\/(\d{5,})\/?(?:$|[?#])/i.exec(String(pathname || ""));
    return match ? match[1] : "";
  }

  function imageCandidatesFor(entries, options = {}) {
    const shortcode = String(options.shortcode || "").trim();
    const mediaId = String(options.mediaId || "").trim();
    const displayedPath = urlPath(options.displayedUrl || "");
    const list = (Array.isArray(entries) ? entries : []).filter(Boolean);
    // A photo keeps the same CDN pathname for every rendition; only the size
    // query changes. Matching on it therefore identifies the whole photo.
    const pathMatches = displayedPath
      ? list.filter((entry) => entry.images.some((image) => urlPath(image.url) === displayedPath))
      : [];
    const shortcodeMatches = shortcode
      ? list.filter((entry) => entry.shortcode === shortcode)
      : [];
    const mediaIdMatches = mediaId
      ? list.filter((entry) => entry.mediaId === mediaId)
      : [];
    // Never guess between unrelated posts: without a path or shortcode match
    // the only safe payload is a single-media response.
    if (!mediaIdMatches.length && !pathMatches.length && !shortcodeMatches.length) {
      return list.length === 1 ? sortedBySize(list[0].images) : [];
    }

    const preferred = mediaIdMatches.length
      ? mediaIdMatches
      : pathMatches.length
        ? pathMatches
        : shortcodeMatches;
    const rest = list.filter((entry) => !preferred.includes(entry));
    const preferredImages = preferred.flatMap((entry) => entry.images);
    const restImages = rest.flatMap((entry) => entry.images);
    // Carousel children share one entry, so "preferred" alone is not enough:
    // sizing that whole entry first would hand back a bigger neighbouring
    // slide. The rendered pathname identifies the clicked asset exactly, so
    // its renditions always go first.
    const exactImages = displayedPath
      ? list
        .flatMap((entry) => entry.images)
        .filter((image) => urlPath(image.url) === displayedPath)
      : [];

    const ordered = [];
    const seen = new Set();
    [exactImages, preferredImages, restImages].forEach((images) => {
      sortedBySize(images).forEach((image) => {
        if (seen.has(image.url)) {
          return;
        }
        seen.add(image.url);
        ordered.push(image);
      });
    });
    return ordered;
  }

  function videoCandidates(entries, options = {}) {
    const shortcode = String(options.shortcode || "").trim();
    const preferred = [];
    const rest = [];
    (Array.isArray(entries) ? entries : []).forEach((entry) => {
      if (!entry) {
        return;
      }
      const target = shortcode && entry.shortcode === shortcode ? preferred : rest;
      target.push(...entry.videos);
    });

    const seen = new Set();
    return sortedBySize(preferred).concat(sortedBySize(rest)).filter((video) => {
      if (seen.has(video.url)) {
        return false;
      }
      seen.add(video.url);
      return true;
    });
  }

  function aspectMatches(version, aspectRatio) {
    const width = Number(version?.width) || 0;
    const height = Number(version?.height) || 0;
    if (!width || !height || !aspectRatio) {
      return false;
    }

    const tolerance = Math.max(0.02, aspectRatio * 0.05);
    return Math.abs((width / height) - aspectRatio) <= tolerance;
  }

  function uniqueSorted(versions) {
    const seen = new Set();
    return sortedBySize(versions).filter((version) => {
      if (seen.has(version.url)) {
        return false;
      }
      seen.add(version.url);
      return true;
    });
  }

  function uniqueAudios(entries) {
    const seen = new Set();
    return (Array.isArray(entries) ? entries : [])
      .flatMap((entry) => (Array.isArray(entry?.audios) ? entry.audios : []))
      .filter((audio) => {
        if (!audio || !audio.url || seen.has(audio.url)) {
          return false;
        }
        seen.add(audio.url);
        return true;
      })
      .sort((left, right) => (right.bitrate || 0) - (left.bitrate || 0));
  }

  // A story has no shortcode in the URL, so the payload alone cannot tell two
  // items apart. The clicked <video> element does: its poster is the item's
  // thumbnail and its blob is fed from that item's CDN files.
  function videoCandidatesFor(entries, options = {}) {
    const list = (Array.isArray(entries) ? entries : []).filter(Boolean);
    const mediaId = String(options.mediaId || "").trim();
    const posterUrl = normalizeUrl(options.posterUrl || "");
    const posterPath = isHttpUrl(posterUrl) ? urlPath(posterUrl) : "";
    const networkPaths = new Set(
      (Array.isArray(options.networkUrls) ? options.networkUrls : [])
        .map((url) => urlPath(url))
        .filter(Boolean)
    );
    const shortcode = String(options.shortcode || "").trim();
    const aspectRatio = Number(options.aspectRatio) || 0;

    const posterMatches = posterPath
      ? list.filter((entry) => entry.images.some((image) => urlPath(image.url) === posterPath))
      : [];
    const networkMatches = networkPaths.size
      ? list.filter((entry) => entry.videos.some((video) => networkPaths.has(urlPath(video.url))))
      : [];
    const shortcodeMatches = shortcode
      ? list.filter((entry) => entry.shortcode === shortcode)
      : [];
    const mediaIdMatches = mediaId
      ? list.filter((entry) => entry.mediaId === mediaId)
      : [];

    const step = mediaIdMatches.length
      ? { entries: mediaIdMatches, matched: "media-id" }
      : posterMatches.length
        ? { entries: posterMatches, matched: "poster" }
        : shortcodeMatches.length
          ? { entries: shortcodeMatches, matched: "shortcode" }
          : networkMatches.length
            ? { entries: networkMatches, matched: "network" }
            : null;
    if (step) {
      // A carousel folds every child into the parent entry. Only a poster match
      // identifies one child; a shortcode or media id names the whole item, so
      // narrowing there would pick an arbitrary slide whose file then fails the
      // duration check and forces a recording.
      const withVideos = step.entries.filter((entry) => entry.videos.length);
      const scope = step.matched === "poster" && withVideos.length
        ? [withVideos.reduce((best, entry) =>
          (entry.videos.length < best.videos.length ? entry : best))]
        : step.entries;
      const versions = uniqueSorted(scope.flatMap((entry) => entry.videos));
      if (versions.length) {
        // More than one CDN file means the scope still holds several assets;
        // the caller must verify the duration strictly before accepting one.
        const assets = new Set(versions.map((version) => urlPath(version.url)));
        return {
          versions,
          matched: step.matched,
          strict: assets.size > 1,
          audios: uniqueAudios(scope)
        };
      }
    }

    if (list.length === 1) {
      const versions = sortedBySize(list[0].videos);
      if (versions.length) {
        return { versions, matched: "single", audios: uniqueAudios(list) };
      }
    }

    // Last resort: the item's aspect ratio narrows the list, and the caller
    // still verifies duration before accepting a file.
    if (aspectRatio) {
      const versions = uniqueSorted(list.flatMap((entry) => entry.videos))
        .filter((version) => aspectMatches(version, aspectRatio));
      if (versions.length) {
        const selected = new Set(versions.map((version) => version.url));
        const matchedEntries = list.filter((entry) =>
          (Array.isArray(entry.videos) ? entry.videos : []).some((video) => selected.has(video.url))
        );
        return { versions, matched: "aspect", audios: uniqueAudios(matchedEntries) };
      }
    }

    return { versions: [], matched: "", audios: [] };
  }

  const api = {
    extractMediaVersions,
    imageCandidatesFor,
    normalizeUrl,
    pickLargest,
    shortcodeFromPath,
    storyMediaIdFromPath,
    sortedBySize,
    videoCandidates,
    videoCandidatesFor
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    globalThis.BlobImageViewerMediaVersions = api;
  }
})();

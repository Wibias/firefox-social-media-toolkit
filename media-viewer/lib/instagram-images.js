(() => {
  "use strict";

  // Instagram serves post photos from these CDN hosts. Post pages keep the
  // largest render in srcset, so the displayed <img> is often a downscaled
  // variant of the same asset.
  const instagramCdnHostPattern =
    /(^|\.)(cdninstagram|fbcdn)\.(com|net)$|(^|\.)instagram\.com$/i;

  function parseSrcsetWidthToken(token) {
    const match = /^\s*(\d+)w\s*$/.exec(token);
    return match ? Number.parseInt(match[1], 10) : 0;
  }

  function parseSrcsetDensityToken(token) {
    const match = /^\s*(\d+(?:\.\d+)?)x\s*$/.exec(token);
    return match ? Number.parseFloat(match[1]) : 0;
  }

  // Returns [{ url, width, density }] with width-descriptor entries preferred
  // over density-descriptor entries; callers should not mix the two scales.
  function parseSrcset(srcset) {
    if (typeof srcset !== "string" || !srcset.trim()) {
      return [];
    }

    const candidates = [];
    srcset.split(",").forEach((entry) => {
      const parts = entry.trim().split(/\s+/);
      const url = parts.shift();
      if (!url) {
        return;
      }

      let width = 0;
      let density = 0;
      parts.forEach((token) => {
        width = width || parseSrcsetWidthToken(token);
        density = density || parseSrcsetDensityToken(token);
      });
      candidates.push({ url, width, density });
    });
    return candidates;
  }

  function largestWidthCandidate(candidates) {
    let best = null;
    candidates.forEach((candidate) => {
      if (candidate.width > 0 && (!best || candidate.width > best.width)) {
        best = candidate;
      }
    });
    return best;
  }

  function largestDensityCandidate(candidates) {
    let best = null;
    candidates.forEach((candidate) => {
      if (candidate.density > 0 && (!best || candidate.density > best.density)) {
        best = candidate;
      }
    });
    return best;
  }

  function isHttpImageUrl(url) {
    if (typeof url !== "string" || !url) {
      return false;
    }
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  function isInstagramHost(url) {
    if (!isHttpImageUrl(url)) {
      return false;
    }
    return instagramCdnHostPattern.test(new URL(url).hostname);
  }

  // Srcset entries may be relative or protocol-relative; resolve them
  // against the document so the viewer tab can load them directly.
  function resolveCandidateUrl(url, baseUri) {
    if (typeof baseUri !== "string" || !baseUri) {
      return url;
    }

    try {
      return new URL(url, baseUri).href;
    } catch {
      return url;
    }
  }

  function isImageFileHref(value) {
    if (typeof value !== "string" || !value.trim()) {
      return false;
    }
    try {
      const url = new URL(value, "https://example.invalid/");
      return /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(url.pathname);
    } catch {
      return false;
    }
  }

  function imageSourceDescriptors(img) {
    const values = [];
    const add = (value) => {
      if (typeof value === "string" && value.trim()) {
        values.push(value);
      }
    };
    add(img.getAttribute?.("srcset"));
    add(typeof img.srcset === "string" ? img.srcset : "");
    add(img.getAttribute?.("data-srcset"));
    const picture = typeof img.closest === "function" ? img.closest("picture") : null;
    picture?.querySelectorAll?.("source").forEach((source) => {
      add(source.getAttribute("srcset"));
      add(source.getAttribute("data-srcset"));
    });
    return values;
  }

  // Picks the largest URL an <img> element exposes. Width candidates and
  // density candidates describe different scales, so prefer the width list and
  // only fall back to density or plain src when no width list exists.
  function selectFullSizeImageUrl(img) {
    if (!img || typeof img.getAttribute !== "function") {
      return null;
    }

    const candidates = imageSourceDescriptors(img).flatMap(parseSrcset);
    const srcCandidates = parseSrcset(img.getAttribute("src") || "");
    const currentSrc = typeof img.currentSrc === "string" && img.currentSrc ? img.currentSrc : "";

    const bestWidth = largestWidthCandidate(candidates)
      || (currentSrc ? { url: currentSrc, width: 0, density: 0 } : null)
      || largestWidthCandidate(srcCandidates);
    if (bestWidth && bestWidth.width > 0) {
      return {
        url: resolveCandidateUrl(bestWidth.url, img.baseURI),
        width: bestWidth.width,
        height: 0,
        selection: "srcset-width"
      };
    }

    const bestDensity = largestDensityCandidate(candidates) || largestDensityCandidate(srcCandidates);
    const explicitFull = ["data-original", "data-full", "data-large", "data-zoom-image", "data-image"]
      .map((name) => img.getAttribute?.(name) || "")
      .find((value) => Boolean(value) && isHttpImageUrl(resolveCandidateUrl(value, img.baseURI))) || "";
    const plainSrc = explicitFull || currentSrc || img.getAttribute("src") || "";
    const fallbackUrl = (bestDensity && bestDensity.url) || plainSrc;
    const resolvedUrl = resolveCandidateUrl(fallbackUrl, img.baseURI);
    if (isHttpImageUrl(resolvedUrl)) {
      return {
        url: resolvedUrl,
        width: bestDensity ? Math.round(img.naturalWidth * bestDensity.density) : img.naturalWidth,
        height: bestDensity ? Math.round(img.naturalHeight * bestDensity.density) : img.naturalHeight,
        selection: bestDensity ? "srcset-density" : "src"
      };
    }

    return null;
  }

  // All usable variants, largest first, so the viewer can fall back when a
  // specific CDN variant fails to load or decode.
  function selectFullSizeImageCandidates(img) {
    if (!img || typeof img.getAttribute !== "function") {
      return [];
    }

    const seen = new Set();
    const resolved = [];
    const push = (url, width, density) => {
      const full = resolveCandidateUrl(url, img.baseURI);
      if (!isHttpImageUrl(full) || seen.has(full)) {
        return;
      }

      seen.add(full);
      resolved.push({ url: full, width, density });
    };

    imageSourceDescriptors(img).flatMap(parseSrcset).forEach((candidate) => {
      push(candidate.url, candidate.width, candidate.density);
    });
    ["data-original", "data-full", "data-large", "data-zoom-image", "data-image"]
      .forEach((name) => {
        const value = img.getAttribute?.(name);
        if (typeof value === "string" && value) {
          push(value, 0, 0);
        }
      });
    parseSrcset(img.getAttribute("src") || "").forEach((candidate) => {
      push(candidate.url, candidate.width, candidate.density);
    });
    [img.getAttribute?.("data-src"), img.src]
      .filter((url) => typeof url === "string" && url)
      .forEach((url) => push(url, 0, 0));
    const anchor = typeof img.closest === "function" ? img.closest("a[href]") : null;
    const anchorHref = anchor?.getAttribute?.("href") || "";
    if (isImageFileHref(anchorHref)) {
      push(anchorHref, 0, 0);
    }
    if (typeof img.currentSrc === "string" && img.currentSrc) {
      push(img.currentSrc, 0, 0);
    }

    resolved.sort((left, right) => (right.width - left.width) || (right.density - left.density));
    return resolved.map((candidate) => candidate.url);
  }

  const imageUtils = {
    parseSrcset,
    selectFullSizeImageUrl,
    selectFullSizeImageCandidates,
    isHttpImageUrl,
    isInstagramHost,
    isImageFileHref
  };

  if (typeof module === "object" && module.exports) {
    module.exports = imageUtils;
  } else {
    globalThis.BlobImageViewerImages = imageUtils;
  }
})();

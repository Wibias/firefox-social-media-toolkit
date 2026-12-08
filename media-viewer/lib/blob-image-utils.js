(function exposeBlobImageViewerUtils(root) {
  "use strict";

  const BLOB_URL_PATTERN = /^blob:/i;

  function toBlobUrl(candidate) {
    if (typeof candidate !== "string") {
      return null;
    }

    const value = candidate.trim();
    return BLOB_URL_PATTERN.test(value) ? value : null;
  }

  function getBlobMediaUrl(media) {
    if (!media || typeof media !== "object") {
      return null;
    }

    return toBlobUrl(media.currentSrc) || toBlobUrl(media.src);
  }

  const getBlobImageUrl = getBlobMediaUrl;

  function uniqueBlobUrls(mediaElements) {
    return Array.from(
      new Set((mediaElements || []).map(getBlobMediaUrl).filter(Boolean))
    );
  }

  function withTimeout(promise, timeoutMs) {
    const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1500;

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error(`Operation timed out after ${duration}ms`));
      }, duration);

      Promise.resolve(promise).then(
        (value) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  function readBlobUrl(candidate, fetchImpl, timeoutMs) {
    const blobUrl = toBlobUrl(candidate);
    if (!blobUrl) {
      return Promise.reject(new Error("Invalid blob URL"));
    }

    const read = typeof fetchImpl === "function" ? fetchImpl : root.fetch;
    if (typeof read !== "function") {
      return Promise.reject(new Error("Fetch is unavailable"));
    }

    const duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000;
    const controller = typeof root.AbortController === "function"
      ? new root.AbortController()
      : null;
    let timer = 0;
    const fetchOptions = controller ? { signal: controller.signal } : undefined;
    const operation = Promise.resolve(read(blobUrl, fetchOptions)).then(async (response) => {
      if (!response || response.ok === false || typeof response.blob !== "function") {
        throw new Error("The blob could not be read");
      }

      const blob = await response.blob();
      return {
        bytes: await blob.arrayBuffer(),
        mimeType: typeof blob.type === "string" ? blob.type : ""
      };
    });
    const timeout = new Promise((resolve, reject) => {
      timer = root.setTimeout(() => {
        controller?.abort();
        reject(new Error(`Blob read timed out after ${duration}ms`));
      }, duration);
    });

    return Promise.race([operation, timeout]).finally(() => root.clearTimeout(timer));
  }

  const utils = {
    getBlobMediaUrl,
    getBlobImageUrl,
    readBlobUrl,
    toBlobUrl,
    uniqueBlobUrls,
    withTimeout
  };

  if (typeof module === "object" && module.exports) {
    module.exports = utils;
  } else {
    root.BlobImageViewerUtils = utils;
  }
})(globalThis);

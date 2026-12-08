(() => {
  if (/(^|\.)tiktok\.com$/i.test(location.hostname || "")) {
    window.__blobViewerTikTokEarlyOptIn = true;
  }
})();

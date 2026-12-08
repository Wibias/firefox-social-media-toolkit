(() => {
  "use strict";

  if (window.__SMB_TIKTOK_API__) return;

  const core = window.__SMB_TIKTOK_CORE__;
  if (!core) return;

  window.__SMB_TIKTOK_API__ = { lookup: core.lookup, block: core.block };

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== "smb-tiktok" || !data.requestId) return;
    if (data.action === "ping") {
      window.postMessage({
        source: "smb-tiktok-result",
        requestId: data.requestId,
        result: { type: "pong" },
      }, "*");
      return;
    }
    const action = data.action === "block" ? "block" : "lookup";
    Promise.resolve(window.__SMB_TIKTOK_API__[action](String(data.username || ""), String(data.csrfToken || "")))
      .then((result) => {
        window.postMessage({
          source: "smb-tiktok-result",
          requestId: data.requestId,
          result: result || { type: "error", message: "Leere Antwort" },
        }, "*");
      })
      .catch((error) => {
        window.postMessage({
          source: "smb-tiktok-result",
          requestId: data.requestId,
          result: { type: "error", message: error?.message || String(error) },
        }, "*");
      });
  });
})();

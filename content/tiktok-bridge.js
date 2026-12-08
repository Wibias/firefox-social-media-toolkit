(() => {
  "use strict";

  if (window.__SMB_TIKTOK_API_BRIDGE__) return;
  window.__SMB_TIKTOK_API_BRIDGE__ = true;

  let csrfToken = "";

  function universalData() {
    try {
      const node = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      return JSON.parse(node?.textContent || "{}");
    } catch {
      return {};
    }
  }

  function pageCsrfToken() {
    const scope = universalData()?.__DEFAULT_SCOPE__;
    return (
      scope?.["webapp.app-context"]?.csrfToken ||
      scope?.["webapp.biz-context"]?.csrfToken ||
      ""
    );
  }

  async function refreshCsrf() {
    try {
      const response = await browser.runtime.sendMessage({ type: "tiktok-get-csrf" });
      csrfToken = pageCsrfToken() || response?.csrfToken || "";
    } catch {
      csrfToken = pageCsrfToken();
    }
  }

  function requestPageApi(action, username, csrf, timeoutMs) {
    return new Promise((resolve, reject) => {
      const requestId = "smb-tt-" + Date.now() + "-" + Math.random().toString(16).slice(2);
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMessage);
        reject(new Error("MAIN timeout"));
      }, timeoutMs);
      function onMessage(event) {
        const data = event.data;
        if (!data || data.source !== "smb-tiktok-result" || data.requestId !== requestId) return;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(data.result);
      }
      window.addEventListener("message", onMessage);
      window.postMessage({
        source: "smb-tiktok",
        action,
        username,
        csrfToken: csrf,
        requestId,
      }, "*");
    });
  }

  let mainReady = false;
  async function pageApiAvailable() {
    if (mainReady) return true;
    try {
      const ping = await requestPageApi("ping", "", "", 800);
      mainReady = ping?.type === "pong";
    } catch {
      mainReady = false;
    }
    return mainReady;
  }

  async function blockUser(username) {
    const csrf = csrfToken || pageCsrfToken();
    if (!csrf) return { type: "login", message: "TikTok-Session-CSRF fehlt" };

    if (await pageApiAvailable()) {
      try {
        const fromPage = await requestPageApi("block", username, csrf, 20000);
        if (fromPage?.type) return fromPage;
      } catch (error) {
        return { type: "error", message: error?.message || String(error) };
      }
    }

    const core = globalThis.__SMB_TIKTOK_CORE__;
    if (!core) return { type: "error", message: "TikTok-Block-Core fehlt" };
    return core.block(username, csrf);
  }

  browser.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "tiktok-api-action") return undefined;
    return (async () => {
      await refreshCsrf();
      return blockUser(String(message.username || ""));
    })();
  });

  console.log("[Social Media Toolkit/TikTok]", "API-Bridge bereit");
})();

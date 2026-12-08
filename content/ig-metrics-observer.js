(() => {
  "use strict";
  const api = globalThis.InstagramMediaSorter;
  if (!api || location.protocol !== "https:" || window !== window.top || !/^(?:www\.)?instagram\.com$/i.test(location.hostname) || window.__igsvMetricObserver) return;
  window.__igsvMetricObserver = true;
  const SOURCE = "igsv-metrics-v1";
  const MAX = 4 * 1024 * 1024;
  const cache = new Map();
  let inspecting = 0;
  function eligible(input) {
    try {
      const u = new URL(typeof input === "string" ? input : input?.url || input?.href, location.href);
      return u.origin === location.origin && /^\/(?:api\/v1\/(?:feed|media|clips|users)\/|graphql(?:\/|$))/.test(u.pathname);
    } catch { return false; }
  }
  function publish(rows) {
    if (rows.length) window.postMessage({ source: SOURCE, type: "metrics", rows }, location.origin);
  }
  function receive(text) {
    const changes = [];
    for (const [code, meta] of api.readMetadataText(text)) {
      const next = {...cache.get(code), ...meta};
      if (JSON.stringify(cache.get(code)) === JSON.stringify(next)) continue;
      cache.set(code, next);
      changes.push([code, next]);
      if (cache.size > 5000) cache.delete(cache.keys().next().value);
    }
    for (let i=0;i<changes.length;i+=200) publish(changes.slice(i,i+200));
  }
  window.addEventListener("message", e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.source !== SOURCE || e.data?.type !== "replay") return;
    const rows = [...cache];
    for (let i=0;i<rows.length;i+=200) publish(rows.slice(i,i+200));
  });
  async function inspect(response) {
    if (!response.ok || !eligible(response.url) || !/(?:json|text\/plain|javascript)/i.test(response.headers.get("content-type") || "")) return;
    if (Number(response.headers.get("content-length")) > MAX) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let text = "", size = 0;
    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX) { void reader.cancel().catch(()=>{}); return; }
        text += decoder.decode(value, {stream:true});
      }
      receive(text + decoder.decode());
    } finally { reader.releaseLock(); }
  }
  const fetchOriginal = window.fetch;
  if (typeof fetchOriginal === "function") window.fetch = function (...args) {
    const promise = Reflect.apply(fetchOriginal, this, args);
    try { if (eligible(args[0])) void promise.then(response => {
      if (inspecting >= 4) return;
      inspecting++;
      return inspect(response).finally(() => inspecting--);
    }).catch(()=>{}); } catch {}
    return promise;
  };
  const proto = window.XMLHttpRequest?.prototype;
  if (proto) {
    const open = proto.open, send = proto.send, urls = new WeakMap();
    proto.open = function (...args) {
      const result = Reflect.apply(open, this, args);
      urls.set(this, eligible(args[1]));
      return result;
    };
    proto.send = function (...args) {
      if (urls.get(this)) this.addEventListener("loadend", () => {
        try {
          if (this.status < 200 || this.status >= 300 || !eligible(this.responseURL)) return;
          const length = Number(this.getResponseHeader("content-length"));
          if (length > MAX) return;
          if (this.responseType === "json") receive(JSON.stringify(this.response));
          else if (!this.responseType || this.responseType === "text") receive(this.responseText);
        } catch {}
      }, {once:true});
      return Reflect.apply(send, this, args);
    };
  }
})();

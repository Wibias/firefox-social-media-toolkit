(() => {
  "use strict";
  const api = globalThis.InstagramMediaSorter;
  const MAX = 4 * 1024 * 1024;
  async function request(path, signal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, {once:true});
    const timer = setTimeout(cancel, 12000);
    try {
      const response = await fetch(path, {method:"GET", credentials:"same-origin", redirect:"error", signal:controller.signal,
        headers:{"X-IG-App-ID":"936619743392459", "X-Requested-With":"XMLHttpRequest", Accept:"application/json"}});
      if (!response.ok) {
        const error = new Error("HTTP " + response.status);
        error.status = response.status;
        throw error;
      }
      if (!/json/i.test(response.headers.get("content-type") || "")) throw new Error("Keine JSON-Antwort");
      if (Number(response.headers.get("content-length")) > MAX) throw new Error("Antwort zu groß");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Keine Antwortdaten");
      const decoder = new TextDecoder();
      let text = "", size = 0;
      try {
        while(true) {
          const {done,value} = await reader.read();
          if(done) break;
          size += value.byteLength;
          if(size > MAX) {void reader.cancel().catch(()=>{});throw new Error("Antwort zu groß");}
          text += decoder.decode(value,{stream:true});
        }
      } finally {reader.releaseLock();}
      text += decoder.decode();
      const data = JSON.parse(text);
      if (data.status === "fail" || data.require_login || data.challenge || data.checkpoint_url) throw new Error("Instagram verweigert Datenabruf");
      return api.readPostMetadata(data);
    } finally { clearTimeout(timer); signal?.removeEventListener("abort",cancel); }
  }
  globalThis.InstagramMetricLoader = {
    profile(name,signal) {
      if (!/^[A-Za-z0-9._]{1,30}$/.test(name)) throw new Error("Ungültiges Profil");
      return request("/api/v1/users/web_profile_info/?username="+encodeURIComponent(name),signal);
    },
    async post(code,signal) {
      const id = api.mediaIdFromShortcode(code);
      if (!id) throw new Error("Ungültige Beitrags-ID");
      const data = await request("/api/v1/media/"+id+"/info/",signal);
      return data.has(code) ? new Map([[code,data.get(code)]]) : new Map();
    }
  };
})();

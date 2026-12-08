(() => {
  "use strict";

  if (globalThis.__SMB_TIKTOK_CORE__) return;

  async function readJson(response) {
    const text = await response.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }

  function parseProfileUser(html, username) {
    const want = String(username || "").replace(/^@+/, "").trim().toLowerCase();
    const match = String(html || "").match(
      /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i
    );
    if (!match) return { type: "error", message: "Profil-HTML ohne UNIVERSAL_DATA" };

    let data;
    try {
      data = JSON.parse(match[1]);
    } catch {
      return { type: "error", message: "Profil-HTML UNIVERSAL_DATA ungueltig" };
    }

    const detail = data?.__DEFAULT_SCOPE__?.["webapp.user-detail"];
    const statusCode = Number(detail?.statusCode ?? detail?.status_code ?? -1);
    if (statusCode === 10221 || statusCode === 10202) {
      return { type: "missing", message: "@" + want + " nicht gefunden" };
    }

    const user = detail?.userInfo?.user;
    if (!user?.secUid) {
      return {
        type: "error",
        message: "@" + want + ": kein secUid in user-detail (status " + statusCode + ")",
      };
    }

    const uniqueId = String(user.uniqueId || "").toLowerCase();
    if (uniqueId && want && uniqueId !== want) {
      return {
        type: "error",
        message: "@" + want + ": Profil-HTML gehoert @" + uniqueId,
      };
    }

    return {
      type: "ok",
      secUid: String(user.secUid),
      userId: String(user.id || ""),
      relation: Number(user.relation ?? -1),
      status: statusCode,
    };
  }

  function cookieValue(name) {
    try {
      const match = String(globalThis.document?.cookie || "").match(
        new RegExp("(?:^|;\\s*)" + name + "=([^;]*)")
      );
      return match ? decodeURIComponent(match[1]) : "";
    } catch {
      return "";
    }
  }

  function appContext() {
    try {
      const node = globalThis.document?.getElementById?.("__UNIVERSAL_DATA_FOR_REHYDRATION__");
      const data = JSON.parse(node?.textContent || "{}");
      const scope = data?.__DEFAULT_SCOPE__ || {};
      return scope["webapp.app-context"] || scope.webapp?.["app-context"] || {};
    } catch {
      return {};
    }
  }

  function osName(nav) {
    const platform = String(nav?.platform || "");
    const ua = String(nav?.userAgent || "");
    if (/android/i.test(ua)) return "android";
    if (/iphone|ipad|ipod/i.test(ua)) return "ios";
    if (/win/i.test(platform)) return "windows";
    if (/mac/i.test(platform)) return "mac";
    if (/linux/i.test(platform)) return "linux";
    return "";
  }

  // TikTok's own block mutation merges these context/risk parameters into the query.
  // Without them /api/user/block/ answers status_code 5 "Invalid parameters".
  function blockContextParams() {
    const context = appContext();
    const nav = globalThis.navigator || {};
    const screen = globalThis.screen || {};
    const isMobile = /android|iphone|ipad|ipod|mobile/i.test(String(nav.userAgent || ""));
    let rootReferer = "";
    try {
      rootReferer = globalThis.sessionStorage?.getItem("webapp-session-referer") || "";
    } catch {}
    let timezone = "";
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
    } catch {}
    let fullscreen = false;
    try {
      fullscreen = Boolean(globalThis.matchMedia?.("(display-mode: fullscreen)")?.matches);
    } catch {}

    return {
      aid: "1988",
      app_name: "tiktok_web",
      channel: "tiktok_web",
      device_platform: isMobile ? "web_mobile" : "web_pc",
      device_id: String(context.wid || ""),
      odinId: String(context.odinId || ""),
      WebIdLastTime: String(context.webIdCreatedTime || ""),
      region: String(context.region || ""),
      priority_region: String(context.user?.region || ""),
      os: osName(nav),
      referer: String(globalThis.document?.referrer || ""),
      root_referer: String(rootReferer || globalThis.document?.referrer || ""),
      cookie_enabled: String(Boolean(nav.cookieEnabled)),
      screen_width: String(screen.width ?? ""),
      screen_height: String(screen.height ?? ""),
      browser_language: String(nav.language || ""),
      browser_platform: String(nav.platform || ""),
      browser_name: String(nav.appCodeName || ""),
      browser_version: String(nav.appVersion || ""),
      browser_online: String(Boolean(nav.onLine ?? true)),
      verifyFp: cookieValue("s_v_web_id"),
      app_language: String(context.language || ""),
      webcast_language: String(context.language || ""),
      tz_name: timezone,
      is_page_visible: String(!globalThis.document?.hidden),
      focus_state: String(Boolean(globalThis.document?.hasFocus?.() ?? true)),
      is_fullscreen: String(fullscreen),
      history_len: String(globalThis.history?.length || 1),
      user_is_login: String(Boolean(context.user)),
      data_collection_enabled: "true",
      from_page: "user",
    };
  }

  async function lookup(username, csrf) {
    const handle = String(username || "").replace(/^@+/, "").trim();
    const profileResponse = await fetch("/@" + encodeURIComponent(handle), {
      credentials: "include",
      headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
    });
    const html = await profileResponse.text();
    const fromHtml = parseProfileUser(html, handle);
    if (fromHtml.type === "ok" || fromHtml.type === "missing") return fromHtml;

    const query = new URLSearchParams({ uniqueId: handle, aid: "1988" }).toString();
    const response = await fetch("/api/user/detail/?" + query, {
      credentials: "include",
      headers: { Accept: "application/json, text/plain, */*", "tt-csrf-token": csrf || "" },
    });
    const parsed = await readJson(response);
    const user = parsed?.userInfo?.user;
    const status = Number(parsed?.statusCode ?? parsed?.status_code ?? -1);
    if (user?.secUid) {
      return {
        type: "ok",
        secUid: String(user.secUid),
        userId: String(user.id || ""),
        relation: Number(user.relation ?? -1),
        status,
      };
    }
    return fromHtml;
  }

  async function block(username, csrf) {
    if (!csrf) return { type: "login", message: "TikTok-Session-CSRF fehlt" };

    const found = await lookup(username, csrf);
    if (found.type !== "ok") return found;
    if (found.relation === 4) {
      return { type: "alreadyBlocked", message: "@" + username + " war bereits blockiert" };
    }

    const query = new URLSearchParams({
      ...blockContextParams(),
      sec_user_id: found.secUid,
      block_type: "1",
      source: "3",
    }).toString();
    const response = await fetch("/api/user/block/?" + query, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Accept: "application/json, text/plain, */*",
        Origin: globalThis.location?.origin || "https://www.tiktok.com",
        Referer: globalThis.location?.href || ("https://www.tiktok.com/@" + username),
        "tt-csrf-token": csrf,
      },
    });
    const parsed = await readJson(response);
    const status = Number(parsed?.status_code ?? parsed?.statusCode ?? -1);

    if (status === 0) return { type: "blocked", message: "@" + username + " blockiert" };
    if (status === 10402 || status === 10004) {
      return { type: "login", message: "TikTok-Session abgelaufen (CSRF ungueltig)" };
    }
    if (response.status === 429) return { type: "rateLimited", message: "TikTok Rate-Limit" };
    if (status === 10202) return { type: "missing", message: "@" + username + " nicht gefunden" };
    return { type: "error", message: "TikTok " + status + (parsed?.status_msg ? " " + parsed.status_msg : "") };
  }

  globalThis.__SMB_TIKTOK_CORE__ = { lookup, block, parseProfileUser };
})();

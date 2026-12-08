(function () {
  "use strict";

  const PLATFORMS = {
    instagram: ["instagram.com"],
    x: ["x.com", "twitter.com"],
    tiktok: ["tiktok.com"],
    twitch: ["twitch.tv"],
  };

  function matchesHostname(hostname, domain) {
    const host = String(hostname || "").toLowerCase().replace(/\.$/, "");
    return host === domain || host.endsWith("." + domain);
  }

  function forUrl(value) {
    try {
      const parsed = new URL(String(value || ""));
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
      for (const [platform, domains] of Object.entries(PLATFORMS)) {
        if (domains.some((domain) => matchesHostname(hostname, domain))) return platform;
      }
    } catch {}
    return null;
  }

  globalThis.SocialMediaPlatforms = { PLATFORMS, matchesHostname, forUrl };
})();

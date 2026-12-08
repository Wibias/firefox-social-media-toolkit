import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const context = { URL, console };
context.globalThis = context;
vm.runInNewContext(fs.readFileSync(`${root}/lib/platform-detect.js`, "utf8"), context, {
  filename: "lib/platform-detect.js",
});
const { forUrl } = context.SocialMediaPlatforms;

const accepted = {
  "https://www.instagram.com/p/abc/": "instagram",
  "https://instagram.com/": "instagram",
  "https://x.com/home": "x",
  "https://mobile.x.com/user": "x",
  "https://twitter.com/home": "x",
  "https://www.tiktok.com/@user": "tiktok",
  "https://tiktok.com/": "tiktok",
  "https://www.twitch.tv/somechannel": "twitch",
  "https://twitch.tv/": "twitch",
  "https://m.twitch.tv/somechannel": "twitch",
  "https://clips.twitch.tv/abc": "twitch",
};

for (const [url, platform] of Object.entries(accepted)) {
  assert.equal(forUrl(url), platform, url);
}

const rejected = [
  "https://www.netflix.com/",
  "https://netflix.com/watch/12345",
  "https://notwitch.tv/",
  "https://evil-twitch.tv/",
  "https://twitch.tv.evil.com/",
  "https://x.com.evil.org/",
  "https://www.not-twitter.com/",
  "https://netflix.com/?redirect=https://twitch.tv/",
  "about:blank",
  "data:text/html,twitch.tv",
  "file:///tmp/twitch.tv/",
  "not a url",
];

for (const url of rejected) assert.equal(forUrl(url), null, url);

console.log("Platform detection regression: PASS");

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

function loadModeration() {
  const context = {
    console,
    browser: {
      storage: {
        local: {
          get: async (defaults) => ({ ...(defaults || {}) }),
          set: async () => {},
        },
      },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(root + "/lib/comment-moderation.js", "utf8"), context, {
    filename: "lib/comment-moderation.js",
  });
  return context.SocialMediaCommentModeration;
}

const api = loadModeration();
const enabled = { enabled: true, terms: [] };

test("flags direct insults, threats and hate terms", () => {
  assert.equal(api.classify("Du bist ein Arschloch", enabled)?.categories.includes("insult"), true);
  assert.equal(api.classify("a.r.s.c.h.l.o.c.h", enabled)?.categories.includes("insult"), true);
  assert.equal(api.classify("f*ck you", enabled)?.categories.includes("insult"), true, "f*ck you should be inspected");
  assert.equal(api.classify("f.u.c.k you", enabled)?.categories.includes("insult"), true);
  assert.equal(api.classify("kill yourself", enabled)?.categories.includes("threat"), true);
  assert.equal(api.classify("ich bringe dich um", enabled)?.categories.includes("threat"), true);
});

test("only flags mild insults when they are directed at someone", () => {
  assert.equal(api.classify("du bist dumm", enabled)?.categories.includes("insult"), true);
  assert.equal(api.classify("you are stupid", enabled)?.categories.includes("insult"), true);
  assert.equal(api.classify("dummes Video, toll gemacht", enabled), null);
});

test("flags obvious spam patterns", () => {
  assert.equal(api.classify("Free money check whatsapp +49 123456789", enabled)?.categories.includes("spam"), true);
  assert.equal(api.classify("buy followers cheap https://spam.example", enabled)?.categories.includes("spam"), true);
  assert.equal(api.classify("nice post, love it", enabled), null);
});

test("does not flag common words through joined-letter candidates", () => {
  assert.equal(api.classify("grass shot", enabled), null);
  assert.equal(api.classify("class assignment today", enabled), null);
});

test("custom terms are opt-in and bounded", () => {
  assert.equal(api.classify("ein testmarker hier", { enabled: true, terms: ["testmarker"] })?.categories.includes("custom"), true);
  assert.equal(api.classify("ein testmarker hier", { enabled: false, terms: ["testmarker"] }), null);
  assert.deepEqual(JSON.parse(JSON.stringify(api.parseTerms(" Alpha\nbeta, gamma;ALPHA\n" + "x".repeat(70)))), [
    "Alpha",
    "beta",
    "gamma",
    "x".repeat(60),
  ]);
});

test("manifest loads the shared moderation code before each comment blocker", () => {
  const manifest = JSON.parse(fs.readFileSync(root + "/manifest.json", "utf8"));
  const entries = manifest.content_scripts;
  const instagram = entries.find((entry) => entry.js.includes("content/blocker.js"));
  const x = entries.find((entry) => entry.js.includes("content/x-blocker.js"));
  const tiktok = entries.find((entry) => entry.js.includes("content/tiktok-blocker.js"));
  assert.ok(instagram.js.indexOf("lib/comment-moderation.js") < instagram.js.indexOf("content/blocker.js"));
  assert.ok(x.js.indexOf("lib/comment-moderation.js") < x.js.indexOf("content/x-blocker.js"));
  assert.ok(tiktok.js.indexOf("lib/comment-moderation.js") < tiktok.js.indexOf("content/tiktok-blocker.js"));
  for (const entry of [instagram, x, tiktok]) {
    assert.ok(entry.css.includes("lib/comment-moderation.css"));
  }
});

test("popup exposes an off-by-default local toggle and custom terms field", () => {
  const html = fs.readFileSync(root + "/popup/popup.html", "utf8");
  const js = fs.readFileSync(root + "/popup/popup.js", "utf8");
  assert.match(html, /id="comment-moderation-enabled"/);
  assert.doesNotMatch(html, /id="comment-moderation-enabled"[^>]*checked/);
  assert.match(html, /id="comment-moderation-terms-input"/);
  assert.match(js, /COMMENT_MODERATION_KEY = "commentModerationSettings"/);
  assert.match(js, /loadCommentModerationSettings/);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const api = require("../lib/grid-sort.js");
const styles = await readFile(new URL("../content/media-sorter.css", import.meta.url), "utf8");
const content = await readFile(new URL("../content/media-sorter.js", import.meta.url), "utf8");

test("decodes creation dates from Instagram shortcodes", () => {
  const cases = [
    ["DAq04gRy5Wl", "2024-10-03"],
    ["DPOqxXfCEiM", "2025-09-30"],
    ["Ct4MPl2sZxt", "2023-06-24"],
    ["DA1l0pqM_oO", "2024-10-07"]
  ];

  for (const [code, expected] of cases) {
    const timestamp = api.decodeShortcode(code);
    assert.ok(Number.isFinite(timestamp), code);
    assert.equal(new Date(timestamp).toISOString().slice(0, 10), expected, code);
  }
});

test("rejects malformed shortcodes", () => {
  assert.equal(api.decodeShortcode(""), null);
  assert.equal(api.decodeShortcode("abc"), null);
  assert.equal(api.decodeShortcode("!!!!!!!!"), null);
  assert.equal(api.decodeShortcode(null), null);
  assert.equal(api.decodeShortcode(undefined), null);
});

test("extracts shortcodes from profile, post and reel links", () => {
  assert.equal(api.shortcodeFromHref("/olaf.sc/p/DA1l0pqM_oO/"), "DA1l0pqM_oO");
  assert.equal(api.shortcodeFromHref("https://www.instagram.com/kynlee_the_great/reel/DA2C8pyx1hH/"), "DA2C8pyx1hH");
  assert.equal(api.shortcodeFromHref("/p/DA1l0pqM_oO?img_index=1"), "DA1l0pqM_oO");
  assert.equal(api.shortcodeFromHref("/explore/tags/gymnastics/"), "");
  assert.equal(api.shortcodeFromHref("/olaf.sc/"), "");
});

test("accepts only Instagram post links", () => {
  assert.equal(api.isPostHref("/olaf.sc/p/DA1l0pqM_oO/"), true);
  assert.equal(api.isPostHref("https://www.instagram.com/p/DA1l0pqM_oO/"), true);
  assert.equal(api.isPostHref("https://instagram.com/reel/DA2C8pyx1hH/"), true);
  assert.equal(api.isPostHref("https://evil.test/p/DA1l0pqM_oO/"), false);
  assert.equal(api.isPostHref("https://instagram.com.evil.test/p/DA1l0pqM_oO/"), false);
  assert.equal(api.isPostHref("/explore/"), false);
});

test("classifies videos, carousels and photos", () => {
  assert.equal(api.classify({ href: "/name/reel/DA2C8pyx1hH/" }), "video");
  assert.equal(api.classify({ href: "/name/p/DA1l0pqM_oO/", labels: ["Clip"] }), "video");
  assert.equal(api.classify({ href: "/name/p/DA1l0pqM_oO/", labels: ["carousel"] }), "carousel");
  assert.equal(api.classify({ href: "/name/p/DA1l0pqM_oO/", labels: ["Photo shared by someone"] }), "photo");
  assert.equal(api.classify({ href: "/name/p/DA1l0pqM_oO/", labels: ["Carousel", "Clip"] }), "video");
  assert.equal(api.classify({}), "photo");
});

test("sorts newest first, oldest first and keeps unknown dates last", () => {
  const items = [
    { id: "a", timestamp: 1000 },
    { id: "b", timestamp: 3000 },
    { id: "unknown", timestamp: null },
    { id: "c", timestamp: 2000 }
  ];

  assert.deepEqual(api.sortItems(items, { sort: "newest" }).map((item) => item.id), [
    "b", "c", "a", "unknown"
  ]);
  assert.deepEqual(api.sortItems(items, { sort: "oldest" }).map((item) => item.id), [
    "a", "c", "b", "unknown"
  ]);
});

test("keeps the original order for equal timestamps", () => {
  const items = [
    { id: "first", timestamp: 2000 },
    { id: "second", timestamp: 2000 },
    { id: "third", timestamp: 1000 }
  ];
  assert.deepEqual(
    api.sortItems(items, { sort: "newest" }).map((item) => item.id),
    ["first", "second", "third"]
  );
});

test("filters media types", () => {
  assert.equal(api.isVisible("photo", "all"), true);
  assert.equal(api.isVisible("photo", "photo"), true);
  assert.equal(api.isVisible("carousel", "photo"), true);
  assert.equal(api.isVisible("video", "photo"), false);
  assert.equal(api.isVisible("carousel", "carousel"), true);
});

test("summarizes and describes counts in German", () => {
  const summary = api.summarize([
    { type: "photo" },
    { type: "photo" },
    { type: "video" },
    { type: "carousel" }
  ]);
  assert.deepEqual(summary, { total: 4, photo: 2, video: 1, carousel: 1 });
  assert.equal(api.describeCounts(summary), "4 Beiträge · 3 Fotos · 1 Video");
  assert.equal(api.describeCounts({ total: 1, photo: 1, video: 0, carousel: 0 }), "1 Beitrag · 1 Foto");
  assert.equal(
    api.describeCounts({ total: 2, photo: 2, video: 0, carousel: 0 }, "video"),
    "2 Beiträge · 2 Fotos · keine Videos"
  );
});

test("defers grid layout while the page is scrolling", () => {
  assert.equal(api.shouldDeferLayout(1000, 900, 250), true);
  assert.equal(api.shouldDeferLayout(1000, 700, 250), false);
  assert.equal(api.shouldDeferLayout(1000, 0, 250), false);
});

test("leaves the native grid untouched for newest and all", async () => {
  assert.equal(api.isNativeOrder({ sort: "newest", filter: "all" }), true);
  assert.equal(api.isNativeOrder({ sort: "oldest", filter: "all" }), false);
  assert.equal(api.isNativeOrder({ sort: "newest", filter: "photo" }), false);
  const source = await readFile(new URL("../content/media-sorter.js", import.meta.url), "utf8");
  assert.match(source, /if \(api\.isNativeOrder\(settings\)\) \{/);
  assert.ok(
    source.indexOf("api.isNativeOrder(settings)") < source.indexOf("const preserveScroll ="),
    "native newest order returns before any order or grid writes"
  );
});

test("keeps the visible grid item anchored after a reorder", () => {
  assert.equal(api.scrollTopForAnchor(1200, 300, 180), 1080);
  assert.equal(api.scrollTopForAnchor(500, 200, 250), 550);
  assert.equal(api.scrollTopForAnchor(500, null, 250), 500);
  assert.match(styles, /overflow-anchor:\s*none\s*!important/);
});

test("sorts the entire loaded grid when an older or newer post arrives", () => {
  const first = [{ id: "b", timestamp: 2 }, { id: "d", timestamp: 4 }];
  const all = [...first, { id: "a", timestamp: 1 }, { id: "c", timestamp: 3 }];
  assert.deepEqual(api.sortItems(all, { sort: "oldest" }).map(i => i.id), ["a", "b", "c", "d"]);
  assert.deepEqual(api.sortItems(all, { sort: "newest" }).map(i => i.id), ["d", "c", "b", "a"]);
});

test("ranks metric modes with unknowns last, zero known and newest tie-break", () => {
  const all = [{id:"a", timestamp:1, likes:0, comments:20, views:10}, {id:"b", timestamp:2, likes:9, comments:1, views:20}, {id:"c", timestamp:3, likes:9, comments:null}, {id:"d",timestamp:4}];
  assert.deepEqual(api.sortItems(all,{sort:"likes"}).map(i=>i.id), ["c","b","a","d"]);
  assert.deepEqual(api.sortItems(all,{sort:"comments"}).map(i=>i.id), ["a","b","d","c"]);
  assert.deepEqual(api.sortItems(all,{sort:"views"}).map(i=>i.id), ["b","a","d","c"]);
});

test("parses explicit localized engagement counts without inventing unknowns", () => {
  for (const [input, expected] of [["1.234",1234],["1,234",1234],["1,2 Tsd.",1200],["2.5K",2500],["1,2 Mio.",1200000],["0",0],["1:23",null],["hidden",null],[-1,null],[null,null]]) assert.equal(api.countValue(input), expected, input);
  assert.deepEqual(api.labeledCount("1,2 Tsd. Aufrufe"),{metric:"views",count:1200});
  assert.deepEqual(api.labeledCount("Likes: 0"),{metric:"likes",count:0});
  assert.equal(api.labeledCount("Nice photo 123"),null);
});

test("reads metadata only for explicitly identified post codes", () => {
  const meta = api.readPostMetadata({nodes:[{code:"DA1l0pqM_oO",like_count:0,edge_media_to_comment:{count:17},video_view_count:42},{shortcode:"DAq04gRy5Wl",like_count:12,hide_like_and_view_counts:true,comment_count:3},{code:"bad",like_count:999},{like_count:999}]});
  assert.deepEqual(meta.get("DA1l0pqM_oO"),{likes:0,comments:17,views:42});
  assert.deepEqual(meta.get("DAq04gRy5Wl"),{likes:null,comments:3,views:null});
  assert.equal(meta.size,2);
});

test("integrates media sorter into the Instagram toolkit content scripts", async () => {
  const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const instagram = manifest.content_scripts.find((entry) => entry.matches.some((match) => match.includes("instagram.com")));
  assert.equal(manifest.browser_specific_settings.gecko.id, "social-media-blocker@local");
  assert.ok(instagram.js.includes("content/blocker.js"));
  assert.ok(instagram.js.includes("lib/grid-sort.js"));
  assert.ok(instagram.js.includes("content/media-sorter.js"));
  assert.ok(instagram.css.includes("content/media-sorter.css"));
  assert.ok(manifest.content_scripts.some((entry) => entry.matches.some((match) => match.includes("tiktok.com"))));
  assert.ok(manifest.content_scripts.some((entry) => entry.matches.some((match) => match.includes("x.com"))));
});

test("does not send page data over the network", async () => {
  const source = await readFile(new URL("../content/media-sorter.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /XMLHttpRequest/);
  assert.doesNotMatch(source, /https?:\/\//);
});

test('reads anti-XSSI and Relay newline records without losing zero or hidden counts', () => {
  const code='DA1l0pqM_oO';
  const text='for (;;);'+JSON.stringify({data:{code,like_count:17,comment_count:0}})+'\n'+JSON.stringify({data:{code,hide_like_and_view_counts:true,play_count:90}});
  assert.deepEqual(api.readMetadataText(text).get(code),{likes:null,comments:0,views:null});
  assert.match(api.mediaIdFromShortcode(code),/^\d+$/);
  assert.equal(api.mediaIdFromShortcode('bad'),null);
  assert.equal(api.readMetadataText('x'.repeat(4*1024*1024+1)).size,0);
});

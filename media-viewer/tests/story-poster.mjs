import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const mediaVersions = require("../lib/instagram-media-versions.js");

test("trifft den geklickten Story-Item anhand seines Thumbnail-Pfads zu", async () => {
  const payload = JSON.stringify({
    reels: {
      first: {
        items: [
          {
            pk: "1",
            image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/item1.jpg?x=1", width: 1080, height: 1920 }] },
            video_versions: [
              { url: "https://scontent.xx.cdninstagram.com/v/t50/item1.mp4?a=1", width: 720, height: 1280 },
              { url: "https://scontent.xx.cdninstagram.com/v/t50/item1.mp4?a=2", width: 1080, height: 1920 }
            ]
          },
          {
            pk: "2",
            image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/item2.jpg?x=1", width: 1080, height: 1920 }] },
            video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/item2.mp4", width: 1080, height: 1920 }]
          }
        ]
      }
    }
  });

  const entries = mediaVersions.extractMediaVersions(payload);
  const selection = mediaVersions.videoCandidatesFor(entries, {
    shortcode: "",
    posterUrl: "https://scontent.xx.cdninstagram.com/v/t51/item2.jpg?stp=dst-jpg_e15&x=9",
  });

  assert.equal(selection.matched, "poster");
  assert.deepEqual(selection.versions.map((version) => version.url), [
    "https://scontent.xx.cdninstagram.com/v/t50/item2.mp4"
  ]);
});

test("nimmt ohne Thumbnail-Treffer kein fremdes Story-Video", () => {
  const payload = JSON.stringify({
    items: [
      { pk: "1", image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/a.jpg" }] }, video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/a.mp4", width: 1080, height: 1920 }] },
      { pk: "2", image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/b.jpg" }] }, video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/b.mp4", width: 720, height: 1280 }] }
    ]
  });

  const entries = mediaVersions.extractMediaVersions(payload);
  const selection = mediaVersions.videoCandidatesFor(entries, {
    shortcode: "",
    posterUrl: "https://scontent.xx.cdninstagram.com/v/t51/unbekannt.jpg",
    aspectRatio: 9 / 16
  });

  // Beide Items sind 9:16, also bleibt nur die Aspect-Ratio-Stufe, die der
  // Aufrufer zusaetzlich per Dauer prueft.
  assert.equal(selection.matched, "aspect");
  assert.equal(selection.versions.length, 2);
});


test("liest die Story-Medien-ID aus dem URL-Pfad", () => {
  assert.equal(
    mediaVersions.storyMediaIdFromPath("/stories/herky_jerk_ranch/4025304297029262994/"),
    "4025304297029262994"
  );
  assert.equal(mediaVersions.storyMediaIdFromPath("/stories/herky_jerk_ranch/4025304297029262994"), "4025304297029262994");
  assert.equal(mediaVersions.storyMediaIdFromPath("/p/DfaclATjm85/"), "");
  assert.equal(mediaVersions.storyMediaIdFromPath("/stories/herky_jerk_ranch/"), "");
});

test("waehlt das Story-Item ueber die Medien-ID statt zu raten", () => {
  const payload = JSON.stringify({
    reels: {
      first: {
        items: [
          { pk: "1111111111", video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/eins.mp4", width: 1080, height: 1920 }] },
          { pk: "2222222222", video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/zwei.mp4", width: 1080, height: 1920 }] }
        ]
      }
    }
  });

  const entries = mediaVersions.extractMediaVersions(payload);
  const selection = mediaVersions.videoCandidatesFor(entries, {
    shortcode: "",
    mediaId: mediaVersions.storyMediaIdFromPath("/stories/herky_jerk_ranch/2222222222/")
  });

  assert.equal(selection.matched, "media-id");
  assert.deepEqual(selection.versions.map((version) => version.url), [
    "https://scontent.xx.cdninstagram.com/v/t50/zwei.mp4"
  ]);
});

test("oeffnet im Karussell den geklickten Slide statt des groesseren Nachbarn", () => {
  const payload = JSON.stringify({
    data: {
      xdt_shortcode_media: {
        code: "carousel1",
        carousel_media: [
          { image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/gross.jpg?x=1", width: 1440, height: 1440 }] } },
          { image_versions2: { candidates: [
            { url: "https://scontent.xx.cdninstagram.com/v/t51/klein.jpg?x=1", width: 640, height: 640 },
            { url: "https://scontent.xx.cdninstagram.com/v/t51/klein.jpg?x=2", width: 1080, height: 1080 }
          ] } }
        ]
      }
    }
  });

  const entries = mediaVersions.extractMediaVersions(payload);
  const candidates = mediaVersions.imageCandidatesFor(entries, {
    shortcode: "carousel1",
    displayedUrl: "https://scontent.xx.cdninstagram.com/v/t51/klein.jpg?stp=dst-jpg_e35_s640x640"
  });

  assert.equal(candidates[0].url, "https://scontent.xx.cdninstagram.com/v/t51/klein.jpg?x=2");
  assert.equal(candidates[0].width, 1080);
  assert.ok(
    candidates.every((candidate) => !candidate.url.includes("gross.jpg") || candidates.indexOf(candidate) > 0),
    "der Nachbar-Slide darf nicht zuerst kommen"
  );
});

test("oeffnet im Video-Karussell den geklickten Slide statt des groesseren", () => {
  const payload = JSON.stringify({
    data: {
      xdt_shortcode_media: {
        code: "videocarousel",
        video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/erstes.mp4", width: 2560, height: 1440 }],
        image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/erstes.jpg", width: 1080, height: 1080 }] },
        carousel_media: [
          {
            pk: "1111111111",
            video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/erstes.mp4", width: 2560, height: 1440 }],
            image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/erstes.jpg", width: 1080, height: 1080 }] }
          },
          {
            pk: "2222222222",
            video_versions: [
              { url: "https://scontent.xx.cdninstagram.com/v/t50/zweites.mp4?x=1", width: 720, height: 1280 },
              { url: "https://scontent.xx.cdninstagram.com/v/t50/zweites.mp4?x=2", width: 1080, height: 1920 }
            ],
            image_versions2: { candidates: [{ url: "https://scontent.xx.cdninstagram.com/v/t51/zweites.jpg", width: 1080, height: 1920 }] }
          }
        ]
      }
    }
  });

  const entries = mediaVersions.extractMediaVersions(payload);
  const selection = mediaVersions.videoCandidatesFor(entries, {
    shortcode: "videocarousel",
    posterUrl: "https://scontent.xx.cdninstagram.com/v/t51/zweites.jpg?stp=dst-jpg_e35"
  });

  assert.equal(selection.versions.length, 2);
  assert.ok(
    selection.versions.every((version) => version.url.includes("zweites.mp4")),
    "nur der geklickte Slide darf als Kandidat uebrig bleiben"
  );
});

test("bietet bei Video-Karussell ohne Poster beide Slides an und verlangt genaue Dauer", () => {
  const payload = JSON.stringify({
    data: {
      xdt_shortcode_media: {
        code: "zweiVideos",
        video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/eins.mp4", width: 720, height: 1280 }],
        carousel_media: [
          { pk: "1111111111", video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/eins.mp4", width: 720, height: 1280 }] },
          { pk: "2222222222", video_versions: [{ url: "https://scontent.xx.cdninstagram.com/v/t50/zwei.mp4", width: 1080, height: 1920 }] }
        ]
      }
    }
  });

  const entries = mediaVersions.extractMediaVersions(payload);
  const selection = mediaVersions.videoCandidatesFor(entries, { shortcode: "zweiVideos" });

  assert.equal(selection.matched, "shortcode");
  assert.equal(selection.strict, true);
  assert.deepEqual(
    selection.versions.map((version) => version.url.split("/").pop()),
    ["zwei.mp4", "eins.mp4"]
  );
});

test("meldet bei einem einzelnen Video keine Mehrdeutigkeit", () => {
  const payload = JSON.stringify({
    data: { xdt_shortcode_media: { code: "einVideo", video_versions: [
      { url: "https://scontent.xx.cdninstagram.com/v/t50/einzig.mp4?x=1", width: 720, height: 1280 },
      { url: "https://scontent.xx.cdninstagram.com/v/t50/einzig.mp4?x=2", width: 1080, height: 1920 }
    ] } }
  });

  const selection = mediaVersions.videoCandidatesFor(
    mediaVersions.extractMediaVersions(payload),
    { shortcode: "einVideo" }
  );

  assert.equal(selection.matched, "shortcode");
  assert.equal(selection.strict, false);
  assert.equal(selection.versions.length, 2);
});

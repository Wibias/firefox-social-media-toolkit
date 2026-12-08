import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";

const source = readFileSync(new URL("../content/tiktok-liker.js", import.meta.url), "utf8");

test("auto-liker cancels pending action while hidden and reschedules only on visibility", async () => {
  let clicks = 0, nextTimer = 0;
  const timers = new Map(), listeners = new Map();
  const button = {
    closest: () => null,
    getAttribute: () => null,
    querySelector: () => null,
    click: () => { clicks++; }
  };
  const video = {
    currentSrc: "https://example.test/video.mp4", paused: false, ended: false,
    getBoundingClientRect: () => ({ top: 0, bottom: 200, width: 200, height: 200 }),
    closest: () => null
  };
  const document = {
    hidden: false, body: {},
    querySelectorAll: selector => selector === "video" ? [video] : [],
    querySelector: () => button,
    addEventListener: (type, cb) => listeners.set(type, cb)
  };
  const sandbox = vm.createContext({
    document, window: { innerHeight: 500 }, location: { href: "https://www.tiktok.com/video/1" },
    browser: { storage: { sync: { get: async () => ({enabled:true, delaySeconds:3}) }, onChanged: { addListener() {} } },
      runtime: { sendMessage: async message => message.type === "get-liker-settings" ? {enabled:true, delaySeconds:3} : undefined, onMessage: { addListener() {} } } },
    MutationObserver: class { observe() {} },
    requestAnimationFrame: () => {},
    setInterval: () => 1,
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: id => timers.delete(id),
    console: { log() {} }
  });
  vm.runInContext(source, sandbox);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.size, 1);
  const oldCallback = [...timers.values()][0];
  document.hidden = true;
  listeners.get("visibilitychange")();
  assert.equal(timers.size, 0, "queued like must be cancelled");
  oldCallback(); // simulate a callback already dispatched before cancellation
  assert.equal(clicks, 0, "hidden tab must never execute a like");
  document.hidden = false;
  listeners.get("visibilitychange")();
  assert.equal(timers.size, 1, "returning to the tab starts a fresh delay");
  const [id, callback] = [...timers.entries()][0];
  timers.delete(id);
  callback();
  assert.equal(clicks, 1);
});

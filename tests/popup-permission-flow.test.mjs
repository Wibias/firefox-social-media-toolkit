import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const popup = await readFile(new URL("../popup/popup.js", import.meta.url), "utf8");
const handler = popup.slice(popup.indexOf("async function startModerationFromPopup("), popup.indexOf('startBtn.addEventListener("click", startModerationFromPopup)'));

function setup({ users = [], granted = false, changePlatform = false } = {}) {
  const calls = [];
  const ctx = vm.createContext({
    activePlatform: "tiktok", PLATFORM_HOSTS: { tiktok: "tiktok.com" },
    blockerDot: {}, blockerStatus: {}, progressTextEl: {}, blockerDelayEl: { value: "2" },
    getPlatformBlockList: async () => users,
    SocialMediaPermissions: {
      requestAccess() { assert.fail("Start must not prompt for access"); },
      async isGranted(platform) {
        calls.push(["check", platform]);
        if (changePlatform) ctx.activePlatform = "instagram";
        return granted;
      },
    },
    async refreshPermissionBanner() { calls.push(["show-permission"]); },
    async refreshBlockerJob() { calls.push(["refresh"]); },
    browser: { tabs: { query: async () => [{ id: 8 }] }, runtime: { async sendMessage(message) { calls.push(["send", message.type, message.initiatingTabId]); if (message.type === "retry-job-account") calls.push(["retry",message.username,Object.hasOwn(message,"usernames")]); } } },
  });
  vm.runInContext(handler, ctx);
  return { calls, ctx, run: () => vm.runInContext("startModerationFromPopup()", ctx) };
}

test("empty queue does not check or request permission", async () => {
  const run = setup();
  await run.run();
  assert.deepEqual(run.calls, []);
  assert.match(run.ctx.blockerStatus.textContent, /Blockliste ist leer/);
});

test("late list reads cannot replace the current platform or its newer list", async () => {
  const reads = [], rendered = [];
  const ctx = vm.createContext({
    activePlatform: "x", renderBlockList: value => rendered.push(value),
    getPlatformBlockList: () => new Promise(resolve => reads.push(resolve))
  });
  const start = popup.indexOf("let listRead =");
  vm.runInContext(popup.slice(start, popup.indexOf("let jobRead", start)), ctx);
  const old = ctx.refreshBlockList();
  ctx.activePlatform = "instagram";
  const first = ctx.refreshBlockList();
  const last = ctx.refreshBlockList();
  reads[2](["current"]);
  await last;
  reads[1](["stale"]);
  reads[0](["other platform"]);
  await Promise.all([old, first]);
  assert.deepEqual(rendered, [["current"]]);
});

test("missing or revoked permission presents the separate access control without sending a job", async () => {
  const run = setup({ users: ["fixture"] });
  await run.run();
  assert.deepEqual(run.calls, [["check", "tiktok"], ["show-permission"]]);
});

test("granted permission can start from the original tab; a platform change cancels start", async () => {
  const grant = setup({ users: ["fixture"], granted: true });
  await grant.run();
  assert.deepEqual(grant.calls, [["check", "tiktok"], ["send", "start-job", 8], ["refresh"]]);
  const changed = setup({ users: ["fixture"], granted: true, changePlatform: true });
  await changed.run();
  assert.deepEqual(changed.calls, [["check", "tiktok"]]);
});

test("explicit retry submits only one account and uses the same permission guard", async () => {
  const grant = setup({users:["fixture","other"],granted:true});
  await vm.runInContext('startModerationFromPopup("fixture")',grant.ctx);
  assert.deepEqual(grant.calls,[["check","tiktok"],["send","retry-job-account",8],["retry","fixture",false],["refresh"]]);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../content/x-blocker.js", import.meta.url), "utf8");

assert.doesNotMatch(source, /setInterval\(scheduleCommentScan/);
assert.doesNotMatch(source, /async function refreshButtonState/);
assert.match(source, /const pendingTweets = new Set\(\)/);
assert.match(source, /if \(pendingTweets\.size\) scheduleCommentScan\(100\)/);
assert.match(source, /ensureBlockListLoaded\(\)/);
assert.match(source, /tweet\.querySelector\(`\[\$\{INJECTED_ATTR\}\]`\)/);

console.log("X blocker performance regression: PASS");

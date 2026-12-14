import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../content/x-blocker.js", import.meta.url), "utf8");
const viewerSource = await readFile(new URL("../media-viewer/content/content.js", import.meta.url), "utf8");

assert.doesNotMatch(source, /setInterval\(scheduleCommentScan/);
assert.doesNotMatch(source, /async function refreshButtonState/);
assert.match(source, /const pendingTweets = new Set\(\)/);
assert.match(source, /if \(pendingTweets\.size\) scheduleCommentScan\(100\)/);
assert.match(source, /ensureBlockListLoaded\(\)/);
assert.match(source, /tweet\.querySelector\(`\[\$\{INJECTED_ATTR\}\]`\)/);
assert.match(source, /smb-x-avatar-link/, "X avatar links keep their own click target in notifications");
assert.match(source, /avatarLink\.classList\.add\(AVATAR_LINK_CLASS\)/, "X badges mark the avatar link so the profile stays clickable");
assert.match(source, /button\.closest\("a"\)/, "X badges are removed when they land inside a link");
assert.match(source, /badgeBlocksAvatarLink/, "X badges that cover an avatar link are detected");
assert.match(source, /document\.elementsFromPoint/, "X badge hit testing uses the real topmost element");
assert.match(source, /linkRect\.left \+ linkRect\.width \/ 2/, "X badge hit testing also samples the avatar link centre");
assert.match(source, /User-Name/, "X normal tweet rows are recognised by their visible author cell");
assert.match(viewerSource, /button\.hidden = true/, "viewer controls start hidden until positioned");
assert.match(viewerSource, /button\.hidden = !onVisibleMedia/, "viewer controls become visible only on their visible media");
assert.match(viewerSource, /onVisibleMedia/, "viewer controls stay hidden when clamping would leave their media");
assert.match(source, /pruneBlockingBadges\(\)/, "Blocking X badges are pruned after scans");
assert.match(source, /\"scroll\"/, "X badges are rechecked while scrolling");

console.log("X blocker performance regression: PASS");




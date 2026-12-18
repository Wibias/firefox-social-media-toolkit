import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
const get = async (name) => readFile(new URL('../'+name,import.meta.url),'utf8');

test('all manifest scripts and styles exist', async () => {
  const manifest = JSON.parse(await get('manifest.json'));
  const files=[manifest.background.scripts,...manifest.content_scripts.flatMap(x=>[...x.js,...x.css]),manifest.action.default_popup];
  const flat=files.flat();
  for(const name of flat) assert.ok((await get(name)).length>0,name);
  // The pure sorter parser is shared by the isolated UI and MAIN observer.
  // Distinct execution worlds are intentional, duplicate injections within a world are not.
  const injections=manifest.content_scripts.flatMap(entry=>[...entry.js,...entry.css].map(name=>(entry.world||'ISOLATED')+':'+name));
  const sharedModeration = new Set(['ISOLATED:lib/comment-moderation.js','ISOLATED:lib/comment-moderation.css']);
  const uniqueInjections = new Set(injections.filter((name) => !sharedModeration.has(name)));
  assert.equal(uniqueInjections.size + sharedModeration.size, new Set(injections).size, 'no duplicate injections within a world apart from intentional per-site sharing');
  assert.deepEqual(flat.filter((name,index)=>flat.indexOf(name)!==index),['lib/comment-moderation.js','lib/comment-moderation.css','lib/comment-moderation.js','lib/comment-moderation.css','lib/grid-sort.js']);
  const main=manifest.content_scripts.find(entry=>entry.world==='MAIN');
  assert.equal(main.run_at,'document_start');
  assert.ok(main.matches.every(match=>match.includes('instagram.com')));
  assert.equal(manifest.browser_specific_settings.gecko.id,'social-media-blocker@local');
});
test('every host permission can also be requested at runtime', async () => {
  const manifest = JSON.parse(await get('manifest.json'));
  assert.ok(Array.isArray(manifest.optional_host_permissions));
  for (const origin of manifest.host_permissions) {
    assert.ok(manifest.optional_host_permissions.includes(origin), 'missing optional host: ' + origin);
  }
});
test('popup has a single Instagram Media Sorter panel and dedicated controls', async () => {
  const html=await get('popup/popup.html');
  const js=await get('popup/popup.js');
  for(const name of ['instagram-submenus','panel-media-sorter','media-sorter-enabled','media-sorter-filter','media-sorter-sort','media-sorter-reset'])
    assert.match(html,new RegExp('id="'+name+'"'));
  assert.match(js,/const MEDIA_SORTER_KEY = "instagramMediaSorterSettings"/);
  assert.doesNotMatch(js,/setInterval\(async \(\) =>/);
  assert.match(js,/browser\.storage\.onChanged\.addListener/);
});
test('Instagram comment badges are deduplicated by weak avatar identity',async()=>{
  const js=await get('content/blocker.js');
  assert.match(js,/const avatarButtonByMedia = new WeakMap\(\)/);
  assert.match(js,/avatarButtonByMedia\.get\(media\)\?\.isConnected/);
  assert.match(js,/avatarImages\.length > 1\) break/);
});
test('automatic likes collection remains toggleable while a blocker job runs',async()=>{
  const js=await get('popup/popup.js');
  assert.doesNotMatch(js,/likesAutoMarkEnabledEl\)?\.disabled\s*=\s*isRunning/);
  assert.match(js,/likesAutoMarkEnabledEl\?\.addEventListener\("change"/);
});
test('long-lived TikTok state is bounded',async()=>{
  const js=await get('content/tiktok-liker.js');
  assert.match(js,/MAX_REMEMBERED_VIDEOS = 400/);
  assert.match(js,/if \(likedVideos\.size > MAX_REMEMBERED_VIDEOS\)/);
});

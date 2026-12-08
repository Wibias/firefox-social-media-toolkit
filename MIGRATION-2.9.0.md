# Social Media Toolkit 2.9.0 - integration candidate

The existing Toolkit extension ID `social-media-blocker@local` is retained. The standalone Blob Media Viewer 1.0.92 is now a module under `media-viewer/`. No automatic migration across add-on IDs is possible via storage.local.

## Migration

1. Back up the old add-ons and settings. In Firefox `about:debugging#/runtime/this-firefox`, inspect the old Blob Media Viewer and run this in its extension console:

   ```js
   JSON.stringify(await browser.storage.local.get({enabledSites: [], extractDebug: false}), null, 2)
   ```

   Copy the resulting JSON, not the JavaScript string escaping. If the browser console supports `copy`, use `copy(JSON.stringify(await browser.storage.local.get({enabledSites: [], extractDebug: false}), null, 2))`.
2. Disable both existing add-ons (do not uninstall). For a temporary test use a separate Firefox profile, or load the unpacked manifest through about:debugging. A signed update with the retained production ID is needed for normal permanent installation in Firefox Release. This XPI is unsigned.
3. Open Toolkit > Media Viewer > Import / export settings, paste JSON, click Import settings and grant the listed host permissions. Existing Viewer domains are merged; debug is imported if present. No all-sites permission is automatically requested. Invalid domain syntax and denied permission do not import settings. Legacy unusual host formats (including unbracketed IPv6) are not supported by this importer; normal DNS hosts, IPv4 and localhost are supported. Individual site settings can be set using the normal UI.
4. Reload pages and test the old and new features before removing the old extension. Keep the old packages and settings for rollback.

## Changes

- Toolkit features, storage keys, original ID, platform-specific manifest scripts and badge stay in place.
- Viewer remains available on any explicitly enabled HTTP(S) domain, not only social platforms. The original viewer UI, in-page controls, zoom, keyboard shortcuts, image and video extraction, profile-picture logic, streaming and fallback code are retained.
- Viewer background is wrapped in its own scope; dynamic script and viewer paths use the `media-viewer/` prefix. Popup uses internal links instead of an iframe or another toolbar button.
- Serialized dynamic registration; viewer script listens for domain disablement and tears down its controls and listeners. Existing page-world prototype wrappers are not fully restored by legacy bridge teardown; reload the page for complete removal.
- Profile User-Agent rewrite is restricted to Instagram profile URLs and only active if an Instagram domain is enabled for the Viewer. It is not yet isolated per tab.
- TikTok CSRF lookup restricts sender host, target cookie domains and the sender's cookie store, rather than looking up arbitrary accessible sites. Actual container/private-session behavior needs live Firefox validation.
- Extra optional HTTP(S) host permissions and webRequest/webRequestBlocking added for Viewer compatibility. Combining a cookie-enabled extension with additional host grants increases its potential privilege scope; no new arbitrary cookie access path was intentionally added.

## Validation

- Original four extensions: all 19 JavaScript test files exited 0.
- Integrated candidate: `node --test tests/*.mjs media-viewer/tests/*.mjs` reported 104 pass, 0 fail.
- `python tests/popup-sorter-import-browser.py`: PASS (Chromium, mocked browser API).
- `python tests/viewer-popup-browser.py`: PASS (Chromium DOM, mocked browser API, static popup-link checks, valid/invalid/denied imports).
- Not tested: actual Firefox extension popup navigation, signing, install/update, runtime permissions, real authenticated platform requests, source/video playback and long-running memory behavior. No live Firefox binary available here.

## Build

`./build-xpi.ps1` includes the module runtime, excluding its tests and README. The supplied unsigned XPI was built as a ZIP with identical runtime inclusion rules; PowerShell build script itself was not executed in this environment.

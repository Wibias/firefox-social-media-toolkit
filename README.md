# Social Media Toolkit

From version 2.11.3, download the unsigned XPI directly from [GitHub prereleases](https://github.com/Wibias/firefox-social-media-toolkit/releases). To test it temporarily, choose **Load Temporary Add-on** in `about:debugging#/runtime/this-firefox` and select the downloaded XPI. Permanent installation in standard Firefox still requires a Mozilla signature.
A Firefox extension for social-media moderation, media sorting and viewing.

[Deutsch](README.de.md) | [Privacy](PRIVACY.md) | [Security](SECURITY.md) | [Changelog](CHANGELOG.md)

## Features

- Instagram: moderation queue, comment controls, profile media sorting by date and available engagement metadata, loading additional posts, and optional automatic collection of visible likers while scrolling.
- X and Twitch: account-blocking queues.
- TikTok: account-blocking queue and an optional auto-liker, disabled by default.
- Instagram, X and TikTok: optional local comment screening that only flags comments with possible insults, threats, hate speech or spam. It never blocks or reports automatically and can be turned off in the popup.
- Media Viewer: inspect supported images and videos on explicitly enabled sites; optional all-websites mode.
- Shared popup, settings migration and user-controlled cancellation.
- Switching off Instagram likes collection cancels pending batches and retries. Removing a pending account also withdraws it from a running queue. Removing an account already being processed stops the job on that platform.

Moderation requests use the account in the selected Firefox browsing context. Check the account and queue before starting. Cookie changes may stop an active job; review the account before restarting. Already-dispatched requests cannot always be cancelled.

These integrations depend on website behavior and may stop working when platforms change. Follow the relevant platform terms, respect rate limits, and use media only where you have permission. This repository does not establish platform endorsement or compatibility with every site.

## Installation and migration

Requires Firefox Desktop 142 or later. Android is not supported. Private-window execution is disabled in this release candidate. Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.json`. Standard Firefox requires signing for permanent installation.

The existing ID `social-media-blocker@local` is retained. Back up blocklists and settings. For temporary tests, use a separate Firefox profile and disable overlapping old add-ons rather than uninstalling them.

### Settings from standalone add-ons

Firefox keeps storage separate across add-on IDs. Standalone Instagram Media Sorter users can paste their exported JSON into the toolkit's Media Sorter settings. To move settings from the old Blob Media Viewer, inspect that extension under `about:debugging#/runtime/this-firefox` and copy the JSON returned by:

```js
JSON.stringify(await browser.storage.local.get({enabledSites: [], extractDebug: false}), null, 2)
```

In **Media Viewer → Import / export settings**, paste the JSON, select **Import settings**, and grant the requested domains. The import merges settings without automatically enabling access to all websites. Reload affected pages and check the new setup before removing the old extension.

### Media Viewer controls

Enable the current domain (or explicitly allow **All websites**), then use the in-page **↗** control or **Open all in new tabs** from the viewer popup. With **All websites** on, turn a single site off to exclude just that domain; with it off, enable domains individually, and the lists can be managed with **Remove** / **Include**. `Alt+Shift+I` opens the first detected item. Zoom with the mouse wheel or +/−; double-click toggles fit and 100%. In the viewer, `0` or `R` resets zoom, and the arrow keys seek five seconds in video. Not every media source is available at its original resolution.

## Permissions and privacy

The extension uses platform host access, storage, cookies, tabs, scripting, alarms and request-handling permissions for its features. The optional viewer can request additional website access. Platform integrations use authenticated requests, covered by the manifest data declaration. Auto-liker preferences are stored locally and are not synchronized. See [PRIVACY.md](PRIVACY.md). The AMO data declaration and platform-specific consent requirements remain subject to review.

## Testing

Requires Node.js 22+:

```powershell
Get-ChildItem tests -Filter '*.mjs' | ForEach-Object { node --test $_.FullName; if ($LASTEXITCODE -ne 0) { throw "Test failed: $_" } }
```

Browser integration and long-duration memory tests remain outstanding. Engagement metrics are limited to available platform metadata; inferred Instagram post dates are not an official sorting API.

## Reproducible unsigned build

Requires Python 3.9+ (standard library only):

```sh
python scripts/build_xpi.py
```

The versioned XPI and SHA-256 checksum are written to `dist/`. The builder reads the version from the manifest, refuses overwrites and uses the explicit `build-files.json` allowlist. Identical source bytes produce identical unsigned packages. Signing is a separate step. Versioned packages are generated from source; obsolete tracked XPIs are removed from the current tree.

## Release status and licensing

Version 2.12.5 is a release candidate. See the [CI runs](https://github.com/Wibias/firefox-social-media-toolkit/actions) for native regression and package verification. Live Firefox testing, signing and final privacy/provenance review remain outstanding. The project's original code is licensed under [MIT](LICENSE). Separately licensed third-party material retains its applicable license. Public source availability is not approval of a packaged release.

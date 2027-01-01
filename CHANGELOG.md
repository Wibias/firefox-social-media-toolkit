# Changelog

## 2.12.9 (release candidate)

- Retry the same Instagram account through the profile menu when the profile API returns HTTP 404. The rest of the queue continues in manual mode.
- Count only confirmed Instagram blocks. Skip unavailable profiles promptly and keep skipped or unconfirmed accounts on the list for later.
- Pause the queue when Instagram signals a rate limit. Restart it manually when the restriction has lifted.

## 2.12.8 (release candidate)

- Keep blocking accounts when Firefox reports an unchanged login cookie late or as a single update.
- Continue an Instagram block queue when a renewed session token and the user ID cookie both match the original account. The queue still stops on logout, account changes or an unverified token change.

## 2.12.7 (release candidate)

- Keep large block lists responsive by rendering only the visible accounts and nearby rows in the popup.
- Update Instagram badges as new likes appear or rows change accounts without repeatedly measuring the entire list.
- Save block list removals and queue progress together so they stay in sync if Firefox suspends the extension.

## 2.12.6 (release candidate)

- Keep Instagram comment plus badges visible in post dialogs that show the post's like count and a Follow button. Such dialogs are no longer mistaken for the likes list.

## 2.12.5 (release candidate)

- Fix an intermittent Media Viewer error when Instagram serves video and audio separately. The viewer now checks for a matching audio track instead of stopping with 'selection is not defined'.

## 2.12.4 (release candidate)

- Keep Instagram comment and likes badges responsive on long lists. Scrolling now updates badges as they enter or leave view, and clicking a plus or checkmark no longer triggers another scan of the list.
- Show pending Instagram list changes immediately and verify the profile before saving a recycled row. Keep earlier likes badges available when scrolling back through long lists.
- Share one initial list read across TikTok badges. Changing an Instagram selection no longer makes an open TikTok tab reload the list for every comment.

## 2.12.3 (release candidate)

- Check Instagram's current likes collection setting before adding a batch. Turning it off cancels pending batches and retries. Manual buttons remain available.
- Follow manual list removals in running moderation queues and reject starts from outdated lists. Clearing a list or removing an in-flight account stops that platform's job. A sent request can still finish.
- Ignore outdated list reads after a platform switch in the popup.
- Keep Instagram's native grid in place throughout bulk loading in Newest / All. The Views sort still shows counts on hover.

## 2.12.2 (release candidate)

- Keep the automatic likes collection switch usable while a blocking job is running, so newly collected accounts can be stopped immediately.
- Leave Instagram's native profile grid untouched when the newest sort with the all filter is active, preventing images from shifting during infinite scrolling.

## 2.12.1 (release candidate)

- Fix Media Viewer controls missing on Instagram story cards. Story frame positioning now receives the calculated visibility state, so visible cards show the viewer button and covered cards remain hidden.
- Keep likes badges visible in the comment likes dialog when Instagram re-renders a row on hover, scrolling or mouse leave. Missing badges are restored immediately while the dialog remains open.
- Make automatic likes collection handle recycled likes rows by tracking the seen username on each row, so newly visible accounts still receive a badge and are added to the block list.
- Keep manual likes badges available when automatic likes collection is turned off.

## 2.12.0 (release candidate)

- Add optional local comment screening for Instagram, X and TikTok. When enabled in the popup, comments that look like insults, threats, hate speech or spam get a visible flag. The flag is only a hint for review. Nothing is blocked or reported automatically, no comment text is sent to a server, and custom words are stored locally.
- Add optional Instagram likes collection. When enabled in the popup, likers seen while opening and scrolling a comment likes dialog are added to the local block list and marked. Blocking still starts only from the existing start button. Manual plus buttons in comments and likes rows stay available.
- Keep Instagram comment and likes badges inside their own rows with row-local positioning. They scroll and clip with the native list, hide behind an open likes dialog and outside the visible window or dialog, and no longer shift or break a second likes counter.
- Keep X plus badges in normal tweet rows while keeping avatar-only notification rows clickable. A badge that would cover a profile link in an avatar-only row is removed there.
- Keep Media Viewer buttons on their media on X. They stay hidden until placed on visible media and disappear while their media is partly scrolled under the fixed page header, instead of showing through other UI.
- Fix the Instagram content-script probe so the popup no longer starts a repair on every open. The automatic repair attempt is remembered per platform and cleared once the platform answers again.

## 2.11.6 (release candidate)

- Media Viewer: with “All websites” on, an individual site can now be turned off to exclude just that domain. The per-site switch stays active in both modes, exclusions are listed separately and can be included again, and settings import/export carries the exclusion list.

## 2.11.5 (release candidate)

- Keep existing Media Viewer script registrations when settings cannot be read, and restore missing registrations on the next successful sync.
- Keep viewer buttons out of host-page layouts so absolutely positioned images such as WordPress plugin icons do not move. The buttons still follow their media during scrolling.

## 2.11.4 (release candidate)

- Fix viewer overlay controls briefly shifting plugin icons and other flex/grid content sideways before positioning. The control is now out of flow from creation, is forced to a fixed 23 px box with zero margin and layout containment, and is positioned before it is moved into a media host.

## 2.11.3 (release candidate)

- Prevent Instagram queues from stopping on unrelated embedded-site cookies or a SameSite metadata refresh. Session changes and logout still stop the queue.

## 2.11.2 (release candidate)

- Fix the toolbar popup collapsing into a narrow column in Firefox and Waterfox.

## 2.11.1 (release candidate)

- Publish the unsigned XPI and its SHA-256 checksum as direct GitHub Release downloads alongside the existing ZIP.

## 2.11.0 (release candidate)

- Start multiple platform block lists together from open tabs in the same Firefox window and container.
- Each platform keeps its own queue, rate-limit wait, status and stop control; a hold on one platform does not stop the others.
- Running queues from older versions stay on the block list and must be restarted explicitly after upgrading.

## 2.10.0 (release candidate)

- Redesign the dark popup, and use subtle platform accents on the Media Viewer controls.

- Keep account-bound moderation running when Firefox refreshes an identical authentication cookie; real or uncertain changes still stop the queue.
- Add per-account outcomes, Instagram CSV export, an on-demand single-tab media gallery and decoded resolution with fallback indication.
- Add an optional local post-link and note list, off by default. It does not store media bytes, Blob URLs or CDN URLs or sync any list content.

## 2.9.22 (release candidate)

- Refresh the Social Media Toolkit icon with a plum speech bubble and four tool tiles.
- Separate moderation start from permission prompts. An empty queue does not initiate a request; missing or revoked access directs users to the dedicated control.
- Consolidate viewer documentation and upgrade steps in the main readmes. Runtime import and export remain available.

Unsigned preview; not a new signed release.

## 2.9.21 (release candidate)

- Require Firefox Desktop 142 or newer; Android support is not declared.
- Build the Instagram sorting toolbar with DOM operations instead of HTML assignment.
- Declare data sent to social-media platforms and make Firefox Sync for auto-liker settings conditional on optional data consent. Existing settings are migrated locally when needed.
- Review the data-transmission declaration and document its scope.

Full feature and network validation and signing remain outstanding.

## 2.9.20 (release candidate)

- Remove unsupported Manifest V2 script-injection fallback; retain the supported MV3 repair path.
- Add Mozilla lint and temporary native Firefox installation/popup/storage smoke tests.

Full feature validation and signing remain outstanding.

## 2.9.19 (release candidate)

- Request host permissions directly from the user-action handler and fail closed if Firefox's permissions API is unavailable.
- Cancel pending automatic likes when a TikTok tab becomes hidden.
- Bind moderation jobs to a specific tab, window, cookie store and browser session.
- Stop queued actions when relevant authentication cookies change; do not persist cookie values for this check.
- Remove unsafe cross-store session fallback paths and validate TikTok CSRF request senders.
- Keep manual Instagram profile navigation separate from the initiating tab.
- Disable private-window execution pending verified storage isolation.
- Add a reproducible unsigned XPI builder, expand JavaScript regression CI and prepare English documentation plus draft privacy/security information.

Native CI and reproducible unsigned builds are required for this candidate. Live Firefox validation and signing remain outstanding. Cookie-change detection is conservative and does not prove account identity.

## 2.9.18 - Viewer auf allen Websites und generische src-Bilder

- Neuer globaler Schalter "All websites" im Viewer-Popup. Nach einmaliger Freigabe von *://*/* werden die Content-Skripte auf jeder http(s)-Seite registriert; ohne den Schalter bleibt die bisherige Freigabe pro Domain erhalten. Es kommen keine neuen Manifest-Berechtigungen hinzu, nur die bereits vorhandene optionale Host-Freigabe wird genutzt.
- Normale <img src>-Bilder erhalten jetzt auch außerhalb von Instagram einen ↗-Button. Relative Quellen wie /fileadmin/bild.jpg werden gegen die baseURI der Seite aufgelöst; srcset, data-original/data-full/data-large/data-zoom-image/data-image und ein verlinktes Original (<a href="...jpg">) werden als Vollbild-Kandidaten berücksichtigt.
- Gleichursprüngliche Bilder werden mit der Seitensitzung als Bytes gelesen, damit Hotlink-Schutz nicht zu einem leeren Viewer-Tab führt; cross-origin bleibt der direkte URL-Fallback.
- Icons, dekorative SVGs, aria-hidden/presentation-Bilder und sehr kleine Grafiken erhalten keinen Button.
- Verifikation: 64/64 Viewer-Tests, darunter neue Fälle für All-Websites-Matching, relative src-Pfade, data-full und verlinkte Originale. Chromium-DOM-Smoke-Test: Popup-Schalter fordert *://*/* an, speichert viewerAllSites und sendet die Neuregistrierung; generisches /fileadmin/-Bild erhält genau einen Button und öffnet den Viewer. Live-Instagram/Firefox nicht geprüft.

## 2.9.17

- Fix: Die Poster-Erkennung über CSS-Hintergründe rief `slice` auf einer `NodeList` auf ("host.querySelectorAll(...).slice is not a function"). Die begrenzte Schleife arbeitet jetzt indexbasiert.
- Regressionstest verwendet eine NodeList-ähnliche Liste ohne Array-Methoden.

## 2.9.16 - Blob Media Viewer: weniger Aufnahme-Fallbacks

- Instagram-API-Payloads werden beim Abfangen in einen kompakten Index geparst (Shortcode, Medien-ID, Video-, Bild- und Audio-Renditions), statt nur die letzten vier Rohtexte zu halten. Bis zu 240 deduplizierte Einträge; spätere Feed-/Reel-Antworten verdrängen den geklickten Post nicht mehr. Das Parsen läuft verzögert und wird bei einem Klick synchron nachgeholt.
- Reels und Story-Karten werden über ihren eigenen /p/, /reel/ oder /stories/-Permalink bzw. über React-Props identifiziert, auch wenn die Adressleiste auf /reels/ steht. Die Poster-Erkennung berücksichtigt zusätzlich CSS background-image.
- video_dash_manifest: getrennte Video- und Audio-Representationen werden gelesen (nur eigenständige BaseURL-Dateien, keine Segment-Templates). Die passende Audiospur aus dem Payload wird vor Netzwerk-Kandidaten versucht.
- CDN-Kandidaten werden anhand beobachteter Response-Content-Types (video/*, audio/*) klassifiziert, auch ohne .mp4-Endung oder lesbaren efg-Hinweis. Beobachtete URLs fließen in die Kandidatenliste ein.
- Page-Bridge-Fehler nennen ihre echte Meldung statt "The page could not read this blob".
- Verifikation: 21/21 JavaScript-Testdateien bestanden, darunter 62 Viewer-Tests mit neuen Fällen für Payload-Index, /reels/-Identität, CSS-Poster, DASH und Content-Type. Python-Playwright-Browserskripte nicht ausgeführt (Modul nicht installiert); Live-Instagram/Firefox nicht geprüft.

## 2.9.15

- Mindestabstand zwischen Instagram-Einzelabrufen von 1.200 auf 750 ms verkürzt. Weiterhin nur eine Anfrage gleichzeitig pro Profil-Tab; keine automatische Wiederholung bei Fehlern. Die Stopps bei HTTP 401/403/429 bleiben erhalten.
- Sämtliche historischen Versionsnotizen in dieser Datei zusammengeführt. Die früheren separaten Anleitungen sind inzwischen in den Haupt-Readmes zusammengeführt.

### Verifikation

21/21 JavaScript-Testdateien und 6/6 Instagram-Chromium-Testskripte bestanden (lokale Fixtures). Gemessener Median zwischen Einzelabrufen: 751 ms; maximal eine gleichzeitige Einzelanfrage auch bei langsamer Antwort. Firefox-/Instagram-Live-Test nicht ausgeführt.

## 2.9.14

- „Alle laden“ aktiviert den gemeinsamen Engagement-Abruf auch bei Datumssortierung. Die Einzelabrufe laufen bereits während der Paginierung und danach weiter, inklusive neu geladener Kacheln.
- Fehlende Views werden auch für Fotos angefragt. Unbekannte Werte bleiben unbekannt.
- Separater, nicht interaktiver Hover-/Fokus-Zähler für Views unten rechts auf Profilkacheln; native Likes und Kommentare bleiben erhalten. Eigene Zähler werden nicht als Datenquelle gelesen. Wiederverwendete Kacheln werden aktualisiert.
- Explizites Abbrechen des Sammelladevorgangs stoppt beide Abrufe. Rate-Limit-/Zugriffsstopps und der 1,2-Sekunden-Mindestabstand bleiben erhalten.

### Verifikation
21/21 JavaScript-Testdateien, 6/6 Instagram-Chromium-Testskripte bestanden (simulierte Netzwerkantworten). Neu: paralleler Abruf bei „Alle laden“ unter Datumssortierung, nachgeladene Fotos, Hover bei bekannten/null/fehlenden Views, native Hover-Elemente, Hit-Testing und Kachel-Recycling. Echter Firefox-/Instagram-Live-Test nicht ausgeführt.

## 2.9.13 - Kontinuierlicher Instagram-Metadatenabruf

- Likes, Kommentare und Views werden nach Aktivierung einer Engagement-Sortierung gemeinsam geladen. Sortier- und Medienfilterwechsel brechen die laufende Anfrage nicht mehr ab.
- Weitere Gruppen von bis zu 12 geladenen Beiträgen werden automatisch abgearbeitet; neue Kacheln werden bei der nächsten Synchronisierung berücksichtigt.
- Einzelabrufe beginnen mit mindestens 1,2 Sekunden Abstand pro Profil-Tab. Erfolgreich abgearbeitete und nicht mehr verfügbare Beiträge werden nicht erneut abgefragt. Abgebrochene Einzelabrufe können manuell wiederaufgenommen werden.
- Explizites Stoppen bleibt bei Sortier- und Filterwechsel erhalten. Zugriffsverweigerungen und Rate-Limits stoppen weitere Abrufe.
- Die Datenbeschaffung läuft im Content-Skript des offenen Profils, nicht als dauerhafter Firefox-Hintergrunddienst. Geschlossene Tabs werden nicht weiter verarbeitet; Firefox kann Hintergrund-Tabs drosseln. Es werden nur bereits geladene Beiträge abgefragt.

### Verifikation

- 21/21 JavaScript-Testdateien bestanden.
- 5/5 gezielte Chromium-Browsertestskripte bestanden (lokale Fixtures, simulierte Instagram-API).
- Neuer Regressionstest: 14 initiale und 2 nachträglich geladene Beiträge, Sortier- und Filterwechsel, expliziter Stopp während einer Anfrage, Wiederaufnahme ohne Verlust, keine doppelten abgeschlossenen Einzelabrufe, 1,2-Sekunden-Takt.
- Native Firefox- und Live-Instagram-Prüfung offen.

## 2.9.12

- Instagram: when the initial bulk profile metadata request returns HTTP 404, automatically use the existing per-post metadata loader for up to 12 loaded posts in one batch per profile visit. Manual batches remain capped at 20. Requests remain sequential with a 1.2-second pause between detail requests.
- Handle individual post HTTP 404 without terminating the remaining batch. Other errors terminate the batch; HTTP 401/403/429 continue to block further requests in the current document.
- Preserve unknown counts as unknown, known zero as zero, existing sorting, viewer, permissions and extension ID.
- Verification: 21/21 JavaScript test scripts and two Instagram metrics browser scripts passed. New offline regression covers profile 404, a missing individual post, known zero, DOM order, no repeated requests, and refusal/rate-limit handling. Live Firefox/Instagram not verified.

## 2.9.11 – Instagram metric acquisition

- Observe relevant Instagram JSON responses (fetch and XHR) independently of the Media Viewer. Replay bounded cached counters when the sorter starts. No request modification or media hooks.
- Parse anti-XSSI and newline-delimited payloads. Validate shortcode and count values. Hidden counters remain unknown.
- When an engagement sort lacks values, request profile metadata once per profile and tab. Explicit “Werte laden” requests up to 20 missing post details sequentially, with 1.2 s between requests. Stops on errors; 401/403/429 or explicit rejection disables further metric requests for that document. Requests are same-origin, read-only and use the normal browser session.
- Maintain partial coverage, surface errors, and provide cancel control. No external service or additional permissions. Views may use available play counts; missing photo impressions are not invented.
- Shared parser executes in two distinct script worlds (MAIN and ISOLATED); no duplicate injection within either world.

Verification: 119 Node tests passed; three Chromium DOM fixture scripts passed (metrics acquisition, sorting, grid images). Synthetic API responses and mocked storage; live Instagram and Firefox are not verified. All other platform and Media Viewer files are unchanged from 2.9.10. The web endpoints are undocumented and may change or refuse access.

## 2.9.10

- Keep auxiliary row nodes out of sorted media slots while preserving pagination sentinels.
- Clear stale sorter markers when Instagram recycles tiles or rows.
- Preserve native thumbnail and badge image layout instead of absolutely positioning every descendant image.
- Add browser regression for grid gaps, lazy images, image sizing, sorting, and recycled placeholders.

Verification: 21 JavaScript test files passed; 5 of 6 Chromium browser scripts passed. TikTok original-video browser script interrupted by execution timeout (not verified in this run). Live Instagram/Firefox remains unverified. No permission or extension ID changes.

## 2.9.9 - Instagram Media Sorter

- Fix global ordering on initial load, sort selection, incremental rows and reused tile hrefs. All loaded posts are ranked together rather than appended after existing ranks. CSS order is only written when changed; scroll anchoring is retained.
- Clean up the old grid when switching from a single row to multiple rows. Detect post links on direct anchor tiles, /reels/ and /tv/ URLs; support profile Reels and tagged tabs when a compatible grid exists.
- Add Likes, Kommentare and Views (descending) to toolbar, popup settings and settings import. Known zero is distinct from unknown; missing metrics rank last, ties use newest first. Show coverage for the visible media filter.
- Read explicit per-tile labels and existing embedded JSON tied to a valid shortcode; prefer explicit timestamps when available. No new API calls, permissions or network hooks. View counts may represent plays, depending on available metadata; abbreviated numbers are approximate. Only loaded posts are ranked, and not all metrics are available on every profile. Use Alle laden to request more pages.
- Keep TikTok, viewer, blockers and existing extension identity unchanged.
- Validation: 21 JavaScript test scripts and 5 Chromium fixture scripts passed. Native Firefox / live Instagram verification remains open.

## 2.9.8
- Direct TikTok page downloads use browser-managed credentials only on HTTPS v<number>-webapp-prime.tiktok.com/video/tos/ from https://www.tiktok.com; credentialed redirects are disallowed. No cookie extraction, header rewriting or new permissions.
- Other media requests remain credential-free; metadata and existing background fallback unchanged.
- Reject text/JSON/XML responses before MP4 validation; keep the existing byte, duration and audio checks.
- Tests: 116 JavaScript tests and 8 mocked Chromium extraction scenarios passed. Live Firefox/TikTok validation remains outstanding.

## 2.9.7

- On a TikTok page network/CORS failure, try a restricted Firefox background download for observed webapp-prime CDN MP4 URLs using existing permissions. Explicit HTTP errors are not retried through the background. No cookies, header spoofing, redirects or new permissions.
- Log actual HTTP status, candidate and rejection reason. Keep recording fallback and passive playback behavior.
- Background downloads are limited to one per tab, two globally, 128 MiB and 12 seconds per attempt; abort on tab close or extraction teardown.
- Live TikTok behavior remains unverified.

## Social Media Toolkit 2.9.6

### TikTok: direct video extraction before recording

- Resolve the selected video's string ID from a scoped permalink, detail URL or local player data. Do not select unrelated feed items by resolution alone.
- Read matching web metadata from JSON hydration scripts or local player props; retrieve the selected same-origin detail document if no candidates are available.
- Rank available `bitrateInfo` / `PlayAddr`, `PlayAddrStruct`, `playAddr` and `downloadAddr` candidates by declared resolution and bitrate, with deduplication.
- Download candidate media on demand with signed URLs intact, without new permissions, third-party downloader services, fetch/XHR interception or default MSE tracing.
- Reject failed HTTP and partial responses, invalid media containers, invalid playback metadata, known silent files, and material duration mismatches; try the next rendition. Validate that the selected player has not changed before returning the original bytes.
- Bound metadata to 8 MiB, each direct video response to 128 MiB, and direct rendition attempts to approximately 35 seconds (excluding initial metadata lookup and final metadata probe). Existing generic blob / recording fallback remains available. The existing overall extraction timeout still applies.
- Add `payload-tiktok-*` debug phases with candidate quality, rejection reason and returned resolution.

### Verification

- 112 existing Node.js tests.
- Three existing Chromium DOM/popup integration scripts.
- Four direct-extraction Chromium scenarios with generated MP4 fixture bytes and in-memory network responses: hydrated data, same-origin detail lookup, scoped player props, unavailable preferred rendition. Verify byte-for-byte result, no recording, no modified player hooks, no neighboring video request.
- No live TikTok requests or native Firefox playback verification. Real availability, CORS/CDN policies, signed URL expiration, actual feed layout/React data and codecs remain to be verified. No guarantee of 1080p or upload-original quality: the best accessible web rendition is attempted, and recording remains possible. Audio detection depends on browser metadata support.

## 2.9.5 - TikTok extract control lifecycle

- TikTok non-modal role=dialog popovers and hidden dialogs no longer suppress the overlay; visible modal dialogs still do.
- Re-evaluate dialog visibility and video source/lifecycle events, restore detached controls for still-connected media, and avoid removing controls on same-batch player reparenting.
- Add data-layout-reason on TikTok overlay controls for read-only inspection (visible, modal, ancestor-clipping, sibling-media, outside-viewport, partially-visible).
- Retain 2.9.3/2.9.4 playback compatibility, overlay positions, extension ID and permissions. No new playback hooks.
- Tested on synthetic Chromium DOM with mock extension APIs, not live TikTok/Firefox. Direct non-blob video sources are not newly supported.

## 2.9.4

- TikTok: reserve the upper-left volume-control strip; place the extraction control below it, with a right-edge fallback for short visible tiles.
- Keep the 2.9.3 passive bridge and independent overlay unchanged. No permission or ID changes.
- Regression: mock native volume control added after the overlay; both controls must be hit-testable. 2.9.3 fails; 2.9.4 passes.
- 20 JavaScript test files and 3 Chromium DOM/popup tests pass. Live Firefox verification pending.

## Social Media Toolkit 2.9.3

- TikTok playback compatibility: remove TikTok from positive MAIN-world matches by default, omit the MAIN registration when no other enabled sites need it, and retain exclusion patterns as defense in depth.
- TikTok on-demand bridge does not replace Response.arrayBuffer, URL.createObjectURL, MediaSource.addSourceBuffer or SourceBuffer.appendBuffer; Instagram and other sites retain existing tracing. Explicit early tracing opt-in still enables the original tracing hooks after a reload; it may interfere with playback. On-demand extraction cannot guarantee original MSE source identification.
- TikTok controls remain viewport overlays outside player containers, with scroll updates. No player-container position style changes. Debug requests do not start a dormant TikTok bridge.
- Existing extension ID, permissions and settings unchanged. No live TikTok or native Firefox verification; 20 Node test files, 3 Chromium DOM/popup fixtures with mocked extension APIs and JS syntax checks passed.

## Social Media Toolkit 2.9.2

Targeted TikTok playback compatibility candidate. The original symptom was reproduced by the user with only Social Media Toolkit enabled; the exact internal cause has not been verified in native Firefox.

- Default: no MAIN-world viewer bridge on TikTok at document_start or when enabling the site. Isolated viewer UI, moderation and auto-liker remain available.
- Explicit extraction requests install the bridge via scripting.executeScript in the enabled top-level TikTok tab, rather than relying on blob script injection.
- Instagram-specific fetch/XHR capture now installs only on Instagram. Existing MSE tracing and extraction code retained.
- Optional `TikTok early media tracing` restores early MSE capture after reloading the page. Default off. On-demand capture cannot reconstruct exact MSE buffer provenance from before installation, so extraction may use existing fallbacks.
- Extension ID, permissions and existing settings unchanged. New setting: `viewerTikTokEarlyTracing` (boolean, default false).

Verification: 20 Node.js test scripts (including 2 new focused regression cases); 2 Chromium popup smoke tests with mocked APIs. Native Firefox and authenticated TikTok playback/extraction remain unverified. Disable early tracing and reload/close all TikTok tabs for a clean test. If playback is still broken, temporarily disable only the Viewer on TikTok (not the whole Toolkit) to isolate the remaining fault.

## 2.9.1

- Serialize background job transitions, assign job IDs, claim a job before dispatch and discard late results from stopped/replaced jobs. Recover an unexpired persisted processing lock by scheduling a wakeup. An already dispatched platform request cannot be reversed; its eventual result is intentionally not committed to a stopped/replaced job.
- Serialize block list add/remove/clear in the background. Instagram, X, TikTok, Twitch and popup all submit intent rather than overwriting stale list snapshots. Removed uncalled legacy TikTok job writes; current API path remains unchanged. Instagram now commits each click immediately instead of a delayed full-list write.
- Media Viewer: restore owned fetch/XHR/Response/MSE hooks at teardown, leave newer third-party wrappers intact, disable old wrapper tracing, disconnect the resource observer, cancel association timer, abort active reads and clear caches. Limit profile cache to 64 and each blob-to-network mapping to 256 entries.
- Bound each streaming transport queue to 16 MiB, including already-attached delivery queues and recorder chunk backlog. Cancel on overflow, notify the ready viewer, stop source capture when the viewer closes, and cancel a stream if its source tab closes. This is bounded abort-on-overflow, not end-to-end backpressure or a hard total memory cap. Whole-file extraction and browser MediaSource memory still need measurement.

## 2.9.0

Integration des Blob Media Viewers 1.0.92; siehe [Upgrade-Hinweise](README.md#settings-from-standalone-add-ons).

- Toolkit features, storage keys, original ID, platform-specific manifest scripts and badge stay in place.
- Viewer remains available on any explicitly enabled HTTP(S) domain, not only social platforms. The original viewer UI, in-page controls, zoom, keyboard shortcuts, image and video extraction, profile-picture logic, streaming and fallback code are retained.
- Viewer background is wrapped in its own scope; dynamic script and viewer paths use the `media-viewer/` prefix. Popup uses internal links instead of an iframe or another toolbar button.
- Serialized dynamic registration; viewer script listens for domain disablement and tears down its controls and listeners. Existing page-world prototype wrappers are not fully restored by legacy bridge teardown; reload the page for complete removal.
- Profile User-Agent rewrite is restricted to Instagram profile URLs and only active if an Instagram domain is enabled for the Viewer. It is not yet isolated per tab.
- TikTok CSRF lookup restricts sender host, target cookie domains and the sender's cookie store, rather than looking up arbitrary accessible sites. Actual container/private-session behavior needs live Firefox validation.
- Extra optional HTTP(S) host permissions and webRequest/webRequestBlocking added for Viewer compatibility. Combining a cookie-enabled extension with additional host grants increases its potential privilege scope; no new arbitrary cookie access path was intentionally added.

### Validation

- Original four extensions: all 19 JavaScript test files exited 0.
- Integrated candidate: `node --test tests/*.mjs media-viewer/tests/*.mjs` reported 104 pass, 0 fail.
- `python tests/popup-sorter-import-browser.py`: PASS (Chromium, mocked browser API).
- `python tests/viewer-popup-browser.py`: PASS (Chromium DOM, mocked browser API, static popup-link checks, valid/invalid/denied imports).
- Not tested: actual Firefox extension popup navigation, signing, install/update, runtime permissions, real authenticated platform requests, source/video playback and long-running memory behavior. No live Firefox binary available here.

## Twitch Blocker (2.8.0)

Twitch ist als vierte Plattform im Popup enthalten. Der Bulk Blocker nutzt die Twitch-eigene
GraphQL-Session des angemeldeten Browsers und blockiert Konten ohne einen Klick pro Profil.

### Automatischer Ablauf

1. Das Popup startet die Blockierung für die ausgewählte Plattform.
2. Existiert kein Tab der Zielseite, legt die Erweiterung einen inaktiven Hintergrund-Tab an.
   Das gilt für Instagram, X, TikTok und Twitch.
3. Twitch liest das Session-Token aus dem `auth-token`-Cookie und ermittelt die numerische
   Benutzer-ID über die GQL-Abfrage `user(login:)`.
4. Der Block läuft über die Mutation `blockUser(input: { targetUserID })`.
5. Bereits blockierte Konten werden über `currentUser { blockedUsers { id } }` erkannt und
   übersprungen. Die Liste wird eine Minute lang zwischengespeichert.

### Sammelbuttons im Chat

An jeder Twitch-Chatnachricht erscheint neben dem Namen ein kleines `+`. Ein Klick nimmt den
Account in die Blockliste auf, ein zweiter Klick entfernt ihn wieder. Das funktioniert auf
normalen Kanalseiten und auf reinen Chat-/Popout-Seiten, solange die nativen Chat-Zeilen
vorhanden sind.

Der Login-Name wird bevorzugt aus `data-a-user` gelesen. Nur wenn dieses Attribut fehlt und
der sichtbare Name wie ein gültiger Twitch-Login aussieht, wird der Text verwendet. Bei
abweichenden Anzeigenamen wird lieber nichts eingetragen, als den falschen Account zu blockieren.

### Popup-Kontext

Beim Öffnen prüft das Popup den aktiven Tab. Ist er auf Instagram, X/Twitter, TikTok oder
Twitch, wird dieser Bereich ausgewählt. Auf allen anderen Seiten erscheint der zuletzt
genutzte Bereich.

### Grenzen

- Twitch kann DOM, Client-ID oder GQL-Aufbau jederzeit ändern. Dann müssen die Selektoren
  beziehungsweise die Mutation angepasst werden.
- Die Erweiterung nutzt das Web-Session-Token des Browsers. Ohne Twitch-Login meldet der
  Blocker „Login erforderlich“ und blockiert nichts.
- Firefox kann nach dem Update den Zugriff auf twitch.tv separat bestätigen wollen. Ohne
  Freigabe erscheinen keine Chat-Buttons und das Blockieren schlägt fehl.
- Ein Live-Test in einer angemeldeten Firefox-Sitzung mit echten Twitch-Konten steht noch aus.
  Die automatisierten Prüfungen decken Host-Erkennung, Tab-Auswahl, Token-Normalisierung,
  GQL-Antworten und die Chat-Button-Logik mit nachgebildetem DOM ab.

### Relevante Dateien

- `content/twitch-blocker.js`: Chat-Sammelbuttons
- `lib/twitch-blocker.css`: Button-Darstellung
- `lib/block-api.js`: Twitch-Session, Benutzer-Lookup und `blockUser`
- `lib/platform-detect.js`: Host-Erkennung für das Popup
- `tests/twitch-block-regression.mjs`: API- und Tab-Verhalten
- `tests/platform-detect.mjs`: Host-Erkennung

## X blocking must never reload Netflix (v2.7.5)

Root cause: `findOpenSiteTab(["x.com/", "twitter.com/"])` in `lib/block-api.js` checked whether the full tab URL contained one of the fragments. `https://www.netflix.com/` contains `x.com/` as a suffix of the hostname, so it could be selected as the X tab. When `tabs.sendMessage` failed, the code called `tabs.reload` on the selected tab, causing the observed periodic Netflix reload.

Changes: `matchesSiteHostname` parses the URL and requires the hostname to be exactly the authorized domain or a true subdomain. All `findOpenSiteTab` callers now pass domain names without slashes. `callXTabApi` also rechecks the tab's current hostname before sending and before reloading, so navigation during a job cannot redirect its retry logic to an unrelated website.

To verify: run `node tests/x-tab-isolation.mjs` and the existing `.mjs` tests. In Firefox, stop the running block job and remove the v2.7.4 temporary add-on first; load v2.7.5, then restart the X blocking job and check that Netflix no longer reloads. Do not run two versions concurrently.

This is a code-level regression fix. Real Firefox live testing with a logged-in X and Netflix session was not available.

## v2.7.4: Media Sorter settings and legacy import

The original standalone Instagram Media Sorter 1.0.27 has only three persisted
fields under `browser.storage.local.instagramMediaSorterSettings`: `enabled`,
`filter`, and `sort`. Its popup also includes a section describing the in-page
toolbar and a permission panel. The merged v2.7.3 already had settings controls,
but could not migrate data across Firefox extension storage origins. The merged
popup also omitted the original toolbar explanation.

v2.7.4 restores the toolbar explanation and provides a user-driven JSON import:

1. **Keep the old standalone addon installed.** If it was uninstalled and its
   data was deleted, previous values cannot be recovered by this build.
2. Enable the old Instagram Media Sorter temporarily, without keeping Instagram
   tabs open. Open `about:debugging#/runtime/this-firefox` and inspect that
   extension, or inspect its popup in Firefox developer tools.
3. In the extension's JavaScript console evaluate:

   ```js
   browser.storage.local.get("instagramMediaSorterSettings")
     .then((v) => console.log(JSON.stringify(v)));
   ```

4. Copy the printed JSON, for example:

   ```json
   {"instagramMediaSorterSettings":{"enabled":false,"filter":"photo","sort":"oldest"}}
   ```

5. Disable the original addon again. Open Social Media Toolkit > Instagram >
   Media Sorter > **Einstellungen der alten Sorter-Erweiterung übernehmen**,
   paste the JSON and click **Einstellungen importieren**.
6. Refresh Instagram to ensure the toolbar reflects the imported settings.

The importer also accepts the bare object, e.g.
`{"enabled":false,"filter":"photo","sort":"oldest"}`. It checks types,
validates values, and only writes the three known settings fields. Importing a
partial object resets missing fields to defaults. It does **not** access other
extensions' storage or alter blocklists.

**Important:** `-test.xpi` uses an isolated addon ID, which is intentional;
settings saved in it do not migrate automatically to the production addon ID.

The existing badge/scroll implementation is not changed in this release.

## Social Media Toolkit 2.7.3: Badges scroll with the avatar

### Problem

Version 2.7.2 put Instagram comment badges in `document.body` as
`position: fixed` overlays. Scroll listeners updated pixel coordinates on the
next animation frame. Instagram could move the avatar before the update,
causing a visible badge jump or a badge that briefly lagged behind.

The same viewport-overlay pattern also existed for badges in the Likes dialog.

### Fix

- Comment badges now live as `position: absolute` children of their own
  comment row. Static rows receive the `igbb-comment-row-anchor` class
  (`position: relative`). Calculated offsets use the avatar position within
  that row; scrolling no longer recalculates viewport coordinates.
- Likes-dialog badges now live inside the corresponding username's container,
  with `igbb-likes-row-anchor`. Badges clip and scroll with their dialog.
- Do not schedule comment repositioning on every scroll event. DOM changes and
  resizes can still refresh local offsets as needed.
- Existing avatar deduplication, story-ring detection (linked and detached),
  nested replies, and teardown cleanup remain enabled.
- Guard optional debug access to `localStorage`, which can throw in restricted
  browser contexts.
- Handle Instagram moving an existing Likes profile link to another row.

This is intentionally **not** CSS `position: sticky`: sticky would pin the
badge to a scrolling edge after the avatar had moved away. Instead the badge
follows the avatar because both participate in the same native scroll layout.

### Validation

- Existing ten test files under `tests/` pass, including the extended
  Instagram badge regression tests.
- Chromium synthetic-comment scroll test: 29 scroll positions, 0 px change in
  badge-to-avatar offset (horizontal and vertical).
- Chromium synthetic-story-ring scroll test: 10 positions, 0 px change in
  badge-to-avatar offset.
- Chromium synthetic-Likes-dialog scroll test: 7 positions, unchanged
  badge-to-username offset.

These browser tests use synthetic markup. Authenticated Instagram in Firefox
has **not** been directly tested; Instagram can change its DOM.

### Testing in Firefox

1. Disable the standalone original Social Media Toolkit/Instagram Media Sorter
   extensions during the combined test.
2. Under `about:debugging#/runtime/this-firefox`, remove the previous
   v2.7.2 temporary extension, then load the new v2.7.3 `-test.xpi`.
3. Close all Instagram tabs, reopen Instagram, and scroll in comment threads
   (including story-ring avatars) and in the Likes dialog.
4. The test extension uses a separate ID and has separate storage. The
   unsigned release build uses the original Toolkit ID but needs signing
   for permanent installation in Firefox Release.

## Social Media Toolkit + Instagram Media Sorter 2.7.2

### Story-ring badge fix

The Instagram badge scanner previously required `a[href^="/"] img`. Instagram can render story-ring profile photos inside clickable buttons/divs while the username is a separate link. Version 2.7.1 skipped these photos.

Version 2.7.2 adds a strictly scoped fallback for detached avatar photos inside post dialogs:

- Requires a real 24-72 px image, a nearby username profile link, one matching avatar per comment row and a Reply control or comment permalink.
- Centers the badge on the avatar and, when possible, positions it beneath the story-ring wrapper rather than the username link.
- Recognizes nested replies without assigning their avatars to the parent comment.
- Prevents badges for unrelated media within a comment or multi-avatar wrappers.
- Removes badges with their comment and retains single-owner WeakMap deduplication.
- Includes both linked-story and detached-story regression scenarios.

### Tests

Run `node tests/instagram-plus-performance.mjs` for the targeted badge tests or `for f in tests/*.mjs; do node "$f" || break; done` for the complete regression set.

### Installation

- The `-test.xpi` has an isolated extension ID and must not be tested alongside the original Social Media Toolkit or the standalone Media Sorter. Disable those add-ons first.
- In `about:debugging#/runtime/this-firefox`, remove the previous temporary test extension before loading the new test XPI. Close existing Instagram tabs and reopen them to remove scripts injected by older versions.
- Both XPIs are unsigned. Firefox Release normally requires signing for permanent installation.
- The unsigned release XPI preserves the Toolkit extension ID `social-media-blocker@local`.

### Limitations

The regression uses simulated Instagram markup. Neither authenticated real Instagram DOM nor long-running Firefox memory profiling was available. The fallback is intentionally conservative: if a ring has no image or no unambiguous adjacent author link, no badge is created.

If a story badge still disappears, invoke `document.dispatchEvent(new Event('igbb-debug'))` in the extension's Instagram page console and inspect `document.documentElement.getAttribute('data-igbb-debug')`. The report now includes the detached-image case, where a row can be identified. Do not share usernames without checking the report.

## Social Media Toolkit + Instagram Media Sorter v2.7.1

Fix for extra Instagram comment '+' buttons visible in the left margin of the post dialog.

### Changes

- Each comment button must have one actual profile-avatar `<img>` inside a username/story link and exactly one avatar image in its comment row. Text-only continuations, captions, large wrapper nodes, and comments with no avatar never get a button.
- Canonical avatar-link and media-element ownership prevent different scanners from mounting multiple buttons for one avatar. Independent comments by the same account still get independent buttons.
- Comment buttons are positioned against the avatar in viewport coordinates and mounted at document.body. They no longer depend on unstable nested Instagram offsetParents. Buttons update on scroll/resize and hide when their avatar is outside a clipped scrolling container.
- When Instagram removes a row, its button is cleaned up as well. Button ownership metadata uses WeakMaps so removed comment DOM is not retained by an unbounded collection.
- Script re-injection now supports teardown of the preceding version's observer, storage/runtime listeners, DOM listeners, timers, and buttons, preventing duplicate observers during a content-script repair. An already running 2.7.0 content script predates teardown support and requires a full tab reload after updating.
- All prior Instagram/TikTok/X/Media Sorter features are retained.

### How to test

1. Disable the old standalone Instagram Media Sorter, the previous Social Media Toolkit and any other parallel test copy in `about:addons` / `about:debugging`.
2. In `about:debugging#/runtime/this-firefox`, remove the old temporary test add-on, if any, and load `firefox-social-media-toolkit-merged-v2.7.1-test.xpi`. The test build has a separate extension ID and does not use your production toolkit storage.
3. Close *all* Instagram tabs and reopen Instagram. Merely refreshing the extension does not necessarily stop code injected by older copies in already-open tabs. A restart of Firefox is the most reliable isolation.
4. Open a post with long comments and nested replies. There should be at most one + under each actual visible comment avatar and none beside text-only continuations.
5. Scroll comments and close the post. Buttons should track their own avatar and disappear once the row is removed.

### Limitations

- Tested with simulated Instagram DOM, Node-based regression tests and JavaScript syntax checks. Not validated on a logged-in live Instagram session or via a Firefox long-running RAM profile.
- Instagram can change its DOM layout. The stricter avatar rule intentionally skips rows without a reliably identifiable image rather than risking a wrong-user button.
- Both XPI files are unsigned. Firefox Release requires Mozilla signing for permanent installation.

## Historische Zusammenfassungen aus der bisherigen README

### Neu in 2.8.3

- TikTok-Kommentar-Buttons erscheinen jetzt auch bei Antworten im Video-Dialog einer Profilseite. TikTok legt alle aufgeklappten Antworten eines Threads in einen gemeinsamen DivReplyContainer innerhalb des Eltern-Kommentars; dadurch fand die Prüfung auf einen bereits vorhandenen Button immer den Button des Eltern-Kommentars und übersprang jede Antwort.
- Antworten werden für diese Prüfung auf ihren eigenen Kommentarinhalt begrenzt. Der Badge des Eltern-Kommentars blockiert die Antworten nicht mehr, und erneutes Scannen erzeugt keine doppelten Buttons.
- TikTok-Blockieren sendet wieder die Seitenkontext-Parameter, die TikTok bei /api/user/block/ erwartet (u. a. device_id, odinId, region, priority_region, verifyFp und user_is_login). Bisher kamen nur sec_user_id, block_type und source an; TikTok antwortete mit status_code 5 "Invalid parameters".
- Regressionstests: tests/tiktok-reply-badges.mjs und tests/tiktok-block-regression.mjs.
- Versionsnummer auf 2.8.3 erhöht.

### Neu in 2.8.2

- Die Content-Script-Prüfung fragt die offenen Tabs zuerst direkt per `tabs.sendMessage`; nach einem Reparatur-Reload wartet sie bis zu 10 s auf die Antwort.
- Waterfox-Fehler von `scripting.executeScript` erzeugen dadurch keine falsche „Script nicht aktiv“-Meldung mehr.
- X und Twitch antworten jetzt ebenfalls auf die Content-Script-Probe; TikTok und Instagram taten das bereits.
- Rohe Injektionsfehler landen in der Konsole. Das Popup zeigt bei einem echten Fehlschlag eine verständliche Anleitung statt „An unexpected error occurred“.
- Versionsnummer auf 2.8.2 erhöht. 2.8.1 bleibt der Permission-Fix.

### Neu in 2.8.1

- Der Button „Zugriff erlauben“ kann die Host-Freigabe jetzt tatsächlich anfordern: Die Plattform-Origins stehen zusätzlich in `optional_host_permissions`.
- Die Anfrage startet direkt aus dem Klick, bevor eine asynchrone Prüfung läuft; Firefox verliert dadurch nicht die Nutzer-Geste.
- Wird die Freigabe abgelehnt oder kann Firefox den Dialog nicht öffnen, zeigt das Popup den Weg über `about:addons` → Social Media Toolkit → Berechtigungen.
- Versionsnummer auf 2.8.1 erhöht, damit ein signiertes Update die Korrektur übernehmen kann.

### Neu in 2.8.0

- Twitch-Bulk-Blocker über die Twitch-GQL-Session (blockUser) statt Klicks pro Profil.
- Twitch-Chat-Sammelbuttons: Das + neben einem Chatnamen nimmt den Account in die Blockliste auf, erneutes Klicken entfernt ihn.
- Der Start öffnet bei fehlendem Tab automatisch einen Hintergrund-Tab für Instagram, X, TikTok oder Twitch.
- Das Popup erkennt Instagram, X/Twitter, TikTok und Twitch am aktiven Tab und wechselt dorthin.
- Twitch nutzt dieselbe Blockliste mit eigener Plattformkennung; „Liste leeren“ und Entfernen wirken nur auf den gewählten Bereich.
- Details und Grenzen: CHANGELOG.md (historischer Versionsabschnitt).

### Neu in 2.7.5

- Kritischer Cross-Site-Bug behoben: `https://www.netflix.com/` wurde wegen der Zeichenfolge `x.com/` als X-Tab eingestuft und während des X-Blockens neu geladen.
- Striktes Hostname-Matching für X, Twitter und TikTok statt URL-Substring; Subdomains bleiben erlaubt.
- Zusätzliche Host-Prüfung unmittelbar vor X-Nachrichten und vor X-Reloads, auch wenn ein Tab zwischenzeitlich navigiert wurde.
- Reproduzierende Tests für Netflix, Spoofing-Hosts, echte X-Tabs und Navigation während des Blockierens.
- Alle bisherigen Instagram-Badge-, Scroll- und Media-Sorter-Fixes bleiben unverändert.

### Neu in 2.7.4

- Eigenständiger Media-Sorter-Popup-Hinweis zur Steuerleiste wiederhergestellt.
- Manuell gesteuerter Import der drei Sorter-Einstellungen aus dem alten Firefox-Add-on per JSON, inklusive Validierung.
- Badge-/Scroll-Code aus 2.7.3 unverändert übernommen.
- Details: CHANGELOG.md (historischer Versionsabschnitt).

### Neu in 2.7.3

- Plus-Badges in Instagram-Kommentaren werden direkt an der Kommentarzeile verankert und scrollen ohne verzögertes Bildschirm-Koordinatenupdate mit dem Avatar.
- Plus-Badges in Likes-Dialogen scrollen ebenfalls mit ihren zugehörigen Profilzeilen.
- Story-Ring- und Antwort-Erkennung aus 2.7.2 bleibt erhalten; zusätzliche Regressionstests verhindern Rückfälle.
- Details und Testgrenzen: CHANGELOG.md (historischer Versionsabschnitt).

### Änderungen gegenüber den Vorlagen

- Kommentar-Buttons werden über schwache Referenzen pro Avatar nur einmal erstellt. Umgebende Container mit mehreren Avataren oder ohne Kommentarindikator erhalten keinen Button (Problem mit zusätzlichen + links im Post-Dialog).
- Liste der verarbeiteteten Instagram-Benutzernamen und wartende Kommentarwurzeln begrenzt; Link/Button-Map im Like-Dialog wird bei DOM-Entfernung bereinigt und über 400 Einträge gekappt.
- Instagram Media Sorter prüft entfernte Profilraster nicht mehr dauernd auf anderen Instagram-Seiten und verhindert doppelte Initialisierung.
- TikTok Auto-Liker merkt maximal 400 Video-IDs und drosselt Inaktiv-Scans; TikTok-Kommentare werden im Hintergrund seltener per Fallback durchsucht.
- Popup liest nicht mehr alle 500 ms Blockliste und Job erneut, sondern reagiert auf `browser.storage.onChanged`.
- Regressionstests der beiden ursprünglichen Projekte wurden übernommen; Windows-spezifische absolute Testpfade entfernt.

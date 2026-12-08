# Privacy information

**Status:** Source-based draft for public-release review. Applies to the code under review, not to the existing XPI. Do not treat this document as an approved AMO data declaration.

## Data handled

- Moderation: user-selected social-media account names, the block list, job progress and diagnostic messages are handled in Firefox extension storage.
- Authenticated actions: Instagram, X, TikTok and Twitch features use the user's existing sessions, including cookies or session tokens where required. Account actions are sent to the corresponding platform.
- Moderation safety: during a running job, changes to recognized authentication-cookie names, domains and cookie-store IDs may stop the queue. This guard does not copy, persist or log cookie values. It cannot prove the identity of the signed-in account or undo requests already dispatched.
- Media sorting: Instagram post identifiers, media URLs, dates and engagement metadata are read from pages and platform requests.
- Media viewer: enabled-site settings and diagnostics are stored locally. Media URLs, page metadata, images and video bytes can be processed or fetched for display. Some requests use site authentication; permitted TikTok CDN downloads use a restricted URL and size policy.
- TikTok auto-liker: enablement and delay preferences use Firefox `storage.sync`. Firefox may synchronize those settings through the user's Mozilla account when add-on data sync is enabled.
- Imported/exported settings may include enabled websites and other private configuration.

## Recipients and control

Platform requests go to the corresponding social-media site or its media infrastructure. The extension modifies selected Instagram request headers for profile metadata. The user can disable the auto-liker, stop a moderation job, cancel supported media operations and manage viewer-site permissions. An already dispatched action cannot always be undone. Website access can be revoked in Firefox. Removing the extension may delete its stored configuration; platform-side blocks or likes remain on the platform.

## Private browsing

The release candidate explicitly declares `incognito: not_allowed` in its manifest. Private-window execution is disabled because isolation of shared extension storage has not been verified. This is a release scope limitation, not a claim that the extension supports private browsing safely.

## Release verification still required

Audit all network requests, session/account identity changes, private-window storage, synchronization, media processing and third-party code. Check the actual platform terms and obtain appropriate user consent for authenticated/background transmissions. The current manifest declaration of no data collection/transmission must not be assumed correct. No developer-operated analytics service has been identified in the reviewed paths, but a complete audit is not yet available.

# Privacy information

**Status:** Source-based draft for public-release review. Applies to the code under review, not to the existing XPI. Do not treat this document as an approved AMO data declaration.

## Data handled

- Moderation: user-selected social-media account names, the block list, job progress and diagnostic messages are handled in Firefox extension storage.
- Comment screening: off by default. When enabled, comment text already visible on Instagram, X or TikTok pages is classified locally in the browser. The result is shown as a flag on the page and is not stored or sent anywhere. Only the on/off setting and any custom words entered by the user are stored locally in extension storage.
- Optional reading list: off by default. Saving explicitly stores a normalized post URL and optional note locally. It never keeps media bytes, temporary Blob/CDN URLs, or syncs entries. Other browser caches and explicit exports are separate.
- Authenticated actions: Instagram, X, TikTok and Twitch features use the user's existing sessions, including cookies or session tokens where required. Account actions are sent to the corresponding platform.
- Moderation safety: during a running job, changes to recognized authentication-cookie names, domains and cookie-store IDs may stop the queue. For a job, the guard compares an overwrite against salted authentication-cookie digests held only in Firefox extension session storage. Raw cookie values are not stored or logged by the guard. It cannot prove the identity of the signed-in account or undo requests already dispatched.
- Media sorting: Instagram post identifiers, media URLs, dates and engagement metadata are read from pages and platform requests.
- Media viewer: enabled-site settings and diagnostics are stored locally. Media URLs, page metadata, images and video bytes can be processed or fetched for display. Some requests use site authentication; permitted TikTok CDN downloads use a restricted URL and size policy.
- TikTok auto-liker: enablement and delay preferences are stored locally. When the optional technical-and-interaction data permission is granted, Firefox Sync can synchronize these preferences through the user's Mozilla account.
- Imported/exported settings may include enabled websites and other private configuration.

## Recipients and control

Platform requests go to the corresponding social-media site or its media infrastructure. The extension modifies selected Instagram request headers for profile metadata. The user can disable the auto-liker, stop a moderation job, cancel supported media operations and manage viewer-site permissions. An already dispatched action cannot always be undone. Website access can be revoked in Firefox. Removing the extension may delete its stored configuration; platform-side blocks or likes remain on the platform.

## Private browsing

The release candidate explicitly declares `incognito: not_allowed` in its manifest. Private-window execution is disabled because isolation of shared extension storage has not been verified. This is a release scope limitation, not a claim that the extension supports private browsing safely.

## Supported Firefox versions

Firefox Desktop 142 or later. Android compatibility is not declared or tested.

## Manifest data declaration

The manifest declares authentication information (session-dependent platform operations), website content (media, cookies, headers and request/response data), website activity (account actions such as blocks and likes), browsing activity (page and media URLs) and personally identifying information (account handles and profile identifiers) as necessary for its primary platform integrations. Technical and interaction data is optional: the extension uses local auto-liker preferences by default and writes preferences to Firefox Sync only if Firefox reports the optional permission as granted. Existing Sync preferences can be read once to migrate them locally; this does not remove previously synchronized data from the user's Mozilla account. Denying optional Sync consent does not disable local auto-liker settings. No developer-operated collection service has been identified.

## Release verification still required

Audit all network requests, session/account identity changes, private-window storage, synchronization, media processing and third-party code. Check the actual platform terms and obtain appropriate user consent for authenticated/background transmissions. The revised manifest categories are a source-based classification; actual data flows, consent and platform policies must still be validated before signing. No developer-operated analytics service has been identified in the reviewed paths, but a complete audit is not yet available.

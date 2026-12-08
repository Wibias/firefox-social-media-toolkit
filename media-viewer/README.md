# Blob Media Viewer

Blob Media Viewer finds `blob:` images and videos on the current page and lets you open them at their full size in a new tab. This includes story videos that Instagram exposes through a `blob:` video URL. Plain `<img>` sources are supported on every enabled site: relative paths such as `/fileadmin/bild.jpg` are resolved against the page, and `srcset`, `data-original`, `data-full`, `data-large`, `data-zoom-image` or a linked original are used for the largest variant. On Instagram this also opens regular post photos and prefers the post payload's renditions. Profile pictures get the control on profile pages only and prefer Instagram's HD profile-picture response before falling back to the displayed image variants.

## Use it

1. Load this folder as a temporary add-on from Firefox 128 or newer using Firefox's `about:debugging` page.
2. Enable the current domain in the popup, or turn on **All websites** once. Then open a page that contains blob-backed or regular images/videos.
3. Select the `↗` control beside an image or video, or choose **Open all** in the page toolbar.
4. You can also open the extension popup and choose **Open all in new tabs**.
5. In the viewer, use the mouse wheel, `+`/`-`, or **Reset** to zoom. Double-click toggles fit/100%, and drag the media to pan while zoomed. The cursor changes to a hand when the zoomed media can move. These controls work for images and videos.

Videos wait until a copied blob can seek to the end (progressive MP4 metadata alone is not enough), prefer a cached CDN copy when the browser already has one, then open the viewer. The yellow control shows a dark cache bar that fills as buffering progresses. Closing the viewer tab releases the cached object URL.

The `Alt+Shift+I` shortcut opens the first detected blob media item. In the viewer, `0` or `R` resets the zoom, and `←` / `→` seek videos by five seconds.

## Build

Run `./build-xpi.ps1` in PowerShell to create `blob-image-viewer.xpi`. The build excludes tests and the build script itself.

Blob URLs are temporary browser resources and are not passed directly to the new tab. A small page-world bridge reads the page-created Blob bytes when possible. For Instagram media it reads the post payloads the page already fetched and indexes their video_versions, image_versions2 and video_dash_manifest renditions, so the viewer receives the original file in one request instead of a re-encoded copy. The clicked post is identified by its own permalink or React props, which also covers reels opened from /reels/ and story cards. Separate DASH audio is fetched together with the video, and CDN candidates may be classified by their observed response Content-Type. Videos without a reachable rendition fall back to recording one full pass of the displayed video; that copy is re-encoded in real time and cannot exceed the resolution the page player decodes. The content script and background hand the complete bytes to the viewer, which creates an object URL for playback and revokes it when the tab is closed. Plain Instagram photos skip the blob pipeline entirely: the viewer tab loads the chosen CDN URL directly.

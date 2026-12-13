# PixivPlus Privacy Policy

Last updated December 12, 2026

PixivPlus is a browser extension for browsing artwork on Pixiv and saving selected files. It has no developer-operated server. It does not sell data or send it to the developer, advertisers or analytics providers.

## Information stored on your device

- Extension storage holds your layout, filename template and download preferences. It also records when the remembered folder changes.
- Read history consists of artwork IDs. Starting in 2.6, new IDs go into smaller groups in extension storage. PixivPlus still reads the original list after an upgrade.
- Download history keeps up to 100 recent entries. An entry can contain an artwork ID, title, artist, page number, thumbnail URL, filename, status, error details and timestamp. Clearing completed tasks from the queue leaves this history intact.
- Searching the loaded feed uses titles, artist names and artwork IDs already available in the tab. The extension does not save search terms or send them to a search service.

Settings, read history and download history are removed when you clear extension storage or uninstall the extension. Your saved files remain in the folder you chose.

## Download folder access

The browser grants folder access to the website origin `www.pixiv.net`. The reference to your folder is stored in that site's IndexedDB. Pixiv site scripts share this storage and permission boundary. Choose a dedicated download folder to limit access. The extension does not send the folder reference to its developer or other third parties.

“Forget folder” removes the saved reference. Files that are already queued retain their original destination. To revoke file access, manage Pixiv's site permissions in the browser. Uninstalling the extension can leave website data behind. Before uninstalling, use “Forget folder” or clear Pixiv site data to remove the reference.

## Images and network requests

PixivPlus uses `www.pixiv.net` and `i.pximg.net` for artwork information, thumbnails, image files and animation archives. It uses your existing Pixiv session for account actions you initiate, such as bookmarking. Pixiv's own terms and privacy policy apply.

The workbench may retrieve the next artwork's details while you browse. Loading original files for the whole feed is optional and off by default. Enabling it loads the first original of each artwork on the current feed page. Opening download history can request thumbnails. Following a history link opens the artwork on Pixiv.

Preloading, previews and downloads share up to 128 MiB of original file data in memory per tab. This cache evicts entries after 10 minutes without use or earlier to stay within its limit. Browser throttling can delay cleanup. Closing or reloading the tab discards this cache. Temporary data for transfers, writes and displayed images is separate. The extension creates no persistent image database. The browser can maintain its own HTTP cache.

## Permissions and packaged code

- `storage` keeps settings, read markers, folder change notifications and download history locally.
- `declarativeNetRequest` applies the Pixiv Referer header to image and network requests covered by the extension's rule for `i.pximg.net`.
- Access to `www.pixiv.net` lets the extension read the feed, request artwork details and display its interface.
- Access to `i.pximg.net` allows PixivPlus to retrieve media.

On other Pixiv pages, only the navigation and folder-message handlers start immediately. The workbench loads when you enter the following feed. The download interface loads on demand. The manifest makes the necessary packaged scripts accessible to `www.pixiv.net` so these transitions work without a page reload. The web-accessible resources contain code only. They do not include your settings, history or downloaded files.

PixivPlus contains no remote code, advertising, analytics, tracking pixels, telemetry or crash-reporting service.

## Changes and contact

Material changes to this policy will appear in the repository and release notes. For questions or privacy requests, use the [project issue tracker](https://github.com/qing-yi-5427/pixiv-plus/issues).

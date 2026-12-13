# Changelog

## 2.6.1 - 2026-12-13

- Click the workbench logo or PixivPlus name to return to the Pixiv homepage in the current tab. The link also works with Enter and remains available in narrow windows.

## 2.6.0 - 2026-12-13

- Show the existing thumbnail immediately and let the first regular image appear while multi-page metadata loads. Keep confirmed read marks, accurate page numbering and explicit labels for preview dimensions.
- Redesign the bilingual workbench, queue, page picker and settings. Add local search, direct page entry, a shortcut guide, touch navigation, pointer-centered zoom and reduced-motion support.
- Mount detailed thumbnail content near the viewport. Defer the file picker and queue code until a download action. Combine progress updates once per frame and reuse history cards.
- Pause and resume original preloading for the current feed without cancelling downloads or changing the automatic preload preference.
- Split new read marks into small local lists and keep reading the legacy list. Version the packaged background worker URL to prevent an unpacked upgrade from retaining old code.
- Reuse live rename reservations, recheck filenames at commit and retry from the original stem. Make a batch cancellable during metadata preparation. Retain matching Ugoira filenames on partial retries.
- Fix filtered selections, stale read counts, IME text commits and empty-feed settings changes. Preserve dimensions after bookmarking and let users retry unsaved template drafts. Both page fields accept full-width digits and Escape. Keep the same host and permission lists.
- Add packaged performance comparisons and upgrade tests that preserve the profile and extension ID across restarts. See the [measurements](PERFORMANCE.md).

## 2.5.0 - Local candidate included in 2.6.0

- Load the workbench on the following feed, including language-prefixed URLs and same-document navigation. Keep empty and sign-in pages interactive. Discover changed cards on demand and keep artwork order stable.
- Reuse original bytes and metadata requests across consumers. Give a user selection a second request slot when background metadata stalls, retaining the 500 ms interval and rate-limit cooldown.
- Bound stream messages, wait for acknowledgements, and use typed-array Base64 where available. Reject truncated responses and mislabeled error documents. Write PNG and JPEG XMP using Blob slices and preserve tag punctuation.
- Coordinate filename reservations and file commits across tabs. Handle skipped collisions separately from failures, keep Ugoira companions paired, and retry a missing frame file without downloading the archive again.
- Update only affected queue rows and read markers. Fix multi-page indexing, long Unicode filenames, stale bookmark actions, interrupted writes and cross-view settings updates.
- Restore the viewer on narrow windows, expose focus mode and keyboard resizing, and release stale images and modal state on navigation.
- Add reproducible packaging, release verification, isolated Edge checks and a [performance comparison](PERFORMANCE.md). Keep the existing permission and host lists. Allow `www.pixiv.net` access to the bundled scripts needed for same-document navigation.

## 2.4.0 - 2026-10-09

- Enable native drag-out from the workbench preview at every zoom level. Offer the current page's original URL and escaped image HTML to other windows; cached originals also provide their exact bytes as a file without starting another image request, download job or directory picker.
- Keep zoomed-image panning available with Shift + drag, the middle mouse button, touch, or dragging the empty background. Add localized drag/pan hints.
- Keep drag-export object URLs independent of preview changes, bound them to one export, and clean them up after drag completion or page exit.
- Add 11 drag/pan regression tests (97 total) and an isolated cross-document drop fixture. Receiving applications control which offered formats they accept and may choose their own filenames.
- No new permissions or changes to read state, directory choice, download history or existing saved files.

## 2.3.0 - 2026-09-30

- Fix automatic original preloading being indefinitely delayed by repeated feed scans; schedule once, continue newly discovered works after the active run, and stop scheduling completed work.
- Preserve displayed original previews and zoom when a preload batch finishes; reset stale image handlers on selection and restore previews after workbench/page lifecycle returns.
- Keep Shift artwork selection within the visible filter, remove newly hidden selections, and fix Shift deselection on native multi-page checkboxes. Empty page selections cannot start a download.
- Prevent repeated retry clicks from enqueuing the same failed download more than once; re-enable removal controls after final-save failures.
- Recover directory synchronization after temporary database failures and handle aborted directory transactions without hanging.
- Reject malformed chunks, incomplete bodies and HTML error pages instead of marking them cached or saved; release stream readers and ignore late messages after completion. Respect decoded versus compressed byte lengths.
- Isolate progress-observer failures and bound download-size HEAD requests to 10 seconds.
- Preserve the newest saved settings across cross-view writes and out-of-order acknowledgements; older errors cannot replace newer success status.
- Make dialog cleanup idempotent and close dialogs before leaving the workbench so native page focus is restored.
- Preserve unique page suffixes when long filename templates are truncated, and enforce the packaged-code-only CSP during release validation.
- Expand the regression suite to 86 tests and add frequent-DOM-change and file-save-failure scenarios to the isolated browser fixture. No new permissions or changes to read state, directory choice, history or saved files.

## 2.2.0 - 2026-09-19

- Added per-thumbnail byte-progress strips and truthful queued/loading/cached/failed/paused/released states, separate from unread markers.
- Share original bytes across preload, preview and download requests; save cache hits without another transfer and coalesce in-flight consumers with independent cancellation.
- Bound the tab-local byte cache to 128MB and 10 idle minutes; expiration/eviction updates thumbnail status without automatic reload loops. Manual preload retries missing cached bytes. Multi-page preload still covers the first original only.
- Bound bookmark mutations to their original artwork, refresh bookmark IDs before toggling, and verify native fallback results instead of claiming success.
- Merge read-state and download-history deltas in the background to prevent concurrent tabs from losing records.
- Stop cancelled download producers and staged writes; serialize destination naming, check the actual folder, and keep Ugoira ZIP/JSON names paired. Retry partial saves without replacing files changed since the previous attempt.
- Propagate folder changes to open tabs while keeping existing queued tasks bound to their chosen destination.
- Restore ask/all multi-page downloads, expandable queue controls/history/retry, keyboard-safe page input, and keyboard-accessible full tags.
- Add foreground metadata priority, in-flight cancellation, 30-second request/body timeouts, and UTF-8-safe filename limits.
- Add shared Chinese UI localization, modal focus trapping/restoration, and native-page focus isolation.
- Clarify site-origin directory permissions and protect existing release archives; use timestamped preview builds for development.
- Add behavioral regressions and a local workbench fixture with synthetic images, isolated storage and in-memory downloads.
- Added cancellation of image/metadata preloads on leaving the workbench or after 10 minutes in the background, with unfinished-only resumption.
- Bounded artwork/user metadata caches to 200/100 entries with five-minute expiry and least-recently-used eviction; removed the non-expiring workbench metadata cache.
- Release original-transfer ports, listeners and timers on every completion path; keep completion markers separate to prevent cleanup/reload loops.
- Kept directory selection, read state, download history and downloaded files unchanged.
- Rebuilt settings as a workbench-styled popup and full options page with browsing, downloads, and filename sections.
- Added live feed density/width settings, keyboard-accessible controls, and light/dark system themes.
- Added validated partial settings writes and truthful save/error states.
- Reused the download filename generator for single/multi-page previews and clickable naming tokens.
- Added workbench settings/folder shortcuts and reliable directory reset with cross-tab invalidation.
- Made the following-feed workbench the sole extension browsing UI; removed the native-page switch, hover-preview module, and legacy thumbnail download buttons.
- Removed obsolete hover/native-page preferences without touching saved read state, downloads, or directory access.

## 2.1.0 - 2026-09-17

- Added a reversible split-view workbench for Pixiv's followed-artworks feed.
- Added a resizable thumbnail browser, unread state, density controls, and feed filters.
- Added keyboard-first artwork and page navigation, focus mode, zoom, and drag-to-pan.
- Added range selection and batch original-file downloads.
- Preserved the native Pixiv page behind the workbench with a one-click fallback.
- Added English and Simplified Chinese workbench UI and a dedicated settings switch.
- Fixed split-view sizing so long feeds keep square thumbnails, scroll independently, and leave previews visible.
- Added previous, next, and direct page-number controls to the artwork feed.
- Added a prominent floating button for returning to the workbench from Pixiv's original page.
- Changed artwork bookmarks to prefer Pixiv's native in-page control, with a CSRF-compatible AJAX fallback and no legacy bookmark tab.
- Replaced the feed page-number stepper with a centered numeric field without spinner arrows.
- Stopped downloads before queuing or fetching when no download folder is authorized.
- Persisted workbench read state across feed pages and browser restarts.
- Moved artwork metadata into an adaptive image-anchored information island.
- Integrated active download progress into the workbench shortcut bar.
- Added one-click current-feed original-image preloading and an optional automatic preload preference.

## 2.0.0 - 2026-09-16

- Rebuilt browsing around a non-blocking side preview and opt-in immersive viewer.
- Added keyboard-first navigation and an in-viewer shortcut guide.
- Added bounded concurrent downloads, real cancellation, retry, queue pause, and aggregate progress.
- Switched multi-page works to Pixiv's authoritative pages endpoint.
- Added per-thumbnail queued, progress, completed, and failed states.
- Added multi-page range selection, estimated size, dimensions, and format information.
- Added duplicate-file policies: skip, auto rename, and overwrite.
- Added Ugoira source ZIP downloads with frame timing JSON.
- Added English and Simplified Chinese settings interfaces.
- Added privacy documentation, release validation, automated tests, a SHA-256 checksum, and release ZIP packaging.

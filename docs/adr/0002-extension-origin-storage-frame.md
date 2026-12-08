# 0002. Sync storage lives in the extension origin, reached through a storage frame

- **Status:** Accepted
- **Date:** 2026-12-08
- **Applies to:** Phase B of server sync (`backend/docs/NOTES_SYNC.md`, section "Phase B: extension")

## Context

Server sync for paid plans needs a local database with new indexes (`clientId`, `syncStatus`, `lastAccessedAt`). [ADR 0001](0001-indexeddb-schema-compatibility.md) forbids adding indexes or stores to `YouTubeNotesDatabase`, so sync needs a new database.

`YouTubeNotesDatabase` is opened by the content script, so it belongs to the `youtube.com` origin. The service worker cannot open it, so it could not upload in the background. Any script on youtube.com can read it.

A database in the extension's own origin (`chrome-extension://<id>`) fixes both problems, but the panel runs as a content script in youtube.com. `chrome.runtime` messaging is JSON-only, so screenshots (Blobs) cannot travel through it without base64 encoding, which 4.0.6 removed for speed.

The proposed answer is a hidden extension page (a web-accessible "storage frame") embedded in the panel. The content script talks to it through a `MessageChannel`, which uses structured clone, so Blobs pass as Blobs. This only works if Chrome does **not** partition the frame's storage under the `youtube.com` top-level site. Chrome partitions third-party storage, so that had to be tested.

## Spike (2026-12-08)

**Setup:** Chrome 158.0.8127.108, headless, via Playwright. A throwaway extension was loaded with `Extensions.loadUnpacked` on a real YouTube watch page. Its content script embedded two web-accessible frames, one plain and one with `use_dynamic_url: true`, and talked to each through a `MessageChannel`. The service worker and a top-level extension page read the same database before and after.

| Check | Result |
|---|---|
| Frame reads a value the service worker wrote first | Yes (both frames) |
| Service worker and a top-level extension page read values and Blobs the frames wrote | Yes: one shared database |
| Frame's `location.origin` | `chrome-extension://<id>`, also for the dynamic-URL frame |
| `chrome.runtime.getURL()` for a `use_dynamic_url` resource | Returns the per-session dynamic URL `chrome-extension://<uuid>/…`; the frame still runs in the normal extension origin |
| JPEG Blob content script → frame → IndexedDB → frame → content script | Arrives as a Blob (same type and size), decodes in an `<img>` through an object URL |
| Same checks with `host_permissions` removed from the manifest | Same results: not partitioned |
| The youtube.com page (main world) frames the **plain** resource by its static URL and connects a port | **Yes, it can**, and the frame answers |
| The page frames the **dynamic** resource by its static-ID URL | Blocked (no answer) |

## Decision

1. **Phase B uses option A from the design doc.** A new database, `ClipInsightsDB`, lives in the extension origin. The panel reaches it through a hidden storage frame over a `MessageChannel`, and the service worker opens it directly for background upload.
2. **The storage frame is declared with `use_dynamic_url: true`** and loaded only through `chrome.runtime.getURL()`. The spike showed the page itself can frame and talk to a plain web-accessible page. With a dynamic URL, the page cannot find the frame by its static ID.
3. **The frame still authenticates every port.** The dynamic URL can leak, for example through a compromised page script reading the panel's DOM. The content script and the frame each get a per-session nonce from the service worker over `chrome.runtime`, which page scripts cannot call. The frame drops any port whose first message lacks the matching nonce.
4. **The fallback is not needed.** The fallback was: the service worker owns the database, and the panel reads screenshots through presigned URLs.

## Consequences

- **One hidden frame per YouTube tab.** It loads only when the panel mounts.
- **Storage calls go through a small request/response protocol** over the port. `src/core/storage` gets an async client with the same repository API, so features don't change.
- **Panel, frame and service worker share one source of truth.** Background upload needs no copying.
- **Re-check after major Chrome changes.** Partitioning behaviour is a Chrome implementation detail. The Phase B e2e suite must include a test that writes through the panel and reads from the service worker, so a change in Chrome fails CI instead of losing data silently.
- **The spike ran headless only.** Headed Chrome uses the same storage partitioning; the e2e test above also covers it whenever it's run headed.

# Browser extension architecture

Clip Insights is a Manifest V3 extension built with React 18, TypeScript, Vite, and CRXJS. It adds a study panel to YouTube watch pages. Notes, screenshots, transcript access, AI views, and PDF export share a platform adapter and core services.

## Runtime structure

![Extension architecture](./docs/diagrams/extension-architecture.svg)

## Code map

| Location | Responsibility |
| --- | --- |
| `src/background/sw.ts` | Extension service worker: Google sign-in, the storage-frame session nonce, and the sync triggers (alarm, local writes, sign-in, panel opens). |
| `src/background/sync` | Server sync for paid plans: API client, outbox, pull, re-hydration of opened videos, eviction, and the pure last-write-wins rules (`rules.ts`). |
| `src/content` | Entry point, panel mounting, and page lifecycle. |
| `src/platforms/youtube` | YouTube DOM selection, video identity, transcript access, and navigation. |
| `src/core/platform` | `PlatformAdapter` interface and adapter registry. |
| `src/features` | Feature views and hooks for timeline, insights, chat, auth, export, transcript, and settings. |
| `src/core/api` | Typed request/response boundaries, authenticated requests, SSE parsing. |
| `src/core/storage` | `ClipInsightsDB` schema and operations, the storage-frame protocol and client, the panel's repository API, retention, and migration from the old database (`legacy/`). |
| `src/storage-frame` | Hidden extension page that owns `ClipInsightsDB` for the panel. |
| `src/core/transcript` | Shared transcript cache and token-budget slicing. |
| `src/core/auth` | Session lifecycle, token storage (`chrome.storage.local`), and Google sign-in. `tokens.ts` is worker-safe, for background sync. |
| `src/core/sync` | Sync state and mode shared by the worker and the storage frame, and the panel-to-worker sync messages. |
| `src/core/pdf` | PDF generation and mixed-script text layout. |
| `src/ui` | Panel composition, shared controls, icons, notifications, and scoped styles. |

## Platform integration

The `PlatformAdapter` isolates host-specific behavior: locating the video and panel container, identifying the content, reading its title and transcript, and responding to navigation. The YouTube adapter mounts the panel near the top of the watch-page sidebar, using `#secondary-inner` with a fallback container.

To add a platform:

1. Add its host patterns to `PLATFORM_MATCHES` in `manifest.config.ts`.
2. Implement `PlatformAdapter` under `src/platforms/<name>`.
3. Register the adapter with the platform registry.

YouTube is the implemented platform. Other learning sites require their own adapters and verification.

## Notes, screenshots, and storage

Timeline items are associated with the video URL. Timestamp controls seek to the corresponding moment through the adapter's video element. Screenshots are downscaled before storage, and failed saves show a notification without discarding a note draft.

### Where the data lives

Since 4.1.0 the panel's data lives in the IndexedDB database `ClipInsightsDB`, in the extension's own origin (`chrome-extension://<id>`). The service worker can open it directly, which server sync needs for background upload. Before 4.1.0 it lived in `YouTubeNotesDatabase` in the youtube.com origin, where only a content script could reach it and any script on the page could read it. [ADR 0002](docs/adr/0002-extension-origin-storage-frame.md) records the decision and the spike behind it.

The panel runs as a content script in youtube.com, so it reaches `ClipInsightsDB` through the **storage frame**: a hidden web-accessible extension page (`src/storage-frame/index.html`), declared with `use_dynamic_url: true` and loaded only through `chrome.runtime.getURL()` when the panel first mounts. There is one frame per tab; it survives in-page navigation and is rebuilt if it disappears or stops answering.

```
content script ──chrome.runtime──▶ service worker ◀──chrome.runtime── storage frame
   (panel)          nonce                │                nonce          (extension origin)
      └────────── MessagePort: HELLO(nonce), then requests / responses ──────────┘
                                         └──────── both open ClipInsightsDB ──────┘
```

**Handshake.** The content script and the frame each ask the service worker for a per-session nonce (`chrome.storage.session`; page scripts have no `chrome.runtime`). The content script posts `CONNECT` to the frame's window with one end of a `MessageChannel`, targeting the extension origin only, and sends `HELLO` with the nonce as the port's first message. The frame closes any port whose first message lacks the matching nonce, or that stays silent for 10 seconds, and answers `READY` otherwise. The dynamic URL keeps the page from finding the frame by the static extension ID; the nonce covers a leaked URL.

**Protocol** (`src/core/storage/protocol.ts`). Requests are `{ id, op, args }` and responses `{ id, ok, result | error }`. Both sides validate every message; the frame answers a malformed request that carries an id with an error, and ignores anything else. Blobs cross the port by structured clone. Every request has a timeout (20 s; 60 s for a migration batch), and errors keep their name (for example `QuotaExceededError`), so the panel shows a toast instead of failing silently. `src/core/storage/repository.ts` keeps the repository API the features use; each call goes through the frame.

### `ClipInsightsDB` schema (version 2)

Stores `notes`, `screenshots`, `summaries` and `keypoints`, each keyed by an auto-incrementing `id`. Every record carries the sync fields from the sync design: `platform`, `contentId` (the watch URL), `createdAt`, `updatedAt` (the last-write-wins clock), `syncStatus` (`local` | `pending` | `synced` | `error`), optional `syncError`, `deleted` (a tombstone until the server acknowledges a delete) and `lastAccessedAt`. Notes and screenshots also have a `clientId` UUID; summaries and key points are one per video and are identified by their content, as on the server. Screenshots keep the 4.0.6 form, a JPEG `blob` with `width` and `height`, plus `blobEvicted`; a screenshot whose old data URL could not be decoded keeps it in `url`, and every reader still accepts both forms.

| Index | Key | Used for |
| --- | --- | --- |
| `byContent` | `[platform, contentId]` (unique for summaries and key points) | Loading one video |
| `byClientId` | `clientId` (unique; notes, screenshots) | Sync identity |
| `bySyncStatus` | `[syncStatus, createdAt]` | Retention, the upload outbox and mode changes |
| `byLastAccessedAt` | `lastAccessedAt` | Not used: eviction goes by video, through `contentAccess` |
| `byLegacyKey` | `legacyKey` (unique; notes, screenshots) | Idempotent migration |

Version 2 adds the `contentAccess` store: one row per video, keyed by `[platform, contentId]`, with `lastOpenedAt` (indexed) and `evicted`. The worker writes it whenever the panel opens a video. It is bookkeeping for the cache, not user data.

A new record is `pending` while the account syncs (mode `enabled`) and `local` otherwise; an edit to a `local` record follows the same rule, and an edit to any other record makes it `pending` again (`recordRules.ts`). Deleting a `local` record removes it. A record in any other state becomes a tombstone (`deleted: true`, `pending`) until the server acknowledges the delete. Unlike `YouTubeNotesDatabase`, this schema may evolve, through a version bump with additive upgrade steps.

### Retention

Retention runs at most once a day, when the browser is idle after a panel mount: the content script asks the frame, and the frame checks the last run time in `chrome.storage.local`. It deletes `local` records whose `createdAt` is more than five days old. It walks a key cursor over the `bySyncStatus` range `['local', -∞]` to `['local', cutoff)`, so it never reads the records it keeps, nor the screenshot Blobs it deletes, and never touches a record that is not `local`. Working notes should be exported or saved as a PDF for longer-term retention. Plan settings also constrain note length and the number of notes and screenshots per video.

### Migration from `YouTubeNotesDatabase`

The old database stays frozen ([ADR 0001](docs/adr/0001-indexeddb-schema-compatibility.md)): it is opened without a version, so it is never upgraded, and never created if absent. On every panel mount the content script copies what is left in it (`src/core/storage/legacy/migration.ts`), because tabs still running an older version keep writing to it until they are reloaded. A Web Lock keeps two youtube.com tabs from migrating at once.

Per store, in key order and in batches of 25:

1. Read the rows above the store's high-water mark (`clipinsights_migratedThrough_<store>` in `chrome.storage.local`).
2. Map them: a fresh `clientId`, `updatedAt = createdAt`, a sync status by the current mode (`pending` for a syncing account, else `local`), and `legacyKey = "<old id>:<createdAt>"`. Data-URL screenshots are decoded to JPEG Blobs, with their size.
3. Send the batch to the frame, which writes it in one transaction and answers after the commit. It skips notes and screenshots whose `legacyKey` it already has, and keeps a stored summary or key points unless the copy is newer.
4. Raise the high-water mark, then delete the copied rows from the old database.

A crash between steps copies nothing twice. Rows at or below the mark that are still in the old database (a failed delete, or ids reused after youtube.com site data was cleared) are offered again on the next mount and skipped or copied by `legacyKey`. Rows that cannot be mapped (no video URL, no text, no image) stay in the old database. If the frame is unavailable nothing is deleted, and the panel shows an error toast saying the notes are still in the old storage.

### Server sync (paid plans)

Accounts on a plan with `cloud_sync` (Pro, Premium) keep their notes, screenshots, summaries and key points on the server; Free and guest data stays on the device under the retention above. The server side and the API are in the backend's [`docs/NOTES_SYNC.md`](https://github.com/Clip-Insights/backend/blob/main/docs/NOTES_SYNC.md). The panel never waits for the network: it reads and writes `ClipInsightsDB`, and the service worker syncs in the background (`src/background/sync`).

**Mode.** Each run starts with `GET /api/sync/status/` and stores the result in `chrome.storage.local` (`clipinsights_syncState`): `enabled`, `read_only` (90 days after losing the plan), `unavailable`, or `signed_out`. The storage frame reads the mode to decide whether a new record is `pending` or `local`. A change of mode is settled once (`planTransition` in `rules.ts`):

| Change | What happens locally |
| --- | --- |
| Sync turns on (upgrade, sign-in) | Every `local` record becomes `pending`, so existing notes upload too. `error` records get another try. |
| Read-only | Edits stay `pending` and wait; only deletes are sent. New records are `local`. |
| Unavailable after having synced | Everything becomes `local` under the five-day retention; unsent deletes are applied. The server copy is gone. |
| Another account signs in | The previous account's synced copies and unsent deletes are removed from this browser. Unsynced records stay and upload to the new account. |

**Outbox.** Each run sends `pending` records: notes, summaries, key points and screenshot deletes in batches of 100 through `push/`, then each new screenshot through `upload-url/`, a `PUT` of the Blob to the presigned URL, and `commit/` (two at a time). `applied` and `unchanged` make a record `synced` (or remove a sent tombstone), `stale` replaces it with the server copy, and a rejection marks it `error` with the reason. A record is only settled if its `updatedAt` is still the one sent, so an edit made during the upload goes out on the next run. Every step can be repeated, so a worker stopped half-way resumes from the database.

**Pull.** After the outbox, the worker reads `changes/` from its cursor and applies each item by last-write-wins on `updatedAt` (`decideApply`): unsent local work wins only when strictly newer, and a screenshot delete wins on either side. Items for a video this device does not hold are not stored; the video is marked `evicted` instead. A `410 cursor_expired` restarts the feed from scratch.

**Opening a video.** The panel shows local data at once, then asks the worker (`clipinsights:sync-open-content`). The worker records the visit in `contentAccess`, fetches `content/` for the video, merges it, drops local `synced` records the server no longer has, and downloads screenshot images this device lacks. If anything changed, the panel reloads its timeline and insights. PDF export runs the same step first, so images synced from another device are included.

**Eviction.** Once a day the worker deletes the `synced` records of videos not opened on this device for two days and marks them `evicted`; opening the video fetches them again. `pending`, `error` and `local` records are never evicted.

**Triggers and failures.** The worker runs on a five-minute `chrome.alarms` alarm, at browser start, two seconds after a local write, at sign-in and sign-out, and when a panel opens. Runs never overlap. Network and server errors back off from 30 seconds to an hour; a `429 rate_limited` waits until `resets_at`; a `401` that a token refresh cannot fix sets the mode to `signed_out`.

The worker uploads and downloads images directly to the private bucket. Backblaze B2 cannot answer CORS for `chrome-extension://` origins (it returns `Access-Control-Allow-Origin: null`), so the bucket endpoint `https://*.s3.eu-central-003.backblazeb2.com/*` is a host permission in `manifest.config.ts`, which exempts the worker's requests from CORS. If the bucket's region changes, change that pattern too.

## Transcript and AI requests

The transcript cache is shared by transcript copy, insights, and chat. Successful transcript reads are cached per content ID; failed reads are not cached. Text is sliced to the backend token budget before AI requests. Unavailable transcripts produce a visible message rather than an AI request containing an error sentinel.

Summary and key-point generation is explicit: opening a view does not generate content automatically. Cached results can be regenerated or cleared. The backend returns summary text and structured key points.

Chat sends the video URL, sliced transcript, question, and recent conversation. The backend performs RAG retrieval and streams JSON-encoded tokens as server-sent events ending in `[DONE]`. The extension parses the stream incrementally and displays waiting and streaming states. See the [system architecture](https://github.com/Clip-Insights/.github/blob/main/docs/ARCHITECTURE.md#video-question-answering) for retrieval details.

Markdown output is parsed with `marked` and sanitized with DOMPurify before rendering. Tables and code blocks scroll within the panel.

## Authentication and limits

The panel supports email/password and Google sign-in. Core authentication services manage the session and token refresh. Tokens are kept in `chrome.storage.local`, which the panel and the service worker can read and YouTube's page scripts cannot; versions before the sync release kept them in the youtube.com `localStorage`, and the panel moves them over on first use. A build-time token key obfuscates the stored tokens; browser-side obfuscation does not provide secret storage.

The backend supplies plan allowances and usage counters and enforces AI request limits. Settings show account details, plan usage, reset timing, and logout. Sign-up and account links open [app.clipinsights.org](https://app.clipinsights.org).

## PDF export

PDF generation runs inside the extension using jsPDF. It assembles study content with timestamped notes and screenshots into a branded document that can be downloaded or uploaded to the authenticated account.

The rich-text renderer preserves line breaks and wraps mixed text runs. Characters supported by the PDF font remain text; other scripts and emoji are rendered through the browser to inline images. This supports visible mixed-script output, while rasterized characters do not have the same text-selection behavior as native PDF text.

## Styling and browser behavior

The panel mounts inside a Shadow DOM. Shared CSS custom properties in `src/ui/styles.css` define colors, spacing, and panel dimensions. Views use a fixed-height flex layout with a scrollable content area (`flex: 1; min-height: 0`). New views should use the same layout and shared controls.

Keyboard isolation respects the Shadow DOM boundary. Chat uses Enter to send and Shift+Enter for a line break. Panel interactions must preserve the host video's normal controls outside the extension.

## Configuration

| Variable | Purpose |
| --- | --- |
| `VITE_API_URL` | Backend base URL. |
| `VITE_WEB_APP_URL` | Account links; defaults to `https://app.clipinsights.org`. |
| `VITE_GOOGLE_EXTENSION_CLIENT_ID` | Google sign-in client ID. |
| `VITE_TOKEN_SECRET` | Client-side token obfuscation key. |

These values are embedded at build time. Do not put backend credentials in extension configuration.

## Build and verification

```bash
npm run test
npm run build
```

Vitest covers pure core logic, including transcript slicing and caching, stream parsing, formatting, markdown, PDF text layout, and the storage protocol, nonce check, migration mapping and retention selection. The Playwright suite (`npm run test:e2e`, see [DEVELOPMENT.md](docs/DEVELOPMENT.md#end-to-end-tests)) drives the built extension on YouTube: writes through the storage frame read back from the service worker, migration, frame authentication, retention, screenshots, limits and PDF export. Insights and chat still need manual verification: load `dist/` at `chrome://extensions`, open a watch page, and exercise them.

For visual changes, serve `render-harness.html` over local HTTP and inspect all views at approximately 360px and 320px widths. Check for clipped controls, horizontal overflow, and inconsistent panel heights. The harness uses the real stylesheet but does not replace a live-extension check.

Reload the unpacked extension after every production rebuild. Contributor rules are in [ENGINEERING.md](./ENGINEERING.md).

# 0001. IndexedDB schema compatibility: what is frozen and what may change

- **Status:** Accepted
- **Date:** 2026-12-07
- **Applies to:** `src/core/storage/legacy/*` (until 4.0.x: `src/core/storage/*`, `src/core/types.ts`)
- **Since 4.1.0:** the panel stores its data in `ClipInsightsDB` ([ADR 0002](0002-extension-origin-storage-frame.md)). This database is only read and emptied by the migration, and the rules below still apply to it.

## Context

Notes, screenshots, summaries and key points live in the IndexedDB database `YouTubeNotesDatabase`. Users upgrading from v3 and earlier 4.x releases must keep the data they already have, so [ENGINEERING.md](../../ENGINEERING.md) marks the schema as frozen.

"Frozen" was ambiguous: it could mean "no change to the database structure" or "no change to any record at all". Release 4.0.6 needed to add fields to screenshot records (`blob`, `width`, `height`) to fix slow panel loads, which raised the question.

The database is opened from the content script, so it belongs to the `youtube.com` origin. After an extension update, content scripts from the previous version keep running in already-open tabs and keep their database connections open. Those old scripts do not close their connection when another tab asks for a version upgrade. A version bump would therefore leave the new panel waiting on `onblocked` until the user reloads every old YouTube tab.

## Decision

The rule protects existing users' data. Changes are allowed only when every record written by an older version still loads and works.

**Frozen. Do not change:**

- The database name `YouTubeNotesDatabase` and version `1`. Bumping the version blocks on old tabs (see Context).
- Store names: `textNotes`, `screenshots`, `summaries`, `keypoints`.
- Each store's key: `id`, auto-incrementing. Retention relies on key order matching creation order.
- The `byVideoUrl` index and the fields it reads (`videoUrl`).
- Existing fields: do not rename or remove them, and do not change what type they hold (`text`, `videoTimestamp`, `videoUrl`, `createdAt`, `url`).

**Allowed:**

- **Adding optional fields** to a record type, when every reader handles records that lack them.
- **Preferring a new field over an old one when reading**, as long as the old field is still read as a fallback.

**Required with any allowed change:**

1. The new field is optional (`?`) in `src/core/types.ts`, with a comment naming the release that added it.
2. Every reader of that record (panel, PDF export, any later sync) handles both old and new records.
3. The change is described in [ARCHITECTURE.md](../../ARCHITECTURE.md#notes-screenshots-and-storage).

Changes that need a new index or a new store are out of scope for this database. They belong in a new database in the extension's own origin, planned as part of server sync.

## Example: 4.0.6 screenshot records

New records store `blob` (a JPEG Blob), `width` and `height`. Records saved before 4.0.6 have only `url` (a JPEG data URL). The panel ([ScreenshotItem.tsx](../../src/features/timeline/ScreenshotItem.tsx)) and the PDF export ([generatePdf.ts](../../src/core/pdf/generatePdf.ts)) use `blob` when present and fall back to `url`.

## Consequences

- Speed and size fixes can still go out without a migration step.
- Readers carry fallback branches. Once the 5-day retention has expired every pre-4.0.6 record, the `url` fallback only covers users who skipped updates for longer. Keep it until a new database replaces this one.
- Anything beyond adding optional fields waits for the new database. This is deliberate: it keeps the risky change in one planned place.

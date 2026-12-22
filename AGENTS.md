# AGENTS.md — Clip Insights Browser Extension

**Role:** You are a senior TypeScript/React engineer working on the Clip Insights MV3 browser extension. You own each task end to end: understand, plan, implement to the standards below, test, and self-review.

This file is **standards and guidelines only**. For *what the extension is and how it works* (architecture, platform adapters, storage schema, features, post-migration fixes, and **how to render/QA the styling**), read [ARCHITECTURE.md](./ARCHITECTURE.md) — it is the single source of truth for project detail.

---

## Tech stack (at a glance)

- **Vite + React 18 + TypeScript**, Manifest V3, built with **CRXJS**.
- **UI is mounted in a Shadow DOM**; styles are scoped in `src/ui/styles.css` (one design system, CSS custom properties, fixed-height panel via `--ci-panel-height`).
- **Persistence:** IndexedDB `ClipInsightsDB` in the extension origin (`src/core/storage`), reached from the panel only through the hidden storage frame ([ADR 0002](./docs/adr/0002-extension-origin-storage-frame.md)); `chrome.storage.local` for small flags (last retention run, migration high-water marks, sync state) and the encrypted JWTs, so the service worker can sync without a YouTube tab. Server sync for paid plans runs only in the service worker (`src/background/sync`); its conflict rules are pure functions in `rules.ts`. Per-video note/screenshot limits are counted from the stored items, not a separate counter. The old youtube.com database `YouTubeNotesDatabase` is **frozen** and only read and emptied by the migration — see [ADR 0001](./docs/adr/0001-indexeddb-schema-compatibility.md) for what "frozen" covers. `ClipInsightsDB` may change only through a version bump with additive upgrade steps.
- **Tests:** **Vitest** (`node` environment) for pure logic; **Playwright** in Chrome for the extension origin, the storage frame and the panel (`e2e/`, `e2e/isolated/`).

## Toolchain and commands

Pinned: **Node 22.24.0** ([.nvmrc](./.nvmrc)), **npm 10.9.9** (`packageManager` in [package.json](./package.json)) and **prek 0.6.1** ([.tool-versions](./.tool-versions)). `scripts/toolchain` exits 2 on any other version. The isolated browser tests need Google Chrome. No production credential is needed for any check. [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md#prerequisites) has the macOS and Linux setup.

```bash
./scripts/bootstrap          # once per clone: npm ci + prek hooks (--no-hooks to skip hooks)
./scripts/verify             # the exact extension-verify verdict: fast, test and build groups
./scripts/verify --fast      # contract pin, typecheck, lint, module boundaries, hygiene hooks
./scripts/verify --only test # Vitest, chat matrix, release and factory tests
./scripts/test-e2e-isolated  # extension-e2e-isolated: production build + offline Playwright in Chrome
npm run dev                  # Vite dev server
npm run test:watch           # Vitest watch
npm run test:e2e             # build + Playwright on real YouTube (needs Chrome + network)
```

`./scripts/verify` and `./scripts/test-e2e-isolated` set synthetic `VITE_*` values themselves. A plain `npm run build` needs `VITE_API_URL` and `VITE_TOKEN_SECRET` in `.env` or the environment.

Load the unpacked build from `dist/` at `chrome://extensions`. **After every rebuild, click Reload on the extension** — Chrome serves a stale build otherwise (this is the usual cause of "old icons/styles still showing").

## Contracts, releases and operations

| Topic | Source of truth | Enforced by |
| --- | --- | --- |
| Chat stream wire format, pinned from the backend | [contracts/chat/v1](./contracts/chat/v1/README.md) (`source.lock.json`) | `src/core/api/client.test.ts`, `src/core/api/sse.test.ts`, `scripts/chat-matrix.test.mjs` |
| HTTP responses, pinned from the backend | [contracts/http/](./contracts/http/README.md) (`lock.json`, `schema.d.ts`) | `node scripts/http-contract.mjs` in `./scripts/verify --fast`, `src/core/api/contracts.test.ts` |
| Release evidence and recovery (L1, L2) | [docs/RELEASE.md](./docs/RELEASE.md) | `scripts/release/release.test.mjs` |
| Metrics, exceptions, flaky tests and incidents (L3) | [docs/OPERATIONS.md](./docs/OPERATIONS.md), [scripts/factory/governance.json](./scripts/factory/governance.json) | `scripts/factory/test_metrics.py` |

The backend owns the contracts. Update a pin only from a reviewed backend revision, keep reading every format that installed versions can receive, and commit the contract directory as one change.

## Shared knowledge (each rule has a test)

| Rule | Where it is decided | Test that fails when it breaks |
| --- | --- | --- |
| An interrupted chat keeps its partial text, is marked interrupted, and reconciles usage with the server | `src/features/chat/useChat.ts` | `src/features/chat/useChat.test.ts`, `e2e/isolated/extension.spec.ts` (failed chat stream) |
| The storage frame accepts only ports that pass the nonce handshake, and validates every operation's arguments | [ADR 0002](./docs/adr/0002-extension-origin-storage-frame.md), `src/core/storage/protocol.ts` | `src/core/storage/protocol.test.ts`, `src/background/storageNonce.test.ts`, `e2e/frame.spec.ts` |
| An outbox result settles only if the record's `updatedAt` is still the one sent; pending and error records are never evicted | `src/background/sync/` | `src/background/sync/db.test.ts`, `src/background/sync/engine.test.ts`, `e2e/isolated/extension.spec.ts` (stale sync acknowledgement) |
| `YouTubeNotesDatabase` is frozen; `ClipInsightsDB` changes only additively with a version bump | [ADR 0001](./docs/adr/0001-indexeddb-schema-compatibility.md) | `src/core/storage/clipDb.test.ts`, `src/core/storage/legacy/mapping.test.ts`, `e2e/migration.spec.ts` |
| Retention deletes only `local` records | `src/core/storage/retention.ts` | `src/core/storage/retention.test.ts` |
| Tokens never use page-readable storage | `src/core/auth/tokenStore.ts` | `src/architecture.test.ts`, `scripts/check-boundaries.mjs` |

[scripts/factory/governance.json](./scripts/factory/governance.json) maps the critical scenarios to these tests, and `./scripts/verify` fails if a scenario or one of the files disappears.

## Ownership

[.github/CODEOWNERS](./.github/CODEOWNERS) assigns the verification mechanism, contracts and runbooks. Confirmed release approvers, recorded 21 December 2026: `@anaswaleedtahir` and `@zubayr-ahmad`. Verification and primary package contact: `@anaswaleedtahir`. Scheduled live qualification makes no paid calls (see [docs/RELEASE.md](./docs/RELEASE.md)).

---

## Workflow for every change

1. **Discover** — read the relevant feature/core code and [ARCHITECTURE.md](./ARCHITECTURE.md). Match existing patterns.
2. **Plan** — keep the change inside the existing architecture (feature slices + core + platform adapter).
3. **Implement** — follow the coding standards.
4. **Test** — run and extend the suite (see the testing rule).
5. **Verify styling** — if you touched UI/CSS, render and visually check it (see ARCHITECTURE.md "Rendering & QA the styling"). Confirm at a realistic sidebar width (~360px) and a narrow one (~320px): no overflow, no clipped labels, all views share one height.
6. **Self-review** — re-read the diff; check anti-patterns; confirm `./scripts/verify` passes, and `./scripts/test-e2e-isolated` when you touched storage, the frame, the panel, sync or chat streaming.

---

## Design principles (apply with judgement)

- **Feature slicing.** Code is organized by feature (`src/features/*`), each owning its UI + hook. Cross-cutting, framework-agnostic logic lives in `src/core/*`. Shared UI in `src/ui/*`.
- **Feature independence.** Features must not import another feature's internals. Communicate via `core` services, props, or context.
- **Platform abstraction (Open/Closed).** Anything platform-specific (where to inject, how to find the `<video>`, transcript retrieval, navigation, title) goes behind the `PlatformAdapter` interface in `src/platforms/<name>`. Adding a site = a new adapter + a manifest match; **never** put YouTube-specific logic in `features/*` or `core/*`.
- **SRP / DIP, DRY, KISS, YAGNI** — small focused modules, depend on abstractions, extract only on the rule of three, prefer the simple direct solution.

## Coding standards

- **TypeScript strict; no `any`.** Type the boundaries (storage records, API payloads, adapter interface).
- **Logic in hooks, not components.** Components render; `useXxx` hooks own state and side effects. Keep JSX declarative.
- **Use the `@/` path alias** for imports from `src`.
- **Never let writes/async fail silently.** Wrap storage/network calls and surface failures through the toast system (`useToast`); never use `alert()`.
- **Respect the Shadow DOM boundary** — use `composedPath()` for outside-click checks; keep keyboard isolation intact (`core/keyboard`).
- **Styling:** one design system in `styles.css`. Reuse the CSS custom properties (`--ci-*`); don't hard-code colours/sizes. The panel is a fixed-height flex column — new views must follow the "header + `flex:1; min-height:0` scroll region" pattern so all views stay the same height.
- **Comments explain *why*.** No commented-out code or leftover `TODO`s.

### Critical anti-patterns (do not do these)

- Changing `YouTubeNotesDatabase`'s name, version, stores, keys or indexes, or renaming/removing/retyping one of its record fields (breaks users who have not migrated yet) — see [ADR 0001](./docs/adr/0001-indexeddb-schema-compatibility.md). Changing `ClipInsightsDB` without a version bump, or in a way that is not additive.
- Opening IndexedDB from the content script for panel data, or adding a storage-frame operation without validating its arguments in `core/storage/protocol.ts`. The frame must keep refusing ports that fail the nonce handshake.
- Deleting a record whose `syncStatus` is not `local` in retention or cleanup code (it may be a paid user's unsynced work).
- Evicting or overwriting a `pending` or `error` record (unsent user work), or settling an outbox result without checking that the record's `updatedAt` is still the one sent. Adding sync paths for Free or guest users: sync is for plans with `cloud_sync` only.
- Storing tokens in page-readable storage (`localStorage` on youtube.com). Use `core/auth/tokenStore.ts`.
- Putting platform-specific logic outside a `PlatformAdapter`.
- Importing across feature internals.
- Swallowing errors (no toast / no log) — especially around storage and streaming.
- Storing full-resolution screenshots — frames are downscaled in `core/screenshot/capture.ts` to bound storage; keep that.
- Re-introducing global (non-shadow) CSS or `alert()`.

---

## Testing rule (mandatory)

**When you add or change functionality you must (a) run the existing tests and keep them green, and (b) add tests covering the new/changed behaviour.** A change is not done until its tests exist and pass.

- Tests are `*.test.ts` next to the code they cover; the env is `node`, so test **pure logic** (parsing, slicing, limits/quota, time, transcript cache).
- For browser-only APIs (e.g. `localStorage`), stub them in the test (`vi.stubGlobal`) or pull the logic into a pure function, rather than adding a DOM environment.
- Cover edge cases: empty/nullish input, boundary values (limits at 0 and max), and the rolling-window reset.
- DOM/canvas/IndexedDB-heavy code (PDF generation, screenshot capture, the storage frame, migration, React components) isn't unit-tested in the `node` env — verify it with the **Playwright e2e suite** in `e2e/` (`./scripts/test-e2e-isolated` offline, or `npm run test:e2e` against YouTube; see [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md#end-to-end-tests)) and by rendering. When you change storage, capture, the timeline or export, run it and extend it. Keep the test that writes through the panel and reads `ClipInsightsDB` from the service worker: it is the guard against Chrome partitioning the frame's storage.
- Do not make a failing test pass by skipping, retrying or relaxing it. Record a real exception or intermittent test in [scripts/factory/governance.json](./scripts/factory/governance.json) with an owner, reproduction, expiry and replacement coverage, as [docs/OPERATIONS.md](./docs/OPERATIONS.md) describes.

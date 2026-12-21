# Local development

Setup, configuration, build, and verification instructions for the Chrome extension.

## Prerequisites

- Node.js 22.12+ and npm

## Setup

```bash
git clone https://github.com/Clip-Insights/chrome-extension.git
cd chrome-extension
npm ci
```

Environment is configured in `.env` (gitignored) and can be overridden in `.env.local`:

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | Backend base URL |
| `VITE_WEB_APP_URL` | Account links; defaults to `https://app.clipinsights.org` |
| `VITE_TOKEN_SECRET` | Obfuscation key for JWTs at rest (client-side only) |
| `VITE_GOOGLE_EXTENSION_CLIENT_ID` | OAuth client ID for extension Google sign-in |

> `VITE_GOOGLE_EXTENSION_CLIENT_ID` must be a **Web application** OAuth client (not "Chrome extension" — that type only works with `getAuthToken`). Add this Authorized redirect URI, using the extension ID from `chrome://extensions`:
> `https://<your-extension-id>.chromiumapp.org/`

## Develop

```bash
npm run dev
```

Then load the extension once (HMR updates it live afterward):

1. Open `chrome://extensions` and enable **Developer mode**.
2. **Load unpacked** → select the `dist/` folder.

## Build

```bash
npm run build      # tsc --noEmit && vite build  -> dist/ (requires VITE_API_URL and VITE_TOKEN_SECRET)
npm run typecheck  # types only
npm run test       # vitest (pure core logic)
npm run test:e2e            # build, then Playwright against real YouTube (see below)
npm run test:e2e:isolated   # build + artifact check + offline Playwright (needs Chrome, zero network)
./scripts/verify            # offline verification: fast (typecheck + hooks), test, build + artifact check
```

Use `./scripts/verify --fast` for quick typecheck/hook checks or `./scripts/verify --only build` to run the isolated production build and manifest/artifact verification (`scripts/verify-artifact.mjs`, which enforces MV3, packaged entries/assets, and exact permission/match lists).

Load the production build by pointing **Load unpacked** at `dist/`. After every rebuild, click **Reload** on the extension in `chrome://extensions` — Chrome otherwise serves a stale build (the usual cause of "old icons/styles still showing").

## End-to-end tests

`npm run test:e2e` builds `dist/`, loads it into your installed Google Chrome and drives the panel on a real YouTube video. Tests live in `e2e/`; each one starts from a fresh, throwaway Chrome profile.

- **Needs:** Google Chrome installed and network access to YouTube. Playwright's bundled browsers are not used, so `npx playwright install` is not required.
- **Watch it run:** set `HEADED=1` (PowerShell: `$env:HEADED=1; npm run test:e2e`).
- **Run one test:** `npx playwright test -g "screenshot limit"` (after `npm run build`).
- **Plan limits:** with no backend configured, the extension uses its offline guest plan (10 screenshots per video); the limit test reads the cap from the toast, so it works with any plan.
- **Where tests read data:** the panel's data is in `ClipInsightsDB` in the extension origin, so tests read and seed it through the service worker (the `serviceWorker` fixture and `evaluate`). The old `YouTubeNotesDatabase` is seeded from the page's main world to test migration.

Two Chrome details the fixture (`e2e/fixtures.ts`) handles: Playwright launches Chrome with `--disable-extensions` by default, and branded Chrome ignores `--load-extension`. The fixture removes the first flag and loads the extension with the DevTools command `Extensions.loadUnpacked` instead.

### Isolated offline browser tests

`npm run test:e2e:isolated` (`./scripts/test-e2e-isolated`) builds the production extension into a temporary directory with synthetic `VITE_*` variables, verifies manifest cleanliness with `scripts/verify-artifact.mjs`, and runs `e2e/isolated/` against headless Chrome with every route intercepted (synthetic YouTube watch page + synthetic API, aborting and failing on any unexpected outbound request). It covers panel-to-service-worker `ClipInsightsDB` visibility, simulated extension updates, interrupted SSE chat error separation, stale sync conflict preservation, and `320px`/`360px` panel layout checks without needing network access or a live backend.

### Sync end-to-end tests

`e2e/sync.spec.ts` runs the extension against a real backend: upload in the background, a second browser profile receiving a note and screenshot, delete propagation, eviction and re-hydration, Free users staying local, and the move of saved sign-ins out of youtube.com storage. It is skipped unless these are set:

| Variable | Value |
| --- | --- |
| `E2E_SYNC_API` | Backend base URL. Build `dist/` with the same `VITE_API_URL`. |
| `E2E_SYNC_EMAIL`, `E2E_SYNC_PASSWORD` | A user on a plan with `cloud_sync` (Pro). |
| `E2E_FREE_EMAIL` | Optional: a Free user with the same password. |
| `E2E_TOKEN_SECRET` | Optional: the build's `VITE_TOKEN_SECRET`, to seed a sign-in the way older versions stored it. |

The backend needs a private bucket for `PRIVATE_STORAGE_BUCKET_NAME` whose CORS rules allow `chrome-extension://*` to `GET` and `PUT` with the `content-type` header. Locally, an S3 stand-in works: for example `uvx --from "moto[server]" moto_server -p 9000` with `STORAGE_ENDPOINT_URL=http://127.0.0.1:9000`, plus a local database. Never point these tests at production: each test deletes the account's items for the test video first.

```powershell
$env:VITE_API_URL='http://127.0.0.1:8000'; $env:VITE_TOKEN_SECRET='e2e-token-secret'; npm run build
$env:E2E_SYNC_API='http://127.0.0.1:8000'; $env:E2E_SYNC_EMAIL='pro@e2e.test'; $env:E2E_SYNC_PASSWORD='…'
npx playwright test e2e/sync.spec.ts
```

With `E2E_SYNC_API` set, the fixture also turns off Chrome's Local Network Access checks, which otherwise block the panel on youtube.com from calling a backend on `127.0.0.1`.

These tests depend on YouTube's live page, so a YouTube layout change, consent screen or slow network can fail them without an extension bug. Check the failing test's `failure.png` in `test-results/` before changing extension code.

## Project layout

```
src/
  content/      content-script entry + Shadow-DOM mount
  core/         platform-agnostic services: platform abstraction, storage (IndexedDB,
                storage-frame protocol, migration), api, auth, transcript, screenshot,
                pdf, limits, time, format
  storage-frame/ hidden extension page that owns ClipInsightsDB for the panel
  platforms/    platform adapters (youtube/) + registry wiring
  features/     vertical UI slices: timeline, insights, chat, auth, export, transcript
  ui/           App/Panel composition, shared components, icons, scoped styles
```

## Adding a new platform

1. Add the host pattern(s) to `PLATFORM_MATCHES` in `manifest.config.ts`.
2. Implement a `PlatformAdapter` in `src/platforms/<name>/`.
3. Register it in `src/platforms/index.ts`.

No changes to `features/*` or `core/*` are required.

## Release notes and permissions

[Release descriptions](./releases/README.md) · [Purpose, permissions, and data flow](./policies.md)


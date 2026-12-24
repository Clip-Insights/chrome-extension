# Local development

Setup, configuration, build, and verification instructions for the Chrome extension.

## Prerequisites

| Tool | Version | Where it is pinned |
| --- | --- | --- |
| Node.js | 22.24.0 | [.nvmrc](../.nvmrc), [.tool-versions](../.tool-versions) |
| npm | 10.9.9 | `packageManager` in [package.json](../package.json) |
| prek | 0.6.1 | [.tool-versions](../.tool-versions), [prek.toml](../prek.toml) |
| Google Chrome | current stable | Runs the Playwright suites. Playwright's bundled browsers are not used. |
| python3 | 3.11 or later on `PATH` | Runs the offline factory tests in `./scripts/verify` |
| Git | any current release | Hooks and the review tooling |

`scripts/toolchain` compares each version exactly and exits 2 on a mismatch, so select the pinned versions before anything else. No production credentials are needed to install, verify or run the isolated tests.

**macOS.** Select Node with a version manager that reads `.nvmrc`, for example `fnm use` or `nvm use`, or put it first on `PATH`: `export PATH="$HOME/.local/share/fnm/node-versions/v22.24.0/installation/bin:$PATH"`. Node 22.24.0 ships with npm 10.9.9; if `npm --version` differs, run `npm install -g npm@10.9.9`. Install prek with `uv tool install prek==0.6.1` (or `pipx install prek==0.6.1`). Install Google Chrome in `/Applications`.

**Linux.** Use the same Node, npm and prek commands. Install `google-chrome-stable` from Google's package repository; CI uses the Chrome preinstalled on `ubuntu-24.04`. The isolated suite runs headless, so no display server is needed.

## Setup

```bash
git clone https://github.com/Clip-Insights/chrome-extension.git
cd chrome-extension
./scripts/bootstrap        # npm ci + prek hooks; add --no-hooks to leave Git hooks alone
./scripts/verify           # the same verdict as the extension-verify job in CI
```

For a development or release build, configure `.env` (gitignored), overridden by `.env.local`. `./scripts/verify` and `./scripts/test-e2e-isolated` ignore these files' values and use synthetic `*.invalid` settings:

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

Both `npm run dev` and `npm run build:unpacked` embed the non-secret public development key from [scripts/unpacked-dev-identity.mjs](../scripts/unpacked-dev-identity.mjs), giving Chrome the deterministic unpacked extension ID `afdfonkbhihjnemcdjpgeohjhpjginff` (`chrome-extension://afdfonkbhihjnemcdjpgeohjhpjginff`). Non-production backends (`DJANGO_ENV=staging` or `DJANGO_ENV=development` with `CORS_ALLOW_ALL_ORIGINS=False`) allowlist that exact origin for service-worker token refreshes without broadening production CORS. Plain `npm run build` omits `manifest.key` for Chrome Web Store packaging (published store ID `ccgechmifoecebnimnccgahnoklklilj`).

## Build and verify

```bash
npm run build          # tsc --noEmit && vite build -> dist/ (store package, omits manifest.key)
npm run build:unpacked # unpacked dev/staging build -> dist/ (embeds public dev key for deterministic ID)
npm run typecheck      # types only
npm run test           # vitest (pure core logic)
npm run test:e2e            # build, then Playwright against real YouTube (see below)
./scripts/test-e2e-isolated # build + artifact check + offline Playwright (needs Chrome, zero network)
./scripts/verify            # offline verification: fast, test and build groups
```

| Group | What runs (`scripts/check`) |
| --- | --- |
| `fast` | Hygiene hooks (private keys, conflict markers, files over 1 MB), the HTTP contract pin (`scripts/http-contract.mjs`), typecheck, lint, module boundaries |
| `test` | Vitest, the chat compatibility matrix and release tests (`node --test`), and the factory tests (`python3 -B -m unittest discover -s scripts/factory -p 'test_*.py'`) |
| `build` | Production build into a temporary directory with synthetic `VITE_*` values, then `scripts/verify-artifact.mjs`, which enforces MV3, packaged entries and assets, and the exact permission and match lists |

Use `./scripts/verify --fast` for quick checks or `./scripts/verify --only <group>` to repeat one group. Every failing group prints its reproduction command. CI runs `./scripts/verify` as `extension-verify` and `./scripts/test-e2e-isolated` as `extension-e2e-isolated`.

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

## Common failures

| Symptom | Cause | Reproduce and recover |
| --- | --- | --- |
| `Expected Node v22.24.0, found …. Select the pinned tools and rerun ./scripts/bootstrap.` and exit 2 (also for npm or prek) | A tool version differs from the pins | `fnm use` (or `nvm use`), `npm install -g npm@10.9.9`, `uv tool install --force prek==0.6.1`, then `./scripts/bootstrap` |
| `Missing dependencies. Run ./scripts/bootstrap.` and exit 2 | `node_modules` is missing | `./scripts/bootstrap` |
| `Missing required build environment variable(s): VITE_API_URL, VITE_TOKEN_SECRET` | A plain `npm run build` outside `./scripts/verify` without `.env` | Set the variables in `.env.local` for a local build, or run `./scripts/verify --only build`, which uses synthetic values |
| Old icons, styles or behavior after a rebuild | Chrome still runs the previous unpacked build | Click **Reload** on the extension in `chrome://extensions`, then reload the YouTube tab |
| `Stale HTTP contract: …` or `HTTP contract digest mismatch` | A file under `contracts/http/` no longer matches its pin | Restore it, or regenerate from a reviewed backend revision: `node scripts/http-contract.mjs /path/to/backend <40-character SHA>` (see [the HTTP contract guide](../contracts/http/README.md)) |
| `src/core/api/client.test.ts` fails on a chat fixture digest | `contracts/chat/v1/` differs from `source.lock.json` | Copy the bundle from the pinned backend revision again, or update the pin from a reviewed backend revision in its own change |
| `extension-e2e-isolated` fails locally with a browser launch error | Google Chrome is missing | Install Chrome, then `./scripts/test-e2e-isolated` |
| `governance.json` errors in the `test` group | An exception expired or a runbook link broke | `python3 -B scripts/factory/metrics.py validate` lists each problem. See [OPERATIONS.md](OPERATIONS.md) |

## Ownership

[.github/CODEOWNERS](../.github/CODEOWNERS) assigns reviewers for the verification mechanism, contracts and runbooks. Release approvers: `@anaswaleedtahir` and `@zubayr-ahmad` (confirmed 21 December 2026). Verification and primary package contact: `@anaswaleedtahir`. Scheduled live qualification makes no paid calls. [RELEASE.md](RELEASE.md) covers releases and recovery, and [OPERATIONS.md](OPERATIONS.md) the weekly review, exceptions and incidents.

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

[Release descriptions](./releases/README.md) · [Purpose, permissions, and data flow](./policies.md) · [Release evidence and recovery](./RELEASE.md) · [Operating the checks](./OPERATIONS.md) · [Validation](./VALIDATION.md)


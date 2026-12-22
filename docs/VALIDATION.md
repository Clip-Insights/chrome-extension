# Extension validation runbook

## Baseline and prerequisites

Revision `953d76881c14a2a230197297b04cd8f7858227ca` on `main` matches hosted `main` (verified December 17, 2026). The repository is public under GitHub Free for organizations. `main` is unprotected. GitHub returned no rulesets or deployment records. Actions is enabled. Pins are Node 22.24.0 (`.nvmrc`), npm 10.9.9 (`packageManager`), and prek 0.6.1 (`.tool-versions`). Run `npm ci`. Checks need no production credentials.

## Measured baseline · 17 December 2026

Linux x86-64, UTC, clean source export, `npm ci --no-audit --no-fund --prefer-offline`, synthetic build settings and no developer environment files. Set `VITE_API_URL=http://127.0.0.1:1` and use dummy public client identifiers for local verification. Never publish these artifacts. Times include command startup and depend on cache and machine load. Both prek stages were registered through Git configuration. On this checkout, `git hook list pre-commit` and `git hook list pre-push` show them even when the hooks directory contains only samples.

The clean install took 2.04 s, type checking 3.24 s and the production build 4.47 s. All 157 unit tests in 22 files passed in 1.37 s with no skips. No warnings were recorded. No browser or sync integration tests ran. Use the [development guide](DEVELOPMENT.md) for public API, OAuth and local-only test configuration.

The [public store listing](https://chromewebstore.google.com/detail/clip-insights/ccgechmifoecebnimnccgahnoklklilj) retrieved for this inventory showed 4.0.5. The checked-out manifest derives 4.1.0 from `package.json`. Retain compatibility with tags `v4.0.5` and `v4.1.0` pending publisher confirmation. The listing may lag and does not prove installed version distribution, published source SHA or update completion. The publisher should record usage by version and the rollback window before retiring a reader.

## Checks and hooks

Bootstrap and run offline verification from the repository root:

```sh
./scripts/bootstrap          # npm ci + prek install (use --no-hooks in CI/clean exports)
./scripts/verify             # runs fast, test, and build groups
./scripts/verify --fast      # runs fast group only
./scripts/verify --only build
./scripts/test-e2e-isolated  # offline browser tests in headless Chrome (extension-e2e-isolated)
```

The [development guide](DEVELOPMENT.md#prerequisites) has the macOS and Linux setup and [common failures](DEVELOPMENT.md#common-failures) with exact messages.

Verification groups (`scripts/check`):

- `fast`: prek builtin hooks (`check-merge-conflict`, `detect-private-key`, `check-added-large-files`), the HTTP contract pin (`node scripts/http-contract.mjs`), `npm run typecheck` (`tsc --noEmit`), `npm run lint` and `node scripts/check-boundaries.mjs`.
- `test`: `npm test` (`vitest run`), `node --test scripts/chat-matrix.test.mjs scripts/release/release.test.mjs`, and the factory tests (`python3 -B -m unittest discover -s scripts/factory -p 'test_*.py'`), which CI also runs in the factory evidence job.
- `build`: builds into a temporary directory (`CI_EXTENSION_BUILD_DIR`) using synthetic `VITE_*` defaults (release builds fail if `VITE_API_URL` or `VITE_TOKEN_SECRET` are missing), then runs `node scripts/verify-artifact.mjs <dir>` and `node --test scripts/verify-artifact.test.mjs`. The temporary build directory is removed on exit so `git status` is unchanged.

`scripts/verify-artifact.mjs` enforces on the built extension:

- `manifest_version` is `3`.
- `background.service_worker` is present and references an existing bundled `assets/sw.ts-*.js` file.
- `src/storage-frame/index.html`, all `content_scripts` JS/CSS files, `icons`/`action.default_icon` files, and `web_accessible_resources` assets are packaged.
- Exact `permissions` (`identity`, `storage`, `unlimitedStorage`, `alarms`), `host_permissions` (`https://www.youtube.com/*`, `https://*.s3.eu-central-003.backblazeb2.com/*`), no `optional_permissions` or `optional_host_permissions`, `content_scripts` `matches` (`https://www.youtube.com/*`), and `web_accessible_resources` `matches` (`https://www.youtube.com/*`).

Vitest `*.test.ts` covers pure logic in Node. Browser APIs, IndexedDB, migration, rendering, and YouTube need E2E coverage in `e2e/`. `npm run test:e2e` builds and uses installed Chrome and YouTube. Select a case with `npx playwright test -g 'name'`. Page, consent, or network changes may cause environmental failures.

Install hooks with `uv tool install prek==0.6.1` and `prek install` (or `./scripts/bootstrap`). Pre-commit runs builtins for private keys, conflict markers, and files over 1 MB, plus typecheck when staged TypeScript or tsconfig files match. Pre-push runs `./scripts/verify`. Reproduce all checks with `./scripts/verify` or `prek run --all-files` and `prek run --all-files --stage pre-push`.

## CI

`.github/workflows/verify.yml` defines the `extension-verify` job on `ubuntu-24.04` (20-minute timeout) triggered on `pull_request` to `main`, `push` to `main`, `merge_group`, and `workflow_dispatch`. It runs `./scripts/bootstrap --no-hooks` and `./scripts/verify` with `permissions: contents: read` and no secrets exposed to PR code. The `extension-e2e-isolated` job runs `./scripts/test-e2e-isolated` with installed Chrome and uploads traces and screenshots on failure, one artifact per attempt.

If CI fails, reproduce the failing group locally using the printed command:

```sh
./scripts/verify --only <group>
```

The sync suite skips when required `E2E_SYNC_*` settings are missing. When enabled it deletes test-video items. Never use real accounts. Use a disposable account and local API, database, and object storage per [DEVELOPMENT.md](DEVELOPMENT.md#sync-end-to-end-tests).

## API compatibility

`/api/textutils/chat/` and `/api/videos/chat/` call the same Django view. Both emit `data: Something went wrong` on a provider exception, while the client detects only `Error:` frames. This is a compatibility mismatch. The planned streaming fix covers error framing and accounting. Test successful streams, interrupted streams, and this failure against the candidate backend and supported extension builds. Preserve old aliases and wire formats through rollout and rollback. A support window based on measured client adoption remains a proposal. Confirm adoption in Chrome Web Store reporting before retiring compatibility.

## Review ownership

Release approvers `@anaswaleedtahir` and `@zubayr-ahmad` were confirmed on 21 December 2026 ([RELEASE.md](RELEASE.md)), and [CODEOWNERS](../.github/CODEOWNERS) assigns the verification mechanism, contracts and runbooks. The area assignments below remain proposals. Confirm them before requiring reviews.

| Area | Suggested reviewer | Test path |
| --- | --- | --- |
| Auth and token storage | anaswaleedtahir | `src/core/auth`, related `*.test.ts`, manual sign-in check |
| IndexedDB and migration | zubayr-ahmad | `src/core/storage`, `e2e/storage.spec.ts`, `e2e/migration.spec.ts` |
| Background sync | zubayr-ahmad | `src/background/sync`, `e2e/sync.spec.ts` with disposable services |
| Hooks and Actions | anaswaleedtahir | prek checks and GitHub workflow review |

## Release and recovery

Load `dist/` unpacked in `chrome://extensions` and reload after builds. The README links to the Web Store listing. Confirm publisher, release procedure, artifact provenance, and rollout controls. Record SHA, version, and artifact. For faulty releases, halt distribution where possible and prepare a corrected higher-version package. Preserve compatibility for installed clients and verify auth, storage, sync, and chat. Confirm the last known-good artifact and rehearse recovery with the publisher. [RELEASE.md](RELEASE.md) describes the archive evidence, scheduled live checks and recovery steps (L1, L2).

## Pull request review

The [factory review guide](../scripts/factory/README.md) explains the acceptance criteria, risk report and optional AI review. The [PR template](../.github/pull_request_template.md) adds a review checklist for changed behavior, contracts, storage, user-facing states and recovery. Keep the repository verifier and manual review in place.

## Maintaining the checks (L3)

[OPERATIONS.md](OPERATIONS.md) describes the weekly metrics review, the exception and intermittent test policy, dependency and Actions updates, and escaped incident response. [scripts/factory/governance.json](../scripts/factory/governance.json) records critical scenarios, exceptions and incidents. The `test` group validates that record and the links in these runbooks, so a local `./scripts/verify` runs the same factory tests as CI.

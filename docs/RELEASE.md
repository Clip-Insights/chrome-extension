# Release evidence and recovery

How a merged revision becomes a Chrome Web Store release candidate, which checks run where, and what to do when a release is faulty. Confirmed release approvers (promotion and recovery): `@anaswaleedtahir` and `@zubayr-ahmad` (recorded 21 December 2026; primary package contact `@anaswaleedtahir`, see [policy.json](../scripts/release/policy.json)). Nothing here uploads or publishes. Uploading stays a manual decision by an approved release owner.

## Which checks run where

[scripts/release/policy.json](../scripts/release/policy.json) lists every check with its trigger, kind and owner. `scripts/release/release.test.mjs` enforces the separation below and runs in `./scripts/verify`.

| Trigger | What runs | On failure |
| --- | --- | --- |
| Commit and push | prek hooks, `./scripts/verify` | Explain the rule and how to reproduce it. |
| Pull request | `extension-verify`, `extension-e2e-isolated` (offline, synthetic `*.invalid` settings) | Block merge. |
| Default branch | [Release candidate](../.github/workflows/release-candidate.yml) after `Verify` succeeds on a push to `main` | Hold the upload. |
| Scheduled | [Scheduled checks](../.github/workflows/scheduled.yml): dependency advisories, shuffled Vitest order with a recorded seed, and public YouTube compatibility when `CLIP_LIVE_YOUTUBE=enabled` | The named owner triages. A YouTube page change is separate from a code regression. Never blocks a merge. |
| Release | Archive qualification on the exact ZIP | Hold the release until verified or resolved by the release owner. |

Scheduled live qualification policy (confirmed 21 December 2026): use existing approved test accounts where configured, with **no paid calls**. Currently no test-account variables or secrets are configured in GitHub Actions, so authenticated and store-installed checks remain disabled until configured:

- `live-authenticated-sync` (`@zubayr-ahmad`): approved only for an existing configured non-paid sync test account with an isolated test video/bucket (never production account cleanup); currently unconfigured in GitHub Actions.
- `live-chat-stream` (`@anaswaleedtahir`): disabled by release policy — no paid calls in scheduled qualification. Model wording never becomes a required assertion.
- `store-installed-smoke` (`@anaswaleedtahir`): approved when a controlled trusted-tester Chrome profile is configured; currently unconfigured in GitHub Actions.

To enable one, record the inputs, set `enabled` to `true` in a reviewed PR, add a job with a timeout to `scheduled.yml`, and keep its credentials out of every pull request workflow. `node scripts/release/release.mjs require <id>` exits 78 until then. The live YouTube job builds with an unreachable API origin, so it never reaches the backend or a model.

## Release evidence

The release candidate workflow runs on the exact SHA of a successful `Verify` push run, in the `extension-release` environment. It holds a read-only token and no store credentials.

1. `release.mjs gate` refuses the SHA unless it is the current tip of `main` (resolved via the GitHub ref API into `refs/release/main`) and the latest `extension-verify` and `extension-e2e-isolated` runs from GitHub Actions on that SHA completed successfully. A failed or queued re-run after a success holds the release. Missing, pending or same-named checks from another app also hold it.
2. The build uses the release configuration from the environment's variables `EXTENSION_API_URL`, `EXTENSION_WEB_APP_URL`, `EXTENSION_TOKEN_SECRET` and `EXTENSION_GOOGLE_CLIENT_ID`. These values ship inside the package, so they are not secrets. Until the owner sets them, the job holds. A PR build with `*.invalid` settings is disposable and can never pass qualification.
3. `release.mjs pack` writes a deterministic ZIP: sorted entries, fixed timestamps and permissions. The same build output always has the same SHA-256. Source maps stay in the package because CRXJS lists some of them as web-accessible resources.
4. `release.mjs qualify` reads the archive strictly. It refuses unsafe or duplicate paths, symlinks, encryption and corrupt data. Then it runs the existing [verify-artifact](../scripts/verify-artifact.mjs) checks on the extracted files, including MV3, packaged entries and the exact permission and match lists, with no optional permissions. It also checks that:
   - the manifest version equals `package.json` at the SHA, is higher than the published version, and has release notes in `docs/releases/v<version>.md`;
   - the manifest has no `update_url` or `key`;
   - there are no files under an `e2e/` or `src/dev/` path, and no `.env`, TypeScript or test files;
   - there are no development markers (`.invalid`, `synthetic-validation-only`, `localhost`, `127.0.0.1`, the CRXJS dev client);
   - an approved production API and web app origin are built into the scripts. Origins are compared whole, so `https://<approved host>.example` does not count, and any other `clipinsights` or `run.app` origin is refused.
5. `release.mjs evidence` writes `release-evidence.json` with the source SHA, required check run IDs, Node, npm and prek pins, the `package-lock.json` digest, the contract tree digest, the archive digest, version and permissions, the target, and the previous known-good release.

Download `release-candidate-<sha>`. Upload only the ZIP whose SHA-256 matches `artifact.sha256`. After the store accepts it, record the version, digest, SHA and date in `policy.json` under `previous_release` in a reviewed PR.

## Qualify an archive by hand

Run this on any ZIP before uploading it, including one built outside the workflow:

```sh
node scripts/release/release.mjs qualify clip-insights-4.1.1.zip --sha <merged-sha> --out archive.json
node --test scripts/release/release.test.mjs           # offline, no browser or store
node scripts/release/release.mjs describe              # owners and status
```

## Recovery

Installed extensions update themselves and cannot be rolled back on users' machines.

1. Stop the spread. If the release is in a staged rollout, keep the percentage where it is in the Developer Dashboard. If the item is pending review, cancel the submission. Unpublishing removes the listing but leaves existing installs in place, so use it only for a security incident, by decision of the release owner.
2. Keep the backend compatible with the faulty version and the previous one. Do not retire API aliases or wire formats in response.
3. Prepare a corrected package with a higher version. A version must always increase, so republishing the previous archive requires bumping its version. Build it from a reverted merge on `main` so it receives release evidence like any other release.
4. After the fix is live, check sign-in, storage after reload, sync and an interrupted chat with the controlled fixtures.

Record each rehearsal here with the date, operator, versions involved, actions taken in the dashboard and the time to recover. **No rehearsal has been recorded.**

## Open release risks

- **Previous release.** The store listing showed 4.0.5 on 21 December 2026 while repository source targets 4.1.1. The uploaded archive, its digest and its source SHA were not retained, so the evidence lists this under `open_risks`. The publisher should confirm what is live and record its digest.
- **Backend-first publish order & contract re-pin.** Merge and deploy the `Clip-Insights/backend` contract commit on `main` before merging client contract updates here. If the backend PR is squashed or rebased on merge, re-run `node scripts/http-contract.mjs /path/to/backend <final-backend-main-sha> && ./scripts/verify` so `contracts/http/lock.json` pins the real merged backend commit SHA (never fabricate a SHA).
- **Staged JWT rotation & lost-response re-authentication.** Extension `4.1.1+` serializes login, logout, and token refreshes through the service worker coordinator and atomically persists optional rotated refresh tokens. Before the backend enables `JWT_BLACKLIST_AFTER_ROTATION=True` (stage 3), confirm adoption of `4.1.1+` and accept that a lost refresh response (network drop, timeout, or service worker termination after server rotation+blacklisting) intentionally forces clean re-authentication on the next attempt to preserve single-use replay protection.
- **GitHub repository security settings & dev-only Dependabot advisories.** Read-only GitHub API inspection confirmed that repository-level **Dependabot security updates**, **Secret scanning**, and **Secret scanning push protection** are disabled on `Clip-Insights/chrome-extension` (requires a repository administrator in GitHub Settings -> Code security and analysis). Two open medium dev-only Dependabot alerts exist in `package-lock.json` (`domutils` #25, `css-what` #23 via `@crxjs/vite-plugin -> node-html-parser -> css-select@5`, build-time only and not bundled at runtime); track their resolution when `@crxjs/vite-plugin` / `node-html-parser` upgrades `css-select` major versions.
- **Production origin.** `https://clipinsights-159611886407.europe-west1.run.app` is the approved Cloud Run API origin (matching live `app.clipinsights.org` and `main-site`). Confirm whether the published 4.0.5 package uses the same origin before the first release through this path.
- **Publishing path.** `@anaswaleedtahir` and `@zubayr-ahmad` are the confirmed release approvers, but Chrome Web Store publisher dashboard access and whether staged rollout is available for this item still need confirmation in the Developer Dashboard. Nothing ties a manual dashboard upload to this evidence except the release owner comparing the digest.
- **Unit tests depend on build settings.** `npm test` without the `VITE_*` values from `scripts/check` fails nine sync tests with `Invalid URL`. `./scripts/verify` sets them.

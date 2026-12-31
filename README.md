# Clip Insights · Chrome extension

### Turn a video into study notes.

Capture useful moments from YouTube, ask questions about the content, and keep your learning in a PDF.

[Install extension](https://chromewebstore.google.com/detail/ccgechmifoecebnimnccgahnoklklilj) · [Website](https://clipinsights.org) · [Web app](https://app.clipinsights.org)

## The study workspace

| Capture | Understand | Keep |
| --- | --- | --- |
| Timestamped screenshots and notes. | AI summaries, key points, and conversation about the video. | Copy the transcript, download a PDF, or save it to your account. |

## How it works

![From a YouTube video to saved study notes](./docs/diagrams/extension-overview.svg)

The study panel sits beside the video. Notes and screenshots stay in the browser while you work; the shared backend supplies AI insights and account services. Exported PDFs can be downloaded or organized in the web dashboard.

AI features require sign-in, available captions, and allowance under the account plan. Local working records have a five-day retention period, so export a PDF to keep a session.

## Built with

**React 18 · TypeScript · Vite · CRXJS · Manifest V3 · IndexedDB · jsPDF**

Extension version in this repository: **4.1.0** (`package.json`). The Chrome Web Store listing was observed at 4.0.5 on 21 December 2026; 4.1.0 has not been confirmed as published.

The panel uses a Shadow DOM to isolate its appearance from YouTube. A platform adapter handles video context and navigation, while shared services support the study tools.

## Run locally

You need Node.js 22.24.0 with npm 10.9.9, prek 0.6.1 and Google Chrome, on macOS or Linux. The [development guide](./docs/DEVELOPMENT.md#prerequisites) shows how to select those versions. No production credentials are needed to build, verify or test.

```bash
uv tool install prek==0.6.1   # once per machine
./scripts/bootstrap           # once per clone: npm ci + Git hooks
./scripts/verify              # every check the extension-verify job runs
./scripts/test-e2e-isolated   # offline browser tests in headless Chrome
```

[`./scripts/bootstrap`](./scripts/bootstrap) installs the locked dependencies and registers the hooks. [`./scripts/verify`](./scripts/verify) gives the same verdict as the `extension-verify` job in CI, with synthetic build settings. [`./scripts/test-e2e-isolated`](./scripts/test-e2e-isolated) builds the extension and drives it in Chrome against a synthetic YouTube page and API, as the `extension-e2e-isolated` job does.

To try the extension, configure `.env` as the [development guide](./docs/DEVELOPMENT.md) describes, run `npm run build`, and load `dist/` as an unpacked extension at `chrome://extensions`. Click **Reload** on the extension after every rebuild.

## Local checks

Git hooks run these checks on your machine through [prek](https://prek.j178.dev), and GitHub Actions runs the same scripts on every pull request.

| When | What runs |
| --- | --- |
| On commit | Private keys, conflict markers, files over 1 MB, then type check, lint and module boundaries when TypeScript files are staged |
| On push | `./scripts/verify`: contract pins, type check, lint, boundaries, unit, release and factory tests, production build and artifact check |

To run everything by hand, use `prek run --all-files` and `prek run --all-files --stage pre-push`. The [validation runbook](./docs/VALIDATION.md) explains each check, and [the common failures table](./docs/DEVELOPMENT.md#common-failures) lists exact messages and fixes.

## Releases and operations

- [Release evidence and recovery](./docs/RELEASE.md): which checks run where, archive qualification and what to do when a release is faulty.
- [Operating the checks](./docs/OPERATIONS.md): weekly metrics review, exceptions, intermittent tests, dependency updates and escaped incidents.
- Contracts pinned from the backend: [chat stream](./contracts/chat/v1/README.md) and [HTTP responses](./contracts/http/README.md).

Release approvers are `@anaswaleedtahir` and `@zubayr-ahmad` (confirmed 21 December 2026), and the verification contact is `@anaswaleedtahir`. [CODEOWNERS](./.github/CODEOWNERS) lists the reviewers for verification, contracts and runbooks. Scheduled live checks make no paid calls.

## Explore further

[Detailed architecture](./ARCHITECTURE.md) · [Release notes](./docs/releases/README.md) · [Permissions and data flow](./docs/policies.md) · [Contributing](./ENGINEERING.md)

[Validation runbook](./docs/VALIDATION.md) covers the inspected baseline, reproducible checks, compatibility, ownership, and release recovery.

Part of [Clip Insights](https://github.com/Clip-Insights): [backend](https://github.com/Clip-Insights/backend) · [web app](https://github.com/Clip-Insights/web-app) · [public website](https://github.com/Clip-Insights/main-site).

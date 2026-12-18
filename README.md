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

Extension version: **4.0.5**.

The panel uses a Shadow DOM to isolate its appearance from YouTube. A platform adapter handles video context and navigation, while shared services support the study tools.

## Run locally

Use Node.js 22.24.0 with npm 10.9.9. Follow the [development guide](./docs/DEVELOPMENT.md) to configure the backend connection and sign-in.

```bash
npm ci
npm run build
```

Load `dist/` as an unpacked extension at `chrome://extensions`. Run `npm test` for the core test suite.

## Local checks

Git hooks run these checks on your machine through [prek](https://prek.j178.dev). There is no cloud CI.

```bash
uv tool install prek==0.6.1   # once per machine
prek install           # once per clone
```

| When | What runs |
| --- | --- |
| On commit | Type check |
| On push | Unit tests and production build |

Every commit is also checked for private keys, merge conflict markers and files over 1 MB. To run everything by hand, use `prek run --all-files` and `prek run --all-files --stage pre-push`.

Run `npm ci` first, since the hooks use the repo's own packages.

## Explore further

[Detailed architecture](./ARCHITECTURE.md) · [Release notes](./docs/releases/README.md) · [Permissions and data flow](./docs/policies.md) · [Contributing](./AGENTS.md)

[Validation runbook](./docs/VALIDATION.md) covers the inspected baseline, reproducible checks, compatibility, ownership, and release recovery.

Part of [Clip Insights](https://github.com/Clip-Insights): [backend](https://github.com/Clip-Insights/backend) · [web app](https://github.com/Clip-Insights/web-app) · [public website](https://github.com/Clip-Insights/main-site).

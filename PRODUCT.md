# Product

<!-- impeccable:product-schema 1 -->

<!--
  ONE SOURCE OF TRUTH, FOUR COPIES. Keep this file identical in:
    - clipinsights/PRODUCT.md (workspace root, not in git)
    - web-app/PRODUCT.md, main-site/PRODUCT.md, chrome-extension/PRODUCT.md
  Each app is its own git repo, and Impeccable only looks for PRODUCT.md up to
  the repo root, so every app needs its own copy. Edit the root copy, then copy it
  to the other three in the same pass. The root AGENTS.md has the check command.
-->

## Platform

web

## Users

People who learn from video, across four confirmed groups:

- University students studying from lecture and course videos.
- Self-taught learners picking up skills (coding, design and similar) from tutorials.
- Professionals learning work skills or research from talks and courses.
- School students using videos for homework and revision.

Their job: watch a learning video and come away with study notes they can keep and revise from, without breaking the flow of watching.

## Product Purpose

Clip Insights turns a learning video into study notes. While watching on YouTube, the learner captures timestamped screenshots and notes, gets AI summaries and key points, asks questions about the video, and keeps everything as a PDF or in their account. Success is a learner who finishes a video with a useful, revisable study document instead of scattered notes.

## Positioning

- **Works right beside the video:** a study panel sits next to the YouTube player, so the learner never leaves the video to take notes.
- **Notes stay in the browser:** screenshots and notes live locally (IndexedDB); a guest mode uses these tools with no account.
- **One tidy PDF:** screenshots, notes, summary and key points come together in a single study document.
- **Cheap, simple plans:** a generous free plan and low-priced paid plans.

## Operating Context

Three surfaces share one backend:

- **Chrome extension** (`chrome-extension/`): the study panel on YouTube, rendered in a Shadow DOM to isolate it from YouTube's styles. Main daily-use surface.
- **Web app** (`web-app/`, app.clipinsights.org): dashboard for saved PDFs, account and billing.
- **Public website** (`main-site/`, clipinsights.org): product pages, pricing, guides and articles, a walkthrough and a sample study-notes PDF.

## Capabilities and Constraints

- AI features (summaries, key points, chat) need sign-in, available captions on the video, and remaining allowance under the plan.
- Local working records are kept for five days; learners export a PDF to keep a session.
- Plans: Guest (local tools only), Free, Pro ($5/mo), Premium ($12/mo). Limits are editable in the backend admin; see `backend/docs/PLANS_AND_PRICING.md`. Final pricing is still subject to market research.
- Terminology: "study panel", "study notes", "summary", "key points", "chat", "PDF".

**Non-goals and product boundaries**

- Never start a checkout without the learner's explicit confirmation, or while they have an active, resumable (paused or past due) or pending subscription.
- Never sync or store study records (notes, screenshots, summaries, key points) from guest or Free accounts on the server. Sync belongs to paid plans. After a downgrade, the synced copy stays read-only for 90 days and is then deleted. PDFs a signed-in learner chooses to save are separate.
- Never invent testimonials, user counts, reviews or benchmarks.
- YouTube is the only supported platform. Another video site needs an explicit product decision and its own `PlatformAdapter` in the extension, not ad-hoc host checks.

## Brand Commitments

- Keep the name **Clip Insights** and the current logo and icons (`main-site/public/` logo files, `chrome-extension/icons/`).
- Visual direction, tokens and component styling are recorded in `DESIGN.md`.

## Evidence on Hand

- Sample study-notes PDF and illustrative walkthrough on the public site.
- Guides and articles in `main-site/content/`.
- Chrome Web Store listing. Its rating, review count and user count are recorded with the date they were checked in `main-site/lib/site.config.ts` (`CHROME_STORE_PROOF`); use those figures only.
- No customer testimonials, quoted reviews or benchmarks are on record: do not invent them.

## Product Principles

1. Never pull the learner away from the video.
2. Local first: the core tools work in the browser, with no account needed.
3. Everything ends in something kept: a clean, revisable study document.
4. Be honest about limits: plans, captions and sign-in requirements are stated plainly.
5. Serve every kind of learner, from school students to professionals, in plain language.

## Accessibility & Inclusion

- **Keyboard:** controls work from the keyboard and show visible focus.
- **Contrast:** text and its background use token pairs that meet WCAG AA (4.5:1), in light and dark modes on the website and web app and in the light-only study panel.
- **Motion:** content stays complete and legible under `prefers-reduced-motion`. The website and web app turn animation off. The study panel has no reduced-motion rule yet for its loading, typing and notification animations.
- **Narrow layouts:** the study panel stays usable down to 320px wide, with no clipped controls or horizontal overflow.
- **Status and errors:** say the state in words or an accessible label, never with color alone.
- **Language:** plain wording that works for school students as well as professionals.

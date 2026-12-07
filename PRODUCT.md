# Product

<!-- impeccable:product-schema 1 -->

<!--
  ONE SOURCE OF TRUTH, FOUR COPIES. Keep this file identical in:
    - clipinsights/PRODUCT.md (workspace root, not in git)
    - web-app/PRODUCT.md, main-site/PRODUCT.md, chrome-extension/PRODUCT.md
  Each app is its own git repo, and Impeccable only looks for PRODUCT.md up to
  the repo root, so every app needs its own copy. Change all four in the same pass.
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

## Brand Commitments

- Keep the name **Clip Insights** and the current logo and icons (`main-site/public/` logo files, `chrome-extension/icons/`).
- Everything else (colors, type, visual style) is not fixed yet and open to change.

## Evidence on Hand

- Sample study-notes PDF and illustrative walkthrough on the public site.
- Guides and articles in `main-site/content/`.
- Chrome Web Store listing.
- No customer testimonials, user counts, reviews or benchmarks are on record: do not invent them.

## Product Principles

1. Never pull the learner away from the video.
2. Local first: the core tools work in the browser, with no account needed.
3. Everything ends in something kept: a clean, revisable study document.
4. Be honest about limits: plans, captions and sign-in requirements are stated plainly.
5. Serve every kind of learner, from school students to professionals, in plain language.

## Issue

<!-- Link the ticket with #123, owner/repo#123 or a GitHub issue URL. -->

## What changed

<!-- Explain the user-visible outcome and why this change is needed. -->

## Acceptance criteria

<!-- One observable outcome per line. Use a test path relative to this repository.
- [x] A partial answer survives a disconnect | src/features/chat/useChat.test.ts
- [x] The previous answer remains readable | manual: disconnected after the first token and confirmed the text remained
-->
- [ ] <!-- Outcome --> | <!-- path to a test or manual: observation -->

## Before and after

<!-- Attach before and after videos for animation, routing or interaction changes.
For static layout or styling changes, attach paired screenshots. Use the same
viewport, data and steps. Include both formats when separate changes need them.
For nonvisual work, show comparable test or command output. Redact sensitive
data. Use links reviewers can open. Explain any missing evidence. -->

- Scenario and steps:
- Before (base revision and evidence):
- After (tested revision and evidence):
- Observed difference:

## Verification

- [ ] Ran `./scripts/verify`
<!-- Include failed cases before the fix, skips and anything CI cannot verify. -->

## Compatibility

<!-- List affected API, storage or routing behavior, companion PRs and release order. Explain when there is no impact. -->

## Recovery

<!-- How can the release owner detect a failure and restore the previous behavior? -->

## Review checklist

<!-- Check an item once it is reviewed, or say under Compatibility or Recovery why it does not apply. These boxes are not acceptance evidence. -->
- [ ] Changed behavior: every acceptance criterion has a test that fails without this change, and `./scripts/verify` passed without new skips or retries ([validation](https://github.com/Clip-Insights/chrome-extension/blob/main/docs/VALIDATION.md))
- [ ] Contracts: chat and HTTP pins changed only from a reviewed backend revision, and every format installed versions can receive is still read ([chat contract](https://github.com/Clip-Insights/chrome-extension/blob/main/contracts/chat/v1/README.md), [HTTP contract](https://github.com/Clip-Insights/chrome-extension/blob/main/contracts/http/README.md))
- [ ] Migrations and storage: `YouTubeNotesDatabase` is untouched, `ClipInsightsDB` changes only additively with a version bump, and pending or error records are never evicted ([ADR 0001](https://github.com/Clip-Insights/chrome-extension/blob/main/docs/adr/0001-indexeddb-schema-compatibility.md), [ADR 0002](https://github.com/Clip-Insights/chrome-extension/blob/main/docs/adr/0002-extension-origin-storage-frame.md))
- [ ] Permissions and package: the manifest permissions and matches are unchanged, or the change has release notes ([permissions and data flow](https://github.com/Clip-Insights/chrome-extension/blob/main/docs/policies.md))
- [ ] User-facing states: errors surface through toasts, interrupted chats keep partial text, and the panel was checked at 320px and 360px
- [ ] Rollback and recovery: the previous published version keeps working with the backend, and a corrected higher version can be built ([release](https://github.com/Clip-Insights/chrome-extension/blob/main/docs/RELEASE.md))
- [ ] Exceptions and incidents: any new exception, intermittent test or escaped incident is recorded with an owner and expiry ([operations](https://github.com/Clip-Insights/chrome-extension/blob/main/docs/OPERATIONS.md))

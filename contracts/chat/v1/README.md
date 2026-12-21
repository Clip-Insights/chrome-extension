# Chat Stream Contract (`v1`)

Versioned, literal UTF-8 SSE wire examples shared between `backend` and `chrome-extension`.

## Routes

- `/api/videos/chat/`
- `/api/textutils/chat/` (legacy alias kept for installed clients)

`Content-Type: text/event-stream`

## Wire framing

Each event is a `data: <payload>\n\n` frame:

- **Answer tokens:** JSON-encoded strings (e.g. `data: "Hi"\n\n`, `data: "\nworld"\n\n`) so newlines and literal error phrases survive SSE framing without being misclassified as control frames.
- **Success terminal frame:** `data: [DONE]\n\n`
- **Legacy error frame (`emitted_current` in S1):** `data: Something went wrong\n\n`
- **Target error frame (`target_s3`):** `data: Error: Something went wrong\n\n`

## Rollout stages

1. **S1 (this contract):** Freeze the current backend wire format (`legacy_error_*`), record the target S3 error format (`error_*`), and assert exact emitted bytes, terminal markers, provider call counts, and usage deltas on both routes.
2. **S2 (`chrome-extension`):** Pin this bundle, accept both `legacy_error_*` and `error_*` plus unexpected EOF (`truncated_eof.sse`), and keep quoted model text (`quoted_error_phrase.sse`) separate from errors.
3. **S3 (`backend`):** Switch `ChatView` to emit `error_*` (`Error:` prefix) and align usage accounting with `[DONE]`, while retaining `legacy_error_*` in this bundle for client backward-compatibility tests.

## Integrity

`manifest.json` records the exact byte size and SHA-256 digest of every `.sse` fixture. `videos/test_chat_contract.py` verifies all digests and asserts that every `emitted_current` fixture matches the actual bytes yielded by `ChatView`.

## Candidate replay

Run these commands from the extension root after bootstrap. The first uses the
original eight fixtures and source lock. The second reads nine S3 examples
from a separate directory. Only the reviewed harness and pinned client sources
supply executable code and expectations.

```sh
npm test -- src/core/api/client.test.ts
CHAT_CANDIDATE=../backend/contracts/chat/v1 npm run test:chat
node scripts/chat-matrix.mjs run ../backend /tmp/chat-report.json
node scripts/chat-matrix.mjs check ../backend /tmp/chat-report.json
```

Use clean checkouts with full extension history for the matrix. It tests the
current hook and parser plus the source revisions of v4.0.5 and v4.1.0. Each
wire example runs at every two-chunk split and one byte at a time. Both older
tags use a boolean for receipt of text and have no completion callback, so
their checks cover the five currently emitted examples using that API.

A **known text loss** result means the old hook actually replaced a partial
answer with a provider or accounting error. Confirm store adoption and decide
whether to hold release. These are source-level tests with a simulated React
state and fetch, without Chrome or live providers. A recorded loss remains a
release concern even when the tests reproduce that behavior successfully.

The current hook must retain partial text, separate the error and reconcile
usage. A changed case list, altered expectations, failed assertion, missing
report or stale revision fails validation. Review changes to the trusted
expectations here before updating the backend's pinned harness.

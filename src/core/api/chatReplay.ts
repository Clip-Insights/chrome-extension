import { expect, vi } from 'vitest';
import { streamChat, type ChatRequest } from '@/core/api/client';

// S3 added this case after the pinned S1 bundle.
export const accountingWire = 'data: "Hi"\n\ndata: "\\nworld"\n\ndata: Error: Could not record usage\n\n';

export interface FixtureExpectation {
  tokens: string[];
  answer: string;
  complete: boolean;
  interrupted: boolean;
  has_error: boolean;
}

export const SAMPLE_REQUEST: ChatRequest = {
  youtube_url: 'https://example.test/watch?v=contract-v1',
  query: 'Explain the key point',
  transcription: 'Short transcript.',
  stream: true,
  chat_memory_enabled: false,
  chat_history: [],
};

function responseFromChunks(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        if (chunk.byteLength > 0) controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

export async function replayChunks(chunks: Uint8Array[]) {
  const tokens: string[] = [];
  const errors: string[] = [];
  let completions = 0;

  vi.stubGlobal('fetch', async () => responseFromChunks(chunks));
  const completed = await streamChat(
    SAMPLE_REQUEST,
    {
      onToken: (t) => tokens.push(t),
      onError: (e) => errors.push(e),
      onComplete: () => {
        completions += 1;
      },
    },
    'test-access-token',
  );

  return { completed, tokens, answer: tokens.join(''), errors, completions };
}

export async function checkStream(
  fixtureId: string,
  bytes: Uint8Array,
  expected: FixtureExpectation,
  legacy = false,
) {
  const chunkPlans: Array<{ label: string; chunks: Uint8Array[] }> = [];
  for (let split = 0; split <= bytes.byteLength; split += 1) {
    chunkPlans.push({
      label: `split@${split}`,
      chunks: [bytes.subarray(0, split), bytes.subarray(split)],
    });
  }
  chunkPlans.push({
    label: '1-byte-at-a-time',
    chunks: Array.from(bytes, (b) => new Uint8Array([b])),
  });

  for (const plan of chunkPlans) {
    const result = await replayChunks(plan.chunks);
    expect(result.tokens, `${fixtureId} (${plan.label}) tokens`).toEqual(expected.tokens);
    expect(result.answer, `${fixtureId} (${plan.label}) answer`).toBe(expected.answer);
    const label = fixtureId + ' (' + plan.label + ')';
    // Released clients return whether any token arrived after a failed stream.
    const completed = legacy ? expected.complete || expected.tokens.length > 0 : expected.complete;
    expect(result.completed, label).toBe(completed);
    expect(result.completions, label).toBe(legacy ? 0 : Number(expected.complete));
    if (expected.has_error) {
      const detail = fixtureId === 'accounting_error_after_tokens'
        ? 'Could not record usage'
        : fixtureId === 'truncated_eof'
          ? 'Connection interrupted before the answer finished.'
          : 'Something went wrong';
      expect(result.errors, label).toEqual([legacy ? 'Error: ' + detail : detail]);
    } else {
      expect(result.errors, label).toEqual([]);
    }
  }
}

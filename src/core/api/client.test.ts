import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiAuthError, ApiLimitError, registerTokenRefresher, streamChat, type ChatRequest } from './client';

const CONTRACT_DIR = resolve(fileURLToPath(new URL('../../../contracts/chat/v1', import.meta.url)));

interface FixtureExpectation {
  tokens: string[];
  answer: string;
  complete: boolean;
  interrupted: boolean;
  has_error: boolean;
}

interface ManifestFixture {
  file: string;
  bytes: number;
  sha256: string;
  producer_status: string;
  description: string;
  expected_client: FixtureExpectation;
}

interface ContractManifest {
  contract: string;
  version: string;
  routes: string[];
  content_type: string;
  fixtures: Record<string, ManifestFixture>;
}

interface SourceLock {
  source_repository: string;
  source_revision: string;
  source_path: string;
  manifest_sha256: string;
  files: Record<string, string>;
}

const manifestBytes = readFileSync(resolve(CONTRACT_DIR, 'manifest.json'));
const manifest = JSON.parse(manifestBytes.toString('utf8')) as ContractManifest;
const lock = JSON.parse(readFileSync(resolve(CONTRACT_DIR, 'source.lock.json'), 'utf8')) as SourceLock;

const SAMPLE_REQUEST: ChatRequest = {
  youtube_url: 'https://example.test/watch?v=contract-v1',
  query: 'Explain the key point',
  transcription: 'Short transcript.',
  stream: true,
  chat_memory_enabled: false,
  chat_history: [],
};

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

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

async function replayChunks(chunks: Uint8Array[]) {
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

afterEach(() => {
  registerTokenRefresher(null);
  vi.unstubAllGlobals();
});

describe('contracts/chat/v1 bundle integrity', () => {
  it('matches pinned manifest and fixture SHA-256 digests', () => {
    expect(lock.source_repository).toBe('Clip-Insights/backend');
    expect(lock.source_revision).toMatch(/^[0-9a-f]{40}$/);
    expect(sha256(manifestBytes)).toBe(lock.manifest_sha256);

    const diskSse = readdirSync(CONTRACT_DIR)
      .filter((name) => name.endsWith('.sse'))
      .sort();
    const manifestSse = Object.values(manifest.fixtures)
      .map((f) => f.file)
      .sort();
    expect(diskSse).toEqual(manifestSse);

    for (const [id, entry] of Object.entries(manifest.fixtures)) {
      const raw = readFileSync(resolve(CONTRACT_DIR, entry.file));
      expect(raw.byteLength, `${id} byte length`).toBe(entry.bytes);
      const digest = sha256(raw);
      expect(digest, `${id} manifest sha256`).toBe(entry.sha256);
      expect(digest, `${id} lock sha256`).toBe(lock.files[entry.file]);
    }
  });
});

describe('streamChat against pinned contracts/chat/v1 fixtures', () => {
  for (const [fixtureId, entry] of Object.entries(manifest.fixtures)) {
    const raw = readFileSync(resolve(CONTRACT_DIR, entry.file));
    const bytes = new Uint8Array(raw);
    const expected = entry.expected_client;

    it(`handles ${fixtureId} across every 2-chunk byte split (${bytes.byteLength + 1} splits) and 1-byte chunks`, async () => {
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
        expect(result.completed, `${fixtureId} (${plan.label}) completed`).toBe(expected.complete);

        if (expected.has_error) {
          expect(result.errors, `${fixtureId} (${plan.label}) errors`).toHaveLength(1);
          expect(result.errors[0].length, `${fixtureId} (${plan.label}) non-empty error`).toBeGreaterThan(0);
          expect(result.completions, `${fixtureId} (${plan.label}) completions`).toBe(0);
        } else {
          expect(result.errors, `${fixtureId} (${plan.label}) errors`).toEqual([]);
          expect(result.completions, `${fixtureId} (${plan.label}) completions`).toBe(1);
        }
      }
    });
  }
});

describe('streamChat mutual exclusivity and HTTP errors', () => {
  it('stops on an error frame even if [DONE] follows it', async () => {
    const wire = new TextEncoder().encode('data: Error: Something went wrong\n\ndata: [DONE]\n\n');
    const result = await replayChunks([wire]);
    expect(result.completed).toBe(false);
    expect(result.completions).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.tokens).toEqual([]);
  });

  it('stops on [DONE] even if a trailing error frame follows it (pre-S3 accounting edge)', async () => {
    const wire = new TextEncoder().encode('data: "Hi"\n\ndata: [DONE]\n\ndata: Something went wrong\n\n');
    const result = await replayChunks([wire]);
    expect(result.completed).toBe(true);
    expect(result.completions).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.tokens).toEqual(['Hi']);
  });

  it('reports an error when the stream closes mid-frame without trailing blank line', async () => {
    const wire = new TextEncoder().encode('data: "Hi"\n\ndata: "partial');
    const result = await replayChunks([wire]);
    expect(result.completed).toBe(false);
    expect(result.completions).toBe(0);
    expect(result.tokens).toEqual(['Hi']);
    expect(result.errors).toHaveLength(1);
  });

  it('throws ApiAuthError on 401 before streaming', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 401 }));
    await expect(
      streamChat(SAMPLE_REQUEST, { onToken: vi.fn(), onError: vi.fn() }, 'expired-token'),
    ).rejects.toBeInstanceOf(ApiAuthError);
  });

  it('refreshes once via the registered token refresher on 401 and retries streamChat cleanly', async () => {
    const refresher = vi.fn(async (failedToken?: string) => {
      expect(failedToken).toBe('expired-token');
      return 'fresh-token';
    });
    registerTokenRefresher(refresher);

    const seenAuthHeaders: string[] = [];
    vi.stubGlobal('fetch', async (_input: string | URL, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
      seenAuthHeaders.push(auth);
      if (auth !== 'Bearer fresh-token') return new Response('', { status: 401 });
      return responseFromChunks([new TextEncoder().encode('data: "Recovered"\n\ndata: [DONE]\n\n')]);
    });

    const tokens: string[] = [];
    const errors: string[] = [];
    let completions = 0;

    const completed = await streamChat(
      SAMPLE_REQUEST,
      {
        onToken: (t) => tokens.push(t),
        onError: (e) => errors.push(e),
        onComplete: () => {
          completions += 1;
        },
      },
      'expired-token',
    );

    expect(completed).toBe(true);
    expect(refresher).toHaveBeenCalledTimes(1);
    expect(seenAuthHeaders).toEqual(['Bearer expired-token', 'Bearer fresh-token']);
    expect(tokens).toEqual(['Recovered']);
    expect(errors).toEqual([]);
    expect(completions).toBe(1);
  });

  it('throws ApiAuthError without looping when the registered refresher returns null', async () => {
    const refresher = vi.fn(async () => null);
    registerTokenRefresher(refresher);

    let fetchCalls = 0;
    vi.stubGlobal('fetch', async () => {
      fetchCalls += 1;
      return new Response('', { status: 401 });
    });

    await expect(
      streamChat(SAMPLE_REQUEST, { onToken: vi.fn(), onError: vi.fn() }, 'expired-token'),
    ).rejects.toBeInstanceOf(ApiAuthError);
    expect(refresher).toHaveBeenCalledTimes(1);
    expect(fetchCalls).toBe(1);
  });

  it('throws ApiLimitError on structured 429 before streaming', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            code: 'limit_exceeded',
            reason: 'daily_chat_limit',
            cta: 'upgrade',
            message: 'Daily chat limit reached.',
            resets_at: '2026-12-20T00:00:00Z',
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    await expect(
      streamChat(SAMPLE_REQUEST, { onToken: vi.fn(), onError: vi.fn() }, 'test-token'),
    ).rejects.toBeInstanceOf(ApiLimitError);
  });
});

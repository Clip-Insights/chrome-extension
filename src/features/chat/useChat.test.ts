import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Minimal stateful React hook harness so we can execute the real `useChat` hook
// in Vitest's node environment without adding a DOM runtime.
const hookState: unknown[] = [];
let cursor = 0;

vi.mock('react', () => ({
  useState<T>(initial: T | (() => T)) {
    const idx = cursor++;
    if (!(idx in hookState)) {
      hookState[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
    }
    const setState = (update: T | ((prev: T) => T)) => {
      hookState[idx] = typeof update === 'function' ? (update as (prev: T) => T)(hookState[idx] as T) : update;
    };
    return [hookState[idx] as T, setState] as const;
  },
  useCallback<T extends (...args: never[]) => unknown>(fn: T) {
    return fn;
  },
}));

const showToast = vi.fn();
const invalidatePlanInfo = vi.fn();
const getPlanInfo = vi.fn();
const getValidAccessToken = vi.fn();
const getSlicedTranscript = vi.fn();

vi.mock('@/ui/PlatformContext', () => ({
  usePlatform: () => ({
    adapter: { isContentPage: () => true },
    ctx: { contentUrl: 'https://example.test/watch?v=contract-v1' },
  }),
}));

vi.mock('@/ui/toast/ToastContext', () => ({
  useToast: () => ({ show: showToast }),
}));

vi.mock('@/core/auth/session', () => ({
  getValidAccessToken: () => getValidAccessToken(),
}));

vi.mock('@/core/limits/limitService', () => ({
  getPlanInfo: () => getPlanInfo(),
  invalidatePlanInfo: () => invalidatePlanInfo(),
}));

vi.mock('@/core/transcript/slicer', () => ({
  getSlicedTranscript: () => getSlicedTranscript(),
}));

import { buildHistory, useChat, type UseChat } from './useChat';

const CONTRACT_DIR = resolve(fileURLToPath(new URL('../../../contracts/chat/v1', import.meta.url)));

function responseFromFixture(fileName: string): Response {
  const bytes = new Uint8Array(readFileSync(resolve(CONTRACT_DIR, fileName)));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function RenderUseChat(): UseChat {
  cursor = 0;
  return useChat();
}

beforeEach(() => {
  hookState.length = 0;
  cursor = 0;
  showToast.mockReset();
  invalidatePlanInfo.mockReset();
  getValidAccessToken.mockResolvedValue('test-token');
  getPlanInfo.mockResolvedValue({
    limits: { max_chat_query_chars: 500 },
    usage: { chat: { remaining: 9 } },
  });
  getSlicedTranscript.mockResolvedValue({
    available: true,
    transcript: 'Synthetic transcript text.',
    lastTagTime: -1,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useChat against pinned contracts/chat/v1 fixtures', () => {
  it('marks a valid completed stream as complete with no error', async () => {
    vi.stubGlobal('fetch', async () => responseFromFixture('success.sse'));

    await RenderUseChat().send('Explain');
    const state = RenderUseChat();

    expect(state.sending).toBe(false);
    expect(state.messages).toEqual([
      { role: 'user', content: 'Explain' },
      { role: 'bot', content: 'Hi\nworld', status: 'complete' },
    ]);
    expect(showToast).not.toHaveBeenCalled();
    expect(invalidatePlanInfo).toHaveBeenCalledTimes(1);
    expect(buildHistory(state.messages)).toHaveLength(2);
  });

  it('keeps quoted error phrases as normal completed answer text', async () => {
    vi.stubGlobal('fetch', async () => responseFromFixture('quoted_error_phrase.sse'));

    await RenderUseChat().send('Quote the error');
    const state = RenderUseChat();

    expect(state.messages[1]).toEqual({
      role: 'bot',
      content: 'Something went wrong and Error: quoted text',
      status: 'complete',
    });
    expect(showToast).not.toHaveBeenCalled();
  });

  it.each(['legacy_error_before_token.sse', 'error_before_token.sse'])(
    'marks %s as a distinct error with empty answer content',
    async (fixture) => {
      vi.stubGlobal('fetch', async () => responseFromFixture(fixture));

      await RenderUseChat().send('Explain');
      const state = RenderUseChat();

      expect(state.messages[1]).toEqual({
        role: 'bot',
        content: '',
        status: 'error',
        error: 'Something went wrong',
      });
      expect(showToast).toHaveBeenCalledWith('Something went wrong', 'error');
      // Failed bot turns are excluded from subsequent conversation memory.
      expect(buildHistory(state.messages)).toEqual([{ role: 'user', content: 'Explain' }]);
    },
  );

  it.each(['legacy_error_after_token.sse', 'error_after_token.sse'])(
    'preserves partial answer and keeps error separate on %s',
    async (fixture) => {
      vi.stubGlobal('fetch', async () => responseFromFixture(fixture));

      await RenderUseChat().send('Explain');
      const state = RenderUseChat();

      expect(state.messages[1]).toEqual({
        role: 'bot',
        content: 'Hi',
        status: 'interrupted',
        error: 'Something went wrong',
      });
      expect(showToast).toHaveBeenCalledWith('Something went wrong', 'error');
      expect(buildHistory(state.messages)).toEqual([{ role: 'user', content: 'Explain' }]);
    },
  );

  it('marks unexpected EOF as interrupted, preserves partial text, and reconciles usage', async () => {
    vi.stubGlobal('fetch', async () => responseFromFixture('truncated_eof.sse'));

    await RenderUseChat().send('Explain');
    const state = RenderUseChat();

    expect(state.messages[1]).toEqual({
      role: 'bot',
      content: 'Hi',
      status: 'interrupted',
      error: 'Connection interrupted before the answer finished.',
    });
    expect(showToast).toHaveBeenCalledWith('Connection interrupted before the answer finished.', 'error');
    expect(invalidatePlanInfo).toHaveBeenCalledTimes(1);
  });
});

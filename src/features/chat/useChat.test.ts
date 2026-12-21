import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { accountingWire } from '@/core/api/chatReplay';
import { RenderUseChat, invalidatePlanInfo, showToast } from './chatHarness';
import { buildHistory } from './useChat';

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

it('preserves text, excludes the failed turn from history and refreshes usage after an accounting error', async () => {
  vi.stubGlobal('fetch', async () => new Response(accountingWire, {
    headers: { 'Content-Type': 'text/event-stream' },
  }));
  await RenderUseChat().send('Explain');
  const state = RenderUseChat();
  expect(state.sending).toBe(false);
  expect(state.messages[1]).toEqual({
    role: 'bot', content: 'Hi\nworld', status: 'interrupted', error: 'Could not record usage',
  });
  expect(buildHistory(state.messages)).toEqual([{ role: 'user', content: 'Explain' }]);
  expect(invalidatePlanInfo).toHaveBeenCalledTimes(1);
});

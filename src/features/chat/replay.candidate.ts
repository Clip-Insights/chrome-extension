import { expect, it, vi } from 'vitest';
import { readCandidate } from '../../core/api/chatCandidate';
import { checkStream } from '../../core/api/chatReplay';
import { RenderUseChat, invalidatePlanInfo, showToast } from './chatHarness';

const directory = process.env.CHAT_CANDIDATE;
if (!directory) throw new Error('Set CHAT_CANDIDATE to the backend contracts/chat/v1 directory');
const legacy = Boolean(process.env.CHAT_LEGACY_SRC);

for (const { id, bytes, expected, status } of readCandidate(directory)) {
  if (legacy && status !== 'emitted_current') continue;
  it('wire ' + id, () => checkStream(id, bytes, expected, legacy));

  if (!expected.interrupted || status !== 'emitted_current') continue;
  const error = id === 'accounting_error_after_tokens' ? 'Could not record usage' : 'Something went wrong';
  it((legacy ? 'known text loss ' : 'preserves text ') + id, async () => {
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'text/event-stream' },
    }));
    await RenderUseChat().send('Explain');
    const state = RenderUseChat();
    expect(state.sending).toBe(false);
    expect(invalidatePlanInfo).toHaveBeenCalledTimes(1);
    if (legacy) {
      // Characterize the shipped hook separately so a wire pass never hides this loss.
      expect(state.messages[1]).toEqual({ role: 'bot', content: 'Error: ' + error });
    } else {
      expect(state.messages[1]).toEqual({ role: 'bot', content: expected.answer, status: 'interrupted', error });
      expect(showToast).toHaveBeenCalledWith(error, 'error');
    }
  });
}

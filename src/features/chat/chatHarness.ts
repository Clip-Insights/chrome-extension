import { afterEach, beforeEach, vi } from 'vitest';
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

export const showToast = vi.fn();
export const invalidatePlanInfo = vi.fn();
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

import { useChat, type UseChat } from '@/features/chat/useChat';

export function RenderUseChat(): UseChat {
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

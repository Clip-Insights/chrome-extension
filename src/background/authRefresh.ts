import {
  isAuthRefreshRequest,
  performSerializedRefresh,
  type AuthRefreshResponse,
} from '@/core/auth/tokens';

export async function handleAuthRefreshMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<AuthRefreshResponse> {
  if (sender.id !== chrome.runtime.id || !isAuthRefreshRequest(message)) {
    return { ok: false };
  }
  const ok = await performSerializedRefresh(message.failedAccessToken);
  return { ok };
}

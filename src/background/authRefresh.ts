import {
  isAuthClearTokensRequest,
  isAuthRefreshRequest,
  isAuthSetTokensRequest,
  performSerializedClearTokens,
  performSerializedRefresh,
  performSerializedSetTokens,
  type AuthRefreshResponse,
} from '@/core/auth/tokens';

export async function handleAuthMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<AuthRefreshResponse> {
  if (sender.id !== chrome.runtime.id) {
    return { ok: false };
  }
  if (isAuthRefreshRequest(message)) {
    const ok = await performSerializedRefresh(message.failedAccessToken);
    return { ok };
  }
  if (isAuthSetTokensRequest(message)) {
    const ok = await performSerializedSetTokens({
      access: message.access,
      refresh: message.refresh,
    });
    return { ok };
  }
  if (isAuthClearTokensRequest(message)) {
    const ok = await performSerializedClearTokens();
    return { ok };
  }
  return { ok: false };
}

export async function handleAuthRefreshMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<AuthRefreshResponse> {
  if (sender.id !== chrome.runtime.id || !isAuthRefreshRequest(message)) {
    return { ok: false };
  }
  return handleAuthMessage(message, sender);
}

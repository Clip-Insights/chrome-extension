import { GOOGLE_LOGIN_MSG, type GoogleLoginRequest } from '@/core/auth/googleLogin';
import { isNonceRequest } from '@/core/storage/protocol';
import { handleGoogleLoginMessage } from './googleAuth';
import { getStorageNonce } from './storageNonce';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (isNonceRequest(message)) {
    // Only this extension's own content scripts and pages may have the nonce.
    if (sender.id !== chrome.runtime.id) return;
    getStorageNonce().then(
      (nonce) => sendResponse({ nonce }),
      (error: unknown) => {
        console.error('Clip Insights: could not create the storage nonce', error);
        sendResponse({ error: error instanceof Error ? error.message : String(error) });
      },
    );
    return true; // keep channel open for async response
  }

  if (!message || typeof message !== 'object' || (message as { type?: string }).type !== GOOGLE_LOGIN_MSG) {
    return;
  }

  void handleGoogleLoginMessage(message as GoogleLoginRequest).then(sendResponse);
  return true; // keep channel open for async response
});

import { isValidNonce, NONCE_REQUEST } from './protocol';

/**
 * Ask the service worker for the storage session nonce. Used by both the
 * content script and the storage frame; page scripts cannot make this call.
 */
export async function requestStorageNonce(): Promise<string> {
  const response: unknown = await chrome.runtime.sendMessage({ type: NONCE_REQUEST });
  const nonce = typeof response === 'object' && response !== null ? (response as { nonce?: unknown }).nonce : undefined;
  if (isValidNonce(nonce)) return nonce;
  const reason = typeof response === 'object' && response !== null ? (response as { error?: unknown }).error : undefined;
  throw new Error(`No storage nonce from the service worker${typeof reason === 'string' ? `: ${reason}` : ''}`);
}

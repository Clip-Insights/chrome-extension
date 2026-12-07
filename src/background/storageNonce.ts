/**
 * Per-session nonce that authenticates the panel's port to the storage frame
 * (docs/adr/0002-extension-origin-storage-frame.md). Only extension contexts
 * can ask for it: page scripts have no `chrome.runtime`.
 *
 * Kept in `chrome.storage.session` (cleared when the browser closes, and not
 * readable by content scripts at its default access level) so a service worker
 * restart hands out the same value the frame and the panel already hold.
 */

const NONCE_KEY = 'clipinsights_storageNonce';

let pending: Promise<string> | null = null;

function randomNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readOrCreate(): Promise<string> {
  const stored = await chrome.storage.session.get(NONCE_KEY);
  const existing = stored[NONCE_KEY];
  if (typeof existing === 'string' && existing.length > 0) return existing;
  const nonce = randomNonce();
  await chrome.storage.session.set({ [NONCE_KEY]: nonce });
  return nonce;
}

/** The session nonce, created on first use. Concurrent callers share one creation. */
export function getStorageNonce(): Promise<string> {
  pending ??= readOrCreate().catch((error: unknown) => {
    pending = null;
    throw error;
  });
  return pending;
}

import { notifyAuthChanged } from '@/core/sync/messages';
import { decrypt, encrypt } from './crypto';

/**
 * JWT storage, shared by the panel and the service worker (which syncs in the
 * background without a YouTube tab). Tokens live in `chrome.storage.local`:
 * extension contexts can read it, YouTube's page scripts cannot.
 *
 * Before the sync release they were in the youtube.com `localStorage`; the
 * panel moves them over on first read (`moveLegacyTokens`).
 */

export type TokenName = 'access' | 'refresh';

const STORAGE_KEYS: Record<TokenName, string> = {
  access: 'clipinsights_accessToken',
  refresh: 'clipinsights_refreshToken',
};

/** Persist an encrypted token under the given name. */
export async function storeToken(name: TokenName, token: string): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS[name]]: await encrypt(token) });
}

/** Read and decrypt a token, or null if absent/undecryptable. */
export async function getToken(name: TokenName): Promise<string | null> {
  await moveLegacyTokens();
  const key = STORAGE_KEYS[name];
  const encrypted = (await chrome.storage.local.get(key))[key];
  if (typeof encrypted !== 'string' || !encrypted) return null;
  try {
    return await decrypt(encrypted);
  } catch {
    return null;
  }
}

export async function clearTokens(): Promise<void> {
  await chrome.storage.local.remove(Object.values(STORAGE_KEYS));
}

let moved: Promise<void> | null = null;

/**
 * Move tokens saved by older versions out of the youtube.com `localStorage`
 * (the encrypted values are copied as they are). Only a content script sees
 * that storage; elsewhere this does nothing. Runs once per context.
 */
export function moveLegacyTokens(): Promise<void> {
  moved ??= (async () => {
    if (typeof localStorage === 'undefined' || typeof location === 'undefined' || location.protocol === 'chrome-extension:') return;
    const access = localStorage.getItem('access');
    const refresh = localStorage.getItem('refresh');
    if (!access && !refresh) return;
    const current = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
    // A newer sign-in (from another tab, already migrated) wins over old values.
    if (!current[STORAGE_KEYS.refresh] && access && refresh) {
      await chrome.storage.local.set({ [STORAGE_KEYS.access]: access, [STORAGE_KEYS.refresh]: refresh });
      // The worker can sync this account now, without waiting for its next alarm.
      notifyAuthChanged();
    }
    localStorage.removeItem('access');
    localStorage.removeItem('refresh');
  })().catch((error: unknown) => {
    moved = null;
    console.error('Clip Insights: could not move saved sign-in', error);
  });
  return moved;
}

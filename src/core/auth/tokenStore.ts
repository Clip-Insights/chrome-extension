import { notifyAuthChanged } from '@/core/sync/messages';
import { decrypt, encrypt } from './crypto';

type TokenName = 'access' | 'refresh';

export interface StoredTokens {
  access: string | null;
  refresh: string | null;
}

const STORAGE_KEYS: Record<TokenName, string> = {
  access: 'clipinsights_accessToken',
  refresh: 'clipinsights_refreshToken',
};

async function decryptOrNull(value: unknown): Promise<string | null> {
  if (typeof value !== 'string' || !value) return null;
  try {
    return await decrypt(value);
  } catch {
    return null;
  }
}

export async function storeToken(name: TokenName, token: string): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS[name]]: await encrypt(token) });
}

export async function storeTokenPair(tokens: { access: string; refresh?: string }): Promise<void> {
  const [encryptedAccess, encryptedRefresh] = await Promise.all([
    encrypt(tokens.access),
    tokens.refresh ? encrypt(tokens.refresh) : Promise.resolve(null),
  ]);
  const payload: Record<string, string> = {
    [STORAGE_KEYS.access]: encryptedAccess,
  };
  if (encryptedRefresh !== null) {
    payload[STORAGE_KEYS.refresh] = encryptedRefresh;
  }
  await chrome.storage.local.set(payload);
}

export async function getTokens(): Promise<StoredTokens> {
  await moveLegacyTokens();
  const raw = await chrome.storage.local.get([STORAGE_KEYS.access, STORAGE_KEYS.refresh]);
  const [access, refresh] = await Promise.all([
    decryptOrNull(raw[STORAGE_KEYS.access]),
    decryptOrNull(raw[STORAGE_KEYS.refresh]),
  ]);
  return { access, refresh };
}

export async function getToken(name: TokenName): Promise<string | null> {
  await moveLegacyTokens();
  const key = STORAGE_KEYS[name];
  const encrypted = (await chrome.storage.local.get(key))[key];
  return decryptOrNull(encrypted);
}

export async function clearTokens(): Promise<void> {
  await chrome.storage.local.remove(Object.values(STORAGE_KEYS));
}

let moved: Promise<void> | null = null;

function moveLegacyTokens(): Promise<void> {
  moved ??= (async () => {
    if (typeof localStorage === 'undefined' || typeof location === 'undefined' || location.protocol === 'chrome-extension:') return;
    const access = localStorage.getItem('access');
    const refresh = localStorage.getItem('refresh');
    if (!access && !refresh) return;
    const current = await chrome.storage.local.get(Object.values(STORAGE_KEYS));
    if (!current[STORAGE_KEYS.refresh] && access && refresh) {
      await chrome.storage.local.set({ [STORAGE_KEYS.access]: access, [STORAGE_KEYS.refresh]: refresh });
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

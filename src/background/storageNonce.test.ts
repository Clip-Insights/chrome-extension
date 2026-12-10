import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidNonce } from '@/core/storage/protocol';

function stubSessionStorage(initial: Record<string, unknown> = {}) {
  const data = { ...initial };
  const session = {
    get: vi.fn(async (key: string) => (key in data ? { [key]: data[key] } : {})),
    set: vi.fn(async (items: Record<string, unknown>) => void Object.assign(data, items)),
  };
  vi.stubGlobal('chrome', { storage: { session } });
  return { data, session };
}

// The module caches the nonce, so each test loads a fresh copy (a new worker).
const load = async () => (await import('./storageNonce')).getStorageNonce;

describe('getStorageNonce', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('creates a long random nonce once and stores it for the session', async () => {
    const { data, session } = stubSessionStorage();
    const getStorageNonce = await load();
    const [a, b] = await Promise.all([getStorageNonce(), getStorageNonce()]);
    expect(a).toBe(b);
    expect(isValidNonce(a)).toBe(true);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(session.set).toHaveBeenCalledTimes(1);
    expect(Object.values(data)).toEqual([a]);
  });

  it('reuses the stored nonce after a service worker restart', async () => {
    const { session } = stubSessionStorage({ clipinsights_storageNonce: 'f'.repeat(64) });
    const getStorageNonce = await load();
    expect(await getStorageNonce()).toBe('f'.repeat(64));
    expect(session.set).not.toHaveBeenCalled();
  });

  it('retries after a storage failure instead of caching it', async () => {
    const { session } = stubSessionStorage();
    session.get.mockRejectedValueOnce(new Error('boom'));
    const getStorageNonce = await load();
    await expect(getStorageNonce()).rejects.toThrow('boom');
    expect(isValidNonce(await getStorageNonce())).toBe(true);
  });
});

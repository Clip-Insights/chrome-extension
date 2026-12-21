/**
 * In-memory `chrome.storage.local` + `chrome.runtime` test double for Node Vitest
 * suites. Fires `chrome.storage.onChanged` listeners on `set`, `remove`, and
 * `clear` so cached state (such as `currentSyncMode()`) updates faithfully.
 */

type StorageChangeListener = (
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
) => void;

export interface FakeChromeEnv {
  readonly chrome: typeof chrome;
  readonly localData: Map<string, unknown>;
  readonly sentMessages: unknown[];
  /** Clear all stored keys (firing `onChanged` for removed keys) and sent messages. */
  reset(): void;
}

export function createFakeChrome(): FakeChromeEnv {
  const localData = new Map<string, unknown>();
  const listeners = new Set<StorageChangeListener>();
  const sentMessages: unknown[] = [];

  function notifyChanges(changes: Record<string, chrome.storage.StorageChange>): void {
    if (Object.keys(changes).length === 0) return;
    for (const listener of listeners) {
      listener(changes, 'local');
    }
  }

  const localArea = {
    async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
      const out: Record<string, unknown> = {};
      if (keys === undefined || keys === null) {
        for (const [k, v] of localData) out[k] = structuredClone(v);
        return out;
      }
      if (typeof keys === 'string') {
        if (localData.has(keys)) out[keys] = structuredClone(localData.get(keys));
        return out;
      }
      if (Array.isArray(keys)) {
        for (const k of keys) {
          if (localData.has(k)) out[k] = structuredClone(localData.get(k));
        }
        return out;
      }
      for (const [k, fallback] of Object.entries(keys)) {
        out[k] = localData.has(k) ? structuredClone(localData.get(k)) : fallback;
      }
      return out;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = localData.has(k) ? structuredClone(localData.get(k)) : undefined;
        const newValue = structuredClone(v);
        localData.set(k, newValue);
        changes[k] = { oldValue, newValue: structuredClone(newValue) };
      }
      notifyChanges(changes);
    },
    async remove(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const k of list) {
        if (!localData.has(k)) continue;
        const oldValue = structuredClone(localData.get(k));
        localData.delete(k);
        changes[k] = { oldValue, newValue: undefined };
      }
      notifyChanges(changes);
    },
    async clear(): Promise<void> {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [k, v] of localData) {
        changes[k] = { oldValue: structuredClone(v), newValue: undefined };
      }
      localData.clear();
      notifyChanges(changes);
    },
  };

  const fakeChrome = {
    storage: {
      local: localArea,
      onChanged: {
        addListener(listener: StorageChangeListener) {
          listeners.add(listener);
        },
        removeListener(listener: StorageChangeListener) {
          listeners.delete(listener);
        },
        hasListener(listener: StorageChangeListener) {
          return listeners.has(listener);
        },
      },
    },
    runtime: {
      sendMessage(message: unknown) {
        sentMessages.push(message);
        return Promise.resolve(undefined);
      },
    },
  };

  return {
    chrome: fakeChrome as unknown as typeof chrome,
    localData,
    sentMessages,
    reset() {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [k, v] of localData) {
        changes[k] = { oldValue: structuredClone(v), newValue: undefined };
      }
      localData.clear();
      sentMessages.length = 0;
      notifyChanges(changes);
    },
  };
}

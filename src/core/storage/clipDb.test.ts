import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_CLIP_STORES, CLIP_DB_NAME, CLIP_DB_VERSION, openClipDb, promisifyRequest, withClipStore } from './clipDb';
import { CLIP_DB_SCHEMAS } from './testing/clipDbSchemas';
import { createFakeIndexedDb } from './testing/fakeIndexedDb';

const env = createFakeIndexedDb();

beforeEach(() => {
  vi.stubGlobal('indexedDB', env.indexedDB);
  vi.stubGlobal('IDBKeyRange', env.IDBKeyRange);
});
afterEach(() => {
  env.reset();
  vi.unstubAllGlobals();
});

/** A database as an older release left it, with one row in every record store. */
async function seedVersion(version: number): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = env.indexedDB.open(CLIP_DB_NAME, version);
    request.onupgradeneeded = () => {
      for (const [name, { keyPath, autoIncrement, indexes }] of Object.entries(CLIP_DB_SCHEMAS[version])) {
        const store = request.result.createObjectStore(name, { keyPath, autoIncrement });
        for (const [index, spec] of Object.entries(indexes)) store.createIndex(index, spec.keyPath, { unique: spec.unique });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction([...ALL_CLIP_STORES], 'readwrite');
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  for (const name of ALL_CLIP_STORES) tx.objectStore(name).put(row(name));
  await committed;
  db.close();
}

const row = (store: string) => ({
  id: 7,
  clientId: `client-${store}`,
  legacyKey: `legacy-${store}`,
  platform: 'youtube',
  contentId: 'https://www.youtube.com/watch?v=upgrade',
  text: `kept in ${store}`,
  syncStatus: 'pending',
  createdAt: 1,
  updatedAt: 1,
  lastAccessedAt: 1,
  deleted: false,
});

describe('ClipInsightsDB schema', () => {
  it('has a recorded schema for every version', () => {
    expect(Object.keys(CLIP_DB_SCHEMAS).map(Number)).toEqual(Array.from({ length: CLIP_DB_VERSION }, (_, i) => i + 1));
  });

  it('creates exactly the recorded schema for the current version', async () => {
    const db = await openClipDb();
    expect(db.version).toBe(CLIP_DB_VERSION);
    expect(env.schema(CLIP_DB_NAME)).toEqual(CLIP_DB_SCHEMAS[CLIP_DB_VERSION]);
  });

  it.each(Object.keys(CLIP_DB_SCHEMAS).map(Number).filter((v) => v < CLIP_DB_VERSION))(
    'upgrades version %i to the current schema and keeps every record',
    async (version) => {
      await seedVersion(version);
      const db = await openClipDb();
      expect(db.version).toBe(CLIP_DB_VERSION);
      expect(env.schema(CLIP_DB_NAME)).toEqual(CLIP_DB_SCHEMAS[CLIP_DB_VERSION]);
      for (const name of ALL_CLIP_STORES) {
        const rows = await withClipStore(name, 'readonly', (tx) => promisifyRequest(tx.objectStore(name).getAll()));
        expect(rows).toEqual([row(name)]);
      }
    },
  );
});

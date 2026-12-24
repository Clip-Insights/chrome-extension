export const CLIP_DB_NAME = 'ClipInsightsDB';
export const CLIP_DB_VERSION = 2;

export const CLIP_STORE = {
  notes: 'notes',
  screenshots: 'screenshots',
  summaries: 'summaries',
  keypoints: 'keypoints',
} as const;

export type ClipStoreName = (typeof CLIP_STORE)[keyof typeof CLIP_STORE];

export const CONTENT_ACCESS_STORE = 'contentAccess';

export type StoreName = ClipStoreName | typeof CONTENT_ACCESS_STORE;

export const ALL_CLIP_STORES: readonly ClipStoreName[] = [
  CLIP_STORE.notes,
  CLIP_STORE.screenshots,
  CLIP_STORE.summaries,
  CLIP_STORE.keypoints,
];

export const ITEM_STORES: readonly ClipStoreName[] = [CLIP_STORE.notes, CLIP_STORE.screenshots];
export const INSIGHT_STORES: readonly ClipStoreName[] = [CLIP_STORE.summaries, CLIP_STORE.keypoints];

export const CLIP_INDEX = {
  byContent: 'byContent',
  byClientId: 'byClientId',
  bySyncStatus: 'bySyncStatus',
  byLastAccessedAt: 'byLastAccessedAt',
  byLegacyKey: 'byLegacyKey',
  byLastOpenedAt: 'byLastOpenedAt',
} as const;

function createStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(CONTENT_ACCESS_STORE)) {
    const access = db.createObjectStore(CONTENT_ACCESS_STORE, { keyPath: ['platform', 'contentId'] });
    access.createIndex(CLIP_INDEX.byLastOpenedAt, 'lastOpenedAt', { unique: false });
  }
  for (const name of ALL_CLIP_STORES) {
    if (db.objectStoreNames.contains(name)) continue;
    const isInsight = INSIGHT_STORES.includes(name);
    const store = db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
    store.createIndex(CLIP_INDEX.byContent, ['platform', 'contentId'], { unique: isInsight });
    store.createIndex(CLIP_INDEX.bySyncStatus, ['syncStatus', 'createdAt'], { unique: false });
    store.createIndex(CLIP_INDEX.byLastAccessedAt, 'lastAccessedAt', { unique: false });
    if (!isInsight) {
      store.createIndex(CLIP_INDEX.byClientId, 'clientId', { unique: true });
      store.createIndex(CLIP_INDEX.byLegacyKey, 'legacyKey', { unique: true });
    }
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openClipDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CLIP_DB_NAME, CLIP_DB_VERSION);
    request.onupgradeneeded = () => createStores(request.result);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  dbPromise = opening.catch((error: unknown) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

export function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function withClipStore<T>(
  stores: StoreName | readonly StoreName[],
  mode: IDBTransactionMode,
  fn: (tx: IDBTransaction) => T | Promise<T>,
): Promise<T> {
  const db = await openClipDb();
  const tx = db.transaction(stores as string | string[], mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
  try {
    const result = await fn(tx);
    await done;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {}
    done.catch(() => {});
    throw error;
  }
}

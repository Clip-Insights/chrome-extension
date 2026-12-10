/**
 * `ClipInsightsDB`: the extension-origin database (4.1.0+). It is opened by the
 * storage frame (for the panel) and can be opened by the service worker (for
 * background sync), so this module must stay free of DOM and `window` APIs.
 * See docs/adr/0002-extension-origin-storage-frame.md.
 *
 * Unlike `YouTubeNotesDatabase` (ADR 0001), this schema may evolve, but only
 * through a version bump with an additive `onupgradeneeded` step.
 */

export const CLIP_DB_NAME = 'ClipInsightsDB';
/** v1: the four record stores (4.1.0). v2: `contentAccess` (sync release). */
export const CLIP_DB_VERSION = 2;

export const CLIP_STORE = {
  notes: 'notes',
  screenshots: 'screenshots',
  summaries: 'summaries',
  keypoints: 'keypoints',
} as const;

export type ClipStoreName = (typeof CLIP_STORE)[keyof typeof CLIP_STORE];

/**
 * One row per content item: when the panel last opened it and whether its
 * synced records were evicted from this cache. Keyed by `[platform, contentId]`.
 * Not a record store: retention and sync never treat it as user data.
 */
export const CONTENT_ACCESS_STORE = 'contentAccess';

export type StoreName = ClipStoreName | typeof CONTENT_ACCESS_STORE;

export const ALL_CLIP_STORES: readonly ClipStoreName[] = [
  CLIP_STORE.notes,
  CLIP_STORE.screenshots,
  CLIP_STORE.summaries,
  CLIP_STORE.keypoints,
];

/** Stores whose items have their own `clientId` (summaries and key points are
 * identified by their content instead, as on the server). */
export const ITEM_STORES: readonly ClipStoreName[] = [CLIP_STORE.notes, CLIP_STORE.screenshots];
export const INSIGHT_STORES: readonly ClipStoreName[] = [CLIP_STORE.summaries, CLIP_STORE.keypoints];

export const CLIP_INDEX = {
  /** `[platform, contentId]`: everything for one video. Unique for insights. */
  byContent: 'byContent',
  /** `clientId` (unique): the cross-device identity used by sync. */
  byClientId: 'byClientId',
  /** `[syncStatus, createdAt]`: retention (expired `local` rows) and the outbox. */
  bySyncStatus: 'bySyncStatus',
  /** `lastAccessedAt`: cache eviction. */
  byLastAccessedAt: 'byLastAccessedAt',
  /** `legacyKey` (unique, sparse): idempotent migration from the old database. */
  byLegacyKey: 'byLegacyKey',
  /** `lastOpenedAt` on `contentAccess`: cache eviction by content. */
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
    // Auto-increment keys keep creation order, which the panel's ids rely on.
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

/** Open (and on first use create) `ClipInsightsDB`. The connection is shared. */
export function openClipDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(CLIP_DB_NAME, CLIP_DB_VERSION);
    request.onupgradeneeded = () => createStores(request.result);
    request.onsuccess = () => {
      const db = request.result;
      // A future version opened in another context asks us to step aside;
      // closing lets its upgrade run, and the next call reopens.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    // No onblocked handler: older connections close themselves on versionchange
    // (above), and a request still waiting surfaces as a frame request timeout.
    request.onerror = () => reject(request.error);
  });
  // Don't cache a failure: the next call should try again.
  dbPromise = opening.catch((error: unknown) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

/** Promise wrapper around a single IDBRequest. */
export function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Run `fn` within one transaction and resolve with its result once the
 * transaction has committed, so a caller never reports a write that was rolled back.
 */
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
    // Roll back and surface the original failure, not the abort it causes.
    try {
      tx.abort();
    } catch {
      // Already finished or aborted.
    }
    done.catch(() => {});
    throw error;
  }
}

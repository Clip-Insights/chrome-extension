import { ALL_CLIP_STORES, CLIP_INDEX, type ClipStoreName, withClipStore } from './clipDb';

export const RETENTION_MS = 5 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
/** `chrome.storage.local` key holding the epoch ms of the last purge. */
export const LAST_PURGE_KEY = 'clipinsights_lastPurgeAt';

export type RetentionCounts = Record<ClipStoreName, number>;

/** Bounds of the `bySyncStatus` index (`[syncStatus, createdAt]`) for a purge. */
export interface PurgeRange {
  lower: [string, number];
  upper: [string, number];
  /** The cutoff itself is still fresh. */
  upperOpen: true;
}

/**
 * The records a purge deletes: `local` ones created before `cutoff`. Nothing
 * else is in range, so `pending`, `synced` and `error` records (a paid user's
 * work, or deletes not yet sent) are never touched.
 */
export function purgeRange(cutoff: number): PurgeRange {
  return { lower: ['local', -Infinity], upper: ['local', cutoff], upperOpen: true };
}

/**
 * Delete expired `local` records from one store. It walks a key cursor over
 * the `bySyncStatus` index range, so it reads neither the records it keeps nor
 * the values (screenshot Blobs) of the ones it deletes.
 */
function purgeStore(name: ClipStoreName, cutoff: number): Promise<number> {
  const { lower, upper, upperOpen } = purgeRange(cutoff);
  return withClipStore(
    name,
    'readwrite',
    (tx) =>
      new Promise<number>((resolve, reject) => {
        const store = tx.objectStore(name);
        const request = store.index(CLIP_INDEX.bySyncStatus).openKeyCursor(IDBKeyRange.bound(lower, upper, false, upperOpen));
        let deleted = 0;
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve(deleted);
          store.delete(cursor.primaryKey);
          deleted += 1;
          cursor.continue();
        };
      }),
  );
}

/**
 * Delete `local` records older than `thresholdMs` (default 5 days) across all
 * stores. Each store is purged in its own transaction so a long screenshot purge
 * never blocks note reads and writes.
 */
export async function purgeOldRecords(thresholdMs: number = RETENTION_MS, now: number = Date.now()): Promise<RetentionCounts> {
  const cutoff = now - thresholdMs;
  const counts = await Promise.all(ALL_CLIP_STORES.map((name) => purgeStore(name, cutoff)));
  return Object.fromEntries(ALL_CLIP_STORES.map((name, i) => [name, counts[i]])) as RetentionCounts;
}

/**
 * Whether a purge is due, given the stored time of the last one. A missing or
 * corrupt value, or a last-run time in the future (clock moved back), counts as due.
 */
export function isPurgeDue(lastPurgeAt: unknown, now: number): boolean {
  const last = typeof lastPurgeAt === 'string' && lastPurgeAt !== '' ? Number(lastPurgeAt) : lastPurgeAt;
  if (typeof last !== 'number' || !Number.isFinite(last) || last > now) return true;
  return now - last >= ONE_DAY_MS;
}

/**
 * Purge if a day has passed since the last purge. Runs in the storage frame,
 * which can read `chrome.storage.local`. Returns null when not due.
 */
export async function purgeIfDue(now: number = Date.now()): Promise<RetentionCounts | null> {
  const stored = await chrome.storage.local.get(LAST_PURGE_KEY);
  if (!isPurgeDue(stored[LAST_PURGE_KEY], now)) return null;
  const counts = await purgeOldRecords(RETENTION_MS, now);
  await chrome.storage.local.set({ [LAST_PURGE_KEY]: Date.now() });
  return counts;
}

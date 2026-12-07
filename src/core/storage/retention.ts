import { STORE, type StoreName, withStore } from './db';

const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const LAST_PURGE_KEY = 'clipinsights_lastPurgeAt';

export type RetentionCounts = Record<StoreName, number>;

/**
 * Delete expired records from one store, oldest first.
 *
 * Keys are auto-incrementing and `createdAt` is stamped at insert, so primary-key
 * order is creation order: walking a cursor from the lowest key and stopping at
 * the first record that is still fresh touches only the expired rows plus one.
 * The old implementation called `getAll()` on every store, which loaded every
 * screenshot from every video into memory on each panel mount.
 *
 * If the system clock was moved backwards, a later record can carry an earlier
 * `createdAt`; it is then purged on a later run, never early.
 */
function purgeStore(name: StoreName, cutoff: number): Promise<number> {
  return withStore(
    name,
    'readwrite',
    (tx) =>
      new Promise<number>((resolve, reject) => {
        let deleted = 0;
        const request = tx.objectStore(name).openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve(deleted);
          const { createdAt } = cursor.value as { createdAt?: unknown };
          if (typeof createdAt === 'number') {
            if (createdAt >= cutoff) return resolve(deleted);
            cursor.delete();
            deleted += 1;
          }
          cursor.continue();
        };
      }),
  );
}

/**
 * Delete records older than `thresholdMs` across all stores (default 5 days).
 * Returns how many records were removed per store. Each store is purged in its
 * own transaction so a long screenshot purge never blocks note reads/writes.
 */
export async function purgeOldRecords(
  thresholdMs: number = FIVE_DAYS_MS,
  now: number = Date.now(),
): Promise<RetentionCounts> {
  const cutoff = now - thresholdMs;
  const stores: StoreName[] = [STORE.textNotes, STORE.screenshots, STORE.summaries, STORE.keypoints];
  const counts = await Promise.all(stores.map((name) => purgeStore(name, cutoff)));
  return Object.fromEntries(stores.map((name, i) => [name, counts[i]])) as RetentionCounts;
}

/**
 * Whether a purge is due, given the stored time of the last one. A missing or
 * corrupt value, or a last-run time in the future (clock moved back), counts as due.
 */
export function isPurgeDue(lastPurgeAt: string | null, now: number): boolean {
  const last = Number(lastPurgeAt);
  if (!lastPurgeAt || !Number.isFinite(last) || last > now) return true;
  return now - last >= ONE_DAY_MS;
}

/**
 * Run `purgeOldRecords` at most once per day, when the browser is idle.
 * Records expire on a day scale, so purging on every panel mount (every video)
 * only added work to the moment the user is waiting for the panel.
 */
export function schedulePurge(now: number = Date.now()): void {
  if (!isPurgeDue(localStorage.getItem(LAST_PURGE_KEY), now)) return;
  const run = () => {
    purgeOldRecords()
      .then(() => localStorage.setItem(LAST_PURGE_KEY, String(Date.now())))
      .catch((error) => console.error('Retention purge failed', error));
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 10_000 });
  else setTimeout(run, 2_000);
}

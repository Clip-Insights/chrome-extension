import { LEGACY_DB_NAME, type LegacyRow, type LegacyStoreName } from './types';

/**
 * Read and delete access to `YouTubeNotesDatabase` in the youtube.com origin,
 * for migration only. Its schema is frozen (docs/adr/0001-indexeddb-schema-compatibility.md):
 * this module never creates, upgrades or changes the version of it.
 */

/**
 * Open the old database if it exists, or resolve null. It is opened without a
 * version, so an existing database is never upgraded; if it does not exist the
 * creation is aborted, so no empty database is left behind.
 */
export function openLegacyDbIfExists(): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    let creating = false;
    const request = indexedDB.open(LEGACY_DB_NAME);
    request.onupgradeneeded = () => {
      creating = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => {
      if (!creating) return resolve(request.result);
      request.result.close();
      resolve(null);
    };
    request.onerror = (event) => {
      if (!creating) return reject(request.error);
      // The abort we asked for: there is nothing to migrate.
      event.preventDefault();
      resolve(null);
    };
  });
}

function run<T>(db: IDBDatabase, store: LegacyStoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(request ? request.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

/** Up to `count` rows in key (creation) order, with keys in `range`. */
export async function readLegacyBatch(
  db: IDBDatabase,
  store: LegacyStoreName,
  range: IDBKeyRange,
  count: number,
): Promise<LegacyRow[]> {
  const rows = await run(db, store, 'readonly', (s) => s.getAll(range, count) as IDBRequest<LegacyRow[]>);
  return rows ?? [];
}

/** Delete rows by key, all in one transaction. */
export async function deleteLegacyRows(db: IDBDatabase, store: LegacyStoreName, ids: readonly number[]): Promise<void> {
  await run(db, store, 'readwrite', (s) => {
    for (const id of ids) s.delete(id);
  });
}

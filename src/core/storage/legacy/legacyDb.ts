import { LEGACY_DB_NAME, type LegacyRow, type LegacyStoreName } from './types';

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

export async function readLegacyBatch(
  db: IDBDatabase,
  store: LegacyStoreName,
  range: IDBKeyRange,
  count: number,
): Promise<LegacyRow[]> {
  const rows = await run(db, store, 'readonly', (s) => s.getAll(range, count) as IDBRequest<LegacyRow[]>);
  return rows ?? [];
}

export async function deleteLegacyRows(db: IDBDatabase, store: LegacyStoreName, ids: readonly number[]): Promise<void> {
  await run(db, store, 'readwrite', (s) => {
    for (const id of ids) s.delete(id);
  });
}

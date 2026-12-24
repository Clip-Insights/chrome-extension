import { callStorage } from '../frameClient';
import type { ImportRecord } from '../localStore';
import { deleteLegacyRows, openLegacyDbIfExists, readLegacyBatch } from './legacyDb';
import { mapLegacyRow, type MapContext, type MigratedImage, TARGET_STORE, dataUrlToBlob } from './mapping';
import { ALL_LEGACY_STORES, type LegacyRow, type LegacyStoreName } from './types';

const BATCH_SIZE = 25;
const IMPORT_TIMEOUT_MS = 60_000;
const LOCK_NAME = 'clipinsights-legacy-migration';
const MIGRATION_MARK_PREFIX = 'clipinsights_migratedThrough_';

export interface MigrationCounts {
  copied: number;
  skipped: number;
  unusable: number;
}

const markKey = (store: LegacyStoreName) => `${MIGRATION_MARK_PREFIX}${store}`;

async function readMark(store: LegacyStoreName): Promise<number> {
  const stored = await chrome.storage.local.get(markKey(store));
  const value = stored[markKey(store)];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

async function raiseMark(store: LegacyStoreName, id: number): Promise<void> {
  if ((await readMark(store)) < id) await chrome.storage.local.set({ [markKey(store)]: id });
}

async function imageOf(row: LegacyRow): Promise<MigratedImage | undefined> {
  if (row.blob instanceof Blob) return { blob: row.blob };
  if (typeof row.url !== 'string') return undefined;
  const blob = dataUrlToBlob(row.url);
  if (!blob) return undefined;
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return { blob, ...size };
  } catch {
    return undefined;
  }
}

async function copyRange(
  db: IDBDatabase,
  store: LegacyStoreName,
  ctx: MapContext,
  counts: MigrationCounts,
  bounds: { after: number; through?: number; advanceMark: boolean },
): Promise<void> {
  let after = bounds.after;
  for (;;) {
    const range =
      bounds.through === undefined
        ? IDBKeyRange.lowerBound(after, true)
        : after < bounds.through
          ? IDBKeyRange.bound(after, bounds.through, true, false)
          : null;
    if (!range) return;
    const rows = await readLegacyBatch(db, store, range, BATCH_SIZE);
    if (rows.length === 0) return;

    const records: ImportRecord[] = [];
    const copiedIds: number[] = [];
    for (const row of rows) {
      const image = store === 'screenshots' ? await imageOf(row) : undefined;
      const record = mapLegacyRow(store, row, ctx, image);
      if (record) {
        records.push(record);
        copiedIds.push(row.id);
      } else {
        counts.unusable += 1;
      }
    }

    if (records.length > 0) {
      const result = await callStorage('importRecords', { store: TARGET_STORE[store], records }, IMPORT_TIMEOUT_MS);
      counts.copied += result.added;
      counts.skipped += result.skipped;
    }
    after = rows[rows.length - 1].id;
    if (bounds.advanceMark) await raiseMark(store, after);
    if (copiedIds.length > 0) await deleteLegacyRows(db, store, copiedIds);
  }
}

async function migrateAll(platform: string): Promise<MigrationCounts> {
  const counts: MigrationCounts = { copied: 0, skipped: 0, unusable: 0 };
  const db = await openLegacyDbIfExists();
  if (!db) return counts;
  try {
    const ctx: MapContext = { platform, now: Date.now(), newClientId: () => crypto.randomUUID() };
    for (const store of ALL_LEGACY_STORES) {
      if (!db.objectStoreNames.contains(store)) continue;
      const mark = await readMark(store);
      if (mark > 0) await copyRange(db, store, ctx, counts, { after: 0, through: mark, advanceMark: false });
      await copyRange(db, store, ctx, counts, { after: mark, advanceMark: true });
    }
  } finally {
    db.close();
  }
  return counts;
}

export async function migrateLegacyData(platform: string): Promise<MigrationCounts> {
  return await navigator.locks.request(LOCK_NAME, () => migrateAll(platform));
}

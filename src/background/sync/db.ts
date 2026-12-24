import {
  ALL_CLIP_STORES,
  CLIP_INDEX,
  CLIP_STORE,
  type ClipStoreName,
  CONTENT_ACCESS_STORE,
  INSIGHT_STORES,
  promisifyRequest,
  type StoreName,
  withClipStore,
} from '@/core/storage/clipDb';
import { type ContentRef, contentKey } from '@/core/storage/recordRules';
import type { NoteRecord, ScreenshotRecord, SyncStatus } from '@/core/types';
import type { ServerItem } from './api';
import {
  type AnyRecord,
  decideApply,
  type InsightRecord,
  insightFromServer,
  isEvictable,
  noteFromServer,
  releasedStatus,
  screenshotFromServer,
} from './rules';

interface ContentAccess {
  platform: string;
  contentId: string;
  lastOpenedAt?: number;
  evicted: boolean;
}

const STORE_FOR_TYPE: Record<ServerItem['type'], ClipStoreName> = {
  note: CLIP_STORE.notes,
  screenshot: CLIP_STORE.screenshots,
  summary: CLIP_STORE.summaries,
  keypoints: CLIP_STORE.keypoints,
};

export const KIND_FOR_INSIGHT_STORE = { [CLIP_STORE.summaries]: 'summary', [CLIP_STORE.keypoints]: 'keypoints' } as const;

const ALL_STORES: StoreName[] = [...ALL_CLIP_STORES, CONTENT_ACCESS_STORE];

function statusRange(status: SyncStatus): IDBKeyRange {
  return IDBKeyRange.bound([status, -Infinity], [status, Infinity]);
}

export function listByStatus<T extends AnyRecord>(store: ClipStoreName, status: SyncStatus): Promise<T[]> {
  return withClipStore(store, 'readonly', (tx) =>
    promisifyRequest(tx.objectStore(store).index(CLIP_INDEX.bySyncStatus).getAll(statusRange(status)) as IDBRequest<T[]>),
  );
}

export function settle<T extends AnyRecord>(store: ClipStoreName, id: number, sentUpdatedAt: number, change: (record: T) => T | 'remove'): Promise<boolean> {
  return withClipStore(store, 'readwrite', async (tx) => {
    const os = tx.objectStore(store);
    const record = await promisifyRequest(os.get(id) as IDBRequest<T | undefined>);
    if (!record || record.updatedAt !== sentUpdatedAt) return false;
    const next = change(record);
    if (next === 'remove') os.delete(id);
    else os.put(next);
    return true;
  });
}

export function serverCopy(item: ServerItem, local: AnyRecord, now: number): AnyRecord {
  switch (item.type) {
    case 'note':
      return noteFromServer(item, now, local as NoteRecord);
    case 'screenshot':
      return screenshotFromServer(item, now, local as ScreenshotRecord);
    default:
      return insightFromServer(item, now, local as InsightRecord);
  }
}

async function findLocal(tx: IDBTransaction, item: ServerItem): Promise<AnyRecord | undefined> {
  const store = tx.objectStore(STORE_FOR_TYPE[item.type]);
  if (item.client_id === null) {
    return promisifyRequest(store.index(CLIP_INDEX.byContent).get(contentKey({ platform: item.platform, contentId: item.content_id })) as IDBRequest<AnyRecord | undefined>);
  }
  return promisifyRequest(store.index(CLIP_INDEX.byClientId).get(item.client_id) as IDBRequest<AnyRecord | undefined>);
}

interface ApplyResult {
  changed: Set<string>;
  imageUrls: Map<string, string>;
}

const refKey = (ref: ContentRef): string => `${ref.platform}\n${ref.contentId}`;

export function applyServerItems(items: readonly ServerItem[], now: number, resident?: boolean): Promise<ApplyResult> {
  const result: ApplyResult = { changed: new Set(), imageUrls: new Map() };
  if (items.length === 0) return Promise.resolve(result);
  return withClipStore(ALL_STORES, 'readwrite', async (tx) => {
    const access = tx.objectStore(CONTENT_ACCESS_STORE);
    const residency = new Map<string, boolean>();
    const isResident = async (ref: ContentRef): Promise<boolean> => {
      if (resident !== undefined) return resident;
      const key = refKey(ref);
      if (!residency.has(key)) {
        const row = await promisifyRequest(access.get(contentKey(ref)) as IDBRequest<ContentAccess | undefined>);
        residency.set(key, row !== undefined && !row.evicted);
      }
      return residency.get(key) as boolean;
    };
    for (const item of items) {
      if (item.type === 'screenshot' && item.status !== 'committed' && !item.deleted) continue;
      const ref = { platform: item.platform, contentId: item.content_id };
      const store = tx.objectStore(STORE_FOR_TYPE[item.type]);
      const local = await findLocal(tx, item);
      const decision = decideApply(local, item, await isResident(ref));
      if (item.type === 'screenshot' && item.image_url) result.imageUrls.set(item.client_id, item.image_url);
      switch (decision) {
        case 'insert':
        case 'replace':
          store.put(serverCopy(item, local as AnyRecord, now));
          result.changed.add(refKey(ref));
          break;
        case 'remove':
          if (local?.id !== undefined) store.delete(local.id);
          result.changed.add(refKey(ref));
          break;
        case 'defer': {
          const row = await promisifyRequest(access.get(contentKey(ref)) as IDBRequest<ContentAccess | undefined>);
          if (!row?.evicted) access.put({ ...(row ?? { platform: ref.platform, contentId: ref.contentId }), evicted: true });
          residency.set(refKey(ref), false);
          break;
        }
        case 'keep':
        case 'skip':
          break;
      }
    }
    return result;
  });
}

function syncedSnapshotKey(store: ClipStoreName, id: number, updatedAt: number): string {
  return `${store}:${id}:${updatedAt}`;
}

export function snapshotSyncedKeys(ref: ContentRef): Promise<Set<string>> {
  return withClipStore(ALL_CLIP_STORES, 'readonly', async (tx) => {
    const keys = new Set<string>();
    for (const name of ALL_CLIP_STORES) {
      const store = tx.objectStore(name);
      const records = await promisifyRequest(store.index(CLIP_INDEX.byContent).getAll(contentKey(ref)) as IDBRequest<AnyRecord[]>);
      for (const record of records) {
        if (record.syncStatus !== 'synced' || record.deleted || record.id === undefined) continue;
        keys.add(syncedSnapshotKey(name, record.id, record.updatedAt));
      }
    }
    return keys;
  });
}

export function removeMissingSynced(
  ref: ContentRef,
  live: readonly ServerItem[],
  eligibleKeys: ReadonlySet<string>,
): Promise<boolean> {
  const clientIds = new Set(live.map((i) => i.client_id).filter((id): id is string => id !== null));
  const kinds = new Set(live.filter((i) => i.client_id === null).map((i) => i.type));
  return withClipStore(ALL_CLIP_STORES, 'readwrite', async (tx) => {
    let removed = false;
    for (const name of ALL_CLIP_STORES) {
      const store = tx.objectStore(name);
      const records = await promisifyRequest(store.index(CLIP_INDEX.byContent).getAll(contentKey(ref)) as IDBRequest<AnyRecord[]>);
      for (const record of records) {
        if (record.syncStatus !== 'synced' || record.deleted || record.id === undefined) continue;
        if (!eligibleKeys.has(syncedSnapshotKey(name, record.id, record.updatedAt))) continue;
        const kept = INSIGHT_STORES.includes(name)
          ? kinds.has(KIND_FOR_INSIGHT_STORE[name as keyof typeof KIND_FOR_INSIGHT_STORE])
          : clientIds.has((record as NoteRecord).clientId);
        if (!kept) {
          store.delete(record.id);
          removed = true;
        }
      }
    }
    return removed;
  });
}

export function removeUnseenSynced(seen: readonly ServerItem[]): Promise<number> {
  const live = seen.filter((i) => !i.deleted);
  const clientIds = new Set(live.map((i) => i.client_id).filter((id): id is string => id !== null));
  const insights = new Set(live.filter((i) => i.client_id === null).map((i) => `${i.type}
${refKey({ platform: i.platform, contentId: i.content_id })}`));
  return rewriteByStatus(['synced'], (r) => {
    if (r.deleted) return null;
    if ('clientId' in r) return clientIds.has(r.clientId) ? null : 'remove';
    return null;
  }).then(async (count) => count + (await removeUnseenInsights(insights)));
}

function removeUnseenInsights(seen: Set<string>): Promise<number> {
  return Promise.all(
    INSIGHT_STORES.map((name) =>
      withClipStore(name, 'readwrite', async (tx) => {
        const store = tx.objectStore(name);
        const kind = KIND_FOR_INSIGHT_STORE[name as keyof typeof KIND_FOR_INSIGHT_STORE];
        const records = await promisifyRequest(store.index(CLIP_INDEX.bySyncStatus).getAll(statusRange('synced')) as IDBRequest<AnyRecord[]>);
        let count = 0;
        for (const record of records) {
          if (record.deleted || record.id === undefined || seen.has(`${kind}
${refKey(record)}`)) continue;
          store.delete(record.id);
          count += 1;
        }
        return count;
      }),
    ),
  ).then((counts) => counts.reduce((a, b) => a + b, 0));
}

export function getAccess(ref: ContentRef): Promise<ContentAccess | undefined> {
  return withClipStore(CONTENT_ACCESS_STORE, 'readonly', (tx) =>
    promisifyRequest(tx.objectStore(CONTENT_ACCESS_STORE).get(contentKey(ref)) as IDBRequest<ContentAccess | undefined>),
  );
}

export function putAccess(row: ContentAccess): Promise<void> {
  return withClipStore(CONTENT_ACCESS_STORE, 'readwrite', (tx) => {
    tx.objectStore(CONTENT_ACCESS_STORE).put(row);
  });
}

export async function screenshotsWithoutImage(ref: ContentRef): Promise<ScreenshotRecord[]> {
  const records = await withClipStore(CLIP_STORE.screenshots, 'readonly', (tx) =>
    promisifyRequest(tx.objectStore(CLIP_STORE.screenshots).index(CLIP_INDEX.byContent).getAll(contentKey(ref)) as IDBRequest<ScreenshotRecord[]>),
  );
  return records.filter((r) => !r.deleted && !r.blob && !r.url && r.syncStatus === 'synced');
}

export function storeScreenshotImage(clientId: string, blob: Blob): Promise<boolean> {
  return withClipStore(CLIP_STORE.screenshots, 'readwrite', async (tx) => {
    const store = tx.objectStore(CLIP_STORE.screenshots);
    const record = await promisifyRequest(store.index(CLIP_INDEX.byClientId).get(clientId) as IDBRequest<ScreenshotRecord | undefined>);
    if (!record || record.deleted || record.blob) return false;
    store.put({ ...record, blob, blobEvicted: false });
    return true;
  });
}

function rewriteByStatus(statuses: readonly SyncStatus[], change: (record: AnyRecord) => AnyRecord | 'remove' | null): Promise<number> {
  return Promise.all(
    ALL_CLIP_STORES.map((name) =>
      withClipStore(name, 'readwrite', async (tx) => {
        const store = tx.objectStore(name);
        let count = 0;
        for (const status of statuses) {
          const records = await promisifyRequest(store.index(CLIP_INDEX.bySyncStatus).getAll(statusRange(status)) as IDBRequest<AnyRecord[]>);
          for (const record of records) {
            const next = change(record);
            if (next === null || record.id === undefined) continue;
            if (next === 'remove') store.delete(record.id);
            else store.put(next);
            count += 1;
          }
        }
        return count;
      }),
    ),
  ).then((counts) => counts.reduce((a, b) => a + b, 0));
}

export const queueLocalRecords = (): Promise<number> =>
  rewriteByStatus(['local'], (r) => ({ ...r, syncStatus: 'pending' }));

export const releaseToLocal = (): Promise<number> =>
  rewriteByStatus(['pending', 'synced', 'error'], (r) => {
    const status = releasedStatus(r);
    if (status === 'remove') return 'remove';
    const next = { ...r, syncStatus: status };
    delete next.syncError;
    return next;
  });

export const dropPreviousAccount = (): Promise<number> =>
  rewriteByStatus(['pending', 'synced', 'error'], (r) => (r.syncStatus === 'synced' || r.deleted ? 'remove' : null));

export const retryErrors = (): Promise<number> =>
  rewriteByStatus(['error'], (r) => {
    const next = { ...r, syncStatus: 'pending' as const };
    delete next.syncError;
    return next;
  });

export async function evictStale(now: number): Promise<number> {
  const contents = new Map<string, ContentRef>();
  await withClipStore(ALL_CLIP_STORES, 'readonly', async (tx) => {
    for (const name of ALL_CLIP_STORES) {
      const records = await promisifyRequest(
        tx.objectStore(name).index(CLIP_INDEX.bySyncStatus).getAll(statusRange('synced')) as IDBRequest<AnyRecord[]>,
      );
      for (const record of records) contents.set(refKey(record), { platform: record.platform, contentId: record.contentId });
    }
  });
  let evicted = 0;
  for (const ref of contents.values()) {
    const access = await getAccess(ref);
    if (!isEvictable(access?.lastOpenedAt, now)) continue;
    evicted += await withClipStore(ALL_STORES, 'readwrite', async (tx) => {
      let count = 0;
      for (const name of ALL_CLIP_STORES) {
        const store = tx.objectStore(name);
        const records = await promisifyRequest(store.index(CLIP_INDEX.byContent).getAll(contentKey(ref)) as IDBRequest<AnyRecord[]>);
        for (const record of records) {
          if (record.syncStatus === 'synced' && record.id !== undefined) {
            store.delete(record.id);
            count += 1;
          }
        }
      }
      const accessStore = tx.objectStore(CONTENT_ACCESS_STORE);
      const row = await promisifyRequest(accessStore.get(contentKey(ref)) as IDBRequest<ContentAccess | undefined>);
      accessStore.put({ ...(row ?? { platform: ref.platform, contentId: ref.contentId }), evicted: true });
      return count;
    });
  }
  return evicted;
}

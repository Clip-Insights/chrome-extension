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

/**
 * `ClipInsightsDB` operations the sync engine needs, run by the service worker
 * on the same database the panel writes through the storage frame.
 */

export interface ContentAccess {
  platform: string;
  contentId: string;
  /** Epoch ms the panel last opened this content on this device. */
  lastOpenedAt?: number;
  /** Synced records may be missing locally; fetch `content/` when opened. */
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

/** All records of `store` with the given sync status. */
export function listByStatus<T extends AnyRecord>(store: ClipStoreName, status: SyncStatus): Promise<T[]> {
  return withClipStore(store, 'readonly', (tx) =>
    promisifyRequest(tx.objectStore(store).index(CLIP_INDEX.bySyncStatus).getAll(statusRange(status)) as IDBRequest<T[]>),
  );
}

/**
 * Change a record the outbox sent, but only if the user has not changed it
 * since (its `updatedAt` is still the one sent); otherwise it stays pending
 * and goes out again on the next run. Returns whether it was applied.
 */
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

/** Replace a settled record with the server's copy (a `stale` push result). */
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

export interface ApplyResult {
  /** Content keys (`platform\ncontentId`) whose local records changed. */
  changed: Set<string>;
  /** Image URLs that came with screenshot items, by client id. */
  imageUrls: Map<string, string>;
}

export const refKey = (ref: ContentRef): string => `${ref.platform}\n${ref.contentId}`;

/**
 * Apply server items by last-write-wins in one transaction. With `resident`
 * set, every item's content counts as held locally (re-hydrating an opened
 * content); otherwise items for content not held here are deferred, and that
 * content is marked evicted so opening it fetches everything.
 */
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

/**
 * Snapshot the live `synced` records currently stored for `ref`, keyed by
 * `(store, id, updatedAt)`. Pass this to `removeMissingSynced` after
 * `fetchContent()` so records that transitioned from `pending` to `synced`
 * (or were edited and re-synced) while `content/` was in flight are never
 * mistaken for server-deleted rows.
 */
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

/**
 * After a full `content/` fetch: delete local `synced` records of this content
 * the server no longer has (deleted elsewhere, tombstone since purged).
 * `eligibleKeys` is required and must come from `snapshotSyncedKeys` taken
 * before the fetch: only records that were already `synced` at that exact
 * `updatedAt` are eligible for removal. Without it, a note that settled from
 * `pending` to `synced` during an in-flight push would look server-deleted and
 * be removed, so there is deliberately no way to omit it.
 */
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

/**
 * After a full pull: delete local `synced` records the server did not list
 * (deleted there while our cursor was too old to hear about it).
 */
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

// --- Content access ----------------------------------------------------------------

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

// --- Screenshots -------------------------------------------------------------------

/** Synced screenshots of a content item whose image is not stored locally. */
export async function screenshotsWithoutImage(ref: ContentRef): Promise<ScreenshotRecord[]> {
  const records = await withClipStore(CLIP_STORE.screenshots, 'readonly', (tx) =>
    promisifyRequest(tx.objectStore(CLIP_STORE.screenshots).index(CLIP_INDEX.byContent).getAll(contentKey(ref)) as IDBRequest<ScreenshotRecord[]>),
  );
  return records.filter((r) => !r.deleted && !r.blob && !r.url && r.syncStatus === 'synced');
}

/** Store a downloaded image, if the screenshot is still there and still has none. */
export function storeScreenshotImage(clientId: string, blob: Blob): Promise<boolean> {
  return withClipStore(CLIP_STORE.screenshots, 'readwrite', async (tx) => {
    const store = tx.objectStore(CLIP_STORE.screenshots);
    const record = await promisifyRequest(store.index(CLIP_INDEX.byClientId).get(clientId) as IDBRequest<ScreenshotRecord | undefined>);
    if (!record || record.deleted || record.blob) return false;
    store.put({ ...record, blob, blobEvicted: false });
    return true;
  });
}

// --- Mode transitions -----------------------------------------------------------------

/** Rewrite every record with one of `statuses`, in one transaction per store. */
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

/** Sync turned on: queue every `local` record for upload. */
export const queueLocalRecords = (): Promise<number> =>
  rewriteByStatus(['local'], (r) => ({ ...r, syncStatus: 'pending' }));

/** Sync is gone: everything becomes a `local` record under free retention; unsent deletes are applied. */
export const releaseToLocal = (): Promise<number> =>
  rewriteByStatus(['pending', 'synced', 'error'], (r) => {
    const status = releasedStatus(r);
    if (status === 'remove') return 'remove';
    const next = { ...r, syncStatus: status };
    delete next.syncError;
    return next;
  });

/** Another account signed in: the previous account's synced copies and unsent deletes leave this browser. */
export const dropPreviousAccount = (): Promise<number> =>
  rewriteByStatus(['pending', 'synced', 'error'], (r) => (r.syncStatus === 'synced' || r.deleted ? 'remove' : null));

/** Give `error` records another try (daily, or after an upgrade). */
export const retryErrors = (): Promise<number> =>
  rewriteByStatus(['error'], (r) => {
    const next = { ...r, syncStatus: 'pending' as const };
    delete next.syncError;
    return next;
  });

// --- Eviction --------------------------------------------------------------------------

/**
 * Drop `synced` records of content not opened on this device for two days.
 * `pending`, `error` and `local` records are never touched. Marks the content
 * evicted so opening it again fetches it from the server.
 */
export async function evictStale(now: number): Promise<number> {
  // Content that has synced records. Reading a screenshot record yields a Blob
  // handle, not its bytes, so this stays cheap.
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

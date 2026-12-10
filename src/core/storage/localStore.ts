import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, TimelineItem } from '@/core/types';
import {
  CLIP_INDEX,
  CLIP_STORE,
  type ClipStoreName,
  INSIGHT_STORES,
  ITEM_STORES,
  promisifyRequest,
  withClipStore,
} from './clipDb';
import { currentSyncMode } from '@/core/sync/state';
import {
  type ContentRef,
  contentKey,
  deleteAction,
  isLive,
  newSyncFields,
  sortTimeline,
  statusAfterLocalChange,
  statusForNew,
} from './recordRules';

/**
 * Operations on `ClipInsightsDB`. They run in the storage frame on behalf of the
 * panel; the service worker can use them too. Worker-safe: no DOM APIs.
 */

type InsightStore = typeof CLIP_STORE.summaries | typeof CLIP_STORE.keypoints;
type InsightRecord = SummaryRecord | KeypointsRecord;
/** A record ready to import from the old database (see `legacy/mapping.ts`). */
export type ImportRecord = Omit<NoteRecord, 'id'> | Omit<ScreenshotRecord, 'id'> | Omit<InsightRecord, 'id'>;

export interface ImportResult {
  added: number;
  skipped: number;
}

function getAllByContent<T>(store: IDBObjectStore, ref: ContentRef): Promise<T[]> {
  return promisifyRequest(store.index(CLIP_INDEX.byContent).getAll(contentKey(ref)) as IDBRequest<T[]>);
}

/** Apply a user delete to one record already read inside `store`'s transaction. */
function deleteRecord(store: IDBObjectStore, record: NoteRecord | ScreenshotRecord | InsightRecord, now: number): void {
  if (record.id === undefined) return;
  if (deleteAction(record.syncStatus) === 'remove') {
    store.delete(record.id);
    return;
  }
  const tombstone = { ...record, deleted: true, updatedAt: now, syncStatus: 'pending' as const, syncError: undefined };
  // A deleted screenshot's image is never needed again.
  if ('blob' in tombstone) delete tombstone.blob;
  store.put(tombstone);
}

async function deleteById(name: ClipStoreName, id: number): Promise<void> {
  await withClipStore(name, 'readwrite', async (tx) => {
    const store = tx.objectStore(name);
    const record = await promisifyRequest(store.get(id) as IDBRequest<NoteRecord | ScreenshotRecord | undefined>);
    if (record) deleteRecord(store, record, Date.now());
  });
}

async function deleteByContent(names: readonly ClipStoreName[], ref: ContentRef): Promise<void> {
  const now = Date.now();
  await withClipStore(names, 'readwrite', async (tx) => {
    for (const name of names) {
      const store = tx.objectStore(name);
      const records = await getAllByContent<NoteRecord | ScreenshotRecord | InsightRecord>(store, ref);
      for (const record of records) deleteRecord(store, record, now);
    }
  });
}

// --- Notes ---------------------------------------------------------------

export async function saveNote(ref: ContentRef, text: string, videoTimestamp: number): Promise<NoteRecord> {
  const mode = await currentSyncMode();
  const entry: NoteRecord = {
    ...newSyncFields(ref, Date.now(), statusForNew(mode)),
    clientId: crypto.randomUUID(),
    text,
    videoTimestamp: Number(videoTimestamp),
  };
  return withClipStore(CLIP_STORE.notes, 'readwrite', async (tx) => {
    const id = await promisifyRequest(tx.objectStore(CLIP_STORE.notes).add(entry) as IDBRequest<number>);
    return { ...entry, id };
  });
}

export async function updateNoteText(id: number, text: string): Promise<void> {
  const mode = await currentSyncMode();
  return withClipStore(CLIP_STORE.notes, 'readwrite', async (tx) => {
    const store = tx.objectStore(CLIP_STORE.notes);
    const existing = await promisifyRequest(store.get(id) as IDBRequest<NoteRecord | undefined>);
    if (!existing || !isLive(existing)) throw new Error(`Note ${id} not found`);
    store.put({ ...existing, text, updatedAt: Date.now(), syncStatus: statusAfterLocalChange(existing.syncStatus, mode), syncError: undefined });
  });
}

export const deleteNote = (id: number): Promise<void> => deleteById(CLIP_STORE.notes, id);

// --- Screenshots ---------------------------------------------------------

export interface ScreenshotInput {
  blob: Blob;
  width: number;
  height: number;
}

export async function saveScreenshot(ref: ContentRef, shot: ScreenshotInput, videoTimestamp: number): Promise<ScreenshotRecord> {
  const mode = await currentSyncMode();
  const entry: ScreenshotRecord = {
    ...newSyncFields(ref, Date.now(), statusForNew(mode)),
    clientId: crypto.randomUUID(),
    blob: shot.blob,
    width: shot.width,
    height: shot.height,
    blobEvicted: false,
    videoTimestamp: Number(videoTimestamp),
  };
  return withClipStore(CLIP_STORE.screenshots, 'readwrite', async (tx) => {
    const id = await promisifyRequest(tx.objectStore(CLIP_STORE.screenshots).add(entry) as IDBRequest<number>);
    return { ...entry, id };
  });
}

export const deleteScreenshot = (id: number): Promise<void> => deleteById(CLIP_STORE.screenshots, id);

// --- Timeline --------------------------------------------------------------

/** Live notes and screenshots for a content item, in video order. */
export function getTimeline(ref: ContentRef): Promise<TimelineItem[]> {
  return withClipStore(ITEM_STORES, 'readonly', async (tx) => {
    const [notes, shots] = await Promise.all([
      getAllByContent<NoteRecord>(tx.objectStore(CLIP_STORE.notes), ref),
      getAllByContent<ScreenshotRecord>(tx.objectStore(CLIP_STORE.screenshots), ref),
    ]);
    return sortTimeline([
      ...notes.filter(isLive).map((data): TimelineItem => ({ type: 'note', data })),
      ...shots.filter(isLive).map((data): TimelineItem => ({ type: 'screenshot', data })),
    ]);
  });
}

/** Delete every record (notes, screenshots, summary, key points) for a content item. */
export const deleteAllForContent = (ref: ContentRef): Promise<void> => deleteByContent([...ITEM_STORES, ...INSIGHT_STORES], ref);

// --- Summary / Key points ------------------------------------------------

/** Store the summary or key points for a content item, replacing any earlier one. */
export async function saveInsight(name: InsightStore, ref: ContentRef, text: string): Promise<void> {
  const mode = await currentSyncMode();
  return withClipStore(name, 'readwrite', async (tx) => {
    const store = tx.objectStore(name);
    const existing = await promisifyRequest(
      store.index(CLIP_INDEX.byContent).get(contentKey(ref)) as IDBRequest<InsightRecord | undefined>,
    );
    const now = Date.now();
    const syncStatus = existing ? statusAfterLocalChange(existing.syncStatus, mode) : statusForNew(mode);
    const record: InsightRecord = { ...newSyncFields(ref, now, syncStatus), text };
    store.put(existing?.id === undefined ? record : { ...record, id: existing.id });
  });
}

export async function getInsight(name: InsightStore, ref: ContentRef): Promise<InsightRecord | null> {
  const record = await withClipStore(name, 'readonly', (tx) =>
    promisifyRequest(
      tx.objectStore(name).index(CLIP_INDEX.byContent).get(contentKey(ref)) as IDBRequest<InsightRecord | undefined>,
    ),
  );
  return record && isLive(record) ? record : null;
}

/** Delete the cached summary and key points for a content item (regenerate/clear). */
export const deleteInsights = (ref: ContentRef): Promise<void> => deleteByContent(INSIGHT_STORES, ref);

// --- Migration -------------------------------------------------------------

/**
 * Write records copied from `YouTubeNotesDatabase` in one transaction. Safe to
 * repeat: notes and screenshots already copied (same `legacyKey`) are skipped,
 * and a summary or key points record replaces the stored one only if newer.
 * Resolves only after the transaction committed, so the caller may then delete
 * the originals.
 */
export async function importRecords(name: ClipStoreName, records: readonly ImportRecord[]): Promise<ImportResult> {
  // Copied records sync like new ones: a paid user's old notes go up too.
  const syncStatus = statusForNew(await currentSyncMode());
  return withClipStore(name, 'readwrite', async (tx) => {
    const store = tx.objectStore(name);
    const result: ImportResult = { added: 0, skipped: 0 };
    const isInsight = INSIGHT_STORES.includes(name);
    for (const original of records) {
      const record = { ...original, syncStatus };
      if (isInsight) {
        const existing = await promisifyRequest(
          store.index(CLIP_INDEX.byContent).get(contentKey(record)) as IDBRequest<InsightRecord | undefined>,
        );
        if (existing && existing.updatedAt >= record.updatedAt) {
          result.skipped += 1;
          continue;
        }
        store.put(existing?.id === undefined ? record : { ...record, id: existing.id });
      } else {
        const legacyKey = record.legacyKey;
        if (legacyKey === undefined) throw new Error('Imported record has no legacyKey');
        const copied = await promisifyRequest(store.index(CLIP_INDEX.byLegacyKey).getKey(legacyKey));
        if (copied !== undefined) {
          result.skipped += 1;
          continue;
        }
        store.add(record);
      }
      result.added += 1;
    }
    return result;
  });
}

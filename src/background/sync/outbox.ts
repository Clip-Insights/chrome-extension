import { CLIP_STORE, type ClipStoreName, INSIGHT_STORES } from '@/core/storage/clipDb';
import type { SyncMode } from '@/core/sync/state';
import type { NoteRecord, ScreenshotRecord } from '@/core/types';
import { commitUpload, push, type PushItem, putObject, requestUploadUrl, SyncApiError } from './api';
import { KIND_FOR_INSIGHT_STORE, listByStatus, serverCopy, settle } from './db';
import { exclusive } from './lock';
import {
  type AnyRecord,
  chunk,
  type InsightRecord,
  insightPushItem,
  notePushItem,
  pushOutcome,
  SCREENSHOT_ERROR_REASONS,
  screenshotDeleteItem,
  shouldSend,
} from './rules';

/**
 * Drains the outbox: `pending` records go to the server (backend
 * docs/NOTES_SYNC.md, "Phase B: extension", B2). Every step can be repeated
 * safely, so a worker stopped half-way just resumes on the next run.
 */

const PUSH_BATCH = 100;
const UPLOAD_CONCURRENCY = 2;
const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

interface Entry {
  store: ClipStoreName;
  record: AnyRecord;
  item: PushItem;
}

async function pushEntries(entries: Entry[], expectedUserId?: string | null): Promise<void> {
  for (const batch of chunk(entries, PUSH_BATCH)) {
    await exclusive(async () => {
      const { results } = await push(batch.map((e) => e.item), expectedUserId);
      const now = Date.now();
      await Promise.all(
        batch.map(({ store, record }, i) => {
          const result = results[i];
          if (!result || record.id === undefined) return false;
          const outcome = pushOutcome(record.deleted, result);
          return settle<AnyRecord>(store, record.id, record.updatedAt, (current) => {
            switch (outcome.action) {
              case 'synced': {
                const next = { ...current, syncStatus: 'synced' as const };
                delete next.syncError;
                return next;
              }
              case 'remove':
                return 'remove';
              case 'replace':
                return serverCopy(outcome.item, current, now);
              case 'error':
                return { ...current, syncStatus: 'error', syncError: outcome.reason };
              case 'retry':
                return current;
            }
          });
        }),
      );
    });
  }
}

/** Notes, summaries, key points and screenshot deletes, through `push/`. */
async function pushRecords(mode: SyncMode, expectedUserId?: string | null): Promise<void> {
  const entries: Entry[] = [];
  for (const record of await listByStatus<NoteRecord>(CLIP_STORE.notes, 'pending')) {
    if (shouldSend(mode, record)) entries.push({ store: CLIP_STORE.notes, record, item: notePushItem(record) });
  }
  for (const store of INSIGHT_STORES) {
    const kind = KIND_FOR_INSIGHT_STORE[store as keyof typeof KIND_FOR_INSIGHT_STORE];
    for (const record of await listByStatus<InsightRecord>(store, 'pending')) {
      if (shouldSend(mode, record)) entries.push({ store, record, item: insightPushItem(kind, record) });
    }
  }
  for (const record of await listByStatus<ScreenshotRecord>(CLIP_STORE.screenshots, 'pending')) {
    if (record.deleted && shouldSend(mode, record)) entries.push({ store: CLIP_STORE.screenshots, record, item: screenshotDeleteItem(record) });
  }
  await pushEntries(entries, expectedUserId);
}

async function imageOf(record: ScreenshotRecord): Promise<Blob | null> {
  if (record.blob) return record.blob;
  // Pre-4.0.6 screenshots that migration could not convert keep a data URL.
  if (record.url) return (await fetch(record.url)).blob();
  return null;
}

async function sizeOf(record: ScreenshotRecord, blob: Blob): Promise<{ width: number; height: number }> {
  if (record.width && record.height) return { width: record.width, height: record.height };
  const bitmap = await createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

const markScreenshot = (record: ScreenshotRecord, change: (r: ScreenshotRecord) => ScreenshotRecord | 'remove'): Promise<boolean> =>
  record.id === undefined ? Promise.resolve(false) : settle<ScreenshotRecord>(CLIP_STORE.screenshots, record.id, record.updatedAt, change);

const markError = (record: ScreenshotRecord, reason: string) =>
  markScreenshot(record, (r) => ({ ...r, syncStatus: 'error', syncError: reason }));

/** Upload one screenshot: reserve, PUT, commit. Errors the user must act on mark it `error`. */
async function uploadScreenshot(record: ScreenshotRecord, expectedUserId?: string | null): Promise<void> {
  const blob = await imageOf(record);
  if (!blob) {
    await markError(record, 'missing_image');
    return;
  }
  try {
    const { width, height } = await sizeOf(record, blob);
    const reply = await requestUploadUrl(
      {
        client_id: record.clientId,
        platform: record.platform,
        content_id: record.contentId,
        video_timestamp: Math.max(0, record.videoTimestamp || 0),
        width,
        height,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        content_type: ACCEPTED_IMAGE_TYPES.includes(blob.type) ? blob.type : 'image/jpeg',
        size_bytes: blob.size,
      },
      expectedUserId,
    );
    if (reply.status === 'upload_required') {
      await putObject(reply.upload.url, reply.upload.headers, blob);
      await commitUpload(record.clientId, expectedUserId);
    }
    await exclusive(() =>
      markScreenshot(record, (r) => {
        const next: ScreenshotRecord = { ...r, syncStatus: 'synced', width: r.width ?? width, height: r.height ?? height };
        delete next.syncError;
        return next;
      }),
    );
  } catch (error) {
    if (!(error instanceof SyncApiError)) throw error;
    if (error.status === 409 && error.reason === 'screenshot_deleted') {
      await markScreenshot(record, () => 'remove');
      return;
    }
    if (SCREENSHOT_ERROR_REASONS.includes(error.reason) || error.status === 400) {
      await markError(record, error.status === 400 ? 'invalid' : error.reason);
      return;
    }
    // `upload_missing`, a size mismatch, a failed PUT: try again next run.
    if (error.status === 409 || error.status === 422 || error.reason === 'upload_failed') {
      console.warn(`Clip Insights sync: screenshot ${record.clientId} will be retried (${error.reason})`);
      return;
    }
    throw error; // network, 5xx, 401, rate limit, mode change: the engine backs off
  }
}

async function uploadScreenshots(expectedUserId?: string | null): Promise<void> {
  const queue = (await listByStatus<ScreenshotRecord>(CLIP_STORE.screenshots, 'pending')).filter((r) => !r.deleted);
  let failure: unknown = null;
  const worker = async () => {
    while (queue.length > 0 && failure === null) {
      const next = queue.shift() as ScreenshotRecord;
      try {
        await uploadScreenshot(next, expectedUserId);
      } catch (error) {
        failure = error;
      }
    }
  };
  await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, worker));
  if (failure !== null) throw failure;
}

/** Send everything pending that the mode allows. */
export async function drainOutbox(mode: SyncMode, expectedUserId?: string | null): Promise<void> {
  await pushRecords(mode, expectedUserId);
  if (mode === 'enabled') await uploadScreenshots(expectedUserId);
}

import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, SyncStatus } from '@/core/types';
import type { SyncMode } from '@/core/sync/state';
import type { PushItem, PushResult, ServerInsight, ServerItem, ServerNote, ServerScreenshot } from './api';

/**
 * Pure sync rules: last-write-wins, outbox outcomes, backoff and mode
 * transitions. No IndexedDB or Chrome APIs, so they are unit-tested directly.
 * Conflict rules follow backend docs/NOTES_SYNC.md, "Conflict rules".
 */

export type InsightRecord = SummaryRecord | KeypointsRecord;
export type AnyRecord = NoteRecord | ScreenshotRecord | InsightRecord;

// --- Applying server items -----------------------------------------------------

export type ApplyDecision =
  /** Add the server item as a new `synced` record. */
  | 'insert'
  /** Overwrite the local record with the server copy (`synced`). */
  | 'replace'
  /** Delete the local record: the server deleted it. */
  | 'remove'
  /** Keep the local record: it is newer, or a local screenshot delete. */
  | 'keep'
  /** Nothing to do (a delete for something we never had). */
  | 'skip'
  /** We don't hold this content right now; fetch it when it is opened. */
  | 'defer';

type LocalState = Pick<AnyRecord, 'syncStatus' | 'updatedAt' | 'deleted'>;

/**
 * What to do with one server item, given the local record with the same
 * identity (if any) and whether this content is held locally (`resident`).
 */
export function decideApply(local: LocalState | undefined, server: Pick<ServerItem, 'type' | 'updated_at' | 'deleted'>, resident: boolean): ApplyDecision {
  if (!local) {
    if (server.deleted) return 'skip';
    return resident ? 'insert' : 'defer';
  }
  // Already have exactly this version (a re-delivered feed item, a re-fetch).
  if (local.syncStatus === 'synced' && !local.deleted && !server.deleted && local.updatedAt === server.updated_at) return 'keep';
  if (server.type === 'screenshot') {
    // Screenshots are immutable; a delete on either side always wins.
    if (server.deleted) return 'remove';
    if (local.deleted) return 'keep';
    return 'replace';
  }
  // Unsent local work wins only if strictly newer; equal clocks keep the server copy.
  if (local.syncStatus !== 'synced' && local.updatedAt > server.updated_at) return 'keep';
  return server.deleted ? 'remove' : 'replace';
}

export function noteFromServer(item: ServerNote, now: number, local?: NoteRecord): NoteRecord {
  return {
    ...(local?.id === undefined ? {} : { id: local.id }),
    platform: item.platform,
    contentId: item.content_id,
    clientId: item.client_id,
    text: item.text,
    videoTimestamp: item.video_timestamp,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    syncStatus: 'synced',
    deleted: false,
    lastAccessedAt: local?.lastAccessedAt ?? now,
    ...(local?.legacyKey === undefined ? {} : { legacyKey: local.legacyKey }),
  };
}

/** A screenshot from the server. Keeps the local image when there is one; otherwise it is downloaded on display. */
export function screenshotFromServer(item: ServerScreenshot, now: number, local?: ScreenshotRecord): ScreenshotRecord {
  const record: ScreenshotRecord = {
    ...(local?.id === undefined ? {} : { id: local.id }),
    platform: item.platform,
    contentId: item.content_id,
    clientId: item.client_id,
    videoTimestamp: item.video_timestamp,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    syncStatus: 'synced',
    deleted: false,
    lastAccessedAt: local?.lastAccessedAt ?? now,
    blobEvicted: !local?.blob && !local?.url,
    ...(item.width === null ? {} : { width: item.width }),
    ...(item.height === null ? {} : { height: item.height }),
  };
  if (local?.blob) record.blob = local.blob;
  else if (local?.url) record.url = local.url;
  if (local?.legacyKey !== undefined) record.legacyKey = local.legacyKey;
  return record;
}

export function insightFromServer(item: ServerInsight, now: number, local?: InsightRecord): InsightRecord {
  return {
    ...(local?.id === undefined ? {} : { id: local.id }),
    platform: item.platform,
    contentId: item.content_id,
    text: item.text,
    createdAt: local?.createdAt ?? item.updated_at,
    updatedAt: item.updated_at,
    syncStatus: 'synced',
    deleted: false,
    lastAccessedAt: local?.lastAccessedAt ?? now,
  };
}

// --- Outbox ----------------------------------------------------------------------

export function notePushItem(r: NoteRecord): PushItem {
  return {
    type: 'note',
    client_id: r.clientId,
    platform: r.platform,
    content_id: r.contentId,
    text: r.deleted ? '' : r.text,
    video_timestamp: Math.max(0, r.videoTimestamp || 0),
    created_at: r.createdAt,
    updated_at: r.updatedAt,
    deleted: r.deleted,
  };
}

export function insightPushItem(kind: 'summary' | 'keypoints', r: InsightRecord): PushItem {
  // Key points may be stored as an array by older versions; the server keeps text.
  const text: unknown = r.text;
  const wire = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  return { type: kind, platform: r.platform, content_id: r.contentId, text: r.deleted ? '' : wire, updated_at: r.updatedAt, deleted: r.deleted };
}

export function screenshotDeleteItem(r: ScreenshotRecord): PushItem {
  return { type: 'screenshot', client_id: r.clientId, platform: r.platform, content_id: r.contentId, updated_at: r.updatedAt, deleted: true };
}

export type PushOutcome =
  | { action: 'synced' }
  | { action: 'remove' }
  | { action: 'replace'; item: ServerItem }
  | { action: 'error'; reason: string }
  /** Leave it pending; a later run (or a mode change) settles it. */
  | { action: 'retry' };

/** What a `push/` result means for the record that was sent. */
export function pushOutcome(sentDeleted: boolean, result: PushResult): PushOutcome {
  switch (result.status) {
    case 'applied':
    case 'unchanged':
      return sentDeleted ? { action: 'remove' } : { action: 'synced' };
    case 'stale':
      return result.item.deleted ? { action: 'remove' } : { action: 'replace', item: result.item };
    case 'rejected':
      return result.reason === 'sync_read_only' ? { action: 'retry' } : { action: 'error', reason: result.reason };
  }
}

/** Upload failures that mark a screenshot `error` (the user must act: free space, upgrade). */
export const SCREENSHOT_ERROR_REASONS = ['storage_limit', 'max_file_size', 'screenshots_per_video_limit', 'content_mismatch'];

/** Which records the outbox sends in a mode: everything while enabled, only deletes while read-only. */
export function shouldSend(mode: SyncMode, record: Pick<AnyRecord, 'deleted'>): boolean {
  if (mode === 'enabled') return true;
  return mode === 'read_only' && record.deleted;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// --- Backoff -----------------------------------------------------------------------

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;

/** Delay after `failures` consecutive failed runs: 30 s, 1 min, 2 min, … capped at 1 h. */
export function backoffMs(failures: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, failures - 1));
}

// --- Mode transitions -------------------------------------------------------------

export interface TransitionPlan {
  /** Another account signed in: drop the previous account's synced copies and tombstones. */
  dropPreviousAccount: boolean;
  /** Queue `local` records for upload (sync just turned on). */
  queueLocal: boolean;
  /** Sync is gone for good (read-only period over, or never had it): make everything `local`. */
  releaseToLocal: boolean;
  /** Start the change feed from scratch. */
  resetCursor: boolean;
}

export function planTransition(prev: { mode: SyncMode; owner: string | null }, next: { mode: SyncMode; owner: string | null }): TransitionPlan {
  const ownerChanged = prev.owner !== null && next.owner !== null && prev.owner !== next.owner;
  const plan: TransitionPlan = { dropPreviousAccount: ownerChanged, queueLocal: false, releaseToLocal: false, resetCursor: ownerChanged };
  if (next.mode === 'enabled' && (prev.mode !== 'enabled' || ownerChanged)) plan.queueLocal = true;
  if (next.mode === 'unavailable' && (prev.mode !== 'unavailable' || ownerChanged)) {
    plan.releaseToLocal = true;
    plan.resetCursor = true;
  }
  return plan;
}

/** Status a record takes when sync is released: live records stay as `local`; tombstones go. */
export function releasedStatus(record: Pick<AnyRecord, 'deleted'>): SyncStatus | 'remove' {
  return record.deleted ? 'remove' : 'local';
}

// --- Eviction ---------------------------------------------------------------------

/** Synced records of content not opened for this long are dropped from the cache. */
export const EVICT_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

/** Whether a content item's synced records may be evicted. Unknown last-open counts as old. */
export function isEvictable(lastOpenedAt: number | undefined, now: number): boolean {
  return lastOpenedAt === undefined || now - lastOpenedAt >= EVICT_AFTER_MS;
}

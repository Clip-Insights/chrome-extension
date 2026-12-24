import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, SyncStatus } from '@/core/types';
import type { SyncMode } from '@/core/sync/state';
import type { PushItem, PushResult, ServerInsight, ServerItem, ServerNote, ServerScreenshot } from './api';

export type InsightRecord = SummaryRecord | KeypointsRecord;
export type AnyRecord = NoteRecord | ScreenshotRecord | InsightRecord;

type ApplyDecision =
  | 'insert'
  | 'replace'
  | 'remove'
  | 'keep'
  | 'skip'
  | 'defer';

type LocalState = Pick<AnyRecord, 'syncStatus' | 'updatedAt' | 'deleted'>;

export function decideApply(local: LocalState | undefined, server: Pick<ServerItem, 'type' | 'updated_at' | 'deleted'>, resident: boolean): ApplyDecision {
  if (!local) {
    if (server.deleted) return 'skip';
    return resident ? 'insert' : 'defer';
  }
  if (local.syncStatus === 'synced' && !local.deleted && !server.deleted && local.updatedAt === server.updated_at) return 'keep';
  if (server.type === 'screenshot') {
    if (server.deleted) return 'remove';
    if (local.deleted) return 'keep';
    return 'replace';
  }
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
  const text: unknown = r.text;
  const wire = typeof text === 'string' ? text : JSON.stringify(text ?? '');
  return { type: kind, platform: r.platform, content_id: r.contentId, text: r.deleted ? '' : wire, updated_at: r.updatedAt, deleted: r.deleted };
}

export function screenshotDeleteItem(r: ScreenshotRecord): PushItem {
  return { type: 'screenshot', client_id: r.clientId, platform: r.platform, content_id: r.contentId, updated_at: r.updatedAt, deleted: true };
}

type PushOutcome =
  | { action: 'synced' }
  | { action: 'remove' }
  | { action: 'replace'; item: ServerItem }
  | { action: 'error'; reason: string }
  | { action: 'retry' };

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

export const SCREENSHOT_ERROR_REASONS = ['storage_limit', 'max_file_size', 'screenshots_per_video_limit', 'content_mismatch'];

export function shouldSend(mode: SyncMode, record: Pick<AnyRecord, 'deleted'>): boolean {
  if (mode === 'enabled') return true;
  return mode === 'read_only' && record.deleted;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;

export function backoffMs(failures: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, failures - 1));
}

interface TransitionPlan {
  dropPreviousAccount: boolean;
  queueLocal: boolean;
  releaseToLocal: boolean;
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

export function releasedStatus(record: Pick<AnyRecord, 'deleted'>): SyncStatus | 'remove' {
  return record.deleted ? 'remove' : 'local';
}

export const EVICT_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

export function isEvictable(lastOpenedAt: number | undefined, now: number): boolean {
  return lastOpenedAt === undefined || now - lastOpenedAt >= EVICT_AFTER_MS;
}

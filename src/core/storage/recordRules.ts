import type { SyncMode } from '@/core/sync/state';
import type { SyncFields, SyncStatus, TimelineItem } from '@/core/types';

/** Identifies one piece of content on one platform. */
export interface ContentRef {
  platform: string;
  contentId: string;
}

/** Status of a record the user creates now: it is uploaded only while sync is on. */
export function statusForNew(mode: SyncMode): SyncStatus {
  return mode === 'enabled' ? 'pending' : 'local';
}

/** Sync fields for a record created now. */
export function newSyncFields(ref: ContentRef, now: number, syncStatus: SyncStatus = 'local'): SyncFields {
  return {
    platform: ref.platform,
    contentId: ref.contentId,
    createdAt: now,
    updatedAt: now,
    syncStatus,
    deleted: false,
    lastAccessedAt: now,
  };
}

/**
 * Status after the user edits or deletes a record. A `local` record becomes
 * `pending` only while sync is on; anything the server knows about, or is
 * about to, must be (re)sent whatever the mode (the worker sends it when it can).
 */
export function statusAfterLocalChange(current: SyncStatus, mode: SyncMode = 'signed_out'): SyncStatus {
  if (current === 'local') return statusForNew(mode);
  return 'pending';
}

/**
 * How a user delete is applied: a `local` record is removed outright; any other
 * record becomes a tombstone so the delete can still reach the server.
 */
export function deleteAction(current: SyncStatus): 'remove' | 'tombstone' {
  return current === 'local' ? 'remove' : 'tombstone';
}

/** Records that readers should show (not a pending delete). */
export function isLive(record: Pick<SyncFields, 'deleted'>): boolean {
  return record.deleted !== true;
}

/** Notes and screenshots in one list, in video order. */
export function sortTimeline(items: TimelineItem[]): TimelineItem[] {
  return [...items].sort((a, b) => a.data.videoTimestamp - b.data.videoTimestamp);
}

/** Key of the `byContent` index for a content item. */
export function contentKey(ref: ContentRef): [string, string] {
  return [ref.platform, ref.contentId];
}

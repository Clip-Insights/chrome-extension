import type { SyncFields, SyncStatus, TimelineItem } from '@/core/types';

/** Identifies one piece of content on one platform. */
export interface ContentRef {
  platform: string;
  contentId: string;
}

/**
 * Sync fields for a record created now. 4.1.0 ships with sync off, so every
 * write is `local`; the sync release passes `pending` for paid users.
 */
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
 * Status after the user edits or deletes a record. A `local` record stays
 * local (nothing to tell the server); anything the server knows about, or is
 * about to, must be (re)sent.
 */
export function statusAfterLocalChange(current: SyncStatus): SyncStatus {
  return current === 'local' ? 'local' : 'pending';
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

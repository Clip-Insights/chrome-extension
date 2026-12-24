import type { SyncMode } from '@/core/sync/state';
import type { SyncFields, SyncStatus, TimelineItem } from '@/core/types';

export interface ContentRef {
  platform: string;
  contentId: string;
}

export function statusForNew(mode: SyncMode): SyncStatus {
  return mode === 'enabled' ? 'pending' : 'local';
}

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

export function statusAfterLocalChange(current: SyncStatus, mode: SyncMode = 'signed_out'): SyncStatus {
  if (current === 'local') return statusForNew(mode);
  return 'pending';
}

export function deleteAction(current: SyncStatus): 'remove' | 'tombstone' {
  return current === 'local' ? 'remove' : 'tombstone';
}

export function isLive(record: Pick<SyncFields, 'deleted'>): boolean {
  return record.deleted !== true;
}

export function sortTimeline(items: TimelineItem[]): TimelineItem[] {
  return [...items].sort((a, b) => a.data.videoTimestamp - b.data.videoTimestamp);
}

export function contentKey(ref: ContentRef): [string, string] {
  return [ref.platform, ref.contentId];
}

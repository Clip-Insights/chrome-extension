import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '@/core/types';
import { contentKey, deleteAction, isLive, newSyncFields, sortTimeline, statusAfterLocalChange, statusForNew } from './recordRules';

const ref = { platform: 'youtube', contentId: 'vid' };

describe('newSyncFields', () => {
  it('stamps a new record as local, live and just touched', () => {
    expect(newSyncFields(ref, 42)).toEqual({
      platform: 'youtube',
      contentId: 'vid',
      createdAt: 42,
      updatedAt: 42,
      syncStatus: 'local',
      deleted: false,
      lastAccessedAt: 42,
    });
  });

  it('accepts another status for the sync release', () => {
    expect(newSyncFields(ref, 1, 'pending').syncStatus).toBe('pending');
  });
});

describe('statusForNew', () => {
  it('queues new records only while sync is on', () => {
    expect(statusForNew('enabled')).toBe('pending');
    expect(statusForNew('read_only')).toBe('local');
    expect(statusForNew('unavailable')).toBe('local');
    expect(statusForNew('signed_out')).toBe('local');
  });
});

describe('local changes with a sync mode', () => {
  it('queues an edited local record only while sync is enabled', () => {
    expect(statusAfterLocalChange('local', 'enabled')).toBe('pending');
    expect(statusAfterLocalChange('local', 'read_only')).toBe('local');
    expect(statusAfterLocalChange('local', 'unavailable')).toBe('local');
    expect(statusAfterLocalChange('local', 'signed_out')).toBe('local');
  });

  it('keeps server-known or failed records pending after local edit in every mode', () => {
    for (const mode of ['enabled', 'read_only', 'unavailable', 'signed_out'] as const) {
      expect(statusAfterLocalChange('synced', mode)).toBe('pending');
      expect(statusAfterLocalChange('pending', mode)).toBe('pending');
      expect(statusAfterLocalChange('error', mode)).toBe('pending');
    }
  });
});

describe('local changes', () => {
  it('keeps local records local and queues known ones', () => {
    expect(statusAfterLocalChange('local')).toBe('local');
    expect(statusAfterLocalChange('synced')).toBe('pending');
    expect(statusAfterLocalChange('pending')).toBe('pending');
    expect(statusAfterLocalChange('error')).toBe('pending');
  });

  it('removes local records but tombstones anything the server may know', () => {
    expect(deleteAction('local')).toBe('remove');
    expect(deleteAction('synced')).toBe('tombstone');
    expect(deleteAction('pending')).toBe('tombstone');
    expect(deleteAction('error')).toBe('tombstone');
  });

  it('hides tombstones from readers', () => {
    expect(isLive({ deleted: false })).toBe(true);
    expect(isLive({ deleted: true })).toBe(false);
  });
});

describe('sortTimeline', () => {
  it('orders notes and screenshots by video time without mutating the input', () => {
    const base = { ...newSyncFields(ref, 0), clientId: 'c' };
    const items: TimelineItem[] = [
      { type: 'note', data: { ...base, id: 1, text: 'b', videoTimestamp: 20 } },
      { type: 'screenshot', data: { ...base, id: 2, blobEvicted: false, videoTimestamp: 5 } },
    ];
    expect(sortTimeline(items).map((i) => i.data.id)).toEqual([2, 1]);
    expect(items[0].data.id).toBe(1);
  });
});

describe('contentKey', () => {
  it('is the [platform, contentId] index key', () => {
    expect(contentKey(ref)).toEqual(['youtube', 'vid']);
  });
});

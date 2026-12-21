import { describe, expect, it } from 'vitest';
import type { NoteRecord, ScreenshotRecord } from '@/core/types';
import type { PushResult, ServerNote, ServerScreenshot } from './api';
import {
  backoffMs,
  chunk,
  decideApply,
  EVICT_AFTER_MS,
  insightFromServer,
  insightPushItem,
  isEvictable,
  noteFromServer,
  planTransition,
  pushOutcome,
  releasedStatus,
  screenshotFromServer,
  shouldSend,
} from './rules';

const local = (syncStatus: NoteRecord['syncStatus'], updatedAt: number, deleted = false) => ({ syncStatus, updatedAt, deleted });
const server = (type: 'note' | 'screenshot' | 'summary', updated_at: number, deleted = false) => ({ type, updated_at, deleted });

describe('decideApply', () => {
  it('inserts new items only for content held on this device', () => {
    expect(decideApply(undefined, server('note', 5), true)).toBe('insert');
    expect(decideApply(undefined, server('note', 5), false)).toBe('defer');
    expect(decideApply(undefined, server('note', 5, true), true)).toBe('skip');
  });

  it('keeps unsent local work that is strictly newer', () => {
    expect(decideApply(local('pending', 10), server('note', 5), true)).toBe('keep');
    expect(decideApply(local('error', 10), server('summary', 5), true)).toBe('keep');
    expect(decideApply(local('local', 10), server('summary', 5), true)).toBe('keep');
  });

  it('takes the server copy on equal clocks or when the server is newer', () => {
    expect(decideApply(local('pending', 5), server('note', 5), true)).toBe('replace');
    expect(decideApply(local('pending', 4), server('note', 5), true)).toBe('replace');
  });

  it('treats a synced record as server-owned', () => {
    expect(decideApply(local('synced', 9), server('note', 5), true)).toBe('replace');
    expect(decideApply(local('synced', 5), server('note', 5, true), true)).toBe('remove');
  });

  it('skips a version it already has', () => {
    expect(decideApply(local('synced', 5), server('note', 5), true)).toBe('keep');
    expect(decideApply(local('synced', 5), server('screenshot', 5), false)).toBe('keep');
  });

  it('applies a newer server delete over older local edits, but keeps a strictly newer local edit over a stale server delete', () => {
    expect(decideApply(local('pending', 4), server('note', 5, true), true)).toBe('remove');
    expect(decideApply(local('pending', 10), server('note', 5, true), true)).toBe('keep');
    expect(decideApply(local('error', 10), server('summary', 5, true), true)).toBe('keep');
  });

  it('lets a screenshot delete win on either side, whatever the clocks', () => {
    expect(decideApply(local('pending', 99), server('screenshot', 1, true), true)).toBe('remove');
    expect(decideApply(local('pending', 1, true), server('screenshot', 99), true)).toBe('keep');
    expect(decideApply(local('pending', 1), server('screenshot', 99), true)).toBe('replace');
  });
});

const serverNote: ServerNote = {
  type: 'note',
  client_id: 'c1',
  platform: 'youtube',
  content_id: 'v',
  text: 'theirs',
  video_timestamp: 3,
  created_at: 1,
  updated_at: 7,
  deleted: false,
};

const serverShot: ServerScreenshot = {
  type: 'screenshot',
  client_id: 's1',
  platform: 'youtube',
  content_id: 'v',
  video_timestamp: 4,
  width: 640,
  height: 360,
  created_at: 2,
  updated_at: 2,
  deleted: false,
  content_type: 'image/jpeg',
  size_bytes: 10,
  status: 'committed',
  image_url: 'https://bucket/s1',
};

describe('server copies', () => {
  it('keeps the local id and marks the note synced', () => {
    const mine = { id: 12, clientId: 'c1', lastAccessedAt: 50, legacyKey: '3:1' } as NoteRecord;
    expect(noteFromServer(serverNote, 100, mine)).toEqual({
      id: 12,
      platform: 'youtube',
      contentId: 'v',
      clientId: 'c1',
      text: 'theirs',
      videoTimestamp: 3,
      createdAt: 1,
      updatedAt: 7,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: 50,
      legacyKey: '3:1',
    });
    expect(noteFromServer(serverNote, 100)).not.toHaveProperty('id');
  });

  it('keeps a local screenshot image and flags a missing one for download', () => {
    const blob = new Blob(['x'], { type: 'image/jpeg' });
    const withImage = screenshotFromServer(serverShot, 1, { id: 3, blob } as ScreenshotRecord);
    expect(withImage.blob).toBe(blob);
    expect(withImage.blobEvicted).toBe(false);
    const without = screenshotFromServer(serverShot, 1);
    expect(without.blob).toBeUndefined();
    expect(without.blobEvicted).toBe(true);
    expect([without.width, without.height]).toEqual([640, 360]);
  });

  it('keeps an insight\'s creation time', () => {
    const insight = insightFromServer({ type: 'summary', client_id: null, platform: 'youtube', content_id: 'v', text: 't', updated_at: 9, deleted: false }, 1, {
      id: 4,
      createdAt: 2,
    } as never);
    expect([insight.id, insight.createdAt, insight.updatedAt, insight.syncStatus]).toEqual([4, 2, 9, 'synced']);
  });
});

describe('insightPushItem', () => {
  it('sends key points stored as an array as JSON text', () => {
    const record = { platform: 'youtube', contentId: 'v', text: ['a', 'b'], updatedAt: 3, deleted: false } as never;
    expect(insightPushItem('keypoints', record)).toMatchObject({ type: 'keypoints', text: '["a","b"]', updated_at: 3 });
  });

  it('sends an empty text for a delete', () => {
    const record = { platform: 'youtube', contentId: 'v', text: 'x', updatedAt: 3, deleted: true } as never;
    expect(insightPushItem('summary', record)).toMatchObject({ text: '', deleted: true });
  });
});

describe('pushOutcome', () => {
  const base = { type: 'note', client_id: 'c1', content_id: 'v' };
  it('settles applied and unchanged writes', () => {
    expect(pushOutcome(false, { ...base, status: 'applied', item: serverNote })).toEqual({ action: 'synced' });
    expect(pushOutcome(false, { ...base, status: 'unchanged', item: serverNote })).toEqual({ action: 'synced' });
    expect(pushOutcome(true, { ...base, status: 'applied', item: serverNote })).toEqual({ action: 'remove' });
  });

  it('replaces the local copy with a newer server one', () => {
    expect(pushOutcome(false, { ...base, status: 'stale', item: serverNote })).toEqual({ action: 'replace', item: serverNote });
    expect(pushOutcome(false, { ...base, status: 'stale', item: { ...serverNote, deleted: true } })).toEqual({ action: 'remove' });
  });

  it('marks rejections as errors, except a read-only refusal', () => {
    const rejected = (reason: string): PushResult => ({ ...base, status: 'rejected', reason });
    expect(pushOutcome(false, rejected('note_too_long'))).toEqual({ action: 'error', reason: 'note_too_long' });
    expect(pushOutcome(false, rejected('sync_read_only'))).toEqual({ action: 'retry' });
  });
});

describe('shouldSend', () => {
  it('sends everything while enabled, only deletes while read-only, and nothing when unavailable or signed_out', () => {
    expect(shouldSend('enabled', { deleted: false })).toBe(true);
    expect(shouldSend('enabled', { deleted: true })).toBe(true);
    expect(shouldSend('read_only', { deleted: false })).toBe(false);
    expect(shouldSend('read_only', { deleted: true })).toBe(true);
    expect(shouldSend('unavailable', { deleted: false })).toBe(false);
    expect(shouldSend('unavailable', { deleted: true })).toBe(false);
    expect(shouldSend('signed_out', { deleted: false })).toBe(false);
    expect(shouldSend('signed_out', { deleted: true })).toBe(false);
  });
});

describe('chunk', () => {
  it('splits into batches of at most the given size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 100)).toEqual([]);
  });
});

describe('backoffMs', () => {
  it('doubles from 30 s and caps at an hour', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(4)).toBe(240_000);
    expect(backoffMs(30)).toBe(3_600_000);
  });
});

describe('planTransition', () => {
  it('queues local records when sync turns on', () => {
    expect(planTransition({ mode: 'signed_out', owner: null }, { mode: 'enabled', owner: '1' })).toEqual({
      dropPreviousAccount: false,
      queueLocal: true,
      releaseToLocal: false,
      resetCursor: false,
    });
  });

  it('does nothing while the mode holds', () => {
    expect(planTransition({ mode: 'enabled', owner: '1' }, { mode: 'enabled', owner: '1' })).toEqual({
      dropPreviousAccount: false,
      queueLocal: false,
      releaseToLocal: false,
      resetCursor: false,
    });
  });

  it('drops the previous account and starts the feed over when another account signs in', () => {
    const plan = planTransition({ mode: 'enabled', owner: '1' }, { mode: 'enabled', owner: '2' });
    expect(plan).toMatchObject({ dropPreviousAccount: true, queueLocal: true, resetCursor: true });
  });

  it('releases everything to local once sync is gone', () => {
    const plan = planTransition({ mode: 'read_only', owner: '1' }, { mode: 'unavailable', owner: '1' });
    expect(plan).toMatchObject({ releaseToLocal: true, resetCursor: true, queueLocal: false });
  });

  it('keeps synced data while read-only and never drops the account', () => {
    expect(planTransition({ mode: 'enabled', owner: '1' }, { mode: 'read_only', owner: '1' })).toEqual({
      dropPreviousAccount: false,
      queueLocal: false,
      releaseToLocal: false,
      resetCursor: false,
    });
  });

  it('releases to local (never wiping live records) if a paid syncing plan turns unavailable', () => {
    expect(planTransition({ mode: 'enabled', owner: '1' }, { mode: 'unavailable', owner: '1' })).toEqual({
      dropPreviousAccount: false,
      queueLocal: false,
      releaseToLocal: true,
      resetCursor: true,
    });
  });

  it('does not drop data or queue uploads when signing out to guest mode', () => {
    expect(planTransition({ mode: 'enabled', owner: '1' }, { mode: 'signed_out', owner: null })).toEqual({
      dropPreviousAccount: false,
      queueLocal: false,
      releaseToLocal: false,
      resetCursor: false,
    });
  });
});

describe('releasedStatus', () => {
  it('keeps live records as local and drops unsent deletes', () => {
    expect(releasedStatus({ deleted: false })).toBe('local');
    expect(releasedStatus({ deleted: true })).toBe('remove');
  });
});

describe('isEvictable', () => {
  it('evicts content not opened for two days, or never opened here', () => {
    expect(isEvictable(undefined, 0)).toBe(true);
    expect(isEvictable(1_000, 1_000 + EVICT_AFTER_MS)).toBe(true);
    expect(isEvictable(1_000, 1_000 + EVICT_AFTER_MS - 1)).toBe(false);
  });
});

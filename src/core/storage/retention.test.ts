import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, SyncStatus } from '@/core/types';
import { CLIP_STORE, type ClipStoreName, promisifyRequest, withClipStore } from './clipDb';
import { isPurgeDue, LAST_PURGE_KEY, purgeIfDue, purgeOldRecords, purgeRange, RETENTION_MS } from './retention';
import { createFakeChrome } from './testing/fakeChrome';
import { createFakeIndexedDb } from './testing/fakeIndexedDb';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

/** IndexedDB array-key order for `[status, createdAt]`, enough to test the range. */
function inRange(key: [string, number], cutoff: number): boolean {
  const { lower, upper, upperOpen } = purgeRange(cutoff);
  const cmp = (a: [string, number], b: [string, number]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]);
  return cmp(key, lower) >= 0 && (upperOpen ? cmp(key, upper) < 0 : cmp(key, upper) <= 0);
}

describe('purgeRange', () => {
  const cutoff = NOW - RETENTION_MS;

  it('selects local records created before the cutoff', () => {
    expect(inRange(['local', cutoff - 1], cutoff)).toBe(true);
    expect(inRange(['local', 0], cutoff)).toBe(true);
    expect(inRange(['local', -5], cutoff)).toBe(true);
  });

  it('keeps local records at or after the cutoff', () => {
    expect(inRange(['local', cutoff], cutoff)).toBe(false);
    expect(inRange(['local', NOW], cutoff)).toBe(false);
  });

  it('never selects pending, synced or error records, however old', () => {
    for (const status of ['pending', 'synced', 'error']) {
      expect(inRange([status, 0], cutoff)).toBe(false);
      expect(inRange([status, cutoff - DAY], cutoff)).toBe(false);
    }
  });

  it('is five days by default', () => {
    expect(RETENTION_MS).toBe(5 * DAY);
  });
});

describe('isPurgeDue', () => {
  it('is due when no purge has run yet', () => {
    expect(isPurgeDue(undefined, NOW)).toBe(true);
    expect(isPurgeDue(null, NOW)).toBe(true);
    expect(isPurgeDue('', NOW)).toBe(true);
  });

  it('is due when the stored value is corrupt', () => {
    expect(isPurgeDue('not-a-number', NOW)).toBe(true);
    expect(isPurgeDue(Number.NaN, NOW)).toBe(true);
    expect(isPurgeDue({}, NOW)).toBe(true);
  });

  it('is not due within a day of the last purge', () => {
    expect(isPurgeDue(NOW, NOW)).toBe(false);
    expect(isPurgeDue(NOW - DAY + 1, NOW)).toBe(false);
    // Values written as strings by older code still count.
    expect(isPurgeDue(String(NOW - DAY + 1), NOW)).toBe(false);
  });

  it('is due exactly one day after the last purge, and later', () => {
    expect(isPurgeDue(NOW - DAY, NOW)).toBe(true);
    expect(isPurgeDue(NOW - 10 * DAY, NOW)).toBe(true);
  });

  it('is due when the last purge is in the future (clock moved back)', () => {
    expect(isPurgeDue(NOW + DAY, NOW)).toBe(true);
  });
});

describe('purgeOldRecords and purgeIfDue across all four stores', () => {
  const idbEnv = createFakeIndexedDb();
  const chromeEnv = createFakeChrome();
  const cutoff = NOW - RETENTION_MS;
  const expiredAt = cutoff - DAY;
  const veryOldAt = cutoff - 30 * DAY;

  function putRecord<T extends object>(store: ClipStoreName, record: T): Promise<number> {
    return withClipStore(store, 'readwrite', (tx) => promisifyRequest(tx.objectStore(store).put(record) as IDBRequest<number>));
  }

  function readAll<T>(store: ClipStoreName): Promise<T[]> {
    return withClipStore(store, 'readonly', (tx) => promisifyRequest(tx.objectStore(store).getAll() as IDBRequest<T[]>));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    idbEnv.reset();
    chromeEnv.reset();
    vi.stubGlobal('indexedDB', idbEnv.indexedDB);
    vi.stubGlobal('IDBKeyRange', idbEnv.IDBKeyRange);
    vi.stubGlobal('chrome', chromeEnv.chrome);
  });

  afterEach(() => {
    idbEnv.reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function seedAllStatusesPerStore(): Promise<void> {
    const statuses: readonly SyncStatus[] = ['local', 'pending', 'error', 'synced'];

    for (const status of statuses) {
      // Expired records (older than retention window) in every status.
      await putRecord<NoteRecord>(CLIP_STORE.notes, {
        platform: 'youtube',
        contentId: `vid-expired-${status}`,
        clientId: `note-expired-${status}`,
        text: `expired ${status} note`,
        videoTimestamp: 1,
        createdAt: expiredAt,
        updatedAt: expiredAt,
        syncStatus: status,
        ...(status === 'error' ? { syncError: 'note_too_long' } : {}),
        deleted: false,
        lastAccessedAt: expiredAt,
      });
      await putRecord<ScreenshotRecord>(CLIP_STORE.screenshots, {
        platform: 'youtube',
        contentId: `vid-expired-${status}`,
        clientId: `shot-expired-${status}`,
        blob: new Blob([`shot-${status}`], { type: 'image/jpeg' }),
        width: 320,
        height: 180,
        blobEvicted: false,
        videoTimestamp: 2,
        createdAt: expiredAt,
        updatedAt: expiredAt,
        syncStatus: status,
        ...(status === 'error' ? { syncError: 'storage_limit' } : {}),
        deleted: false,
        lastAccessedAt: expiredAt,
      });
      await putRecord<SummaryRecord>(CLIP_STORE.summaries, {
        platform: 'youtube',
        contentId: `vid-expired-${status}`,
        text: `expired ${status} summary`,
        createdAt: expiredAt,
        updatedAt: expiredAt,
        syncStatus: status,
        ...(status === 'error' ? { syncError: 'rejected' } : {}),
        deleted: false,
        lastAccessedAt: expiredAt,
      });
      await putRecord<KeypointsRecord>(CLIP_STORE.keypoints, {
        platform: 'youtube',
        contentId: `vid-expired-${status}`,
        text: `["expired ${status} kp"]`,
        createdAt: expiredAt,
        updatedAt: expiredAt,
        syncStatus: status,
        ...(status === 'error' ? { syncError: 'rejected' } : {}),
        deleted: false,
        lastAccessedAt: expiredAt,
      });
    }

    // Old unsent delete tombstones (`pending`, `deleted: true`) must ALSO be preserved.
    await putRecord<NoteRecord>(CLIP_STORE.notes, {
      platform: 'youtube',
      contentId: 'vid-tombstone',
      clientId: 'note-old-tombstone',
      text: '',
      videoTimestamp: 3,
      createdAt: veryOldAt,
      updatedAt: veryOldAt,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: veryOldAt,
    });
    await putRecord<ScreenshotRecord>(CLIP_STORE.screenshots, {
      platform: 'youtube',
      contentId: 'vid-tombstone',
      clientId: 'shot-old-tombstone',
      blobEvicted: true,
      videoTimestamp: 4,
      createdAt: veryOldAt,
      updatedAt: veryOldAt,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: veryOldAt,
    });
    await putRecord<SummaryRecord>(CLIP_STORE.summaries, {
      platform: 'youtube',
      contentId: 'vid-tombstone',
      text: '',
      createdAt: veryOldAt,
      updatedAt: veryOldAt,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: veryOldAt,
    });
    await putRecord<KeypointsRecord>(CLIP_STORE.keypoints, {
      platform: 'youtube',
      contentId: 'vid-tombstone',
      text: '',
      createdAt: veryOldAt,
      updatedAt: veryOldAt,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: veryOldAt,
    });

    // Boundary local records at exact `cutoff` (fresh, must NOT be deleted).
    await putRecord<NoteRecord>(CLIP_STORE.notes, {
      platform: 'youtube',
      contentId: 'vid-boundary',
      clientId: 'note-boundary-local',
      text: 'boundary local note',
      videoTimestamp: 5,
      createdAt: cutoff,
      updatedAt: cutoff,
      syncStatus: 'local',
      deleted: false,
      lastAccessedAt: cutoff,
    });
    await putRecord<ScreenshotRecord>(CLIP_STORE.screenshots, {
      platform: 'youtube',
      contentId: 'vid-boundary',
      clientId: 'shot-boundary-local',
      blob: new Blob(['fresh'], { type: 'image/jpeg' }),
      width: 320,
      height: 180,
      blobEvicted: false,
      videoTimestamp: 6,
      createdAt: cutoff,
      updatedAt: cutoff,
      syncStatus: 'local',
      deleted: false,
      lastAccessedAt: cutoff,
    });
    await putRecord<SummaryRecord>(CLIP_STORE.summaries, {
      platform: 'youtube',
      contentId: 'vid-boundary',
      text: 'boundary local summary',
      createdAt: cutoff,
      updatedAt: cutoff,
      syncStatus: 'local',
      deleted: false,
      lastAccessedAt: cutoff,
    });
    await putRecord<KeypointsRecord>(CLIP_STORE.keypoints, {
      platform: 'youtube',
      contentId: 'vid-boundary',
      text: '["boundary local kp"]',
      createdAt: cutoff,
      updatedAt: cutoff,
      syncStatus: 'local',
      deleted: false,
      lastAccessedAt: cutoff,
    });
  }

  it('preserves all pending (live & tombstone), error, synced, and boundary local records across notes, screenshots, summaries, and keypoints — even after reopen', async () => {
    await seedAllStatusesPerStore();

    const counts = await purgeOldRecords(RETENTION_MS, NOW);
    expect(counts).toEqual({ notes: 1, screenshots: 1, summaries: 1, keypoints: 1 });

    // Reopen ClipInsightsDB to verify persistence of preserved records and deletions.
    idbEnv.reopen();

    const notes = await readAll<NoteRecord>(CLIP_STORE.notes);
    const shots = await readAll<ScreenshotRecord>(CLIP_STORE.screenshots);
    const summaries = await readAll<SummaryRecord>(CLIP_STORE.summaries);
    const keypoints = await readAll<KeypointsRecord>(CLIP_STORE.keypoints);

    expect(notes.map((r) => r.clientId).sort()).toEqual([
      'note-boundary-local',
      'note-expired-error',
      'note-expired-pending',
      'note-expired-synced',
      'note-old-tombstone',
    ]);
    expect(shots.map((r) => r.clientId).sort()).toEqual([
      'shot-boundary-local',
      'shot-expired-error',
      'shot-expired-pending',
      'shot-expired-synced',
      'shot-old-tombstone',
    ]);
    expect(summaries.map((r) => [r.contentId, r.syncStatus, r.deleted]).sort()).toEqual([
      ['vid-boundary', 'local', false],
      ['vid-expired-error', 'error', false],
      ['vid-expired-pending', 'pending', false],
      ['vid-expired-synced', 'synced', false],
      ['vid-tombstone', 'pending', true],
    ]);
    expect(keypoints.map((r) => [r.contentId, r.syncStatus, r.deleted]).sort()).toEqual([
      ['vid-boundary', 'local', false],
      ['vid-expired-error', 'error', false],
      ['vid-expired-pending', 'pending', false],
      ['vid-expired-synced', 'synced', false],
      ['vid-tombstone', 'pending', true],
    ]);
  });

  it('purgeIfDue runs once when due, records the timestamp, and skips repeat runs within 24h', async () => {
    await seedAllStatusesPerStore();

    const first = await purgeIfDue(NOW);
    expect(first).toEqual({ notes: 1, screenshots: 1, summaries: 1, keypoints: 1 });
    expect(chromeEnv.localData.get(LAST_PURGE_KEY)).toBe(NOW);

    // Calling again within a day is a no-op.
    expect(await purgeIfDue(NOW + DAY - 1)).toBeNull();
  });
});

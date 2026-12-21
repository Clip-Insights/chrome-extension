import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIP_STORE, promisifyRequest, withClipStore } from '@/core/storage/clipDb';
import { deleteNote, saveInsight, saveNote, updateNoteText } from '@/core/storage/localStore';
import { createFakeChrome } from '@/core/storage/testing/fakeChrome';
import { createFakeIndexedDb } from '@/core/storage/testing/fakeIndexedDb';
import type { NoteRecord, SummaryRecord } from '@/core/types';
import { currentSyncMode, INITIAL_SYNC_STATE, parseSyncState, readSyncState, type SyncMode, updateSyncState } from './state';

describe('parseSyncState', () => {
  it('falls back to the initial state for missing or corrupt values', () => {
    expect(parseSyncState(undefined)).toEqual(INITIAL_SYNC_STATE);
    expect(parseSyncState('nope')).toEqual(INITIAL_SYNC_STATE);
    expect(parseSyncState({ mode: 'turbo', retryAt: 'soon', cursor: 7 })).toEqual(INITIAL_SYNC_STATE);
  });

  it('reads a stored state', () => {
    const stored = {
      mode: 'read_only',
      owner: '42',
      cursor: 'abc',
      deleteAfter: '2027-03-01T00:00:00Z',
      retryAt: 10,
      failures: 2,
      lastSyncedAt: 5,
      lastError: 'network',
    };
    expect(parseSyncState(stored)).toEqual(stored);
  });
});

describe('sync state persistence and capability-driven storage operations matrix', () => {
  const idbEnv = createFakeIndexedDb();
  const chromeEnv = createFakeChrome();
  const ref = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=state-matrix' };

  function readAllNotes(): Promise<NoteRecord[]> {
    return withClipStore(CLIP_STORE.notes, 'readonly', (tx) =>
      promisifyRequest(tx.objectStore(CLIP_STORE.notes).getAll() as IDBRequest<NoteRecord[]>),
    );
  }

  function readSummary(): Promise<SummaryRecord[]> {
    return withClipStore(CLIP_STORE.summaries, 'readonly', (tx) =>
      promisifyRequest(tx.objectStore(CLIP_STORE.summaries).getAll() as IDBRequest<SummaryRecord[]>),
    );
  }

  beforeEach(() => {
    idbEnv.reset();
    chromeEnv.reset();
    vi.stubGlobal('indexedDB', idbEnv.indexedDB);
    vi.stubGlobal('IDBKeyRange', idbEnv.IDBKeyRange);
    vi.stubGlobal('chrome', chromeEnv.chrome);
  });

  afterEach(() => {
    idbEnv.reset();
    vi.unstubAllGlobals();
  });

  it('tracks mode changes live through chrome.storage.onChanged', async () => {
    expect(await readSyncState()).toEqual(INITIAL_SYNC_STATE);
    expect(await currentSyncMode()).toBe('signed_out');

    await updateSyncState({ mode: 'enabled', owner: 'u-1' });
    expect(await currentSyncMode()).toBe('enabled');

    await updateSyncState({ mode: 'read_only', deleteAfter: '2027-03-21T00:00:00Z' });
    expect(await currentSyncMode()).toBe('read_only');

    await updateSyncState({ mode: 'unavailable', deleteAfter: null, cursor: null });
    expect(await currentSyncMode()).toBe('unavailable');
  });

  it.each([
    {
      label: 'Guest (signed_out)',
      mode: 'signed_out' as SyncMode,
      expectedNewStatus: 'local',
      expectedLocalEditStatus: 'local',
    },
    {
      label: 'Free (cloud_sync: false -> unavailable)',
      mode: 'unavailable' as SyncMode,
      expectedNewStatus: 'local',
      expectedLocalEditStatus: 'local',
    },
    {
      label: 'Paid with sync disabled (unavailable)',
      mode: 'unavailable' as SyncMode,
      expectedNewStatus: 'local',
      expectedLocalEditStatus: 'local',
    },
    {
      label: 'Downgraded with retained data (read_only)',
      mode: 'read_only' as SyncMode,
      expectedNewStatus: 'local',
      expectedLocalEditStatus: 'local',
    },
    {
      label: 'Paid with sync enabled (enabled)',
      mode: 'enabled' as SyncMode,
      expectedNewStatus: 'pending',
      expectedLocalEditStatus: 'pending',
    },
  ])('$label writes and updates local records according to sync mode', async ({ mode, expectedNewStatus, expectedLocalEditStatus }) => {
    await updateSyncState({ mode, owner: mode === 'signed_out' ? null : 'u-matrix' });
    expect(await currentSyncMode()).toBe(mode);

    const created = await saveNote(ref, `note in ${mode}`, 10);
    expect(created.syncStatus).toBe(expectedNewStatus);

    await updateNoteText(created.id as number, `edited in ${mode}`);
    await saveInsight(CLIP_STORE.summaries, ref, `summary in ${mode}`);

    idbEnv.reopen();
    const notes = await readAllNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      text: `edited in ${mode}`,
      syncStatus: expectedLocalEditStatus,
      deleted: false,
    });
    expect((await readSummary())[0]).toMatchObject({
      text: `summary in ${mode}`,
      syncStatus: expectedNewStatus,
    });

    // Deleting a local record removes it immediately; deleting a pending record tombstones it.
    await deleteNote(created.id as number);
    idbEnv.reopen();
    const afterDelete = await readAllNotes();
    if (expectedLocalEditStatus === 'local') {
      expect(afterDelete).toEqual([]);
    } else {
      expect(afterDelete).toHaveLength(1);
      expect(afterDelete[0]).toMatchObject({ deleted: true, syncStatus: 'pending' });
    }
  });

  it('Downgraded with retained data (read_only): preserves previously synced records and tombstones them on delete without wiping', async () => {
    await updateSyncState({ mode: 'read_only', owner: 'u-downgraded', deleteAfter: '2027-03-21T00:00:00Z' });
    const retainedId = await withClipStore(CLIP_STORE.notes, 'readwrite', (tx) =>
      promisifyRequest(
        tx.objectStore(CLIP_STORE.notes).put({
          ...ref,
          clientId: 'retained-1',
          text: 'previously synced note',
          videoTimestamp: 5,
          createdAt: 1000,
          updatedAt: 1000,
          syncStatus: 'synced',
          deleted: false,
          lastAccessedAt: 1000,
        } satisfies NoteRecord) as IDBRequest<number>,
      ),
    );

    // Editing a retained synced note marks it pending locally (preserved, never wiped).
    await updateNoteText(retainedId, 'edited retained note');
    idbEnv.reopen();
    expect((await readAllNotes())[0]).toMatchObject({
      id: retainedId,
      text: 'edited retained note',
      syncStatus: 'pending',
      deleted: false,
    });

    // Deleting a retained synced/pending note creates a tombstone so the delete propagates while read_only.
    await deleteNote(retainedId);
    idbEnv.reopen();
    expect((await readAllNotes())[0]).toMatchObject({
      id: retainedId,
      syncStatus: 'pending',
      deleted: true,
    });
  });
});

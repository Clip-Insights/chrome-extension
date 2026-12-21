import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIP_STORE, type ClipStoreName, promisifyRequest, withClipStore } from '@/core/storage/clipDb';
import { deleteInsights, deleteNote, getInsight, getTimeline, saveInsight, saveNote, updateNoteText } from '@/core/storage/localStore';
import { createFakeChrome } from '@/core/storage/testing/fakeChrome';
import { createFakeIndexedDb } from '@/core/storage/testing/fakeIndexedDb';
import { updateSyncState } from '@/core/sync/state';
import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord } from '@/core/types';
import type { PushItem, ServerInsight, ServerNote } from './api';
import { applyServerItems, evictStale, getAccess, listByStatus, putAccess, serverCopy, settle } from './db';
import { drainOutbox } from './outbox';
import { EVICT_AFTER_MS } from './rules';

const idbEnv = createFakeIndexedDb();
const chromeEnv = createFakeChrome();

const REF = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=race-video' };
const T0 = 1_800_000_000_000;
const T1 = T0 + 1_000;
const T2 = T0 + 2_000;

function readById<T>(store: ClipStoreName, id: number): Promise<T | undefined> {
  return withClipStore(store, 'readonly', (tx) => promisifyRequest(tx.objectStore(store).get(id) as IDBRequest<T | undefined>));
}

function readAll<T>(store: ClipStoreName): Promise<T[]> {
  return withClipStore(store, 'readonly', (tx) => promisifyRequest(tx.objectStore(store).getAll() as IDBRequest<T[]>));
}

function putDirect<T extends object>(store: ClipStoreName, record: T): Promise<number> {
  return withClipStore(store, 'readwrite', (tx) => promisifyRequest(tx.objectStore(store).put(record) as IDBRequest<number>));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeValidAccessJwt(nowSec: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'HS256' })}.${encode({ user_id: 'u-sync', exp: nowSec + 3600 })}.sig`;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  idbEnv.reset();
  chromeEnv.reset();
  vi.stubGlobal('indexedDB', idbEnv.indexedDB);
  vi.stubGlobal('IDBKeyRange', idbEnv.IDBKeyRange);
  vi.stubGlobal('chrome', chromeEnv.chrome);
  await updateSyncState({ mode: 'enabled', owner: 'u-sync' });
});

afterEach(() => {
  idbEnv.reset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('outbox settle & reopen persistence races', () => {
  it('rejects a stale update acknowledgement when revision B superseded A, and keeps B pending after reopen', async () => {
    vi.setSystemTime(T1);
    const revA = await saveNote(REF, 'revision A', 12);
    expect(revA.id).toBeDefined();
    expect(revA.updatedAt).toBe(T1);
    expect(revA.syncStatus).toBe('pending');
    const id = revA.id as number;

    // User edits the note locally to revision B while revision A is in flight.
    vi.setSystemTime(T2);
    await updateNoteText(id, 'revision B');

    // Deliver revision A's acknowledgement (`sentUpdatedAt = T1`).
    const applied = await settle<NoteRecord>(CLIP_STORE.notes, id, T1, (current) => ({
      ...current,
      syncStatus: 'synced',
    }));
    expect(applied).toBe(false);

    // Revision B must remain intact and pending before reopen...
    const beforeReopen = await readById<NoteRecord>(CLIP_STORE.notes, id);
    expect(beforeReopen).toMatchObject({
      id,
      text: 'revision B',
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
    });

    // ...and must still be intact and pending after closing and reopening ClipInsightsDB.
    const opensBefore = idbEnv.openCount;
    idbEnv.reopen();
    expect(idbEnv.activeConnections).toBe(0);

    const afterReopen = await readById<NoteRecord>(CLIP_STORE.notes, id);
    expect(idbEnv.openCount).toBe(opensBefore + 1);
    expect(afterReopen).toMatchObject({
      id,
      text: 'revision B',
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
    });
    expect((await listByStatus<NoteRecord>(CLIP_STORE.notes, 'pending')).map((r) => r.id)).toEqual([id]);
  });

  it('rejects a stale delete ("remove") acknowledgement when superseded by a newer edit/re-create, and keeps the record pending after reopen', async () => {
    // Seed a queued delete tombstone at T1.
    const id = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      platform: REF.platform,
      contentId: REF.contentId,
      clientId: 'note-stale-delete',
      text: 'original text',
      videoTimestamp: 20,
      createdAt: T0,
      updatedAt: T1,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: T1,
    });

    // Supersede the queued delete with an edit / re-creation at T2 > T1.
    await putDirect<NoteRecord>(CLIP_STORE.notes, {
      id,
      platform: REF.platform,
      contentId: REF.contentId,
      clientId: 'note-stale-delete',
      text: 're-created revision B',
      videoTimestamp: 20,
      createdAt: T0,
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: T2,
    });

    // Deliver T1's delete acknowledgement (`'remove'`).
    const applied = await settle<NoteRecord>(CLIP_STORE.notes, id, T1, () => 'remove');
    expect(applied).toBe(false);

    // Reopen storage and verify the record was NOT deleted and remains pending.
    const opensBefore = idbEnv.openCount;
    idbEnv.reopen();
    const afterReopen = await readById<NoteRecord>(CLIP_STORE.notes, id);
    expect(idbEnv.openCount).toBe(opensBefore + 1);
    expect(afterReopen).toMatchObject({
      id,
      text: 're-created revision B',
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
    });
  });

  it('rejects a stale update ack when the user deleted the note into a tombstone while the update was in flight', async () => {
    vi.setSystemTime(T1);
    const revA = await saveNote(REF, 'soon deleted', 5);
    const id = revA.id as number;

    vi.setSystemTime(T2);
    await deleteNote(id);

    // Delivering revA's `'synced'` ack must NOT overwrite the pending delete tombstone.
    const applied = await settle<NoteRecord>(CLIP_STORE.notes, id, T1, (current) => ({
      ...current,
      syncStatus: 'synced',
    }));
    expect(applied).toBe(false);

    idbEnv.reopen();
    const afterReopen = await readById<NoteRecord>(CLIP_STORE.notes, id);
    expect(afterReopen).toMatchObject({
      id,
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: true,
    });
  });

  it('rejects a stale server-copy replacement when revision B superseded A locally', async () => {
    vi.setSystemTime(T1);
    const revA = await saveNote(REF, 'revision A', 14);
    const id = revA.id as number;

    vi.setSystemTime(T2);
    await updateNoteText(id, 'revision B');

    const staleServerCopy: ServerNote = {
      type: 'note',
      client_id: revA.clientId,
      platform: REF.platform,
      content_id: REF.contentId,
      text: 'older server text',
      video_timestamp: 14,
      created_at: T1,
      updated_at: T1 + 500,
      deleted: false,
    };
    const applied = await settle<NoteRecord>(
      CLIP_STORE.notes,
      id,
      T1,
      (current) => serverCopy(staleServerCopy, current, T2) as NoteRecord,
    );
    expect(applied).toBe(false);

    idbEnv.reopen();
    expect(await readById<NoteRecord>(CLIP_STORE.notes, id)).toMatchObject({
      id,
      text: 'revision B',
      updatedAt: T2,
      syncStatus: 'pending',
    });
  });

  it('applies matching updatedAt settlements cleanly for both updates and removals and persists across reopen', async () => {
    vi.setSystemTime(T1);
    const keepNote = await saveNote(REF, 'exact match update', 10);
    const removeId = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      platform: REF.platform,
      contentId: REF.contentId,
      clientId: 'note-exact-delete',
      text: '',
      videoTimestamp: 15,
      createdAt: T0,
      updatedAt: T1,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: T1,
    });

    const settledUpdate = await settle<NoteRecord>(CLIP_STORE.notes, keepNote.id as number, T1, (current) => ({
      ...current,
      syncStatus: 'synced',
    }));
    const settledDelete = await settle<NoteRecord>(CLIP_STORE.notes, removeId, T1, () => 'remove');
    const missingRecord = await settle<NoteRecord>(CLIP_STORE.notes, 999_999, T1, () => 'remove');

    expect(settledUpdate).toBe(true);
    expect(settledDelete).toBe(true);
    expect(missingRecord).toBe(false);

    const opensBefore = idbEnv.openCount;
    idbEnv.reopen();
    expect(await readById<NoteRecord>(CLIP_STORE.notes, keepNote.id as number)).toMatchObject({
      id: keepNote.id,
      text: 'exact match update',
      updatedAt: T1,
      syncStatus: 'synced',
      deleted: false,
    });
    expect(idbEnv.openCount).toBe(opensBefore + 1);
    expect(await readById<NoteRecord>(CLIP_STORE.notes, removeId)).toBeUndefined();
  });

  it('preserves revision B end-to-end through drainOutbox when edited mid-push, then syncs B on the next run', async () => {
    const { storeToken } = await import('@/core/auth/tokenStore');
    const access = makeValidAccessJwt(Math.floor(T0 / 1000));
    await storeToken('access', access);
    await storeToken('refresh', access);

    vi.setSystemTime(T1);
    const revA = await saveNote(REF, 'revision A', 30);
    const id = revA.id as number;

    const pushedPayloads: PushItem[][] = [];
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith('/api/sync/push/')) throw new Error(`Unexpected URL: ${url}`);
      const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
      pushedPayloads.push(body.items);

      // On the first push (revision A), simulate the user editing the note to
      // revision B while the network request is still in flight.
      if (pushedPayloads.length === 1) {
        vi.setSystemTime(T2);
        await updateNoteText(id, 'revision B');
      }

      const item = body.items[0] as Extract<PushItem, { type: 'note' }>;
      const serverNote: ServerNote = {
        type: 'note',
        client_id: item.client_id,
        platform: item.platform,
        content_id: item.content_id,
        text: item.text,
        video_timestamp: item.video_timestamp,
        created_at: item.created_at,
        updated_at: item.updated_at,
        deleted: item.deleted,
      };
      return jsonResponse({
        results: [{ type: 'note', client_id: item.client_id, content_id: item.content_id, status: 'applied', item: serverNote }],
      });
    });

    await drainOutbox('enabled');

    // First push sent revision A (T1), but revision B (T2) must remain pending across reopen.
    expect(pushedPayloads).toHaveLength(1);
    expect(pushedPayloads[0][0]).toMatchObject({ type: 'note', text: 'revision A', updated_at: T1 });

    idbEnv.reopen();
    expect(await readById<NoteRecord>(CLIP_STORE.notes, id)).toMatchObject({
      id,
      text: 'revision B',
      updatedAt: T2,
      syncStatus: 'pending',
    });

    // Next outbox run picks up revision B (T2) and settles it cleanly.
    await drainOutbox('enabled');
    expect(pushedPayloads).toHaveLength(2);
    expect(pushedPayloads[1][0]).toMatchObject({ type: 'note', text: 'revision B', updated_at: T2 });

    idbEnv.reopen();
    expect(await readById<NoteRecord>(CLIP_STORE.notes, id)).toMatchObject({
      id,
      text: 'revision B',
      updatedAt: T2,
      syncStatus: 'synced',
    });
  });

  it('preserves a regenerated summary end-to-end through drainOutbox when a stale delete ack lands after re-create', async () => {
    const { storeToken } = await import('@/core/auth/tokenStore');
    const access = makeValidAccessJwt(Math.floor(T0 / 1000));
    await storeToken('access', access);
    await storeToken('refresh', access);

    // Existing synced summary is deleted at T1 -> becomes a pending tombstone.
    const summaryId = await putDirect<SummaryRecord>(CLIP_STORE.summaries, {
      platform: REF.platform,
      contentId: REF.contentId,
      text: 'old summary',
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: T0,
    });
    vi.setSystemTime(T1);
    await deleteInsights(REF);

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith('/api/sync/push/')) throw new Error(`Unexpected URL: ${url}`);
      const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
      const sent = body.items[0] as Extract<PushItem, { type: 'summary' | 'keypoints' }>;
      expect(sent).toMatchObject({ type: 'summary', deleted: true, updated_at: T1 });

      // While delete@T1 is in flight, user regenerates summary at T2 (same row id).
      vi.setSystemTime(T2);
      await saveInsight(CLIP_STORE.summaries, REF, 'freshly regenerated summary');

      const serverSummary: ServerInsight = {
        type: 'summary',
        client_id: null,
        platform: sent.platform,
        content_id: sent.content_id,
        text: '',
        updated_at: T1,
        deleted: true,
      };
      return jsonResponse({
        results: [{ type: 'summary', client_id: null, content_id: sent.content_id, status: 'applied', item: serverSummary }],
      });
    });

    await drainOutbox('enabled');

    // Stale delete ack must NOT remove the regenerated summary, even after reopen.
    idbEnv.reopen();
    const persisted = await readById<SummaryRecord>(CLIP_STORE.summaries, summaryId);
    expect(persisted).toMatchObject({
      id: summaryId,
      text: 'freshly regenerated summary',
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
    });
    expect((await getInsight(CLIP_STORE.summaries, REF))?.text).toBe('freshly regenerated summary');
  });
});

describe('applyServerItems and evictStale persistence guarantees', () => {
  it('never overwrites or deletes a newer pending local edit when a stale server item or delete arrives', async () => {
    const id = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      platform: REF.platform,
      contentId: REF.contentId,
      clientId: 'note-lww',
      text: 'newer local edit',
      videoTimestamp: 10,
      createdAt: T0,
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: T2,
    });
    await putAccess({ platform: REF.platform, contentId: REF.contentId, lastOpenedAt: T2, evicted: false });

    const staleDelete: ServerNote = {
      type: 'note',
      client_id: 'note-lww',
      platform: REF.platform,
      content_id: REF.contentId,
      text: '',
      video_timestamp: 10,
      created_at: T0,
      updated_at: T1,
      deleted: true,
    };
    const applied = await applyServerItems([staleDelete], T2, true);
    expect(applied.changed.size).toBe(0);

    idbEnv.reopen();
    expect(await readById<NoteRecord>(CLIP_STORE.notes, id)).toMatchObject({
      id,
      text: 'newer local edit',
      updatedAt: T2,
      syncStatus: 'pending',
      deleted: false,
    });
    expect((await getTimeline(REF)).map((item) => item.data.id)).toEqual([id]);
  });

  it('evictStale drops only stale synced records and preserves pending, error, and local records across all four stores and after reopen', async () => {
    const staleRef = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=stale-video' };
    const freshRef = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=fresh-video' };
    const now = T0 + 10 * 24 * 60 * 60 * 1000;
    const oldOpen = now - EVICT_AFTER_MS - 1_000;
    const recentOpen = now - EVICT_AFTER_MS + 60_000;

    await putAccess({ platform: staleRef.platform, contentId: staleRef.contentId, lastOpenedAt: oldOpen, evicted: false });
    await putAccess({ platform: freshRef.platform, contentId: freshRef.contentId, lastOpenedAt: recentOpen, evicted: false });

    // Stale video: synced, pending, error, and local across notes & screenshots.
    for (const status of ['synced', 'pending', 'error', 'local'] as const) {
      await putDirect<NoteRecord>(CLIP_STORE.notes, {
        platform: staleRef.platform,
        contentId: staleRef.contentId,
        clientId: `stale-note-${status}`,
        text: `note-${status}`,
        videoTimestamp: 1,
        createdAt: T0,
        updatedAt: T0,
        syncStatus: status,
        ...(status === 'error' ? { syncError: 'note_too_long' } : {}),
        deleted: false,
        lastAccessedAt: T0,
      });
      await putDirect<ScreenshotRecord>(CLIP_STORE.screenshots, {
        platform: staleRef.platform,
        contentId: staleRef.contentId,
        clientId: `stale-shot-${status}`,
        blob: new Blob(['img'], { type: 'image/jpeg' }),
        width: 320,
        height: 180,
        blobEvicted: false,
        videoTimestamp: 2,
        createdAt: T0,
        updatedAt: T0,
        syncStatus: status,
        ...(status === 'error' ? { syncError: 'storage_limit' } : {}),
        deleted: false,
        lastAccessedAt: T0,
      });
    }

    // Stale videos for insights (unique per content): one synced (evictable), one pending, one error.
    const stalePendingInsightRef = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=stale-pending-insight' };
    const staleErrorInsightRef = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=stale-error-insight' };
    await putAccess({ ...stalePendingInsightRef, lastOpenedAt: oldOpen, evicted: false });
    await putAccess({ ...staleErrorInsightRef, lastOpenedAt: oldOpen, evicted: false });

    await putDirect<SummaryRecord>(CLIP_STORE.summaries, {
      ...staleRef,
      text: 'synced summary',
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: T0,
    });
    await putDirect<KeypointsRecord>(CLIP_STORE.keypoints, {
      ...staleRef,
      text: '["synced kp"]',
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: T0,
    });
    await putDirect<SummaryRecord>(CLIP_STORE.summaries, {
      ...stalePendingInsightRef,
      text: 'pending summary',
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: T0,
    });
    await putDirect<KeypointsRecord>(CLIP_STORE.keypoints, {
      ...staleErrorInsightRef,
      text: '["error kp"]',
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'error',
      syncError: 'rejected',
      deleted: false,
      lastAccessedAt: T0,
    });

    // Fresh video's synced note must NOT be evicted.
    await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...freshRef,
      clientId: 'fresh-note-synced',
      text: 'fresh synced',
      videoTimestamp: 3,
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: recentOpen,
    });

    const evictedCount = await evictStale(now);
    // Only the 4 stale synced records (note, screenshot, summary, keypoints) are evicted.
    expect(evictedCount).toBe(4);

    idbEnv.reopen();
    const notes = await readAll<NoteRecord>(CLIP_STORE.notes);
    const shots = await readAll<ScreenshotRecord>(CLIP_STORE.screenshots);
    const summaries = await readAll<SummaryRecord>(CLIP_STORE.summaries);
    const keypoints = await readAll<KeypointsRecord>(CLIP_STORE.keypoints);

    expect(notes.map((r) => r.clientId).sort()).toEqual([
      'fresh-note-synced',
      'stale-note-error',
      'stale-note-local',
      'stale-note-pending',
    ]);
    expect(shots.map((r) => r.clientId).sort()).toEqual([
      'stale-shot-error',
      'stale-shot-local',
      'stale-shot-pending',
    ]);
    expect(summaries.map((r) => [r.contentId, r.syncStatus])).toEqual([[stalePendingInsightRef.contentId, 'pending']]);
    expect(keypoints.map((r) => [r.contentId, r.syncStatus])).toEqual([[staleErrorInsightRef.contentId, 'error']]);
    expect((await getAccess(staleRef))?.evicted).toBe(true);
    expect((await getAccess(freshRef))?.evicted).toBe(false);
  });
});

describe('fakeIndexedDb transaction serialization and abort semantics', () => {
  it('serializes overlapping readwrite transactions on the same store without dropping writes', async () => {
    const id = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'serial-note',
      text: 'start',
      videoTimestamp: 1,
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: T0,
    });

    const tx1 = withClipStore(CLIP_STORE.notes, 'readwrite', async (tx) => {
      const store = tx.objectStore(CLIP_STORE.notes);
      const record = await promisifyRequest(store.get(id) as IDBRequest<NoteRecord>);
      await promisifyRequest(store.put({ ...record, text: `${record.text}->tx1`, updatedAt: T1 }));
    });

    const tx2 = withClipStore(CLIP_STORE.notes, 'readwrite', async (tx) => {
      const store = tx.objectStore(CLIP_STORE.notes);
      const record = await promisifyRequest(store.get(id) as IDBRequest<NoteRecord>);
      await promisifyRequest(store.put({ ...record, text: `${record.text}->tx2`, updatedAt: T2 }));
    });

    await Promise.all([tx1, tx2]);

    idbEnv.reopen();
    expect(await readById<NoteRecord>(CLIP_STORE.notes, id)).toMatchObject({
      id,
      text: 'start->tx1->tx2',
      updatedAt: T2,
    });
  });

  it('rejects unsettled requests with AbortError and rolls back writes when a transaction aborts', async () => {
    const id = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'abort-note',
      text: 'original',
      videoTimestamp: 2,
      createdAt: T0,
      updatedAt: T0,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: T0,
    });

    let pendingReqPromise!: Promise<unknown>;
    await expect(
      withClipStore(CLIP_STORE.notes, 'readwrite', async (tx) => {
        const store = tx.objectStore(CLIP_STORE.notes);
        await promisifyRequest(store.put({ ...(await promisifyRequest(store.get(id) as IDBRequest<NoteRecord>)), text: 'rolled-back' }));
        pendingReqPromise = promisifyRequest(store.get(id));
        tx.abort();
        await pendingReqPromise;
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    await expect(pendingReqPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(await readById<NoteRecord>(CLIP_STORE.notes, id)).toMatchObject({
      id,
      text: 'original',
    });
  });
});

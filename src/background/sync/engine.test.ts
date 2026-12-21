import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIP_STORE, type ClipStoreName, promisifyRequest, withClipStore } from '@/core/storage/clipDb';
import { deleteNote, getInsight, getTimeline, saveNote, updateNoteText } from '@/core/storage/localStore';
import { createFakeChrome } from '@/core/storage/testing/fakeChrome';
import { createFakeIndexedDb } from '@/core/storage/testing/fakeIndexedDb';
import { readSyncState, updateSyncState } from '@/core/sync/state';
import { clearTokens, getToken, storeToken } from '@/core/auth/tokenStore';
import type { NoteRecord, ScreenshotRecord, SummaryRecord } from '@/core/types';
import type { PushItem, ServerInsight, ServerNote, ServerScreenshot, StatusResponse } from './api';
import { openContent } from './content';
import { putAccess } from './db';
import { requestSync } from './engine';

const idbEnv = createFakeIndexedDb();
const chromeEnv = createFakeChrome();

const REF = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=matrix-vid' };
const NOW = 1_800_000_000_000;

function makeJwt(userId: string, expSec: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'HS256' })}.${encode({ user_id: userId, exp: expSec })}.sig`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function putDirect<T extends object>(store: ClipStoreName, record: T): Promise<number> {
  return withClipStore(store, 'readwrite', (tx) => promisifyRequest(tx.objectStore(store).put(record) as IDBRequest<number>));
}

function readAll<T>(store: ClipStoreName): Promise<T[]> {
  return withClipStore(store, 'readonly', (tx) => promisifyRequest(tx.objectStore(store).getAll() as IDBRequest<T[]>));
}

async function signInAs(userId: string): Promise<void> {
  const token = makeJwt(userId, Math.floor(NOW / 1000) + 3600);
  await storeToken('access', token);
  await storeToken('refresh', token);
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

describe('account capability & sync-mode matrix (engine + outbox + openContent + localStore)', () => {
  it('1. Guest (signed out): forbids all sync network calls and keeps local writes strictly local', async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error('Guest must never issue sync network requests');
    });
    vi.stubGlobal('fetch', fetchSpy);

    await updateSyncState({ mode: 'enabled', owner: 'old-owner' });
    await requestSync(true);

    expect((await readSyncState()).mode).toBe('signed_out');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Local writes succeed as `local` and deletes remove immediately without tombstones.
    const note = await saveNote(REF, 'guest note', 10);
    expect(note.syncStatus).toBe('local');
    await updateNoteText(note.id as number, 'guest edited');
    expect((await readAll<NoteRecord>(CLIP_STORE.notes))[0]).toMatchObject({
      text: 'guest edited',
      syncStatus: 'local',
      deleted: false,
    });
    await deleteNote(note.id as number);
    expect(await readAll<NoteRecord>(CLIP_STORE.notes)).toEqual([]);

    // Opening content records visit locally but makes zero server calls.
    expect(await openContent(REF)).toEqual({ changed: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('2. Free (cloud_sync: false -> unavailable): checks status only, forbids push/pull/upload/content, and keeps writes local', async () => {
    await signInAs('user-free');
    const calledPaths: string[] = [];

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const pathname = new URL(String(input)).pathname;
      calledPaths.push(pathname);
      if (pathname === '/api/sync/status/') {
        const status: StatusResponse = { mode: 'unavailable', plan: 'free', read_only_since: null, delete_after: null };
        return jsonResponse(status);
      }
      throw new Error(`Forbidden sync endpoint for Free account: ${pathname}`);
    });

    await requestSync(true);

    expect(await readSyncState()).toMatchObject({ mode: 'unavailable', owner: 'user-free', cursor: null });
    expect(calledPaths).toEqual(['/api/sync/status/']);

    const note = await saveNote(REF, 'free local note', 15);
    expect(note.syncStatus).toBe('local');
    expect(await openContent(REF)).toEqual({ changed: false });
    expect(calledPaths).toEqual(['/api/sync/status/']);
  });

  it('3. Paid plan with sync disabled (mode: unavailable): drives behavior from sync mode, never uploads/pulls, and preserves local data', async () => {
    await signInAs('user-pro-disabled');
    // Seed an existing local note before sync status reports `unavailable` for a paid plan.
    const existing = await saveNote(REF, 'kept locally on pro without sync', 25);
    expect(existing.syncStatus).toBe('local');

    const calledPaths: string[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const pathname = new URL(String(input)).pathname;
      calledPaths.push(pathname);
      if (pathname === '/api/sync/status/') {
        // Paid plan slug `'pro'` whose sync capability/mode is disabled (`unavailable`).
        const status: StatusResponse = { mode: 'unavailable', plan: 'pro', read_only_since: null, delete_after: null };
        return jsonResponse(status);
      }
      throw new Error(`Forbidden sync endpoint when sync is disabled: ${pathname}`);
    });

    await requestSync(true);

    expect(await readSyncState()).toMatchObject({ mode: 'unavailable', owner: 'user-pro-disabled', cursor: null });
    expect(calledPaths).toEqual(['/api/sync/status/']);

    // Existing record is NOT queued to `pending` and NOT wiped; new writes stay `local`.
    const second = await saveNote(REF, 'second local note', 30);
    expect(second.syncStatus).toBe('local');
    expect(await openContent(REF)).toEqual({ changed: false });
    expect(calledPaths).toEqual(['/api/sync/status/']);

    idbEnv.reopen();
    const notes = await readAll<NoteRecord>(CLIP_STORE.notes);
    expect(notes.map((n) => [n.text, n.syncStatus])).toEqual([
      ['kept locally on pro without sync', 'local'],
      ['second local note', 'local'],
    ]);
  });

  it('4. Downgraded account with retained data: permits read/pull/deletes in read_only, forbids uploads, and preserves all live data locally when transitioning to unavailable', async () => {
    await signInAs('user-downgraded');
    // User was previously on a paid syncing plan (`enabled`) with local synced, pending, and error data
    // on a recently opened video (so cache eviction does not drop it).
    await updateSyncState({ mode: 'enabled', owner: 'user-downgraded', cursor: 'cur-1' });
    await putAccess({ ...REF, lastOpenedAt: NOW, evicted: false });

    const syncedNoteId = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'retained-synced-note',
      text: 'retained synced note',
      videoTimestamp: 10,
      createdAt: NOW - 10_000,
      updatedAt: NOW - 10_000,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: NOW,
    });
    const pendingEditId = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'retained-pending-edit',
      text: 'unsent edit kept locally',
      videoTimestamp: 20,
      createdAt: NOW - 5_000,
      updatedAt: NOW - 5_000,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: NOW,
    });
    const pendingDeleteId = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'retained-pending-delete',
      text: '',
      videoTimestamp: 30,
      createdAt: NOW - 4_000,
      updatedAt: NOW - 4_000,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: NOW,
    });
    const errorNoteId = await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'retained-error-note',
      text: 'failed sync note preserved',
      videoTimestamp: 40,
      createdAt: NOW - 3_000,
      updatedAt: NOW - 3_000,
      syncStatus: 'error',
      syncError: 'note_too_long',
      deleted: false,
      lastAccessedAt: NOW,
    });
    const syncedShotId = await putDirect<ScreenshotRecord>(CLIP_STORE.screenshots, {
      ...REF,
      clientId: 'retained-synced-shot',
      blob: new Blob(['jpeg-bytes'], { type: 'image/jpeg' }),
      width: 640,
      height: 360,
      blobEvicted: false,
      videoTimestamp: 12,
      createdAt: NOW - 8_000,
      updatedAt: NOW - 8_000,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: NOW,
    });
    const pendingShotId = await putDirect<ScreenshotRecord>(CLIP_STORE.screenshots, {
      ...REF,
      clientId: 'retained-pending-shot',
      blob: new Blob(['unsent-shot'], { type: 'image/jpeg' }),
      width: 640,
      height: 360,
      blobEvicted: false,
      videoTimestamp: 18,
      createdAt: NOW - 6_000,
      updatedAt: NOW - 6_000,
      syncStatus: 'pending',
      deleted: false,
      lastAccessedAt: NOW,
    });
    const syncedSummaryId = await putDirect<SummaryRecord>(CLIP_STORE.summaries, {
      ...REF,
      text: 'retained summary',
      createdAt: NOW - 9_000,
      updatedAt: NOW - 9_000,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: NOW,
    });

    // --- Phase A: 90-day read_only grace period after downgrade (`cloud_sync: false` with retained data) ---
    let serverMode: StatusResponse['mode'] = 'read_only';
    const pushedItems: PushItem[] = [];
    const calledPaths: string[] = [];

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      calledPaths.push(pathname);
      if (pathname === '/api/sync/status/') {
        return jsonResponse({
          mode: serverMode,
          plan: 'free',
          read_only_since: serverMode === 'read_only' ? '2026-12-21T00:00:00Z' : null,
          delete_after: serverMode === 'read_only' ? '2027-03-21T00:00:00Z' : null,
        } satisfies StatusResponse);
      }
      if (pathname === '/api/sync/push/') {
        const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
        pushedItems.push(...body.items);
        return jsonResponse({
          results: body.items.map((item) => {
            const note = item as Extract<PushItem, { type: 'note' }>;
            const serverCopy: ServerNote = {
              type: 'note',
              client_id: note.client_id,
              platform: note.platform,
              content_id: note.content_id,
              text: note.text,
              video_timestamp: note.video_timestamp,
              created_at: note.created_at,
              updated_at: note.updated_at,
              deleted: note.deleted,
            };
            return { type: 'note', client_id: note.client_id, content_id: note.content_id, status: 'applied', item: serverCopy };
          }),
        });
      }
      if (pathname === '/api/sync/changes/') {
        return jsonResponse({ items: [], next_cursor: 'cur-2', has_more: false });
      }
      if (pathname === '/api/sync/content/') {
        const retainedItems: Array<ServerNote | ServerScreenshot | ServerInsight> = [
          {
            type: 'note',
            client_id: 'retained-synced-note',
            platform: REF.platform,
            content_id: REF.contentId,
            text: 'retained synced note',
            video_timestamp: 10,
            created_at: NOW - 10_000,
            updated_at: NOW - 10_000,
            deleted: false,
          },
          {
            type: 'screenshot',
            client_id: 'retained-synced-shot',
            platform: REF.platform,
            content_id: REF.contentId,
            video_timestamp: 12,
            width: 640,
            height: 360,
            created_at: NOW - 8_000,
            updated_at: NOW - 8_000,
            deleted: false,
            content_type: 'image/jpeg',
            size_bytes: 10,
            status: 'committed',
            image_url: null,
          },
          {
            type: 'summary',
            client_id: null,
            platform: REF.platform,
            content_id: REF.contentId,
            text: 'retained summary',
            updated_at: NOW - 9_000,
            deleted: false,
          },
        ];
        return jsonResponse({ items: retainedItems });
      }
      throw new Error(`Unexpected sync request in ${serverMode}: ${pathname}`);
    });

    await requestSync(true);

    // State enters read_only with deleteAfter; ONLY the pending delete was pushed (no live edits, no screenshot upload).
    expect(await readSyncState()).toMatchObject({
      mode: 'read_only',
      owner: 'user-downgraded',
      cursor: 'cur-2',
      deleteAfter: '2027-03-21T00:00:00Z',
    });
    expect(pushedItems).toHaveLength(1);
    expect(pushedItems[0]).toMatchObject({ client_id: 'retained-pending-delete', deleted: true });
    expect(calledPaths).not.toContain('/api/sync/screenshots/upload-url/');
    expect(calledPaths).toContain('/api/sync/changes/');

    // Opening content is permitted in `read_only` (hydrates from `/api/sync/content/`).
    await openContent(REF);
    expect(calledPaths).toContain('/api/sync/content/');

    // New writes during read_only stay local; retained synced/pending/error records are NOT wiped.
    const newLocal = await saveNote(REF, 'new note while read_only', 50);
    expect(newLocal.syncStatus).toBe('local');

    const notesAfterReadOnly = await readAll<NoteRecord>(CLIP_STORE.notes);
    expect(notesAfterReadOnly.map((n) => [n.id, n.syncStatus])).toEqual([
      [syncedNoteId, 'synced'],
      [pendingEditId, 'pending'],
      [errorNoteId, 'error'],
      [newLocal.id, 'local'],
    ]);
    // Tombstone that was acknowledged is removed; pending delete id is gone.
    expect(notesAfterReadOnly.some((n) => n.id === pendingDeleteId)).toBe(false);
    expect((await readAll<ScreenshotRecord>(CLIP_STORE.screenshots)).map((s) => [s.id, s.syncStatus])).toEqual([
      [syncedShotId, 'synced'],
      [pendingShotId, 'pending'],
    ]);

    // --- Phase B: Read-only window ends -> server transitions to `unavailable` ---
    serverMode = 'unavailable';
    calledPaths.length = 0;
    await requestSync(true);

    expect(await readSyncState()).toMatchObject({
      mode: 'unavailable',
      owner: 'user-downgraded',
      cursor: null,
      deleteAfter: null,
    });
    expect(calledPaths).toEqual(['/api/sync/status/']);

    // Reopen storage and verify EVERY live retained record was preserved locally as `local` (zero data wiped!).
    idbEnv.reopen();
    const notesAfterRelease = await readAll<NoteRecord>(CLIP_STORE.notes);
    expect(notesAfterRelease.map((n) => ({ id: n.id, text: n.text, status: n.syncStatus, error: n.syncError }))).toEqual([
      { id: syncedNoteId, text: 'retained synced note', status: 'local', error: undefined },
      { id: pendingEditId, text: 'unsent edit kept locally', status: 'local', error: undefined },
      { id: errorNoteId, text: 'failed sync note preserved', status: 'local', error: undefined },
      { id: newLocal.id, text: 'new note while read_only', status: 'local', error: undefined },
    ]);
    const shotsAfterRelease = await readAll<ScreenshotRecord>(CLIP_STORE.screenshots);
    expect(shotsAfterRelease.map((s) => [s.id, s.syncStatus])).toEqual([
      [syncedShotId, 'local'],
      [pendingShotId, 'local'],
    ]);
    const summaryAfterRelease = await getInsight(CLIP_STORE.summaries, REF);
    expect(summaryAfterRelease).toMatchObject({
      id: syncedSummaryId,
      text: 'retained summary',
      syncStatus: 'local',
    });
    expect(await getTimeline(REF)).toHaveLength(6);

    // Once unavailable, openContent does NOT hit the network.
    expect(await openContent(REF)).toEqual({ changed: false });
    expect(calledPaths).toEqual(['/api/sync/status/']);
  });

  it('contrast — Paid plan with sync enabled: queues local records, pushes outbox, pulls changes, and hydrates openContent', async () => {
    await signInAs('user-pro-enabled');
    // Pre-existing local note created before sync turned on.
    const preSyncNote = await saveNote(REF, 'written before upgrade', 5);
    expect(preSyncNote.syncStatus).toBe('local');

    const calledPaths: string[] = [];
    const pushedItems: PushItem[] = [];

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      calledPaths.push(pathname);
      if (pathname === '/api/sync/status/') {
        return jsonResponse({ mode: 'enabled', plan: 'pro', read_only_since: null, delete_after: null } satisfies StatusResponse);
      }
      if (pathname === '/api/sync/push/') {
        const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
        pushedItems.push(...body.items);
        return jsonResponse({
          results: body.items.map((item) => {
            const note = item as Extract<PushItem, { type: 'note' }>;
            return {
              type: 'note',
              client_id: note.client_id,
              content_id: note.content_id,
              status: 'applied',
              item: {
                type: 'note',
                client_id: note.client_id,
                platform: note.platform,
                content_id: note.content_id,
                text: note.text,
                video_timestamp: note.video_timestamp,
                created_at: note.created_at,
                updated_at: note.updated_at,
                deleted: note.deleted,
              } satisfies ServerNote,
            };
          }),
        });
      }
      if (pathname === '/api/sync/changes/') {
        return jsonResponse({ items: [], next_cursor: 'cur-pro-1', has_more: false });
      }
      if (pathname === '/api/sync/content/') {
        return jsonResponse({ items: [] });
      }
      throw new Error(`Unexpected URL: ${pathname}`);
    });

    await requestSync(true);

    expect(await readSyncState()).toMatchObject({ mode: 'enabled', owner: 'user-pro-enabled', cursor: 'cur-pro-1' });
    expect(pushedItems).toHaveLength(1);
    expect(pushedItems[0]).toMatchObject({ type: 'note', text: 'written before upgrade' });

    const postSyncNote = await saveNote(REF, 'written while enabled', 12);
    expect(postSyncNote.syncStatus).toBe('pending');

    await openContent(REF);
    expect(calledPaths).toEqual([
      '/api/sync/status/',
      '/api/sync/push/',
      '/api/sync/changes/',
      '/api/sync/content/',
    ]);
  });
});

describe('sync auth recovery & cross-account protection (background/sync/api + engine)', () => {
  function bearerOf(init?: RequestInit): string | null {
    const headers = init?.headers as Record<string, string> | undefined;
    const auth = headers?.Authorization ?? headers?.authorization ?? null;
    return auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
  }

  it('refreshes once on 401 during sync, retries the call, and completes without duplicate pushes', async () => {
    const nowSec = Math.floor(NOW / 1000);
    const revokedAccess = makeJwt('user-refresh', nowSec + 300);
    const freshAccess = makeJwt('user-refresh', nowSec + 3600);
    const validRefresh = makeJwt('user-refresh', nowSec + 86_400);
    await storeToken('access', revokedAccess);
    await storeToken('refresh', validRefresh);

    await updateSyncState({ mode: 'enabled', owner: 'user-refresh', cursor: 'cur-prev' });
    const note = await saveNote(REF, 'sync after 401 refresh', 7);
    expect(note.syncStatus).toBe('pending');

    let refreshCalls = 0;
    let pushAttempts = 0;
    const committedPushes: PushItem[] = [];

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/api/account/refresh-token/') {
        refreshCalls += 1;
        return jsonResponse({ access: freshAccess });
      }
      if (pathname === '/api/sync/status/') {
        return jsonResponse({ mode: 'enabled', plan: 'pro', read_only_since: null, delete_after: null } satisfies StatusResponse);
      }
      if (pathname === '/api/sync/push/') {
        pushAttempts += 1;
        if (bearerOf(init) !== freshAccess) {
          return jsonResponse({ detail: 'Token revoked' }, 401);
        }
        const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
        committedPushes.push(...body.items);
        return jsonResponse({
          results: body.items.map((item) => {
            const n = item as Extract<PushItem, { type: 'note' }>;
            return {
              type: 'note',
              client_id: n.client_id,
              content_id: n.content_id,
              status: 'applied',
              item: {
                type: 'note',
                client_id: n.client_id,
                platform: n.platform,
                content_id: n.content_id,
                text: n.text,
                video_timestamp: n.video_timestamp,
                created_at: n.created_at,
                updated_at: n.updated_at,
                deleted: n.deleted,
              } satisfies ServerNote,
            };
          }),
        });
      }
      if (pathname === '/api/sync/changes/') {
        return jsonResponse({ items: [], next_cursor: 'cur-refreshed', has_more: false });
      }
      throw new Error(`Unexpected URL: ${pathname}`);
    });

    await requestSync(true);

    expect(refreshCalls).toBe(1);
    expect(pushAttempts).toBe(2);
    expect(committedPushes).toHaveLength(1);
    expect(await getToken('access')).toBe(freshAccess);
    expect(await readSyncState()).toMatchObject({ mode: 'enabled', owner: 'user-refresh', cursor: 'cur-refreshed', lastError: null });
    expect((await readAll<NoteRecord>(CLIP_STORE.notes))[0].syncStatus).toBe('synced');
  });

  it('stops cleanly and marks signed_out when the retried sync call also returns 401', async () => {
    const nowSec = Math.floor(NOW / 1000);
    const revokedAccess = makeJwt('user-disabled', nowSec + 300);
    const freshAccess = makeJwt('user-disabled', nowSec + 3600);
    const validRefresh = makeJwt('user-disabled', nowSec + 86_400);
    await storeToken('access', revokedAccess);
    await storeToken('refresh', validRefresh);

    let statusCalls = 0;
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/api/account/refresh-token/') {
        refreshCalls += 1;
        return jsonResponse({ access: freshAccess });
      }
      if (pathname === '/api/sync/status/') {
        statusCalls += 1;
        return jsonResponse({ detail: 'Account disabled' }, 401);
      }
      throw new Error(`Unexpected URL: ${pathname}`);
    });

    await requestSync(true);

    expect(refreshCalls).toBe(1);
    expect(statusCalls).toBe(2);
    expect(await readSyncState()).toMatchObject({ mode: 'signed_out', lastError: 'signed_out' });
  });

  it('stops cleanly without pushing when tokens are cleared mid-sync', async () => {
    await signInAs('user-logout-mid-sync');
    await updateSyncState({ mode: 'enabled', owner: 'user-logout-mid-sync' });
    await saveNote(REF, 'unsent note before logout', 12);

    const calledPaths: string[] = [];

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const pathname = new URL(String(input)).pathname;
      calledPaths.push(pathname);
      if (pathname === '/api/sync/status/') {
        // User signs out while status/ is in flight.
        await clearTokens();
        return jsonResponse({ mode: 'enabled', plan: 'pro', read_only_since: null, delete_after: null } satisfies StatusResponse);
      }
      throw new Error(`Must not call ${pathname} after tokens were cleared`);
    });

    await requestSync(true);

    expect(calledPaths).toEqual(['/api/sync/status/']);
    expect(await readSyncState()).toMatchObject({ mode: 'signed_out', lastError: 'signed_out' });
  });

  it('aborts Account A sync on mid-run account switch so Account A tombstones/cursor never hit Account B', async () => {
    const nowSec = Math.floor(NOW / 1000);
    const tokenA = makeJwt('user-A', nowSec + 3600);
    const tokenB = makeJwt('user-B', nowSec + 3600);
    await storeToken('access', tokenA);
    await storeToken('refresh', tokenA);

    await updateSyncState({ mode: 'enabled', owner: 'user-A', cursor: 'cur-A' });
    // Account A has a synced note and a pending delete tombstone queued for push.
    await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'user-a-synced',
      text: 'account A synced secret',
      videoTimestamp: 5,
      createdAt: NOW - 5_000,
      updatedAt: NOW - 5_000,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: NOW,
    });
    await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'user-a-delete-tombstone',
      text: '',
      videoTimestamp: 10,
      createdAt: NOW - 4_000,
      updatedAt: NOW - 4_000,
      syncStatus: 'pending',
      deleted: true,
      lastAccessedAt: NOW,
    });

    const pushedRequests: Array<{ bearer: string | null; items: PushItem[] }> = [];
    const changesRequests: Array<{ bearer: string | null; since: string | null }> = [];
    const statusBearers: Array<string | null> = [];

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const parsed = new URL(String(input));
      const pathname = parsed.pathname;
      const bearer = bearerOf(init);
      if (pathname === '/api/sync/status/') {
        statusBearers.push(bearer);
        if (bearer === tokenA) {
          // Account switches to User B while User A's status/ call is in flight.
          await storeToken('access', tokenB);
          await storeToken('refresh', tokenB);
        }
        return jsonResponse({ mode: 'enabled', plan: 'pro', read_only_since: null, delete_after: null } satisfies StatusResponse);
      }
      if (pathname === '/api/sync/push/') {
        const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
        pushedRequests.push({ bearer, items: body.items });
        return jsonResponse({ results: [] });
      }
      if (pathname === '/api/sync/changes/') {
        changesRequests.push({ bearer, since: parsed.searchParams.get('since') });
        return jsonResponse({ items: [], next_cursor: 'cur-B', has_more: false });
      }
      throw new Error(`Unexpected URL: ${pathname}`);
    });

    await requestSync(true);

    // User A's run aborted before push/pull; engine immediately re-ran for User B,
    // dropped Account A's synced copy and tombstone, reset the cursor, and never
    // sent Account A's tombstone or cursor under Account B's token.
    expect(statusBearers).toEqual([tokenA, tokenB]);
    expect(pushedRequests).toEqual([]);
    expect(changesRequests).toEqual([{ bearer: tokenB, since: null }]);
    expect(await readSyncState()).toMatchObject({ mode: 'enabled', owner: 'user-B', cursor: 'cur-B', lastError: null });
    expect(await readAll<NoteRecord>(CLIP_STORE.notes)).toEqual([]);
  });

  it('preserves a pending note settled mid-openContent when content/ returned a pre-push snapshot, while still removing previously synced deleted notes', async () => {
    await signInAs('user-open-race');
    await updateSyncState({ mode: 'enabled', owner: 'user-open-race', cursor: 'cur-1' });
    await putAccess({ ...REF, lastOpenedAt: NOW, evicted: false });

    // A previously synced note that was deleted on another device (absent from server content/).
    await putDirect<NoteRecord>(CLIP_STORE.notes, {
      ...REF,
      clientId: 'deleted-elsewhere-synced',
      text: 'deleted on another device',
      videoTimestamp: 5,
      createdAt: NOW - 10_000,
      updatedAt: NOW - 10_000,
      syncStatus: 'synced',
      deleted: false,
      lastAccessedAt: NOW - 10_000,
    });
    // A pending note currently being pushed by the outbox.
    const pendingNote = await saveNote(REF, 'pushed while openContent ran', 15);
    expect(pendingNote.syncStatus).toBe('pending');

    let resolvePushStarted!: () => void;
    const pushStarted = new Promise<void>((resolve) => {
      resolvePushStarted = resolve;
    });
    let releasePush!: () => void;
    const pushGate = new Promise<void>((resolve) => {
      releasePush = resolve;
    });
    let resolveContentFetched!: () => void;
    const contentFetched = new Promise<void>((resolve) => {
      resolveContentFetched = resolve;
    });

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === '/api/sync/status/') {
        return jsonResponse({ mode: 'enabled', plan: 'pro', read_only_since: null, delete_after: null } satisfies StatusResponse);
      }
      if (pathname === '/api/sync/push/') {
        resolvePushStarted();
        await pushGate;
        const body = JSON.parse(String(init?.body)) as { items: PushItem[] };
        const sent = body.items[0] as Extract<PushItem, { type: 'note' }>;
        return jsonResponse({
          results: [
            {
              type: 'note',
              client_id: sent.client_id,
              content_id: sent.content_id,
              status: 'applied',
              item: {
                type: 'note',
                client_id: sent.client_id,
                platform: sent.platform,
                content_id: sent.content_id,
                text: sent.text,
                video_timestamp: sent.video_timestamp,
                created_at: sent.created_at,
                updated_at: sent.updated_at,
                deleted: false,
              } satisfies ServerNote,
            },
          ],
        });
      }
      if (pathname === '/api/sync/content/') {
        // Server has not committed the in-flight push yet and purged the old deleted note.
        resolveContentFetched();
        return jsonResponse({ items: [] });
      }
      if (pathname === '/api/sync/changes/') {
        return jsonResponse({ items: [], next_cursor: 'cur-2', has_more: false });
      }
      throw new Error(`Unexpected URL: ${pathname}`);
    });

    const syncPromise = requestSync(true);
    await pushStarted;

    // While push/ holds the exclusive lock, openContent fetches the pre-push snapshot (`items: []`)
    // and queues behind the lock.
    const openPromise = openContent(REF);
    await contentFetched;

    releasePush();
    const [openResult] = await Promise.all([openPromise, syncPromise]);

    // `changed: true` because the pre-existing deleted-elsewhere synced note was cleaned up...
    expect(openResult).toEqual({ changed: true });
    idbEnv.reopen();
    // ...while the pending note settled mid-fetch is preserved intact and synced!
    const notes = await readAll<NoteRecord>(CLIP_STORE.notes);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      clientId: pendingNote.clientId,
      text: 'pushed while openContent ran',
      syncStatus: 'synced',
      deleted: false,
    });
  });
});

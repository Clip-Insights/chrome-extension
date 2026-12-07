import type { Page, Worker } from '@playwright/test';

/** A stable, normal (not live) public video. */
export const VIDEO_URL = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
export const DAY_MS = 24 * 60 * 60 * 1000;

/** `ClipInsightsDB` stores (extension origin, 4.1.0+). */
export const STORES = ['notes', 'screenshots', 'summaries', 'keypoints'] as const;
export type Store = (typeof STORES)[number];

/** `YouTubeNotesDatabase` stores (youtube.com origin, up to 4.0.x). */
export const LEGACY_STORES = ['textNotes', 'screenshots', 'summaries', 'keypoints'] as const;
export type LegacyStore = (typeof LEGACY_STORES)[number];

/** `chrome.storage.local` keys. */
export const LAST_PURGE_KEY = 'clipinsights_lastPurgeAt';
export const markKey = (store: LegacyStore) => `clipinsights_migratedThrough_${store}`;

/** Loose row shape: tests read and write records the way older versions did, too. */
export type Row = Record<string, unknown>;

// --- ClipInsightsDB, through the service worker --------------------------------

type ClipDbOp = { op: 'readAll'; store: Store } | { op: 'add'; store: Store; rows: Row[] };

/**
 * `ClipInsightsDB` access from the extension's service worker. Reading here,
 * not in the frame, is the guard ADR 0002 asks for: if Chrome ever partitioned
 * the storage frame under youtube.com, the panel's writes would not show up here.
 *
 * The body is sent as source, so it must be self-contained.
 */
function runClipDbOp(sw: Worker, arg: ClipDbOp): Promise<Row[]> {
  return sw.evaluate(async (a) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      // No version: read the database as the extension created it.
      const r = indexedDB.open('ClipInsightsDB');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const tx = db.transaction(a.store, a.op === 'readAll' ? 'readonly' : 'readwrite');
      const store = tx.objectStore(a.store);
      let rows: Record<string, unknown>[] = [];
      if (a.op === 'readAll') {
        const q = store.getAll();
        q.onsuccess = () => (rows = q.result);
      } else {
        for (const row of a.rows) store.add(row);
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      // Blobs don't survive the trip back to Node; describe them instead.
      return rows.map((r) =>
        r.blob instanceof Blob ? { ...r, blob: { isBlob: true, type: r.blob.type, size: r.blob.size } } : r,
      );
    } finally {
      db.close();
    }
  }, arg);
}

export const readAll = (sw: Worker, store: Store) => runClipDbOp(sw, { op: 'readAll', store });
export const addRows = async (sw: Worker, store: Store, rows: Row[]) => void (await runClipDbOp(sw, { op: 'add', store, rows }));

/** Sync fields the extension writes on every 4.1.0 record. */
export function syncFields(contentId: string, createdAt: number, syncStatus = 'local'): Row {
  return { platform: 'youtube', contentId, createdAt, updatedAt: createdAt, lastAccessedAt: createdAt, syncStatus, deleted: false };
}

export const storageGet = (sw: Worker, key: string) =>
  sw.evaluate(async (k) => (await chrome.storage.local.get(k))[k] as unknown, key);
export const storageSet = (sw: Worker, key: string, value: unknown) =>
  sw.evaluate(async ([k, v]) => chrome.storage.local.set({ [k]: v }), [key, value] as const);
export const storageRemove = (sw: Worker, key: string) => sw.evaluate(async (k) => chrome.storage.local.remove(k), key);

// --- YouTubeNotesDatabase, from the page's main world -------------------------

type LegacyDbOp = { op: 'readAll'; store: LegacyStore } | { op: 'add'; store: LegacyStore; rows: Row[] } | { op: 'exists' };

/**
 * `YouTubeNotesDatabase` access from the youtube.com page, where 4.0.x kept it.
 * `add` creates the database the way 4.0.x did if it is missing. A row with
 * `blob: 'jpeg'` gets a real 64x36 JPEG Blob, as 4.0.6 stored it.
 *
 * The body must stay self-contained: YouTube's Trusted Types policy blocks
 * eval/`new Function`, so it cannot call helpers defined in this file.
 */
function runLegacyDbOp(page: Page, arg: LegacyDbOp): Promise<Row[] | boolean> {
  return page.evaluate(async (a) => {
    if (a.op === 'exists') return (await indexedDB.databases()).some((d) => d.name === 'YouTubeNotesDatabase');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('YouTubeNotesDatabase', 1);
      r.onupgradeneeded = () => {
        for (const name of ['textNotes', 'screenshots', 'summaries', 'keypoints']) {
          r.result.createObjectStore(name, { keyPath: 'id', autoIncrement: true }).createIndex('byVideoUrl', 'videoUrl', { unique: false });
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const rows: Record<string, unknown>[] = a.op === 'add' ? a.rows : [];
      if (a.op === 'add') {
        for (const row of rows) {
          if (row.blob !== 'jpeg') continue;
          const c = document.createElement('canvas');
          c.width = 64;
          c.height = 36;
          c.getContext('2d')!.fillRect(0, 0, 64, 36);
          row.blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', 0.8));
        }
      }
      const tx = db.transaction(a.store, a.op === 'readAll' ? 'readonly' : 'readwrite');
      const store = tx.objectStore(a.store);
      let result: Record<string, unknown>[] = [];
      if (a.op === 'readAll') {
        const q = store.getAll();
        q.onsuccess = () => (result = q.result);
      } else {
        for (const row of rows) store.put(row);
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      return result.map((r) => (r.blob instanceof Blob ? { ...r, blob: { isBlob: true, type: r.blob.type } } : r));
    } finally {
      db.close();
    }
  }, arg);
}

export const readLegacy = async (page: Page, store: LegacyStore) => (await runLegacyDbOp(page, { op: 'readAll', store })) as Row[];
export const addLegacyRows = async (page: Page, store: LegacyStore, rows: Row[]) =>
  void (await runLegacyDbOp(page, { op: 'add', store, rows }));
export const legacyDbExists = async (page: Page) => (await runLegacyDbOp(page, { op: 'exists' })) as boolean;

/** A solid-colour JPEG data URL, the way 4.0.5 and earlier stored screenshots. */
export const makeJpegDataUrl = (page: Page, width = 320, height = 180) =>
  page.evaluate(
    ([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d')!;
      g.fillStyle = '#c0392b';
      g.fillRect(0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.8);
    },
    [width, height] as const,
  );

// --- Panel ---------------------------------------------------------------------

/** Open the test video, wait for the panel, and make sure a decoded frame exists. */
export async function openVideo(page: Page): Promise<void> {
  await page.goto(VIDEO_URL, { waitUntil: 'domcontentloaded' });
  const consent = page.locator('button:has-text("Accept all"), button[aria-label*="Accept"]').first();
  if (await consent.isVisible({ timeout: 3000 }).catch(() => false)) {
    await consent.click();
    await page.waitForLoadState('domcontentloaded');
  }
  await page.locator('#clip-insights-host').waitFor({ state: 'attached', timeout: 45_000 });
  await page.locator('#clipinsights__screenshotBtn').waitFor({ timeout: 20_000 });
  // YouTube's player sometimes never settles the play() promise, so start
  // playback without awaiting it and wait for a decoded frame instead.
  const hasFrame = () =>
    page
      .waitForFunction(
        () => {
          const v = document.querySelector('video');
          return !!v && v.readyState >= 2 && v.videoWidth > 0;
        },
        null,
        { timeout: 15_000 },
      )
      .then(() => true)
      .catch(() => false);
  const startPlayback = () =>
    page.evaluate(() => {
      const v = document.querySelector('video');
      if (!v) return;
      v.muted = true;
      void v.play().catch(() => {});
    });

  await startPlayback();
  if (await hasFrame()) return;
  // Fallback: press YouTube's own play button, then try once more.
  await page.locator('.ytp-large-play-button, .ytp-play-button').first().click({ timeout: 5_000 }).catch(() => {});
  await startPlayback();
  if (!(await hasFrame())) throw new Error('Video never produced a decoded frame to capture');
}

export const screenshots = (page: Page) => page.locator('.clipinsights__screenshot');
export const notes = (page: Page) => page.locator('p.clipinsights__note');
export const toasts = (page: Page) => page.locator('.clipinsights__toast');

/** Click Snapshot after nudging playback, so each capture is a different frame. */
export async function captureScreenshot(page: Page): Promise<void> {
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.currentTime = (v.currentTime + 0.7) % Math.max(1, v.duration - 1);
  });
  await page.locator('#clipinsights__screenshotBtn').click();
}

/** Type a note in the composer and save it. */
export async function addNote(page: Page, text: string): Promise<void> {
  await page.locator('#clipinsights__noteInput').fill(text);
  await page.locator('#clipinsights__addNoteBtn').click();
}

/** Delete the first screenshot in the timeline (its button only shows on hover). */
export async function deleteFirstScreenshot(page: Page): Promise<void> {
  await page.locator('.clipinsights__screenshot-note .clipinsights__delete-btn').first().click({ force: true });
}

/** The content id the panel stores for the test video, read from its first note. */
export async function contentIdOf(sw: Worker): Promise<string> {
  const [row] = await readAll(sw, 'notes');
  if (typeof row?.contentId !== 'string') throw new Error('No note stored yet');
  return row.contentId;
}

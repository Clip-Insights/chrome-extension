import type { Page, Worker } from '@playwright/test';

export const VIDEO_URL = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
export const DAY_MS = 24 * 60 * 60 * 1000;

export const STORES = ['notes', 'screenshots', 'summaries', 'keypoints'] as const;
export type Store = (typeof STORES)[number];

export const LEGACY_STORES = ['textNotes', 'screenshots', 'summaries', 'keypoints'] as const;
export type LegacyStore = (typeof LEGACY_STORES)[number];

export const LAST_PURGE_KEY = 'clipinsights_lastPurgeAt';
export const markKey = (store: LegacyStore) => `clipinsights_migratedThrough_${store}`;

export type Row = Record<string, unknown>;

type ClipDbOp = { op: 'readAll'; store: Store } | { op: 'add'; store: Store; rows: Row[] };

function runClipDbOp(sw: Worker, arg: ClipDbOp): Promise<Row[]> {
  return sw.evaluate(async (a) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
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

export function syncFields(contentId: string, createdAt: number, syncStatus = 'local'): Row {
  return { platform: 'youtube', contentId, createdAt, updatedAt: createdAt, lastAccessedAt: createdAt, syncStatus, deleted: false };
}

export const storageGet = (sw: Worker, key: string) =>
  sw.evaluate(async (k) => (await chrome.storage.local.get(k))[k] as unknown, key);
export const storageSet = (sw: Worker, key: string, value: unknown) =>
  sw.evaluate(async ([k, v]) => chrome.storage.local.set({ [k]: v }), [key, value] as const);
export const storageRemove = (sw: Worker, key: string) => sw.evaluate(async (k) => chrome.storage.local.remove(k), key);

type LegacyDbOp = { op: 'readAll'; store: LegacyStore } | { op: 'add'; store: LegacyStore; rows: Row[] } | { op: 'exists' };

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

export async function openVideo(page: Page): Promise<void> {
  await page.goto(VIDEO_URL, { waitUntil: 'domcontentloaded' });
  const consent = page.locator('button:has-text("Accept all"), button[aria-label*="Accept"]').first();
  if (await consent.isVisible({ timeout: 3000 }).catch(() => false)) {
    await consent.click();
    await page.waitForLoadState('domcontentloaded');
  }
  await page.locator('#clip-insights-host').waitFor({ state: 'attached', timeout: 45_000 });
  await page.locator('#clipinsights__screenshotBtn').waitFor({ timeout: 20_000 });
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
  await page.locator('.ytp-large-play-button, .ytp-play-button').first().click({ timeout: 5_000 }).catch(() => {});
  await startPlayback();
  if (!(await hasFrame())) throw new Error('Video never produced a decoded frame to capture');
}

export const screenshots = (page: Page) => page.locator('.clipinsights__screenshot');
export const notes = (page: Page) => page.locator('p.clipinsights__note');
export const toasts = (page: Page) => page.locator('.clipinsights__toast');

export async function captureScreenshot(page: Page): Promise<void> {
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.currentTime = (v.currentTime + 0.7) % Math.max(1, v.duration - 1);
  });
  await page.locator('#clipinsights__screenshotBtn').click();
}

export async function addNote(page: Page, text: string): Promise<void> {
  await page.locator('#clipinsights__noteInput').fill(text);
  await page.locator('#clipinsights__addNoteBtn').click();
}

export async function deleteFirstScreenshot(page: Page): Promise<void> {
  await page.locator('.clipinsights__screenshot-note .clipinsights__delete-btn').first().click({ force: true });
}

export async function contentIdOf(sw: Worker): Promise<string> {
  const [row] = await readAll(sw, 'notes');
  if (typeof row?.contentId !== 'string') throw new Error('No note stored yet');
  return row.contentId;
}

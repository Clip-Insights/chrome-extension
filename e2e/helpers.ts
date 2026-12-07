import type { Page } from '@playwright/test';

/** A stable, normal (not live) public video. */
export const VIDEO_URL = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
export const DAY_MS = 24 * 60 * 60 * 1000;
export const STORES = ['textNotes', 'screenshots', 'summaries', 'keypoints'] as const;
export type Store = (typeof STORES)[number];

export const LAST_PURGE_KEY = 'clipinsights_lastPurgeAt';

/** Loose row shape: tests read and write records the way older versions did, too. */
export type Row = Record<string, unknown>;

type DbOp = { op: 'readAll'; store: Store } | { op: 'add'; store: Store; rows: Row[] };

/**
 * IndexedDB access from the page's main world. The content script opens the
 * database in the youtube.com origin, so the page sees the same data.
 *
 * The body must stay self-contained: Playwright sends it to the page as source,
 * and YouTube's Trusted Types policy blocks eval/`new Function`, so it cannot
 * call helpers defined in this file.
 */
function runDbOp(page: Page, arg: DbOp): Promise<Row[]> {
  return page.evaluate(async (a) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('YouTubeNotesDatabase', 1);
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

export const readAll = (page: Page, store: Store) => runDbOp(page, { op: 'readAll', store });
export const addRows = async (page: Page, store: Store, rows: Row[]) => void (await runDbOp(page, { op: 'add', store, rows }));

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
export const toasts = (page: Page) => page.locator('.clipinsights__toast');

/** Click Snapshot after nudging playback, so each capture is a different frame. */
export async function captureScreenshot(page: Page): Promise<void> {
  await page.evaluate(() => {
    const v = document.querySelector('video');
    if (v) v.currentTime = (v.currentTime + 0.7) % Math.max(1, v.duration - 1);
  });
  await page.locator('#clipinsights__screenshotBtn').click();
}

/** Delete the first screenshot in the timeline (its button only shows on hover). */
export async function deleteFirstScreenshot(page: Page): Promise<void> {
  await page.locator('.clipinsights__screenshot-note .clipinsights__delete-btn').first().click({ force: true });
}

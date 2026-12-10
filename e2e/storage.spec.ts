import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures';
import {
  addNote,
  addRows,
  captureScreenshot,
  contentIdOf,
  DAY_MS,
  deleteFirstScreenshot,
  LAST_PURGE_KEY,
  makeJpegDataUrl,
  notes,
  openVideo,
  readAll,
  type Row,
  screenshots,
  storageGet,
  storageRemove,
  storageSet,
  STORES,
  syncFields,
  toasts,
} from './helpers';

/**
 * Storage behaviour of the built extension on real YouTube: the panel's data in
 * ClipInsightsDB (extension origin), retention, the once-a-day purge gate, Blob
 * screenshots, per-video limits, data-URL screenshots, and PDF export.
 * See docs/adr/0002-extension-origin-storage-frame.md.
 */

test.afterEach(({ extensionErrors }) => {
  expect(extensionErrors, 'extension errors in the page or console').toEqual([]);
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('panel writes land in ClipInsightsDB, readable by the service worker', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await addNote(page, 'written through the frame');
  await expect(notes(page)).toHaveText(['written through the frame']);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);

  // If Chrome ever partitioned the frame's storage under youtube.com, these
  // would be missing here (ADR 0002).
  const [note] = await readAll(serviceWorker, 'notes');
  expect(note).toMatchObject({
    text: 'written through the frame',
    platform: 'youtube',
    contentId: expect.stringContaining('aqz-KE-bpKQ'),
    syncStatus: 'local',
    deleted: false,
  });
  expect(note.clientId).toMatch(UUID);
  expect(note.updatedAt).toBe(note.createdAt);
  expect(note.lastAccessedAt).toBe(note.createdAt);

  const [shot] = await readAll(serviceWorker, 'screenshots');
  expect(shot).toMatchObject({ syncStatus: 'local', blobEvicted: false, deleted: false, contentId: note.contentId });
  expect(shot.clientId).toMatch(UUID);
  expect(shot.clientId).not.toBe(note.clientId);
});

test('retention deletes expired local rows and keeps fresh and non-local ones in every store', async ({
  page,
  serviceWorker,
}) => {
  await openVideo(page);
  // Let the first mount's purge finish so it cannot race the seeding below.
  await expect.poll(() => storageGet(serviceWorker, LAST_PURGE_KEY), { timeout: 20_000 }).toEqual(expect.any(Number));
  const now = Date.now();
  const old = now - 6 * DAY_MS;
  for (const store of STORES) {
    const extra = (tag: string): Row =>
      store === 'notes'
        ? { clientId: `${store}-${tag}`, text: tag, videoTimestamp: 1 }
        : store === 'screenshots'
          ? { clientId: `${store}-${tag}`, url: 'data:,', blobEvicted: false, videoTimestamp: 1 }
          : { text: tag };
    // Summaries and key points are one per video, so every row gets its own video.
    await addRows(serviceWorker, store, [
      { ...syncFields('ret-old-1', old), ...extra('old-1') },
      { ...syncFields('ret-old-2', old), ...extra('old-2') },
      { ...syncFields('ret-synced', old, 'synced'), ...extra('synced') },
      { ...syncFields('ret-pending', old, 'pending'), ...extra('pending') },
      { ...syncFields('ret-error', old, 'error'), ...extra('error') },
      { ...syncFields('ret-fresh', now), ...extra('fresh') },
    ]);
  }
  await storageRemove(serviceWorker, LAST_PURGE_KEY);

  await openVideo(page);
  await expect.poll(() => storageGet(serviceWorker, LAST_PURGE_KEY), { timeout: 20_000 }).toEqual(expect.any(Number));

  for (const store of STORES) {
    const ids = (await readAll(serviceWorker, store)).map((r) => r.contentId).sort();
    expect(ids, `${store}: only expired local rows are gone`).toEqual(['ret-error', 'ret-fresh', 'ret-pending', 'ret-synced']);
  }
});

test('retention runs at most once a day', async ({ page, serviceWorker }) => {
  await openVideo(page);
  // The first mount purged and recorded the time. Add an expired row.
  await expect.poll(() => storageGet(serviceWorker, LAST_PURGE_KEY), { timeout: 20_000 }).toEqual(expect.any(Number));
  await addRows(serviceWorker, 'keypoints', [{ ...syncFields('gate-old', Date.now() - 6 * DAY_MS), text: 'old' }]);

  await openVideo(page);
  // Longer than the idle-callback timeout (10 s), so a purge would have run.
  await page.waitForTimeout(11_000);
  expect(await readAll(serviceWorker, 'keypoints'), 'expired row kept: last purge was under a day ago').toHaveLength(1);

  await storageSet(serviceWorker, LAST_PURGE_KEY, Date.now() - 2 * DAY_MS);
  await openVideo(page);
  await expect.poll(async () => (await readAll(serviceWorker, 'keypoints')).length, { timeout: 20_000 }).toBe(0);
});

test('a screenshot is stored as a JPEG Blob with its size and shown lazily', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);

  const [row] = await readAll(serviceWorker, 'screenshots');
  expect(row.blob).toMatchObject({ isBlob: true, type: 'image/jpeg' });
  expect(row).not.toHaveProperty('url');
  expect(row.width).toBeGreaterThan(0);
  expect(row.height).toBeGreaterThan(0);
  expect(Math.max(row.width as number, row.height as number)).toBeLessThanOrEqual(1280);

  const img = screenshots(page).first();
  await expect(img).toHaveAttribute('src', /^blob:/);
  await expect(img).toHaveAttribute('loading', 'lazy');
  await expect(img).toHaveAttribute('decoding', 'async');
  await expect(img).toHaveAttribute('width', String(row.width));
  await expect(img).toHaveAttribute('height', String(row.height));
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
});

test('the screenshot limit counts stored screenshots, not a separate counter', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);

  // 4.0.5 kept a localStorage counter that could drift; it must be ignored now.
  const [{ contentId }] = await readAll(serviceWorker, 'screenshots');
  await page.evaluate((id) => localStorage.setItem(`${id}_screenshotCount`, '999'), contentId as string);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(2);

  // Capture until the plan's cap stops it.
  const limitToast = toasts(page).filter({ hasText: /limit/i });
  for (let i = 0; i < 300 && (await limitToast.count()) === 0; i++) {
    const before = await screenshots(page).count();
    await captureScreenshot(page);
    await expect
      .poll(async () => (await screenshots(page).count()) > before || (await limitToast.count()) > 0)
      .toBe(true);
  }
  const cap = Number((await limitToast.last().innerText()).match(/\((\d+)\)/)?.[1]);
  expect(cap, 'limit toast names the cap').toBeGreaterThan(0);
  await expect(screenshots(page)).toHaveCount(cap);

  await deleteFirstScreenshot(page);
  await expect(screenshots(page)).toHaveCount(cap - 1);
  expect(await readAll(serviceWorker, 'screenshots'), 'a local screenshot is deleted, not tombstoned').toHaveLength(cap - 1);
  await captureScreenshot(page);
  await expect(screenshots(page), 'deleting one frees one slot').toHaveCount(cap);
});

test('a data-URL screenshot still shows and exports next to new ones', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await addNote(page, 'anchor');
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);
  const contentId = await contentIdOf(serviceWorker);

  // A screenshot whose data URL migration could not turn into a Blob keeps it
  // in `url`, with no blob or size: readers must still accept that form.
  const legacyDataUrl = await makeJpegDataUrl(page);
  await addRows(serviceWorker, 'screenshots', [
    { ...syncFields(contentId, Date.now()), clientId: 'url-only', url: legacyDataUrl, blobEvicted: false, videoTimestamp: 0.5 },
  ]);

  await openVideo(page);
  await expect(screenshots(page)).toHaveCount(2);
  const legacy = page.locator('.clipinsights__screenshot[src^="data:"]');
  await expect(legacy).toHaveCount(1);
  await expect.poll(() => legacy.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(320);
  await expect(page.locator('.clipinsights__screenshot[src^="blob:"]')).toHaveCount(1);

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    page.locator('#clipinsights__saveBtn').click(),
  ]);
  const pdf = readFileSync(await download.path());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  // Screenshots are embedded as JPEG (DCTDecode); the logos are PNG, so they don't count here.
  const jpegImages = pdf.toString('latin1').match(/\/Filter\s*\/DCTDecode/g) ?? [];
  expect(jpegImages, 'both screenshots embedded in the PDF').toHaveLength(2);
  await expect(toasts(page).filter({ hasText: 'PDF downloaded.' })).toHaveCount(1);
});

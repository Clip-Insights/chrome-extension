import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures';
import {
  addRows,
  captureScreenshot,
  DAY_MS,
  deleteFirstScreenshot,
  LAST_PURGE_KEY,
  openVideo,
  readAll,
  screenshots,
  STORES,
  toasts,
} from './helpers';

/**
 * Storage behaviour of the built extension on real YouTube: retention, the
 * once-a-day purge gate, Blob screenshots, per-video limits, records written by
 * 4.0.5, and PDF export. See docs/adr/0001-indexeddb-schema-compatibility.md.
 */

test.afterEach(({ extensionErrors }) => {
  expect(extensionErrors, 'extension errors in the page or console').toEqual([]);
});

test('retention deletes expired rows and keeps fresh ones in every store', async ({ page }) => {
  await openVideo(page);
  const now = Date.now();
  for (const store of STORES) {
    // Creation order matters: retention walks keys oldest-first.
    const old = { videoUrl: 'ret-old', createdAt: now - 6 * DAY_MS, text: 'old', url: 'data:,', videoTimestamp: 1 };
    await addRows(page, store, [old, { ...old }, { ...old, videoUrl: 'ret-fresh', createdAt: now }]);
  }
  await page.evaluate((key) => localStorage.removeItem(key), LAST_PURGE_KEY);

  await openVideo(page);
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), LAST_PURGE_KEY)).not.toBeNull();

  for (const store of STORES) {
    const rows = await readAll(page, store);
    expect(rows.filter((r) => r.videoUrl === 'ret-old'), `${store}: expired rows`).toHaveLength(0);
    expect(rows.filter((r) => r.videoUrl === 'ret-fresh'), `${store}: fresh rows`).toHaveLength(1);
  }
});

test('retention runs at most once a day', async ({ page }) => {
  await openVideo(page);
  // The first mount purged and recorded the time. Add an expired row to an empty store.
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), LAST_PURGE_KEY)).not.toBeNull();
  await addRows(page, 'keypoints', [{ videoUrl: 'gate-old', createdAt: Date.now() - 6 * DAY_MS, text: 'old' }]);

  await openVideo(page);
  // Longer than the idle-callback timeout (10 s), so a purge would have run.
  await page.waitForTimeout(11_000);
  expect(await readAll(page, 'keypoints'), 'expired row kept: last purge was under a day ago').toHaveLength(1);

  await page.evaluate(([key, at]) => localStorage.setItem(key, String(at)), [LAST_PURGE_KEY, Date.now() - 2 * DAY_MS] as const);
  await openVideo(page);
  await expect.poll(async () => (await readAll(page, 'keypoints')).length, { timeout: 20_000 }).toBe(0);
});

test('a screenshot is stored as a JPEG Blob with its size and shown lazily', async ({ page }) => {
  await openVideo(page);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);

  const [row] = await readAll(page, 'screenshots');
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

test('the screenshot limit counts stored screenshots, not a separate counter', async ({ page }) => {
  await openVideo(page);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);

  // 4.0.5 kept a localStorage counter that could drift; it must be ignored now.
  const [{ videoUrl }] = await readAll(page, 'screenshots');
  await page.evaluate((id) => localStorage.setItem(`${id}_screenshotCount`, '999'), videoUrl as string);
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
  await captureScreenshot(page);
  await expect(screenshots(page), 'deleting one frees one slot').toHaveCount(cap);
});

test('a 4.0.5 data-URL screenshot still shows and exports next to new ones', async ({ page }) => {
  await openVideo(page);
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);
  const [{ videoUrl }] = await readAll(page, 'screenshots');

  const legacyDataUrl = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 180;
    const g = c.getContext('2d')!;
    g.fillStyle = '#c0392b';
    g.fillRect(0, 0, 320, 180);
    return c.toDataURL('image/jpeg', 0.8);
  });
  // Exactly the shape 4.0.5 wrote: data URL in `url`, no blob/width/height.
  await addRows(page, 'screenshots', [{ url: legacyDataUrl, videoTimestamp: 0.5, videoUrl, createdAt: Date.now() }]);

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

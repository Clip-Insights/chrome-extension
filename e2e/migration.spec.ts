import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  addLegacyRows,
  addNote,
  contentIdOf,
  legacyDbExists,
  makeJpegDataUrl,
  markKey,
  notes,
  openVideo,
  readAll,
  readLegacy,
  screenshots,
  storageGet,
  storageSet,
  STORES,
  toasts,
} from './helpers';

const noteTexts = (page: Page) => notes(page).allInnerTexts().then((t) => t.sort());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('old notes, screenshots and insights move to ClipInsightsDB; a re-run is a no-op', async ({
  page,
  serviceWorker,
  extensionErrors,
}) => {
  await openVideo(page);
  expect(await legacyDbExists(page), 'migration never creates the old database').toBe(false);
  await addNote(page, 'new note');
  await expect(notes(page)).toHaveCount(1);
  const contentId = await contentIdOf(serviceWorker);

  const t0 = Date.now() - 60_000;
  const dataUrl = await makeJpegDataUrl(page, 320, 180);
  await addLegacyRows(page, 'textNotes', [
    { text: 'legacy note', videoTimestamp: 3, videoUrl: contentId, createdAt: t0 },
    { text: 'orphan', videoTimestamp: 1, createdAt: t0 },
  ]);
  await addLegacyRows(page, 'screenshots', [
    { url: dataUrl, videoTimestamp: 1, videoUrl: contentId, createdAt: t0 + 1 },
    { blob: 'jpeg', width: 64, height: 36, videoTimestamp: 2, videoUrl: contentId, createdAt: t0 + 2 },
  ]);
  await addLegacyRows(page, 'summaries', [{ text: 'legacy summary', videoUrl: contentId, createdAt: t0 }]);
  await addLegacyRows(page, 'keypoints', [{ text: '["k1","k2"]', videoUrl: contentId, createdAt: t0 }]);
  const legacyIds = (await readLegacy(page, 'textNotes')).map((r) => r.id as number);

  await openVideo(page);
  await expect.poll(() => noteTexts(page)).toEqual(['legacy note', 'new note']);
  await expect(screenshots(page)).toHaveCount(2);
  await expect(page.locator('.clipinsights__screenshot[src^="blob:"]')).toHaveCount(2);

  expect((await readLegacy(page, 'textNotes')).map((r) => r.text)).toEqual(['orphan']);
  expect(await readLegacy(page, 'screenshots')).toHaveLength(0);
  expect(await readLegacy(page, 'summaries')).toHaveLength(0);
  expect(await readLegacy(page, 'keypoints')).toHaveLength(0);

  const legacyNote = (await readAll(serviceWorker, 'notes')).find((r) => r.text === 'legacy note');
  expect(legacyNote).toMatchObject({
    platform: 'youtube',
    contentId,
    createdAt: t0,
    updatedAt: t0,
    syncStatus: 'local',
    deleted: false,
    videoTimestamp: 3,
    legacyKey: `${legacyIds[0]}:${t0}`,
  });
  expect(legacyNote?.clientId).toMatch(UUID);

  const shots = await readAll(serviceWorker, 'screenshots');
  expect(shots).toHaveLength(2);
  for (const shot of shots) {
    expect(shot.blob).toMatchObject({ isBlob: true, type: 'image/jpeg' });
    expect(shot).not.toHaveProperty('url');
    expect(shot).toMatchObject({ syncStatus: 'local', blobEvicted: false });
    expect(shot.clientId).toMatch(UUID);
  }
  const converted = shots.find((s) => s.createdAt === t0 + 1);
  expect(converted, 'data URL decoded to a Blob with its size').toMatchObject({ width: 320, height: 180 });
  expect(shots.find((s) => s.createdAt === t0 + 2)).toMatchObject({ width: 64, height: 36 });

  expect(await readAll(serviceWorker, 'summaries')).toEqual([expect.objectContaining({ text: 'legacy summary', contentId })]);
  expect(await readAll(serviceWorker, 'keypoints')).toEqual([expect.objectContaining({ text: '["k1","k2"]', contentId })]);

  expect(await storageGet(serviceWorker, markKey('textNotes'))).toBe(Math.max(...legacyIds));

  const counts = () => Promise.all(STORES.map(async (s) => (await readAll(serviceWorker, s)).length));
  const before = await counts();
  await openVideo(page);
  await expect(notes(page)).toHaveCount(2);
  expect(await counts(), 're-run is a no-op').toEqual(before);

  await addLegacyRows(page, 'textNotes', [{ text: 'written by an old tab', videoTimestamp: 9, videoUrl: contentId, createdAt: Date.now() }]);
  await openVideo(page);
  await expect.poll(() => noteTexts(page)).toEqual(['legacy note', 'new note', 'written by an old tab']);
  await openVideo(page);
  await expect(notes(page)).toHaveCount(3);

  const copied = (await readAll(serviceWorker, 'notes')).find((r) => r.text === 'legacy note')!;
  await addLegacyRows(page, 'textNotes', [
    { id: legacyIds[0], text: 'legacy note', videoTimestamp: 3, videoUrl: contentId, createdAt: copied.createdAt },
  ]);
  await storageSet(serviceWorker, markKey('textNotes'), 0);
  await openVideo(page);
  await expect(notes(page)).toHaveCount(3);
  await expect.poll(async () => (await readLegacy(page, 'textNotes')).map((r) => r.text)).toEqual(['orphan']);
  expect((await readAll(serviceWorker, 'notes')).filter((r) => r.text === 'legacy note')).toHaveLength(1);
  expect(extensionErrors).toEqual([]);
});

test('if the storage frame fails, old data stays and the panel says so', async ({ page, serviceWorker, extensionErrors }) => {
  await serviceWorker.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const r = indexedDB.open('ClipInsightsDB', 99);
        r.onsuccess = () => {
          r.result.close();
          resolve();
        };
        r.onerror = () => reject(r.error);
      }),
  );

  await openVideo(page);
  await addLegacyRows(page, 'textNotes', [
    { text: 'must survive', videoTimestamp: 1, videoUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', createdAt: Date.now() },
  ]);

  await openVideo(page);
  await expect(toasts(page).filter({ hasText: /still safe in the old one/ })).toHaveCount(1);
  expect((await readLegacy(page, 'textNotes')).map((r) => r.text)).toEqual(['must survive']);
  expect(await storageGet(serviceWorker, markKey('textNotes')), 'no progress recorded').toBeUndefined();

  expect(extensionErrors.some((e) => /VersionError|version/i.test(e))).toBe(true);
  extensionErrors.length = 0;
});

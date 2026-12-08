import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { chromeArgs, expect, test } from './fixtures';
import { addNote, captureScreenshot, notes, openVideo, readAll, type Row, screenshots, storageGet, storageRemove } from './helpers';

/**
 * Server sync for paid plans, end to end: the built extension against a real
 * backend (backend docs/NOTES_SYNC.md). Skipped unless a backend is configured:
 *
 *   E2E_SYNC_API       backend base URL; build the extension with the same VITE_API_URL
 *   E2E_SYNC_EMAIL     a user on a plan with cloud_sync (e.g. Pro)
 *   E2E_SYNC_PASSWORD  its password
 *   E2E_FREE_EMAIL     optional: a Free user with the same password
 *   E2E_TOKEN_SECRET   optional: the build's VITE_TOKEN_SECRET, to seed a pre-update sign-in
 *
 * The backend's private bucket must allow CORS from chrome-extension:// origins
 * (GET, PUT, header content-type). See docs/DEVELOPMENT.md#sync-end-to-end-tests.
 */

const API = process.env.E2E_SYNC_API ?? '';
const EMAIL = process.env.E2E_SYNC_EMAIL ?? '';
const PASSWORD = process.env.E2E_SYNC_PASSWORD ?? '';
const FREE_EMAIL = process.env.E2E_FREE_EMAIL ?? '';
const TOKEN_SECRET = process.env.E2E_TOKEN_SECRET ?? '';

test.skip(!API || !EMAIL || !PASSWORD, 'Set E2E_SYNC_API, E2E_SYNC_EMAIL and E2E_SYNC_PASSWORD to run sync tests');

const SYNC_STATE_KEY = 'clipinsights_syncState';
const MAINTENANCE_KEY = 'clipinsights_lastSyncMaintenanceAt';
const EXTENSION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const SYNC_TIMEOUT = 45_000;

test.afterEach(({ extensionErrors }) => {
  expect(extensionErrors, 'extension errors in the page or console').toEqual([]);
});

// --- Backend, from the test runner ------------------------------------------------

async function apiTokens(email = EMAIL): Promise<{ access: string; refresh: string }> {
  const response = await fetch(`${API}/api/account/login/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`login failed: ${response.status}`);
  return ((await response.json()) as { token: { access: string; refresh: string } }).token;
}

async function apiToken(email = EMAIL): Promise<string> {
  const response = await fetch(`${API}/api/account/login/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`login failed: ${response.status}`);
  return ((await response.json()) as { token: { access: string } }).token.access;
}

async function serverItems(contentId: string): Promise<Row[]> {
  const token = await apiToken();
  const params = new URLSearchParams({ platform: 'youtube', content_id: contentId });
  const response = await fetch(`${API}/api/sync/content/?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`content/ failed: ${response.status}`);
  return ((await response.json()) as { items: Row[] }).items;
}

/** Delete everything the account holds for the test video, so each test starts clean. */
async function clearServer(contentId: string): Promise<void> {
  const items = await serverItems(contentId);
  if (items.length === 0) return;
  const token = await apiToken();
  const updatedAt = Date.now();
  const response = await fetch(`${API}/api/sync/push/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      items: items.map((i) => ({ type: i.type, client_id: i.client_id ?? undefined, platform: 'youtube', content_id: contentId, updated_at: updatedAt, deleted: true })),
    }),
  });
  if (!response.ok) throw new Error(`push failed: ${response.status}`);
}

/** The panel's content id for the test video (the normalized watch URL). */
const CONTENT_ID = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';

// --- Extension ------------------------------------------------------------------------

async function signIn(page: Page, email = EMAIL): Promise<void> {
  await page.locator('#clipinsights__loginBtn').click();
  await page.locator('#clipinsights__emailInput').fill(email);
  await page.locator('input.clipinsights__loginInputs[placeholder="Password"]').fill(PASSWORD);
  await page.locator('#clipinsights__submitLogin').click();
}

async function syncMode(sw: Worker): Promise<unknown> {
  const state = (await storageGet(sw, SYNC_STATE_KEY)) as { mode?: string } | undefined;
  return state?.mode;
}

/** Wake the worker's sync now (the alarm handler is what a periodic wake runs). */
const triggerSync = (sw: Worker) => sw.evaluate(() => chrome.alarms.create('clipinsights-sync', { when: Date.now() + 50 }));

/** Records of a store, polled until `ready` holds. */
async function waitForRows(sw: Worker, store: 'notes' | 'screenshots', ready: (rows: Row[]) => boolean): Promise<Row[]> {
  let rows: Row[] = [];
  await expect
    .poll(async () => ready((rows = await readAll(sw, store))), { timeout: SYNC_TIMEOUT, intervals: [500, 1000, 2000] })
    .toBe(true);
  return rows;
}

const readAccess = (sw: Worker) =>
  sw.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('ClipInsightsDB');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      return await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        const q = db.transaction('contentAccess').objectStore('contentAccess').getAll();
        q.onsuccess = () => resolve(q.result);
        q.onerror = () => reject(q.error);
      });
    } finally {
      db.close();
    }
  });

const ageAccess = (sw: Worker, ms: number) =>
  sw.evaluate(async (age) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('ClipInsightsDB');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const tx = db.transaction('contentAccess', 'readwrite');
      const store = tx.objectStore('contentAccess');
      const q = store.getAll();
      q.onsuccess = () => {
        for (const row of q.result) store.put({ ...row, lastOpenedAt: Date.now() - age });
      };
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, ms);

/** A second, independent browser profile with the extension: "another device". */
async function secondDevice(): Promise<{ context: BrowserContext; page: Page; sw: Worker; close: () => Promise<void> }> {
  const profile = mkdtempSync(path.join(tmpdir(), 'clipinsights-e2e-b-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chrome',
    headless: !process.env.HEADED,
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 1400, height: 1000 },
    args: chromeArgs(),
  });
  const cdp = await context.browser()!.newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: EXTENSION_DIR });
  const ours = (w: Worker) => w.url().startsWith(`chrome-extension://${id}/`);
  const sw = context.serviceWorkers().find(ours) ?? (await context.waitForEvent('serviceworker', { predicate: ours }));
  const page = context.pages()[0] ?? (await context.newPage());
  return {
    context,
    page,
    sw,
    close: async () => {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** Every screenshot in the panel has decoded an image. */
const screenshotsDecoded = (page: Page) =>
  screenshots(page).evaluateAll((imgs) => imgs.length > 0 && imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0));

// --- Tests -------------------------------------------------------------------------------

test.beforeEach(async () => {
  await clearServer(CONTENT_ID);
});

test('a paid user\'s note and screenshot upload in the background and reach another device', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await signIn(page);
  await expect.poll(() => syncMode(serviceWorker), { timeout: SYNC_TIMEOUT }).toBe('enabled');

  await addNote(page, 'synced across devices');
  await captureScreenshot(page);
  await expect(screenshots(page)).toHaveCount(1);

  // The outbox sends both without any further user action.
  await waitForRows(serviceWorker, 'notes', (rows) => rows.length === 1 && rows[0].syncStatus === 'synced');
  await waitForRows(serviceWorker, 'screenshots', (rows) => rows.length === 1 && rows[0].syncStatus === 'synced');
  const onServer = await serverItems(CONTENT_ID);
  expect(onServer.map((i) => i.type).sort()).toEqual(['note', 'screenshot']);
  expect(onServer.find((i) => i.type === 'note')?.text).toBe('synced across devices');
  expect(onServer.find((i) => i.type === 'screenshot')?.status).toBe('committed');

  // Another device signs in and opens the same video: both show up, image included.
  const other = await secondDevice();
  try {
    await openVideo(other.page);
    await signIn(other.page);
    await expect.poll(() => syncMode(other.sw), { timeout: SYNC_TIMEOUT }).toBe('enabled');
    await other.page.reload({ waitUntil: 'domcontentloaded' });
    await expect(notes(other.page)).toHaveText(['synced across devices'], { timeout: SYNC_TIMEOUT });
    await expect(screenshots(other.page)).toHaveCount(1);
    await expect.poll(() => screenshotsDecoded(other.page), { timeout: SYNC_TIMEOUT }).toBe(true);

    // Deleting there removes it from the server...
    await other.page.locator('.clipinsights__note-menu-btn').first().click();
    await other.page.locator('.clipinsights__note-menu-danger').click();
    await expect(notes(other.page)).toHaveCount(0);
    await expect.poll(async () => (await serverItems(CONTENT_ID)).filter((i) => i.type === 'note').length, { timeout: SYNC_TIMEOUT }).toBe(0);
  } finally {
    await other.close();
  }

  // ...and from the first device the next time it opens the video.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(screenshots(page)).toHaveCount(1, { timeout: SYNC_TIMEOUT });
  await expect(notes(page)).toHaveCount(0, { timeout: SYNC_TIMEOUT });
  await waitForRows(serviceWorker, 'notes', (rows) => rows.length === 0);
});

test('synced items of a video not opened for two days are evicted, then restored on open', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await signIn(page);
  await expect.poll(() => syncMode(serviceWorker), { timeout: SYNC_TIMEOUT }).toBe('enabled');
  await addNote(page, 'evict me');
  await captureScreenshot(page);
  await waitForRows(serviceWorker, 'notes', (rows) => rows.length === 1 && rows[0].syncStatus === 'synced');
  await waitForRows(serviceWorker, 'screenshots', (rows) => rows.length === 1 && rows[0].syncStatus === 'synced');

  // Pretend the video was last opened three days ago and the daily job is due.
  await page.goto('about:blank');
  await ageAccess(serviceWorker, 3 * 24 * 60 * 60 * 1000);
  await storageRemove(serviceWorker, MAINTENANCE_KEY);
  await triggerSync(serviceWorker);
  await waitForRows(serviceWorker, 'notes', (rows) => rows.length === 0);
  await waitForRows(serviceWorker, 'screenshots', (rows) => rows.length === 0);
  expect((await readAccess(serviceWorker))[0]).toMatchObject({ contentId: CONTENT_ID, evicted: true });

  // Opening the video again brings everything back from the server.
  await openVideo(page);
  await expect(notes(page)).toHaveText(['evict me'], { timeout: SYNC_TIMEOUT });
  await expect(screenshots(page)).toHaveCount(1);
  await expect.poll(() => screenshotsDecoded(page), { timeout: SYNC_TIMEOUT }).toBe(true);
  expect((await readAccess(serviceWorker))[0]).toMatchObject({ evicted: false });
});

test('a Free user\'s notes stay on the device', async ({ page, serviceWorker }) => {
  test.skip(!FREE_EMAIL, 'Set E2E_FREE_EMAIL to run');
  await openVideo(page);
  await signIn(page, FREE_EMAIL);
  await expect.poll(() => syncMode(serviceWorker), { timeout: SYNC_TIMEOUT }).toBe('unavailable');
  await addNote(page, 'stays local');
  await triggerSync(serviceWorker);
  await page.waitForTimeout(4_000);
  const rows = await readAll(serviceWorker, 'notes');
  expect(rows.map((r) => r.syncStatus)).toEqual(['local']);
});

test('signing in moves the saved sign-in out of youtube.com storage', async ({ page, serviceWorker }) => {
  await openVideo(page);
  await signIn(page);
  await expect.poll(() => syncMode(serviceWorker), { timeout: SYNC_TIMEOUT }).toBe('enabled');
  // Tokens live in chrome.storage.local, which YouTube's scripts cannot read.
  expect(await page.evaluate(() => [localStorage.getItem('access'), localStorage.getItem('refresh')])).toEqual([null, null]);
  expect(typeof (await storageGet(serviceWorker, 'clipinsights_refreshToken'))).toBe('string');
});

test('a sign-in saved by an older version keeps working and moves out of youtube.com storage', async ({ page, serviceWorker }) => {
  test.skip(!TOKEN_SECRET, "Set E2E_TOKEN_SECRET to the build's VITE_TOKEN_SECRET to run");
  const tokens = await apiTokens();
  // Store the tokens the way 4.1.0 and earlier did: encrypted, in youtube.com localStorage.
  await page.goto('https://www.youtube.com/robots.txt');
  await page.evaluate(
    async ({ secret, access, refresh }) => {
      const enc = new TextEncoder();
      const material = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'PBKDF2' }, false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode('unique-salt'), iterations: 100_000, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt'],
      );
      const seal = async (value: string) => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(value)));
        const all = new Uint8Array(iv.length + sealed.length);
        all.set(iv);
        all.set(sealed, iv.length);
        return btoa(String.fromCharCode(...all));
      };
      localStorage.setItem('access', await seal(access));
      localStorage.setItem('refresh', await seal(refresh));
    },
    { secret: TOKEN_SECRET, ...tokens },
  );

  await openVideo(page);
  // No sign-in step: the panel moves the old tokens and the worker starts syncing.
  await expect.poll(() => syncMode(serviceWorker), { timeout: SYNC_TIMEOUT }).toBe('enabled');
  expect(await page.evaluate(() => [localStorage.getItem('access'), localStorage.getItem('refresh')])).toEqual([null, null]);
  // The panel shows the user as signed in (Settings, not Login).
  await expect(page.locator('#clipinsights__loginBtn > span').first()).toHaveText('Settings');
});

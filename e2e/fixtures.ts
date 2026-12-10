import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';

const EXTENSION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');

/**
 * Chrome flags for every test profile. A sync run against a backend on this
 * machine (E2E_SYNC_API) needs Local Network Access checks off: they block a
 * public page (youtube.com, where the panel runs) from calling 127.0.0.1.
 */
export function chromeArgs(): string[] {
  const args = ['--enable-unsafe-extension-debugging', '--mute-audio', '--autoplay-policy=no-user-gesture-required'];
  if (process.env.E2E_SYNC_API) args.push('--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights');
  return args;
}

interface Fixtures {
  context: BrowserContext;
  extensionId: string;
  /** The extension's service worker, which can open ClipInsightsDB directly. */
  serviceWorker: Worker;
  page: Page;
  /** Extension-related console errors and uncaught page errors seen during the test. */
  extensionErrors: string[];
}

/**
 * Each test gets a fresh, throwaway Chrome profile with the built extension
 * loaded, so IndexedDB and localStorage start empty.
 *
 * Two Chrome details shape this:
 * - Playwright passes `--disable-extensions` by default; it is removed here.
 * - Branded Chrome ignores `--load-extension` (since Chrome 137), so the
 *   extension is loaded with the DevTools command `Extensions.loadUnpacked`,
 *   which requires `--enable-unsafe-extension-debugging` and the pipe
 *   connection Playwright uses.
 */
export const test = base.extend<Fixtures>({
  context: async ({}, use, testInfo) => {
    const profile = mkdtempSync(path.join(tmpdir(), 'clipinsights-e2e-'));
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless: !process.env.HEADED,
      ignoreDefaultArgs: ['--disable-extensions'],
      acceptDownloads: true,
      viewport: { width: 1400, height: 1000 },
      args: chromeArgs(),
    });
    await use(context);
    // Self-launched contexts aren't covered by Playwright's automatic failure
    // screenshots, so take one here for debugging.
    if (testInfo.status !== testInfo.expectedStatus) {
      await context
        .pages()[0]
        ?.screenshot({ path: testInfo.outputPath('failure.png') })
        .catch(() => {});
    }
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  },

  extensionId: async ({ context }, use) => {
    const browser = context.browser();
    if (!browser) throw new Error('Persistent context has no browser handle for CDP');
    const cdp = await browser.newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: EXTENSION_DIR });
    await use(id);
  },

  serviceWorker: async ({ context, extensionId }, use) => {
    const ours = (w: Worker) => w.url().startsWith(`chrome-extension://${extensionId}/`);
    // Poll as well as listen: the worker may register between the two.
    const deadline = Date.now() + 15_000;
    let worker = context.serviceWorkers().find(ours);
    while (!worker && Date.now() < deadline) {
      worker = await context
        .waitForEvent('serviceworker', { predicate: ours, timeout: 1_000 })
        .catch(() => context.serviceWorkers().find(ours));
    }
    if (!worker) throw new Error('The extension service worker did not start');
    await use(worker);
  },

  extensionErrors: async ({}, use) => {
    await use([]);
  },

  page: async ({ context, extensionId, extensionErrors }, use) => {
    // Depend on extensionId so the extension is loaded before any navigation.
    void extensionId;
    const page = context.pages()[0] ?? (await context.newPage());
    page.on('pageerror', (e) => extensionErrors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && /clip|insight|indexeddb|blob/i.test(m.text())) extensionErrors.push(`console: ${m.text()}`);
    });
    await use(page);
  },
});

export { expect } from '@playwright/test';

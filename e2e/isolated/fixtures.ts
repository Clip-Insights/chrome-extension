import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  test as base,
  chromium,
  type BrowserContext,
  type CDPSession,
  type Page,
  type Worker,
} from '@playwright/test';
import { IsolatedNetworkController, SYNTHETIC_EMAIL, SYNTHETIC_PASSWORD, SYNTHETIC_VIDEO_URL } from './mockServer';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE_EXTENSION_DIR = process.env.E2E_EXTENSION_DIR
  ? path.resolve(process.env.E2E_EXTENSION_DIR)
  : path.join(REPO_ROOT, 'dist');

function chromeArgs(): string[] {
  return [
    '--enable-unsafe-extension-debugging',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
  ];
}

async function waitForExtensionWorker(context: BrowserContext, extensionId: string): Promise<Worker> {
  const ours = (worker: Worker) => worker.url().startsWith(`chrome-extension://${extensionId}/`);
  const deadline = Date.now() + 15_000;
  let worker = context.serviceWorkers().find(ours);
  while (!worker && Date.now() < deadline) {
    worker = await context
      .waitForEvent('serviceworker', { predicate: ours, timeout: 1_000 })
      .catch(() => context.serviceWorkers().find(ours));
  }
  if (!worker) throw new Error('The extension service worker did not start');
  return worker;
}

function parseExtensionVersion(version: string): number[] {
  const parts = version.split('.');
  if (parts.length === 0 || parts.length > 4 || parts.some((p) => !/^\d+$/.test(p))) {
    throw new Error(`Invalid Chrome extension version: ${version}`);
  }
  return parts.map(Number);
}

export function compareExtensionVersions(a: string, b: string): number {
  const left = parseExtensionVersion(a);
  const right = parseExtensionVersion(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function nextTestExtensionVersion(currentVersion: string): string {
  const nums = parseExtensionVersion(currentVersion);
  nums[nums.length - 1] += 1;
  return nums.join('.');
}

export interface IsolatedFixtures {
  manifestKey: string | undefined;
  autoAllowExtensionOrigin: boolean;
  network: IsolatedNetworkController;
  context: BrowserContext;
  cdp: CDPSession;
  extensionDir: string;
  extensionId: string;
  serviceWorker: Worker;
  page: Page;
  extensionErrors: string[];
  simulateExtensionUpdate: (nextVersion: string) => Promise<Worker>;
}

export const test = base.extend<IsolatedFixtures>({
  manifestKey: [undefined, { option: true }],
  autoAllowExtensionOrigin: [true, { option: true }],

  network: async ({}, use) => {
    const controller = new IsolatedNetworkController();
    await use(controller);
    controller.releaseAllPending();
  },

  extensionDir: async ({ manifestKey }, use) => {
    if (!existsSync(path.join(SOURCE_EXTENSION_DIR, 'manifest.json'))) {
      throw new Error(
        `Built extension not found at ${SOURCE_EXTENSION_DIR}. Run ./scripts/test-e2e-isolated or npm run test:e2e:isolated.`,
      );
    }
    const copyDir = mkdtempSync(path.join(tmpdir(), 'clipinsights-e3-ext-'));
    cpSync(SOURCE_EXTENSION_DIR, copyDir, { recursive: true });
    if (manifestKey) {
      const manifestPath = path.join(copyDir, 'manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
      manifest.key = manifestKey;
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }
    await use(copyDir);
    rmSync(copyDir, { recursive: true, force: true });
  },

  extensionErrors: async ({}, use) => {
    await use([]);
  },

  context: async ({ network, extensionErrors }, use) => {
    const profile = mkdtempSync(path.join(tmpdir(), 'clipinsights-e3-profile-'));
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless: !process.env.HEADED,
      ignoreDefaultArgs: ['--disable-extensions'],
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 900 },
      args: chromeArgs(),
    });

    context.on('weberror', (err) => {
      extensionErrors.push(`weberror: ${err.error().message}`);
    });
    context.on('console', (msg) => {
      if (msg.type() === 'error') {
        extensionErrors.push(`console: ${msg.text()}`);
      }
    });

    await network.install(context);

    try {
      await use(context);
    } finally {
      network.releaseAllPending();
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  },

  cdp: async ({ context }, use) => {
    const browser = context.browser();
    if (!browser) throw new Error('Persistent context has no browser handle for CDP');
    const session = await browser.newBrowserCDPSession();
    await use(session);
  },

  extensionId: async ({ cdp, extensionDir, network, autoAllowExtensionOrigin }, use) => {
    const { id } = (await cdp.send('Extensions.loadUnpacked', { path: extensionDir })) as { id: string };
    if (autoAllowExtensionOrigin) {
      network.allowExtensionOrigin(id);
    }
    await use(id);
  },

  serviceWorker: async ({ context, extensionId }, use) => {
    const worker = await waitForExtensionWorker(context, extensionId);
    await use(worker);
  },

  page: async ({ context, extensionId }, use) => {
    void extensionId;
    const page = context.pages()[0] ?? (await context.newPage());
    await use(page);
  },

  simulateExtensionUpdate: async ({ context, cdp, extensionDir, extensionId }, use) => {
    await use(async (nextVersion: string) => {
      const manifestPath = path.join(extensionDir, 'manifest.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string };
      if (compareExtensionVersions(nextVersion, manifest.version) <= 0) {
        throw new Error(
          `Expected simulated update version ${nextVersion} to be strictly higher than current manifest version ${manifest.version}`,
        );
      }
      manifest.version = nextVersion;
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      const ours = (worker: Worker) => worker.url().startsWith(`chrome-extension://${extensionId}/`);
      const reloadedWorkerPromise = context.waitForEvent('serviceworker', { predicate: ours, timeout: 15_000 });
      const { id } = (await cdp.send('Extensions.loadUnpacked', { path: extensionDir })) as { id: string };
      if (id !== extensionId) {
        throw new Error(`Expected updated extension ID ${extensionId}, got ${id}`);
      }
      return reloadedWorkerPromise;
    });
  },
});

export async function openSyntheticWatchPage(page: Page, url = SYNTHETIC_VIDEO_URL): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#clip-insights-host').waitFor({ state: 'attached', timeout: 15_000 });
  await page.locator('#clipinsights__noteInput').waitFor({ state: 'visible', timeout: 15_000 });
}

export async function signInViaPanel(
  page: Page,
  email = SYNTHETIC_EMAIL,
  password = SYNTHETIC_PASSWORD,
): Promise<void> {
  await page.locator('#clipinsights__loginBtn').click();
  await page.locator('#clipinsights__emailInput').fill(email);
  await page.locator('input.clipinsights__loginInputs[placeholder="Password"]').fill(password);
  await page.locator('#clipinsights__submitLogin').click();
  await page.locator('#clipinsights__loginBtn > span', { hasText: 'Settings' }).waitFor({ state: 'visible', timeout: 10_000 });
  const signedInToast = page.locator('.clipinsights__toast--success', { hasText: 'Signed in' });
  if (await signedInToast.isVisible().catch(() => false)) {
    await signedInToast.click();
    await signedInToast.waitFor({ state: 'detached', timeout: 5_000 });
  }
}

export async function triggerSyncAlarm(sw: Worker): Promise<void> {
  await sw.evaluate(() => chrome.alarms.create('clipinsights-sync', { when: Date.now() + 25 }));
}

export { expect } from '@playwright/test';

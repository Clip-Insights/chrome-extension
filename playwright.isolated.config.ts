import { defineConfig } from '@playwright/test';

/**
 * Isolated offline end-to-end tests: load the verified production extension
 * build into a fresh headless Chrome profile with all network traffic
 * intercepted (synthetic YouTube watch page + synthetic API, zero outbound
 * requests). Run via `npm run test:e2e:isolated` or `./scripts/test-e2e-isolated`.
 */
export default defineConfig({
  testDir: './e2e/isolated',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  outputDir: 'test-results/isolated',
  use: {
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});

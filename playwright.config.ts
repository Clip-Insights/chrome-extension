import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests: load the built extension (`dist/`) into installed Google
 * Chrome and drive it on real YouTube. Needs network access and Chrome; not
 * part of `npm test`. See docs/DEVELOPMENT.md#end-to-end-tests.
 */
export default defineConfig({
  testDir: './e2e',
  testIgnore: ['isolated/**'],
  // Every test launches a fresh Chrome profile and loads a YouTube video.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // One Chrome at a time: parallel YouTube sessions are slower and flakier.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
});

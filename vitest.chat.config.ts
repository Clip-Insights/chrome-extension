import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Resolve the real runtime from a trusted extension checkout. Tests always come
// from the harness. No backend path participates in module resolution.
export default defineConfig({
  resolve: { alias: { '@': resolve(process.env.CHAT_LEGACY_SRC || 'src') } },
  test: { environment: 'node', include: ['src/features/chat/replay.candidate.ts'] },
});

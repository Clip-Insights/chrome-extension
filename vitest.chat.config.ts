import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': resolve(process.env.CHAT_LEGACY_SRC || 'src') } },
  test: { environment: 'node', include: ['src/features/chat/replay.candidate.ts'] },
});

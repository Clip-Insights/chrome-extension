import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import { fileURLToPath, URL } from 'node:url';
import { createManifest } from './manifest.config';
import { patchCrxHmrPortSource } from './src/dev/patchCrxHmrPort';

const REQUIRED_BUILD_ENV = ['VITE_API_URL', 'VITE_TOKEN_SECRET'] as const;

function silenceCrxHmrDeprecation(plugins: Plugin[]): Plugin[] {
  return plugins.map((plugin) => {
    if (plugin.name !== 'crx:hmr' || plugin.enforce !== 'pre') return plugin;
    const original = plugin.config;
    return {
      ...plugin,
      async config(userConfig, env) {
        if (typeof original !== 'function') return;
        await original.call(
          this,
          { ...userConfig, server: { ...userConfig.server, hmr: false } },
          env,
        );
      },
    };
  });
}

function patchCrxHmrPort(): Plugin {
  return {
    name: 'patch-crx-hmr-port',
    transform(code, id) {
      if (!id.includes('/@crx/client-port')) return null;
      const patched = patchCrxHmrPortSource(code);
      return patched === code ? null : patched;
    },
  };
}

export default defineConfig(({ command, mode }) => {
  if (command === 'build' && !process.env.VITEST) {
    const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
    const missing = REQUIRED_BUILD_ENV.filter((key) => !env[key]?.trim());
    if (missing.length > 0) {
      throw new Error(
        `Missing required build environment variable(s): ${missing.join(', ')}. ` +
          'Set them in .env/.env.local or the environment before running a release build.',
      );
    }
  }

  const manifest = createManifest({
    includeUnpackedDevKey: command === 'serve' || process.env.VITE_UNPACKED_DEV === 'true',
  });

  return {
    plugins: [
      ...silenceCrxHmrDeprecation(crx({ manifest }) as Plugin[]),
      patchCrxHmrPort(),
      react(),
    ],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    build: {
      outDir: process.env.CI_EXTENSION_BUILD_DIR || 'dist',
      target: 'es2021',
      sourcemap: true,
      chunkSizeWarningLimit: 1500,
      rollupOptions: {
        input: { storageFrame: 'src/storage-frame/index.html' },
      },
    },
    server: {
      port: 5173,
      strictPort: true,
      ws: { host: 'localhost', port: 5173 },
    },
  };
});

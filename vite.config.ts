import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { crx } from '@crxjs/vite-plugin';
import { fileURLToPath, URL } from 'node:url';
import manifest from './manifest.config';
import { patchCrxHmrPortSource } from './src/dev/patchCrxHmrPort';

const REQUIRED_BUILD_ENV = ['VITE_API_URL', 'VITE_TOKEN_SECRET'] as const;

/**
 * CRXJS 2.7.1 still sets server.hmr.host (deprecated → server.ws.host in Vite 8).
 * We already pin ws.host below; keep CRX's liveReload init, drop the deprecated write.
 */
function silenceCrxHmrDeprecation(plugins: Plugin[]): Plugin[] {
  return plugins.map((plugin) => {
    if (plugin.name !== 'crx:hmr' || plugin.enforce !== 'pre') return plugin;
    const original = plugin.config;
    return {
      ...plugin,
      async config(userConfig, env) {
        if (typeof original !== 'function') return;
        // hmr:false makes upstream return before writing deprecated keys.
        await original.call(
          this,
          { ...userConfig, server: { ...userConfig.server, hmr: false } },
          env,
        );
      },
    };
  });
}

/** Guard CRXJS HMRPort.send the same way ping already is (upstream omission). */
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

  return {
    // crx before react: avoids Vite 8 rollupOptions/rolldownOptions divergence
    // when both plugins mutate build config (crxjs/chrome-extension-tools#1145).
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
      // ./scripts/check builds into a fresh temporary directory. Vite's default
      // never empties a directory outside the project, whatever this is set to.
      outDir: process.env.CI_EXTENSION_BUILD_DIR || 'dist',
      target: 'es2021',
      sourcemap: true,
      // The content script bundles React + jsPDF + html2canvas into one file. That
      // is by design: a content script loads from local disk (not over a network),
      // so code-splitting it adds round-trips without saving anything, and CRXJS
      // ships it as a single bundle. Raise the cosmetic warning threshold to match.
      chunkSizeWarningLimit: 1500,
      // CRXJS builds HTML pages named in manifest keys like `action.default_popup`,
      // but not web-accessible ones, so the storage frame is an explicit input.
      rollupOptions: {
        input: { storageFrame: 'src/storage-frame/index.html' },
      },
    },
    // CRXJS uses a websocket for HMR; pin host/port so it works inside an extension page.
    server: {
      port: 5173,
      strictPort: true,
      ws: { host: 'localhost', port: 5173 },
    },
  };
});

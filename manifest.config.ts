import { defineManifest } from '@crxjs/vite-plugin';
import pkg from './package.json';
import { STORAGE_FRAME_PATH } from './src/core/storage/protocol';

/**
 * Host match patterns for every supported learning platform.
 *
 * Adding a new platform is a three-step change (see ARCHITECTURE.md#platform-integration):
 *   1. Add its match pattern(s) here.
 *   2. Implement a `PlatformAdapter` under `src/platforms/<name>/`.
 *   3. Register the adapter in `src/core/platform/registry.ts`.
 *
 * No feature/core code changes are required.
 */
const PLATFORM_MATCHES = [
  'https://www.youtube.com/*',
  // 'https://www.coursera.org/*',
  // 'https://learn.deeplearning.ai/*',
];

/**
 * The private bucket's endpoint (Backblaze B2, the backend's STORAGE_REGION).
 * The service worker PUTs and GETs synced screenshots there through presigned
 * URLs. B2 cannot answer CORS for chrome-extension:// origins (it returns
 * `Access-Control-Allow-Origin: null`), so the host must be a host permission,
 * which exempts the worker's requests from CORS. `*.` also covers the
 * virtual-hosted form `<bucket>.s3...`. Change it if the bucket's region moves.
 */
const SYNC_STORAGE_MATCHES = ['https://*.s3.eu-central-003.backblazeb2.com/*'];

export default defineManifest({
  manifest_version: 3,
  name: 'Clip Insights',
  version: pkg.version,
  description: pkg.description,
  icons: {
    16: 'public/icons/icon-16.png',
    48: 'public/icons/icon-48.png',
    128: 'public/icons/icon-128.png',
  },
  action: {
    default_icon: {
      16: 'public/icons/icon-16.png',
      48: 'public/icons/icon-48.png',
      128: 'public/icons/icon-128.png',
    },
    default_title: 'Clip Insights',
  },
  // The storage host adds an install/update warning ("Read and change your data
  // on s3.eu-central-003.backblazeb2.com"); content scripts stay YouTube-only.
  host_permissions: [...PLATFORM_MATCHES, ...SYNC_STORAGE_MATCHES],
  // `storage`: migration progress, the retention gate and the storage-frame
  // session nonce (chrome.storage.local / .session). No install warning.
  // `unlimitedStorage`: stops Chrome evicting ClipInsightsDB under disk
  // pressure, so unsynced notes and screenshots are not lost. No install warning.
  // `alarms`: wake the service worker every few minutes to sync. No install warning.
  permissions: ['identity', 'storage', 'unlimitedStorage', 'alarms'],
  background: {
    // Must not be named index.ts — CRXJS confuses it with content/index.ts and
    // points service-worker-loader at the content bundle (window is not defined).
    service_worker: 'src/background/sw.ts',
    type: 'module',
  },
  web_accessible_resources: [
    // Inter, shared with the website and web app; read by src/ui/fonts.ts.
    { resources: ['fonts/*.woff2'], matches: PLATFORM_MATCHES },
    // The hidden storage frame the panel embeds to reach ClipInsightsDB
    // (docs/adr/0002-extension-origin-storage-frame.md). `use_dynamic_url` gives it
    // a per-session URL, so the host page cannot frame it by the static extension ID.
    {
      resources: [STORAGE_FRAME_PATH],
      matches: PLATFORM_MATCHES,
      use_dynamic_url: true,
    },
  ],
  content_scripts: [
    {
      matches: PLATFORM_MATCHES,
      js: ['src/content/index.ts'],
      run_at: 'document_idle',
    },
  ],
});

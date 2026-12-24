import { defineManifest } from '@crxjs/vite-plugin';
import pkg from './package.json';
import { UNPACKED_DEV_MANIFEST_KEY } from './scripts/unpacked-dev-identity.mjs';
import { STORAGE_FRAME_PATH } from './src/core/storage/protocol';

const PLATFORM_MATCHES = [
  'https://www.youtube.com/*',
];

const SYNC_STORAGE_MATCHES = ['https://*.s3.eu-central-003.backblazeb2.com/*'];

export function createManifest({ includeUnpackedDevKey = false } = {}) {
  // Store builds omit `key` so Chrome Web Store assigns the published store ID.
  // Local/staging unpacked dev builds (`npm run dev` or `npm run build:unpacked`)
  // embed the non-secret public development key for a deterministic extension ID.
  return defineManifest({
    manifest_version: 3,
    name: 'Clip Insights',
    version: pkg.version,
    description: pkg.description,
    ...(includeUnpackedDevKey ? { key: UNPACKED_DEV_MANIFEST_KEY } : {}),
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
    host_permissions: [...PLATFORM_MATCHES, ...SYNC_STORAGE_MATCHES],
    permissions: ['identity', 'storage', 'unlimitedStorage', 'alarms'],
    background: {
      service_worker: 'src/background/sw.ts',
      type: 'module',
    },
    web_accessible_resources: [
      { resources: ['fonts/*.woff2'], matches: PLATFORM_MATCHES },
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
}

export default createManifest();

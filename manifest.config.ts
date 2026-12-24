import { defineManifest } from '@crxjs/vite-plugin';
import pkg from './package.json';
import { STORAGE_FRAME_PATH } from './src/core/storage/protocol';

const PLATFORM_MATCHES = [
  'https://www.youtube.com/*',
];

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

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import {
  APPROVED_HOST_PERMISSIONS,
  APPROVED_PERMISSIONS,
  verifyArtifact,
} from './verify-artifact.mjs';
import {
  PUBLISHED_STORE_EXTENSION_ID,
  UNPACKED_DEV_EXTENSION_ID,
  UNPACKED_DEV_MANIFEST_KEY,
  deriveExtensionIdFromManifestKey,
} from './unpacked-dev-identity.mjs';

function writeFixtureFile(root, relPath, content = '') {
  const target = join(root, relPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
}

function createValidFixture(mutateManifest = (m) => m, omitFiles = []) {
  const root = mkdtempSync(join(tmpdir(), 'clip-artifact-test-'));
  const omitted = new Set(omitFiles);

  const manifest = mutateManifest({
    manifest_version: 3,
    name: 'Clip Insights',
    version: '4.1.0',
    icons: {
      16: 'public/icons/icon-16.png',
    },
    action: {
      default_icon: {
        16: 'public/icons/icon-16.png',
      },
    },
    permissions: [...APPROVED_PERMISSIONS],
    host_permissions: [...APPROVED_HOST_PERMISSIONS],
    background: {
      service_worker: 'service-worker-loader.js',
      type: 'module',
    },
    web_accessible_resources: [
      {
        matches: ['https://www.youtube.com/*'],
        resources: ['fonts/*.woff2'],
      },
      {
        matches: ['https://www.youtube.com/*'],
        resources: ['src/storage-frame/index.html'],
      },
    ],
    content_scripts: [
      {
        matches: ['https://www.youtube.com/*'],
        js: ['assets/index.ts-loader.js'],
      },
    ],
  });

  writeFixtureFile(root, 'manifest.json', JSON.stringify(manifest, null, 2));

  const fixtureFiles = {
    'service-worker-loader.js': "import './assets/sw.ts-abc123.js';\n",
    'assets/sw.ts-abc123.js': 'console.log("worker");\n',
    'src/storage-frame/index.html': '<!doctype html><html></html>\n',
    'assets/index.ts-loader.js': 'console.log("content");\n',
    'public/icons/icon-16.png': 'png',
    'fonts/inter.woff2': 'woff2',
  };

  for (const [relPath, content] of Object.entries(fixtureFiles)) {
    if (!omitted.has(relPath)) {
      writeFixtureFile(root, relPath, content);
    }
  }

  return root;
}

describe('verifyArtifact', () => {
  it('passes for a valid MV3 artifact directory', () => {
    const root = createValidFixture();
    try {
      assert.equal(verifyArtifact(root), 7);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when background.service_worker is missing', () => {
    const root = createValidFixture((m) => {
      delete m.background;
      return m;
    });
    try {
      assert.throws(() => verifyArtifact(root), /service worker missing/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when content_scripts matches are broadened', () => {
    const root = createValidFixture((m) => {
      m.content_scripts[0].matches = ['https://*/*'];
      return m;
    });
    try {
      assert.throws(() => verifyArtifact(root), /Expected values to be strictly deep-equal/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when an extra host_permission is added', () => {
    const root = createValidFixture((m) => {
      m.host_permissions.push('https://evil.example/*');
      return m;
    });
    try {
      assert.throws(() => verifyArtifact(root), /Expected values to be strictly deep-equal/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const key of ['optional_permissions', 'optional_host_permissions']) {
    it(`fails when ${key} asks for anything`, () => {
      const requested = key === 'optional_permissions' ? ['tabs'] : ['https://*/*'];
      const build = (value) => createValidFixture((m) => ({ ...m, [key]: value }));
      const [added, empty] = [build(requested), build([])];
      try {
        assert.throws(() => verifyArtifact(added), new RegExp(key));
        assert.equal(verifyArtifact(empty), 7);
      } finally {
        rmSync(added, { recursive: true, force: true });
        rmSync(empty, { recursive: true, force: true });
      }
    });
  }

  it('fails when a packaged asset referenced by the manifest is deleted', () => {
    const root = createValidFixture(undefined, ['fonts/inter.woff2']);
    try {
      assert.throws(() => verifyArtifact(root), /web accessible asset missing: fonts\/\*\.woff2/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails when a store package manifest sets key or update_url', () => {
    const withKey = createValidFixture((m) => ({ ...m, key: UNPACKED_DEV_MANIFEST_KEY }));
    const withUpdateUrl = createValidFixture((m) => ({ ...m, update_url: 'https://example.invalid/updates.xml' }));
    try {
      assert.throws(() => verifyArtifact(withKey), /manifest must not set key/);
      assert.throws(() => verifyArtifact(withUpdateUrl), /manifest must not set update_url/);
    } finally {
      rmSync(withKey, { recursive: true, force: true });
      rmSync(withUpdateUrl, { recursive: true, force: true });
    }
  });

  it('derives the exact deterministic unpacked dev extension ID distinct from the store ID', () => {
    assert.equal(deriveExtensionIdFromManifestKey(UNPACKED_DEV_MANIFEST_KEY), UNPACKED_DEV_EXTENSION_ID);
    assert.notEqual(UNPACKED_DEV_EXTENSION_ID, PUBLISHED_STORE_EXTENSION_ID);
  });
});

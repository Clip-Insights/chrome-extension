import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

export const APPROVED_PERMISSIONS = [
  'identity',
  'storage',
  'unlimitedStorage',
  'alarms',
];

export const APPROVED_HOST_PERMISSIONS = [
  'https://www.youtube.com/*',
  'https://*.s3.eu-central-003.backblazeb2.com/*',
];

export const APPROVED_OPTIONAL_PERMISSIONS = [];
export const APPROVED_OPTIONAL_HOST_PERMISSIONS = [];

export const APPROVED_CONTENT_MATCHES = [['https://www.youtube.com/*']];

export const APPROVED_WEB_ACCESSIBLE_MATCHES = ['https://www.youtube.com/*'];

function collectFiles(root, dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(dir, entry.name);
    return entry.isDirectory()
      ? collectFiles(root, fullPath)
      : [relative(root, fullPath).replaceAll('\\', '/')];
  });
}

function patternMatchesFile(pattern, file) {
  if (!pattern.includes('*')) {
    return file === pattern;
  }
  const [prefix, ...rest] = pattern.split('*');
  const suffix = rest.join('*');
  return file.startsWith(prefix) && file.endsWith(suffix);
}

export function verifyArtifact(buildDir) {
  const root = resolve(buildDir);
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
  const files = new Set(collectFiles(root));

  assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
  assert.equal(manifest.key, undefined, 'store package manifest must not set key');
  assert.equal(manifest.update_url, undefined, 'store package manifest must not set update_url');

  assert.ok(manifest.background?.service_worker, 'service worker missing');
  assert.ok(
    files.has(manifest.background.service_worker),
    `worker artifact missing: ${manifest.background.service_worker}`,
  );

  const workerLoader = readFileSync(join(root, manifest.background.service_worker), 'utf8');
  const workerMatch = workerLoader.match(/assets\/sw\.ts-[\w-]+\.js/);
  assert.ok(workerMatch, 'worker loader does not reference bundled worker');
  assert.ok(files.has(workerMatch[0]), `bundled worker artifact missing: ${workerMatch[0]}`);

  assert.ok(files.has('src/storage-frame/index.html'), 'storage frame artifact missing');

  assert.ok(manifest.content_scripts?.length, 'content scripts missing');
  for (const script of manifest.content_scripts.flatMap((item) => [
    ...(item.js ?? []),
    ...(item.css ?? []),
  ])) {
    assert.ok(files.has(script), `content script artifact missing: ${script}`);
  }

  for (const icon of [
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
  ]) {
    assert.ok(files.has(icon), `icon artifact missing: ${icon}`);
  }

  for (const resource of manifest.web_accessible_resources ?? []) {
    assert.deepEqual(
      resource.matches,
      APPROVED_WEB_ACCESSIBLE_MATCHES,
      `unexpected web_accessible_resources matches: ${JSON.stringify(resource.matches)}`,
    );
    for (const pattern of resource.resources ?? []) {
      assert.ok(
        [...files].some((file) => patternMatchesFile(pattern, file)),
        `web accessible asset missing: ${pattern}`,
      );
    }
  }

  assert.deepEqual(manifest.permissions, APPROVED_PERMISSIONS);
  assert.deepEqual(manifest.host_permissions, APPROVED_HOST_PERMISSIONS);
  for (const [key, approved] of [
    ['optional_permissions', APPROVED_OPTIONAL_PERMISSIONS],
    ['optional_host_permissions', APPROVED_OPTIONAL_HOST_PERMISSIONS],
  ]) {
    const requested = manifest[key] ?? [];
    assert.deepEqual(requested, approved, `unexpected ${key}: ${JSON.stringify(requested)}`);
  }
  assert.deepEqual(
    manifest.content_scripts.map(({ matches }) => matches),
    APPROVED_CONTENT_MATCHES,
  );

  for (const [entry, present] of Object.entries({
    'src/background/sw.ts': files.has(manifest.background.service_worker),
    'src/storage-frame/index.html': files.has('src/storage-frame/index.html'),
    'src/content/index.ts': manifest.content_scripts.some((item) =>
      item.js?.some((script) => files.has(script)),
    ),
  })) {
    assert.ok(present, `required production entry absent: ${entry}`);
  }

  return files.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const buildDir = process.argv[2];
  if (!buildDir) {
    console.error('Usage: node scripts/verify-artifact.mjs <build-dir>');
    process.exit(2);
  }
  const fileCount = verifyArtifact(buildDir);
  console.log(`Verified ${fileCount} packaged files and exact permission lists.`);
}

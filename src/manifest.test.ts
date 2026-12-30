import { describe, expect, it } from 'vitest';
import manifest, { createManifest } from '../manifest.config';
import { UNPACKED_DEV_MANIFEST_KEY } from '../scripts/unpacked-dev-identity.mjs';

function hostMatches(pattern: string, url: string): boolean {
  const { protocol, hostname } = new URL(url);
  const [, scheme, host] = /^(\w+):\/\/([^/]+)\//.exec(pattern) ?? [];
  if (`${scheme}:` !== protocol) return false;
  if (!host.startsWith('*.')) return hostname === host;
  const base = host.slice(2);
  return hostname === base || hostname.endsWith(`.${base}`);
}

const hostPermissions = (manifest as { host_permissions?: string[] }).host_permissions ?? [];
const content = (manifest as { content_scripts?: { matches?: string[] }[] }).content_scripts ?? [];
const permitted = (url: string) => hostPermissions.some((pattern) => hostMatches(pattern, url));

describe('manifest host permissions', () => {
  it('cover presigned screenshot URLs in both B2 addressing styles', () => {
    expect(permitted('https://s3.eu-central-003.backblazeb2.com/clipinsights-sync/sync/u/screenshots/a?X-Amz-Signature=x')).toBe(true);
    expect(permitted('https://clipinsights-sync.s3.eu-central-003.backblazeb2.com/sync/u/screenshots/a')).toBe(true);
  });

  it('do not open other hosts', () => {
    expect(permitted('https://s3.us-west-004.backblazeb2.com/b/k')).toBe(false);
    expect(permitted('https://evil.com/s3.eu-central-003.backblazeb2.com/')).toBe(false);
    expect(permitted('http://s3.eu-central-003.backblazeb2.com/b/k')).toBe(false);
  });

  it('keep content scripts on YouTube only', () => {
    expect(content.flatMap((script) => script.matches ?? [])).toEqual(['https://www.youtube.com/*']);
  });

  it('omits manifest.key in store builds and embeds the deterministic public dev key only when requested', () => {
    expect((manifest as { key?: string }).key).toBeUndefined();
    const unpacked = createManifest({ includeUnpackedDevKey: true }) as { key?: string };
    expect(unpacked.key).toBe(UNPACKED_DEV_MANIFEST_KEY);
  });
});

describe('manifest description', () => {
  it('fits the 132 characters the Chrome Web Store allows', () => {
    const { description } = manifest as { description?: string };
    expect(description).toBeTruthy();
    expect(description?.length).toBeLessThanOrEqual(132);
  });
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pinned from '../../../contracts/chat/v1/manifest.json';

// Only these expectations drive the replay. Candidate metadata must agree with them.
const { fixtures, ...header } = pinned;
const trusted = {
  ...fixtures,
  accounting_error_after_tokens: {
    ...fixtures.error_after_token,
    expected_client: { ...fixtures.error_after_token.expected_client, tokens: ['Hi', '\nworld'], answer: 'Hi\nworld' },
  },
};

export function casesV1() {
  return Object.entries(trusted).map(([id, fixture]) => {
    const status = id.startsWith('legacy_') ? 'legacy_compat'
      : fixture.producer_status === 'target_s3' ? 'emitted_current' : fixture.producer_status;
    return {
      id, status, expected: fixture.expected_client,
      backend: 'expected_backend' in fixture ? fixture.expected_backend : undefined,
    };
  });
}

function readFile(directory: string, name: string, limit: number) {
  const path = join(directory, name);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid file or size: ' + name);
  const raw = readFileSync(path);
  new TextDecoder('utf-8', { fatal: true }).decode(raw);
  return raw;
}

export function readCandidate(directory: string) {
  assert.equal(realpathSync(directory), resolve(directory), 'Candidate path must not traverse symlinks');
  const manifest = JSON.parse(readFile(directory, 'manifest.json', 65536).toString('utf8'));
  const { fixtures: entries, ...metadata } = manifest;
  assert.deepEqual(metadata, header, 'Unexpected chat contract, version, routes or content type');
  const cases = casesV1();
  assert.deepEqual(Object.keys(entries).sort(), cases.map(c => c.id).sort(), 'Unexpected case list');
  const files = readdirSync(directory).filter(name => name.endsWith('.sse'));
  assert.deepEqual(files.sort(), cases.map(c => c.id + '.sse').sort(), 'Unexpected SSE files');

  return cases.map(({ id, status, expected, backend }) => {
    const name = id + '.sse';
    const bytes = readFile(directory, name, 4096);
    const entry = entries[id];
    assert(typeof entry.description === 'string' && entry.description.trim(), id + ' needs a description');
    assert.deepEqual(entry, {
      file: name, description: entry.description, producer_status: status,
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      expected_client: expected, ...(backend ? { expected_backend: backend } : {}),
    }, id + ' does not match the trusted v1 contract');
    return { id, expected, status, bytes };
  });
}

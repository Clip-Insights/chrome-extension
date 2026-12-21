import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import pinned from '../../../contracts/chat/v1/manifest.json';
import { casesV1, readCandidate } from './chatCandidate';
import { accountingWire as wire, checkStream } from './chatReplay';

const accounting = 'accounting_error_after_tokens';
let dir: string;

function writeBundle(accountingWire = wire) {
  const fixtures = Object.fromEntries(casesV1().map(({ id, status, expected, backend }) => {
    const file = id + '.sse';
    const bytes = id === accounting ? Buffer.from(accountingWire) : readFileSync(join('contracts/chat/v1', file));
    writeFileSync(join(dir, file), bytes);
    return [id, {
      file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      producer_status: status, description: id, expected_client: expected, expected_backend: backend,
    }];
  }));
  return { ...pinned, fixtures };
}

function save(bundle: ReturnType<typeof writeBundle>) {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(bundle));
}

beforeEach(() => {
  // Resolve the temp root first: on macOS it sits under /var, a symlink to /private/var,
  // which readCandidate's symlink guard would otherwise reject.
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'chat-contract-'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('requires every v1 scenario and checks metadata before replay', () => {
  const bundle = writeBundle();
  save(bundle);
  expect(readCandidate(dir)).toHaveLength(9);
  save({ ...bundle, version: 'v2' });
  expect(() => readCandidate(dir)).toThrow(/version/);
  const { success, ...rest } = bundle.fixtures;
  save({ ...bundle, fixtures: rest });
  expect(() => readCandidate(dir)).toThrow(/case list/);
  save({ ...bundle, fixtures: { ...rest, success: { ...success, file: '../success.sse' } } });
  expect(() => readCandidate(dir)).toThrow(/success/);
});

it('rejects missing, additional, symlinked, truncated and edited files', () => {
  save(writeBundle());
  const path = join(dir, 'success.sse');
  const raw = readFileSync(path);
  writeFileSync(path, raw.subarray(1));
  expect(() => readCandidate(dir)).toThrow(/success/);
  writeFileSync(path, Buffer.alloc(raw.length, 65));
  expect(() => readCandidate(dir)).toThrow(/success/);
  unlinkSync(path);
  expect(() => readCandidate(dir)).toThrow(/files/);
  symlinkSync('quoted_error_phrase.sse', path);
  expect(() => readCandidate(dir)).toThrow(/Invalid file/);
  writeFileSync(join(dir, 'extra.sse'), 'extra');
  expect(() => readCandidate(dir)).toThrow(/files/);
});

it('rejects a rehashed accounting error appended as answer text, even with rewritten expectations', async () => {
  const broken = wire.replace('Error: Could not record usage', '"Error: Could not record usage"');
  const bundle = writeBundle(broken);
  save(bundle);
  const entry = readCandidate(dir).find(c => c.id === accounting)!;
  await expect(checkStream(entry.id, entry.bytes, entry.expected)).rejects.toThrow(/tokens/);
  const candidate = structuredClone(bundle);
  candidate.fixtures[accounting].expected_client.answer += 'Error: Could not record usage';
  save(candidate);
  expect(() => readCandidate(dir)).toThrow(/accounting_error/);
});

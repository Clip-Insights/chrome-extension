// Run from the trusted extension checkout. Only fixture bytes come from the backend.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const releases = {
  'v4.0.5': '2a8f495f01258e87a9ca520f899126fdfac0e9a9',
  'v4.1.0': '327b3fdaf94dfc22a8b26719eee685adb3b494c9',
};
const emitted = ['success', 'quoted_error_phrase', 'error_before_token', 'error_after_token', 'accounting_error_after_tokens'];
const extra = ['legacy_error_before_token', 'legacy_error_after_token', 'truncated_eof', 'utf8_literal_tokens'];
const interrupted = ['error_after_token', 'accounting_error_after_tokens'];

export function requiredCases(client) {
  const current = client === 'current';
  return [
    ...(current ? [...emitted, ...extra] : emitted).map(id => 'wire ' + id),
    ...interrupted.map(id => (current ? 'preserves text ' : 'known text loss ') + id),
  ].sort();
}

function revision(directory) {
  return execFileSync('git', ['-C', directory, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

function identity(backend, directory) {
  const file = join(directory, 'manifest.json');
  assert.equal(realpathSync(directory), directory, 'Unexpected symlink in contract path');
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.size <= 65536, 'Invalid manifest');
  const tested = revision(backend);
  if (process.env.GITHUB_SHA) assert.equal(tested, process.env.GITHUB_SHA, 'Unexpected backend checkout');
  return {
    tested, head: process.env.CHAT_PR_HEAD || tested,
    clients: { current: revision('.'), ...releases },
    manifest_sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
    run: process.env.GITHUB_RUN_ID || 'local', attempt: process.env.GITHUB_RUN_ATTEMPT || '1',
  };
}

function replay(client, directory) {
  const temp = mkdtempSync(join(tmpdir(), 'chat-replay-'));
  try {
    const env = { ...process.env, CHAT_CANDIDATE: directory, VITE_API_URL: 'https://api.invalid' };
    delete env.CHAT_LEGACY_SRC;
    if (client !== 'current') {
      // Extract only pinned release sources. Never install or run a second toolchain.
      const archive = execFileSync('git', ['archive', releases[client], 'src'], { maxBuffer: 16 << 20 });
      execFileSync('tar', ['-xf', '-', '-C', temp], { input: archive });
      env.CHAT_LEGACY_SRC = join(temp, 'src');
    }
    const output = join(temp, 'vitest.json');
    const result = spawnSync('npm', ['run', 'test:chat', '--', '--reporter=default', '--reporter=json',
      '--outputFile.json=' + output], { env, stdio: 'inherit' });
    if (result.error) throw result.error;
    const data = JSON.parse(readFileSync(output, 'utf8'));
    const rows = data.testResults.flatMap(s => s.assertionResults);
    return {
      ok: result.status === 0 && data.success,
      passed: rows.filter(r => r.status === 'passed').map(r => r.title).sort(),
      failed: rows.length ? rows.filter(r => r.status !== 'passed').map(r => r.title) : ['fixture validation or test collection'],
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function validate(report, expected) {
  assert.deepEqual(report.identity, expected, 'Stale chat report: revisions, manifest or run changed');
  for (const client of Object.keys(expected.clients)) {
    const result = report.results[client];
    assert(result?.ok && result.failed.length === 0, client + ': failed or missing chat results');
    assert.deepEqual(result.passed, requiredCases(client), client + ': incomplete chat coverage');
  }
}

function main() {
  const [mode, backend, output] = process.argv.slice(2);
  assert(['run', 'check'].includes(mode) && backend && output, 'Usage: node scripts/chat-matrix.mjs run|check BACKEND REPORT');
  const directory = resolve(backend, 'contracts/chat/v1');
  const expected = identity(backend, directory);
  if (mode === 'run') {
    const results = {};
    for (const client of Object.keys(expected.clients)) {
      try {
        results[client] = replay(client, directory);
      } catch (error) {
        console.error(error);
        results[client] = { ok: false, passed: [], failed: ['replay setup or missing Vitest report'] };
      }
    }
    writeFileSync(output, JSON.stringify({ identity: expected, results }, null, 2) + '\n');
  }
  const report = JSON.parse(readFileSync(output, 'utf8'));
  assert.deepEqual(report.identity, expected, 'Stale chat report: revisions, manifest or run changed');
  const summary = ['## Chat compatibility', 'Backend head ' + expected.head, 'Tested ' + expected.tested,
    'Manifest SHA-256 ' + expected.manifest_sha256];
  for (const [name, sha] of Object.entries(expected.clients)) {
    const result = report.results[name];
    summary.push('- ' + name + ' at ' + sha + ' — ' + (result?.passed.length || 0) + ' checks passed');
    for (const failure of result?.failed || []) summary.push('  - Failed ' + failure);
    for (const test of result?.passed || []) {
      if (test.startsWith('known text loss ')) summary.push('  - Release decision required · ' + test);
    }
  }
  const message = summary.join('\n') + '\n';
  console.log(message);
  if (mode === 'check' && process.env.GITHUB_ACTIONS === 'true') {
    for (const name of Object.keys(releases)) {
      if (report.results[name]?.passed.some(test => test.startsWith('known text loss '))) {
        console.log('::warning::' + name + ' replaces partial answers on errors. Confirm installed versions before release.');
      }
    }
  }
  if (mode === 'check' && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message);
  validate(report, expected);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

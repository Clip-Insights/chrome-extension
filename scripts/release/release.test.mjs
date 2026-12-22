// Offline negative tests for the store archive, release gate and scheduled checks.
// No network, browser or store access: Git runs on a throwaway repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APPROVED_HOST_PERMISSIONS, APPROVED_PERMISSIONS } from '../verify-artifact.mjs';
import {
  DISABLED,
  Hold,
  POLICY,
  compareVersions,
  describe as describeChecks,
  evidence,
  gate,
  main,
  pack,
  qualify,
  requireCheck,
} from './release.mjs';
import { ZipError, readZip, writeZip } from './zip.mjs';

const WORKFLOWS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'workflows');
const cleanGitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, env: cleanGitEnv(), encoding: 'utf8' }).trim();

function write(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

const temps = [];
function temp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** main: A -> B (release 4.1.0); feature: C (unmerged). */
function makeRepo() {
  const root = temp('clip-release-repo-');
  sh(root, '-c', 'init.defaultBranch=main', 'init', '-q');
  sh(root, 'config', 'user.email', 'release@example.invalid');
  sh(root, 'config', 'user.name', 'Release test');
  write(root, 'package.json', JSON.stringify({ version: '4.0.9', packageManager: 'npm@10.9.9' }));
  write(root, '.nvmrc', '22.24.0\n');
  write(root, '.tool-versions', 'nodejs 22.24.0\nprek 0.6.1\n');
  write(root, 'package-lock.json', '{}\n');
  write(root, 'contracts/http/v1/x.json', '{}\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'A');
  const a = sh(root, 'rev-parse', 'HEAD');
  write(root, 'package.json', JSON.stringify({ version: '4.1.0', packageManager: 'npm@10.9.9' }));
  write(root, 'docs/releases/v4.1.0.md', '# 4.1.0\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'B');
  const b = sh(root, 'rev-parse', 'HEAD');
  sh(root, 'checkout', '-qb', 'feature');
  write(root, 'x', '1');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'C');
  const c = sh(root, 'rev-parse', 'HEAD');
  sh(root, 'checkout', '-q', 'main');
  return { root, a, b, c };
}

function manifest(overrides = {}) {
  return {
    manifest_version: 3,
    name: 'Clip Insights',
    version: '4.1.0',
    icons: { 16: 'public/icons/icon-16.png' },
    permissions: [...APPROVED_PERMISSIONS],
    host_permissions: [...APPROVED_HOST_PERMISSIONS],
    background: { service_worker: 'service-worker-loader.js', type: 'module' },
    web_accessible_resources: [{ matches: ['https://www.youtube.com/*'], resources: ['src/storage-frame/index.html'] }],
    content_scripts: [{ matches: ['https://www.youtube.com/*'], js: ['assets/index.ts-loader.js'] }],
    ...overrides,
  };
}

/** A release build directory, optionally with defects. */
function buildDir({
  manifestOverrides = {},
  apiOrigin = 'https://clipinsights-159611886407.europe-west1.run.app',
  extra = {},
} = {}) {
  const root = temp('clip-release-build-');
  const files = {
    'manifest.json': JSON.stringify(manifest(manifestOverrides)),
    'service-worker-loader.js': "import './assets/sw.ts-abc123.js';\n",
    'assets/sw.ts-abc123.js': 'self.x = 1;\n',
    'assets/index.ts-loader.js': 'console.log("content");\n',
    'assets/index.ts-loader.js.map': '{"version":3}',
    'assets/tokens-abc.js': `const API="${apiOrigin}";const APP="https://app.clipinsights.org";\n`,
    'src/storage-frame/index.html': '<!doctype html><html></html>\n',
    'public/icons/icon-16.png': 'png',
    ...extra,
  };
  for (const [rel, body] of Object.entries(files)) write(root, rel, body);
  return root;
}

describe('zip', () => {
  it('round-trips and is byte-for-byte deterministic', () => {
    const files = [['b.txt', Buffer.from('b')], ['a/x.js', Buffer.from('x'.repeat(5000))]];
    const one = writeZip(files);
    assert.deepEqual(one, writeZip([...files].reverse()));
    const back = readZip(one);
    assert.deepEqual([...back.keys()], ['a/x.js', 'b.txt']);
    assert.equal(back.get('a/x.js').toString(), 'x'.repeat(5000));
  });

  // Patch a valid archive in place so the reader sees what a hostile or broken tool could produce.
  const patched = (mutate, files = [['zz/evil.js', Buffer.from('evil')]]) => {
    const zip = writeZip(files);
    mutate(zip);
    return zip;
  };
  const replaceAll = (zip, from, to) => {
    for (let i = zip.indexOf(from); i >= 0; i = zip.indexOf(from, i + 1)) zip.write(to, i);
  };
  const central = (zip) => zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));

  it('refuses unsafe, duplicate, linked, encrypted and corrupt entries', () => {
    const cases = {
      'unsafe entry path': patched((zip) => replaceAll(zip, 'zz/', '../')),
      'absolute entry path': patched((zip) => replaceAll(zip, 'zz/', '/z/')),
      'duplicate entry': writeZip([['A.js', Buffer.from('1')], ['b.js', Buffer.from('2')]]),
      'symbolic link': patched((zip) => zip.writeUInt32LE((0o120777 << 16) >>> 0, central(zip) + 38)),
      'encrypted entry': patched((zip) => zip.writeUInt16LE(0x0801, central(zip) + 8)),
      'corrupt data': patched((zip) => zip.writeUInt32LE(0, central(zip) + 16)),
      'local/central name mismatch': patched((zip) => zip.write('yy/', zip.indexOf('zz/'))),
      'corrupt local header': patched((zip) => zip.writeUInt32LE(zip.length - 5, central(zip) + 42)),
      'not a ZIP archive': Buffer.from('PK not really'),
    };
    replaceAll(cases['duplicate entry'], 'b.js', 'a.js');
    for (const [message, zip] of Object.entries(cases)) {
      assert.throws(() => readZip(zip), (error) => error instanceof ZipError && error.message.includes(message), message);
    }
  });
});

describe('versions', () => {
  it('orders Chrome versions numerically and rejects malformed ones', () => {
    assert.equal(compareVersions('4.1.0', '4.0.5'), 1);
    assert.equal(compareVersions('4.0.10', '4.0.9'), 1);
    assert.equal(compareVersions('4.1', '4.1.0.0'), 0);
    for (const bad of ['4.1.0-beta', '04.1', '1.2.3.4.5', '70000', '']) {
      assert.throws(() => compareVersions(bad, '1'), Hold, bad);
    }
  });
});

describe('archive qualification', () => {
  let repo;
  before(() => {
    repo = makeRepo();
  });
  const run = (dir, opts = {}) => qualify(pack(dir), opts.sha ?? repo.b, { repo: repo.root, ...opts });

  it('passes a release build and records its digest', () => {
    const report = run(buildDir());
    assert.deepEqual(report.failures, []);
    assert.equal(report.result, 'passed');
    assert.match(report.archive_sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(report.api_origins, ['https://clipinsights-159611886407.europe-west1.run.app']);
  });

  it('refuses the synthetic pull request build', () => {
    const report = run(buildDir({ apiOrigin: 'https://api.invalid' }));
    assert.equal(report.result, 'failed');
    assert.ok(report.failures.some((f) => f.includes('".invalid"')));
    assert.ok(report.failures.some((f) => f.includes('no approved API origin')));
  });

  const failsWith = (dir, expected, opts) => {
    const { failures } = run(dir, opts);
    assert.ok(failures.some((f) => f.includes(expected)), `${expected} not in ${JSON.stringify(failures)}`);
  };

  it('refuses each target-specific defect', () => {
    failsWith(buildDir({ manifestOverrides: { permissions: [...APPROVED_PERMISSIONS, 'tabs'] } }), 'packaged extension check');
    failsWith(buildDir({ manifestOverrides: { update_url: 'https://example.invalid/u.xml' } }), 'must not set update_url');
    failsWith(buildDir({ manifestOverrides: { version: '4.1.1' } }), 'is not package.json 4.1.0');
    failsWith(buildDir({ extra: { 'e2e/isolated/fixture.js': '' } }), 'test-only or local path packaged: e2e/');
    failsWith(buildDir({ extra: { 'src/dev/demo.js': '' } }), 'test-only or local path packaged: src/dev/');
    failsWith(buildDir({ extra: { 'assets/src/dev/nested/demo.js': '' } }), 'test-only or local path packaged: assets/src/dev/');
    failsWith(buildDir({ manifestOverrides: { optional_permissions: ['tabs'] } }), 'optional_permissions');
    failsWith(buildDir({ manifestOverrides: { optional_host_permissions: ['https://*/*'] } }), 'optional_host_permissions');
    failsWith(buildDir({ extra: { 'src/core/api/env.ts': '' } }), 'file type not allowed');
    failsWith(buildDir({ extra: { '.env': 'VITE_API_URL=x' } }), 'test-only or local path packaged: .env');
    failsWith(buildDir({ extra: { '.env.production': 'VITE_API_URL=x' } }), 'test-only or local path packaged: .env.production');
    failsWith(buildDir({ extra: { 'assets/dev.js': 'fetch("http://localhost:5173")' } }), '"localhost"');
    failsWith(buildDir({ extra: { 'assets/x.js': 'const s="synthetic-validation-only"' } }), 'synthetic-validation-only');
  });

  it('allows names that only resemble a forbidden path', () => {
    const extra = { 'src/development/a.js': '', 'src/devtools.js': '', 'dev/src/a.js': '' };
    assert.deepEqual(run(buildDir({ extra })).failures, []);
  });

  it('accepts only the exact approved origins', () => {
    const api = 'https://clipinsights-159611886407.europe-west1.run.app';
    for (const lookalike of [
      `${api}.staging.test`,
      `${api}.`,
      `${api}:8443`,
      `${api}@evil.example`,
      `${api}-staging.example`,
      api.replace('https:', 'http:'),
      'https://staging-159611886407.europe-west1.run.app',
    ]) {
      failsWith(buildDir({ apiOrigin: lookalike }), 'no approved API origin');
    }
    const approved = (extra) => run(buildDir({ extra })).failures;
    assert.deepEqual(approved({ 'assets/a.js': `fetch("${api}/api/plans/?x=1")` }), []);
    // A second backend next to the approved one is refused as well.
    failsWith(buildDir({ extra: { 'assets/a.js': `fetch("${api}.staging.test/api/")` } }), `unapproved origin ${api}.staging.test`);
    failsWith(buildDir({ extra: { 'assets/a.js': 'open("https://staging.clipinsights.org/x")' } }), 'unapproved origin https://staging.clipinsights.org');
    // Text that is not executable code does not count as a built-in origin.
    failsWith(buildDir({ apiOrigin: '', extra: { 'notes.json': `"${api}"` } }), 'no approved API origin');
  });

  it('requires a version above the published one and release notes at the SHA', () => {
    const policy = { ...POLICY, previous_release: { ...POLICY.previous_release, version: '4.1.0' } };
    failsWith(buildDir(), 'must be higher than the published 4.1.0', { policy });
    failsWith(buildDir({ manifestOverrides: { version: '4.0.9' } }), 'release notes docs/releases/v4.0.9.md', { sha: repo.a });
  });

  it('holds when the archive has no manifest at its root', () => {
    const zip = writeZip([['nested/manifest.json', Buffer.from(JSON.stringify(manifest()))]]);
    assert.throws(() => qualify(zip, repo.b, { repo: repo.root }), /not at the archive root/);
    assert.throws(() => qualify(zip, 'abc', { repo: repo.root }), /40-character/);
  });

  it('packs exactly what the build produced, source maps included', () => {
    const dir = buildDir();
    const names = [...readZip(pack(dir)).keys()];
    assert.ok(names.includes('assets/index.ts-loader.js.map'));
    assert.equal(names.length, readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length);
  });
});

const checkRun = (name, sha, extra = {}) => ({
  id: 1, name, head_sha: sha, status: 'completed', conclusion: 'success',
  started_at: '2026-12-21T10:00:00Z', app: { slug: 'github-actions' }, ...extra,
});
const runsFor = (sha, ...overrides) => ({
  check_runs: POLICY.required_checks.map((c, i) => checkRun(c.name, sha, { id: i + 1, ...(overrides[i] ?? {}) })),
});

describe('release gate', () => {
  let repo;
  before(() => {
    repo = makeRepo();
  });
  const opts = () => ({ ref: 'main', repo: repo.root });

  it('passes a merged revision whose required checks all succeeded', () => {
    const result = gate(repo.b, runsFor(repo.b), opts());
    assert.deepEqual(result.required_checks.map((c) => c.name), ['extension-verify', 'extension-e2e-isolated']);
  });

  it('holds unmerged, stale, unknown or abbreviated revisions', () => {
    assert.throws(() => gate(repo.c, runsFor(repo.c), opts()), /current tip of main/);
    assert.throws(() => gate(repo.a, runsFor(repo.a), opts()), /latest merged revision/);
    assert.throws(() => gate('e'.repeat(40), runsFor('e'.repeat(40)), opts()), /not a commit/);
    assert.throws(() => gate(repo.b.slice(0, 7), runsFor(repo.b), opts()), /40-character/);
  });

  it('holds on missing, failed, pending, foreign, stale or truncated check results', () => {
    const b = repo.b;
    const cases = [
      [{ check_runs: [checkRun('extension-verify', b)] }, /extension-e2e-isolated has no run/],
      [runsFor(b, {}, { conclusion: 'failure' }), /completed\/failure/],
      [runsFor(b, { status: 'queued', conclusion: null }), /queued\/null/],
      [runsFor(b, { app: { slug: 'impostor' } }), /extension-verify has no run/],
      [runsFor(b, { head_sha: repo.a }), /ran on/],
      [{ ...runsFor(b), total_count: 101 }, /paginated/],
    ];
    for (const [payload, expected] of cases) assert.throws(() => gate(b, payload, opts()), expected);
  });

  it('uses the latest attempt of each check by run id, including queued reruns', () => {
    const b = repo.b;
    const base = runsFor(b);
    const failedRerun = { check_runs: [...base.check_runs, checkRun('extension-verify', b, { id: 9, conclusion: 'failure', started_at: '2026-12-21T11:00:00Z' })] };
    assert.throws(() => gate(b, failedRerun, opts()), /failure/);
    const queuedRerun = { check_runs: [...base.check_runs, checkRun('extension-verify', b, { id: 10, status: 'queued', conclusion: null, started_at: null })] };
    assert.throws(() => gate(b, queuedRerun, opts()), /queued\/null/);
    const fixedRerun = {
      check_runs: [
        checkRun('extension-verify', b, { id: 1, conclusion: 'failure' }),
        checkRun('extension-verify', b, { id: 2, conclusion: 'success', started_at: '2026-12-21T11:00:00Z' }),
        checkRun('extension-e2e-isolated', b, { id: 3, conclusion: 'success' }),
      ],
    };
    assert.equal(gate(b, fixedRerun, opts()).required_checks[0].conclusion, 'success');
    for (const badId of [null, 0, -1, '5']) {
      assert.throws(() => gate(b, runsFor(b, { id: badId }), opts()), /invalid run id/);
    }
  });

  it('does not mutate an ambient GIT_DIR from a linked worktree', () => {
    const outer = temp('clip-ambient-wt-');
    const mainRepo = join(outer, 'main');
    const wt = join(outer, 'wt');
    sh(outer, '-c', 'init.defaultBranch=main', 'init', '-q', mainRepo);
    sh(mainRepo, 'config', 'user.name', 'Original Dev');
    sh(mainRepo, 'config', 'user.email', 'orig@example.invalid');
    write(mainRepo, 'README.md', 'hi\n');
    sh(mainRepo, 'add', 'README.md');
    sh(mainRepo, 'commit', '-qm', 'init');
    sh(mainRepo, 'worktree', 'add', '-q', '-b', 'wt', wt);
    const wtGitDir = sh(wt, 'rev-parse', '--absolute-git-dir');
    const configPath = join(mainRepo, '.git', 'config');
    const before = readFileSync(configPath);
    const prevGitDir = process.env.GIT_DIR;
    const prevWorkTree = process.env.GIT_WORK_TREE;
    process.env.GIT_DIR = wtGitDir;
    process.env.GIT_WORK_TREE = wt;
    try {
      const inner = makeRepo();
      const result = gate(inner.b, runsFor(inner.b), { ref: 'main', repo: inner.root });
      assert.equal(result.source_sha, inner.b);
    } finally {
      if (prevGitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prevGitDir;
      if (prevWorkTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = prevWorkTree;
    }
    assert.deepEqual(readFileSync(configPath), before);
  });
});

describe('release evidence', () => {
  let repo;
  let gateResult;
  let archive;
  before(() => {
    repo = makeRepo();
    gateResult = gate(repo.b, runsFor(repo.b), { ref: 'main', repo: repo.root });
    archive = qualify(pack(buildDir()), repo.b, { repo: repo.root });
  });

  it('records source, checks, pins, artifact, target and the previous release', () => {
    const record = evidence(gateResult, archive, { repo: repo.root });
    assert.equal(record.source_sha, repo.b);
    assert.equal(record.artifact.sha256, archive.archive_sha256);
    assert.equal(record.pins.node, '22.24.0');
    assert.equal(record.pins.npm, 'npm@10.9.9');
    assert.deepEqual(record.release_approvers, ['anaswaleedtahir', 'zubayr-ahmad']);
    assert.equal(record.live_qualification_policy, 'existing_approved_test_accounts_where_configured_no_paid_calls');
    assert.equal(record.previous_known_good.version, '4.0.5');
    assert.equal(record.open_risks.length, 1, 'the unretained previous archive stays visible');
  });

  it('refuses mismatched, failed or unidentified archives and incomplete or failing gates', () => {
    const cases = [
      [{ ...archive, source_sha: repo.a }, /qualified for/],
      [{ ...archive, result: 'failed', failures: ['x'] }, /qualification failed/],
      [{ ...archive, archive_sha256: undefined }, /no SHA-256/],
    ];
    for (const [bad, expected] of cases) assert.throws(() => evidence(gateResult, bad, { repo: repo.root }), expected);
    assert.throws(() => evidence({ ...gateResult, required_checks: [] }, archive, { repo: repo.root }), /no passed required checks/);
    assert.throws(() => evidence({ ...gateResult, required_checks: [gateResult.required_checks[0]] }, archive, { repo: repo.root }), /missing or unsuccessful/);
    assert.throws(
      () => evidence({ ...gateResult, required_checks: gateResult.required_checks.map((c, i) => (i === 0 ? { ...c, conclusion: 'failure' } : c)) }, archive, { repo: repo.root }),
      /missing or unsuccessful/,
    );
  });
});

describe('scheduled and live checks', () => {
  it('gives every check an owner and keeps private and paid checks disabled with a reason', () => {
    for (const check of POLICY.checks) {
      assert.ok(check.owner, check.id);
      if (['live-private', 'live-paid'].includes(check.kind)) {
        assert.equal(check.enabled, false, check.id);
        assert.ok(check.disabled_reason, check.id);
        const env = Object.fromEntries((check.requires_variables ?? []).map((v) => [v, 'set']));
        assert.throws(() => requireCheck(POLICY, check.id, env), /disabled/);
      }
      if (check.trigger === 'scheduled' && check.enabled) assert.ok(check.timeout_minutes <= 30, check.id);
    }
  });

  it('never runs a gate check as a scheduled job and needs variables for live ones', () => {
    assert.throws(() => requireCheck(POLICY, 'extension-verify', {}), /pull-request gate/);
    assert.throws(() => requireCheck(POLICY, 'live-youtube-compatibility', {}), /CLIP_LIVE_YOUTUBE/);
    assert.equal(requireCheck(POLICY, 'live-youtube-compatibility', { CLIP_LIVE_YOUTUBE: 'enabled' }).owner, 'zubayr-ahmad');
    assert.ok(describeChecks(POLICY, 'scheduled', {}).every((line) => / owner=@\S+ /.test(line)));
  });

  it('exits 78 for a disabled check', () => {
    const original = console.error;
    console.error = () => {};
    try {
      assert.equal(main(['require', 'live-chat-stream'], {}), DISABLED);
    } finally {
      console.error = original;
    }
  });
});

describe('workflow separation', () => {
  const read = (name) => readFileSync(join(WORKFLOWS, name), 'utf8');

  it('keeps the required checks as jobs of the verify workflow', () => {
    const verify = read('verify.yml');
    for (const { name } of POLICY.required_checks) assert.match(verify, new RegExp(`^\\s+name: ${name}$`, 'm'));
  });

  it('keeps live checks out of pull request workflows', () => {
    const live = POLICY.checks.filter((c) => c.kind.startsWith('live')).map((c) => c.id);
    for (const file of readdirSync(WORKFLOWS).filter((f) => f.endsWith('.yml'))) {
      const text = read(file);
      if (!/^\s+(pull_request|pull_request_target|merge_group):/m.test(text)) continue;
      assert.ok(!text.includes('vars.CLIP_LIVE'), file);
      assert.ok(!text.includes('npm run test:e2e\n') && !text.includes('playwright test\n'), file);
      for (const id of live) assert.ok(!text.includes(id), `${id} in ${file}`);
    }
  });

  it('keeps the scheduled workflow off the merge path and free of private checks', () => {
    const text = read('scheduled.yml');
    assert.doesNotMatch(text, /^\s+(pull_request|pull_request_target|merge_group|push):/m);
    assert.ok(!text.includes('secrets.'));
    for (const check of POLICY.checks.filter((c) => c.enabled === false)) assert.ok(!text.includes(check.id), check.id);
  });

  it('cannot publish from the release workflow', () => {
    const text = read('release-candidate.yml');
    for (const forbidden of ['secrets.', 'chromewebstore.googleapis.com', 'id-token', 'contents: write']) {
      assert.ok(!text.includes(forbidden), forbidden);
    }
    assert.ok(text.includes('head_repository.full_name == github.repository'));
    assert.ok(text.includes("conclusion == 'success'"));
    assert.ok(text.includes("event == 'push'"));
    assert.ok(!text.includes('git fetch'));
    assert.ok(text.includes('refs/release/main'));
  });
});

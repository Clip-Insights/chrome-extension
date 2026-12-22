// Release evidence for the Chrome Web Store package (plan L1) and the split
// between gates and scheduled live checks (plan L2). No dependencies.
// Nothing here uploads, publishes or calls a live service.
//
//   pack <build-dir> --out <zip>                      Deterministic store archive of the build output
//   qualify <zip> --sha <sha> [--out report.json]      Inspect the exact archive that would be uploaded
//   gate --sha <sha> --check-runs <json> [--ref R]      Merged on the default branch with required checks green
//   evidence --gate <json> --archive <json> --out <json>
//   describe [--trigger T] | require <check-id>         Scheduled check owners and switches
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyArtifact } from '../verify-artifact.mjs';
import { ZipError, readZip, writeZip } from './zip.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '../..');
export const POLICY = JSON.parse(readFileSync(join(HERE, 'policy.json'), 'utf8'));
const SHA = /^[0-9a-f]{40}$/;
export const DISABLED = 78;

export class Hold extends Error {}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function cleanGitEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
}

function git(args, repo = ROOT) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, { cwd: repo, env: cleanGitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    };
  } catch {
    return { ok: false, out: '' };
  }
}

function requireSha(value, what) {
  if (!SHA.test(value ?? '')) throw new Hold(`${what} must be a full 40-character lowercase SHA, got ${JSON.stringify(value)}`);
  return value;
}

/** Chrome versions: one to four dot-separated integers, each 0-65535, no leading zeros. */
export function parseVersion(text) {
  const parts = String(text).split('.');
  if (parts.length < 1 || parts.length > 4 || parts.some((p) => !/^(0|[1-9]\d{0,4})$/.test(p) || Number(p) > 65535)) {
    throw new Hold(`invalid Chrome extension version ${JSON.stringify(text)}`);
  }
  return parts.map(Number);
}

export function compareVersions(a, b) {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 4; i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

function listFiles(root, dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(root, full) : [relative(root, full).split('\\').join('/')];
  });
}

export function pack(buildDir) {
  // Source maps stay: CRXJS lists some of them as web-accessible resources.
  const files = listFiles(buildDir);
  if (!files.includes('manifest.json')) throw new Hold(`${buildDir} has no manifest.json at its root`);
  return writeZip(files.map((name) => [name, readFileSync(join(buildDir, name))]));
}

/** Every http(s) origin written out in the text, parsed the way a browser would. */
function originsIn(text) {
  const found = new Set();
  for (const [url] of text.matchAll(/\bhttps?:\/\/[^\s"'`<>\\()[\]{},;/?#]+/gi)) {
    if (URL.canParse(url)) found.add(new URL(url).origin);
  }
  return found;
}

/** Read a file as committed at the SHA, so local edits cannot change the evidence. */
function atRevision(sha, path, repo) {
  const result = git(['show', `${sha}:${path}`], repo);
  return result.ok ? result.out : null;
}

export function qualify(zip, sha, { policy = POLICY, repo = ROOT } = {}) {
  requireSha(sha, 'source SHA');
  const rules = policy.archive;
  const failures = [];
  const fail = (message) => failures.push(message);
  if (zip.length > rules.max_bytes) fail(`archive is ${zip.length} bytes, over ${rules.max_bytes}`);
  const entries = readZip(zip);
  const names = [...entries.keys()];

  const manifest = JSON.parse(entries.get('manifest.json')?.toString('utf8') ?? 'null');
  if (!manifest) throw new Hold('manifest.json is not at the archive root');

  // The existing build check: MV3, packaged entries and assets, exact permission lists.
  const dir = mkdtempSync(join(tmpdir(), 'clip-archive-'));
  try {
    for (const [name, data] of entries) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), data);
    }
    verifyArtifact(dir);
  } catch (error) {
    fail(`packaged extension check: ${error.message}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  for (const key of rules.forbidden_manifest_keys) if (key in manifest) fail(`manifest must not set ${key}`);
  const pkg = atRevision(sha, 'package.json', repo);
  if (pkg === null) throw new Hold(`package.json is missing at ${sha}`);
  const sourceVersion = JSON.parse(pkg).version;
  try {
    if (manifest.version !== sourceVersion) fail(`manifest version ${manifest.version} is not package.json ${sourceVersion} at ${sha}`);
    if (compareVersions(manifest.version, policy.previous_release.version) <= 0) {
      fail(`version ${manifest.version} must be higher than the published ${policy.previous_release.version}`);
    }
  } catch (error) {
    fail(error.message);
  }
  if (atRevision(sha, `docs/releases/v${manifest.version}.md`, repo) === null) {
    fail(`release notes docs/releases/v${manifest.version}.md are missing at ${sha}`);
  }

  for (const name of names) {
    const segments = name.split('/');
    // `src/dev/` matches that whole folder path at any depth; a name without a slash matches a file or folder.
    const isForbidden = (p) => (p.endsWith('/') ? `/${name}`.includes(`/${p}`) : segments.includes(p));
    if (rules.forbidden_paths.some(isForbidden) || segments.some((s) => s === '.env' || s.startsWith('.env.'))) {
      fail(`test-only or local path packaged: ${name}`);
    }
    if (rules.forbidden_suffixes.some((suffix) => name.endsWith(suffix))) fail(`file type not allowed in the store package: ${name}`);
  }

  const text = names
    .filter((name) => /\.(js|html|json|css)$/.test(name))
    .map((name) => [name, entries.get(name).toString('utf8')]);
  for (const marker of rules.forbidden_markers) {
    const hits = text.filter(([, body]) => body.includes(marker)).map(([name]) => name);
    if (hits.length) fail(`test or development marker ${JSON.stringify(marker)} in ${hits.join(', ')}`);
  }
  const approved = new Set([...rules.approved_api_origins, ...rules.approved_web_app_origins]);
  for (const [name, body] of text) {
    for (const origin of originsIn(body)) {
      if (/clipinsights|\.run\.app/.test(origin) && !approved.has(origin)) fail(`unapproved origin ${origin} in ${name}`);
    }
  }
  const builtIn = originsIn(text.filter(([name]) => name.endsWith('.js')).map(([, body]) => body).join('\n'));
  const origins = (key, label) => {
    const found = rules[key].filter((origin) => builtIn.has(origin));
    if (!found.length) fail(`no approved ${label} origin (${rules[key].join(', ')}) is built in`);
    return found;
  };

  return {
    source_sha: sha,
    archive_sha256: sha256(zip),
    archive_bytes: zip.length,
    manifest_version: manifest.version,
    permissions: manifest.permissions,
    host_permissions: manifest.host_permissions,
    api_origins: origins('approved_api_origins', 'API'),
    web_app_origins: origins('approved_web_app_origins', 'web app'),
    files: names.length,
    result: failures.length ? 'failed' : 'passed',
    failures,
  };
}

export function requiredChecksPassed(sha, checkRuns, required) {
  const runs = checkRuns?.check_runs;
  if (!Array.isArray(runs)) throw new Hold('check run response has no check_runs list');
  if ((checkRuns.total_count ?? runs.length) > runs.length) throw new Hold('check run response is paginated; fetch every page');
  return required.map((want) => {
    const matching = runs.filter((run) => run.name === want.name && run.app?.slug === want.app);
    if (!matching.length) throw new Hold(`required check ${want.name} has no run on ${sha}`);
    for (const run of matching) {
      if (!Number.isInteger(run.id) || run.id <= 0) {
        throw new Hold(`required check ${want.name} has invalid run id ${JSON.stringify(run.id)}`);
      }
    }
    const latest = matching.reduce((a, b) => (b.id > a.id ? b : a));
    if (latest.head_sha !== sha) throw new Hold(`required check ${want.name} ran on ${latest.head_sha}, not ${sha}`);
    if (latest.status !== 'completed' || latest.conclusion !== 'success') {
      throw new Hold(`required check ${want.name} is ${latest.status}/${latest.conclusion} on ${sha}`);
    }
    return { name: want.name, id: latest.id, url: latest.html_url, conclusion: 'success' };
  });
}

export function gate(sha, checkRuns, { policy = POLICY, ref = 'origin/main', repo = ROOT } = {}) {
  requireSha(sha, 'source SHA');
  if (!git(['cat-file', '-e', `${sha}^{commit}`], repo).ok) throw new Hold(`${sha} is not a commit in this clone; fetch it first`);
  const refRev = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo);
  if (!refRev.ok) throw new Hold(`default branch ref ${ref} is missing; fetch it first`);
  if (refRev.out.trim() !== sha) {
    throw new Hold(`${sha} is not the current tip of ${ref}: release only the latest merged revision`);
  }
  return {
    source_sha: sha,
    default_branch: policy.default_branch,
    default_branch_ref: ref,
    required_checks: requiredChecksPassed(sha, checkRuns, policy.required_checks),
  };
}

function treeDigest(sha, paths, repo) {
  const listing = git(['ls-tree', '-r', sha, '--', ...paths], repo);
  if (!listing.ok || !listing.out.trim()) throw new Hold(`no committed files under ${paths.join(', ')} at ${sha}`);
  return `sha256:${sha256(listing.out)}`;
}

export function evidence(gateResult, archive, { policy = POLICY, repo = ROOT } = {}) {
  const sha = requireSha(gateResult?.source_sha, 'gate source SHA');
  const checks = gateResult?.required_checks;
  if (!Array.isArray(checks) || !checks.length) throw new Hold('gate result lists no passed required checks');
  const expectedNames = policy.required_checks.map((c) => c.name);
  if (
    checks.length !== expectedNames.length ||
    checks.some((c, i) => c?.name !== expectedNames[i] || c?.conclusion !== 'success' || !Number.isInteger(c?.id) || c.id <= 0)
  ) {
    throw new Hold('missing or unsuccessful required check in gate record');
  }
  if (archive?.source_sha !== sha) throw new Hold(`archive was qualified for ${archive?.source_sha}, not ${sha}`);
  if (archive.result !== 'passed') throw new Hold(`archive qualification failed: ${archive.failures?.join('; ')}`);
  if (!/^[0-9a-f]{64}$/.test(archive.archive_sha256 ?? '')) throw new Hold('archive has no SHA-256 digest');
  const read = (path) => {
    const body = atRevision(sha, path, repo);
    if (body === null) throw new Hold(`${path} is missing at ${sha}`);
    return body;
  };
  const tools = Object.fromEntries(read('.tool-versions').trim().split('\n').map((line) => line.split(/\s+/)));
  const previous = policy.previous_release;
  const risks = [];
  if (!previous.archive_sha256) risks.push(`previous release ${previous.version} has no retained archive digest: ${previous.status}`);
  return {
    schema_version: 1,
    repository: policy.repository,
    source_sha: sha,
    release_approvers: policy.release_approvers ?? [],
    live_qualification_policy: policy.live_qualification_policy ?? null,
    required_checks: checks,
    pins: {
      node: read('.nvmrc').trim(),
      npm: JSON.parse(read('package.json')).packageManager,
      prek: tools.prek,
      package_lock: `sha256:${sha256(read('package-lock.json'))}`,
    },
    contracts: { http: treeDigest(sha, ['contracts'], repo) },
    artifact: {
      kind: 'chrome-web-store-zip',
      sha256: archive.archive_sha256,
      bytes: archive.archive_bytes,
      manifest_version: archive.manifest_version,
      permissions: archive.permissions,
      host_permissions: archive.host_permissions,
      api_origins: archive.api_origins,
    },
    target: policy.target,
    previous_known_good: previous,
    promotion: 'manual; an approved release owner (@anaswaleedtahir or @zubayr-ahmad) uploads this exact archive (matching sha256) in the Developer Dashboard',
    open_risks: risks,
  };
}

function findCheck(policy, id) {
  const check = policy.checks.find((c) => c.id === id);
  if (!check) throw new Hold(`unknown check ${id}`);
  return check;
}

export function requireCheck(policy, id, env) {
  const check = findCheck(policy, id);
  if (['pull-request', 'commit-push'].includes(check.trigger)) throw new Hold(`${id} belongs to the ${check.trigger} gate, not a scheduled job`);
  if (!check.enabled) throw new Hold(`${id} is disabled: ${check.disabled_reason ?? 'no reason recorded'}`);
  const missing = (check.requires_variables ?? []).filter((name) => !env[name]?.trim());
  if (missing.length) throw new Hold(`${id} is not configured: set ${missing.join(', ')}`);
  return check;
}

export function describe(policy, trigger, env) {
  return policy.checks
    .filter((check) => !trigger || check.trigger === trigger)
    .map((check) => {
      let state = 'gate';
      if ('enabled' in check) {
        try {
          requireCheck(policy, check.id, env);
          state = 'enabled';
        } catch (error) {
          state = `skipped (${error.message})`;
        }
      }
      return `${check.id}: trigger=${check.trigger} kind=${check.kind} owner=@${check.owner} ${state}`;
    });
}

function option(args, name) {
  const at = args.indexOf(name);
  if (at < 0 || !args[at + 1]) throw new Hold(`missing ${name}`);
  return args[at + 1];
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

export function main(argv = process.argv.slice(2), env = process.env) {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case 'pack': {
        const zip = pack(args[0]);
        writeFileSync(option(args, '--out'), zip);
        console.log(`packed ${option(args, '--out')} sha256=${sha256(zip)}`);
        return 0;
      }
      case 'qualify': {
        const report = qualify(readFileSync(args[0]), option(args, '--sha'));
        if (args.includes('--out')) writeFileSync(option(args, '--out'), `${JSON.stringify(report, null, 2)}\n`);
        console.log(JSON.stringify(report, null, 2));
        return report.result === 'passed' ? 0 : 1;
      }
      case 'gate': {
        const ref = args.includes('--ref') ? option(args, '--ref') : 'origin/main';
        const result = gate(option(args, '--sha'), readJson(option(args, '--check-runs')), { ref });
        writeFileSync(option(args, '--out'), `${JSON.stringify(result, null, 2)}\n`);
        console.log(`release gate: passed for ${result.source_sha}`);
        return 0;
      }
      case 'evidence': {
        const record = evidence(readJson(option(args, '--gate')), readJson(option(args, '--archive')));
        writeFileSync(option(args, '--out'), `${JSON.stringify(record, null, 2)}\n`);
        console.log(`release evidence: written for ${record.source_sha}`);
        return 0;
      }
      case 'describe':
        console.log(describe(POLICY, args.includes('--trigger') ? option(args, '--trigger') : null, env).join('\n'));
        return 0;
      case 'require': {
        const check = requireCheck(POLICY, args[0], env);
        console.log(`${check.id} enabled; owner @${check.owner}`);
        return 0;
      }
      default:
        console.error('usage: release.mjs pack|qualify|gate|evidence|describe|require');
        return 2;
    }
  } catch (error) {
    if (!(error instanceof Hold) && !(error instanceof ZipError)) throw error;
    console.error(`release ${command}: ${command === 'require' ? 'skipped' : 'HOLD'}: ${error.message}`);
    return command === 'require' ? DISABLED : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}

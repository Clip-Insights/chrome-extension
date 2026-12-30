# Operating the checks (L3)

How the extension's verification stays trustworthy after rollout: a weekly metrics review, the register of exceptions and intermittent tests, dependency and Actions updates, and what to do when a regression reaches users. The record lives in [scripts/factory/governance.json](../scripts/factory/governance.json). [scripts/factory/metrics.py](../scripts/factory/metrics.py) checks it and computes the measurements. Both use only the Python standard library, read local files, and need no network or credentials.

| Role | Who |
| --- | --- |
| Release approvers (upload, staged rollout, recovery, renewing an exception) | `@anaswaleedtahir`, `@zubayr-ahmad` (confirmed 21 December 2026) |
| Verification contact and primary package contact (weekly review, triage of `extension-verify` and `extension-e2e-isolated`) | `@anaswaleedtahir` |
| Owners of individual scheduled checks | [scripts/release/policy.json](../scripts/release/policy.json), described in [RELEASE.md](RELEASE.md) |

Scheduled live qualification uses existing approved test accounts where configured and makes **no paid calls**. Model wording is never a required assertion.

## Check the governance record

```sh
python3 -B scripts/factory/metrics.py validate                     # as of today (UTC)
python3 -B scripts/factory/metrics.py validate --today 2027-04-01  # what expires before a date
python3 -B -m unittest discover -s scripts/factory -p 'test_*.py'  # runs in ./scripts/verify (test group)
```

`validate` exits 1 and lists every problem when:

- the flake policy allows retry-until-green or drops first-attempt failures;
- the release approvers differ from the two pinned in `metrics.py`, or a critical scenario pinned there is missing;
- a critical scenario points at a file that does not exist, is not a test file or contains no test;
- an active exception or intermittent test lacks an owner, issue or reproduction, expiry or replacement coverage, has expired, or expires more than 120 days ahead (30 for an intermittent test);
- a named test (`path::test_name`, or `path -g "title"`) does not exist in its file;
- an escaped incident has neither an existing, named regression test nor a recorded detection gap with its operational signal;
- a runbook is missing, or a relative Markdown link in one of them does not resolve to a file in this repository.

The factory unit tests validate the real record, so an expired exception fails `./scripts/verify` on the day after it expires. Renew it in a reviewed PR with a new date and a reason, or remove the exception.

`metrics.py` is the same file in all four repositories. Changing an approver, a pinned scenario or a limit means changing it in each of them.

## Weekly rollout metrics review

Once a week, the verification contact measures the last seven days of the `Verify` workflow (`extension-verify` and `extension-e2e-isolated`) and reviews the result with the other release approver.

```sh
repo=Clip-Insights/chrome-extension
out=$(mktemp -d)
since=$(python3 -c 'import datetime as d; print(d.date.today() - d.timedelta(days=7))')
gh api --paginate --slurp -X GET "repos/$repo/actions/workflows/verify.yml/runs" \
  -f created=">=$since" -f per_page=100 > "$out/runs.json"
# Jobs of failed and re-run runs, with every attempt, for step-level failure times.
for id in $(python3 -B scripts/factory/metrics.py failed-runs --runs "$out/runs.json"); do
  gh api --paginate -X GET "repos/$repo/actions/runs/$id/jobs" -f filter=all -f per_page=100
done > "$out/jobs.json"
python3 -B scripts/factory/metrics.py summarize --runs "$out/runs.json" --jobs "$out/jobs.json" --out "$out/metrics.json"
```

`gh api` only reads. The `summarize` step itself is offline and prints a Markdown table to paste into the weekly review.

| Measure | Definition |
| --- | --- |
| Time to first useful failure, median and p95 | From the start of a failed attempt to its first failed step (or failed job without step data). Cancelled runs are excluded. Without `--jobs`, the whole run duration is used and the table counts these approximations. |
| Full PR duration, median and p95 | Start to finish of completed `pull_request` runs that passed or failed, covering both required jobs. |
| Repeat failures on an unchanged SHA | Failed attempts of the same workflow on a `head_sha` that had already failed, as a count and as a share of failures. |
| Pass after failure on an unchanged SHA | Commits that both failed and passed. Each one is a flake signal to triage. |
| Critical scenarios covered | Entries in `critical_scenarios`, each mapped to existing tests. |
| Active exceptions | Entries in `active_exceptions`, with those expiring within 30 days. |
| Escaped incidents | Entries in `escaped_incidents`. |

p95 uses the nearest-rank method. Earlier attempts of re-run runs are rebuilt from their jobs, so a retry that turned green still counts its first failure.

**Targets are not set yet** (`targets_status: establish_after_first_two_weeks`). After the first two weekly reviews, a release approver proposes targets from the measured values in a reviewed PR that adds `targets` to `governance.json` and sets `targets_status` to `established`. Until then, review trends and outliers only.

During the review:

1. Open each repeat failure and each pass after failure. A real regression goes back to its PR. Otherwise follow the intermittent test policy below.
2. Check the scheduled runs ([scheduled.yml](../.github/workflows/scheduled.yml)): the shuffled Vitest order prints its seed, and a public YouTube page change is triaged separately from a code regression.
3. Renew or close exceptions that expire within 30 days.
4. Record new escaped incidents.

## Exceptions

An exception is any rule that the checks knowingly do not enforce: an allowed boundary violation, a known skip, an advisory check that would otherwise block. Each one is recorded in `active_exceptions` with `id`, `owner`, `reason`, `issue`, `expires` (YYYY-MM-DD) and `replacement_coverage`, and in the code that applies it.

There are **no active exceptions**. The suites that need a live backend or YouTube (`e2e/sync.spec.ts`, `npm run test:e2e`) are opt-in, are not part of the PR gate, and skip with a printed reason when their `E2E_SYNC_*` settings are absent. Open defects such as [chrome-extension#30](https://github.com/Clip-Insights/chrome-extension/issues/30) (a redundant token refresh) are tracked as issues, not as exceptions, because no check is relaxed for them.

## Intermittent tests

A test that fails and passes on the same SHA is treated as a defect, not as noise.

- **Never use retry-until-green as a pass policy.** Both Playwright configurations set `retries: 0`. Do not add retries, `test.fixme` toggles or `continue-on-error` to a required job. A green re-run does not cancel the failed attempt, and reviewers read both.
- **Preserve first-attempt failures.** Keep the failed run. `extension-e2e-isolated` uploads `extension-e2e-isolated-artifacts-<attempt>` (traces and screenshots) for 14 days, one per attempt, so a re-run never overwrites the first failure.
- **Record before relaxing.** Before a test is made advisory, skipped or quarantined, add an entry to `intermittent_tests` with:
  - `test`: the test file and name, for example `e2e/isolated/extension.spec.ts -g "stale sync acknowledgement"`;
  - `owner`: one person who will fix or remove it;
  - `repro`: the exact inputs: the command (`./scripts/test-e2e-isolated -g "<name>"` or `npx vitest run <file> --sequence.shuffle --sequence.seed=<seed>`), the SHA, the failing run URL and attempt;
  - `expires`: at most 30 days ahead;
  - `replacement_coverage`: the test that keeps the behavior covered meanwhile. Add it first if none exists.
- Fix the cause (shared state, timers, ordering, a real page dependency) and delete the entry in the same PR.

## Dependency and GitHub Actions updates

- Dependencies are locked in `package-lock.json`, and tools are pinned in `.nvmrc`, `packageManager` in `package.json` and `.tool-versions`. Actions in `.github/workflows/` are pinned to full commit SHAs with the version in a comment.
- Update them only in reviewed PRs that pass `./scripts/verify` and `./scripts/test-e2e-isolated`. Change one ecosystem per PR (npm packages, toolchain pins, or Actions), and rerun `./scripts/bootstrap` locally.
- Every commit and every verify run keeps the static checks mandatory: `detect-private-key`, `check-merge-conflict` and `check-added-large-files` (1 MB).
- External advisory feeds run separately in the scheduled `dependency-advisories` job (`npm audit`). Its owner triages each advisory into an update PR, a recorded exception or a dismissal with a reason. An advisory never blocks unrelated pull requests, and `extension-verify` stays a repeatable, offline check on the source alone.
- A permission or manifest change from an update must pass `scripts/verify-artifact.mjs` unchanged, or be reviewed as a permission change with release notes.

## Escaped incidents

When a regression reaches users:

1. Stop the spread and prepare a corrected package, following [RELEASE.md](RELEASE.md#recovery). Installed extensions cannot be rolled back.
2. Write the smallest reproducible failure at the layer that should have caught it: a Vitest unit test for pure logic, a contract fixture or pin under `contracts/`, or an isolated browser test in `e2e/isolated/` for storage, frame, panel and stream behavior.
3. Prove it: the test fails on the faulty revision and passes with the fix. Put both results in the PR's verification section.
4. Record the incident in `escaped_incidents` with `id`, `date`, `summary` and `regression_test`.
5. When the failure cannot be reproduced deterministically (a YouTube page change, Chrome behavior, store rollout), record `detection_gap` and the `operational_detection` that would catch it again, such as the scheduled live YouTube check or a store-installed smoke run.

No escaped incident has been recorded yet.

## Related runbooks

[README](../README.md) · [ENGINEERING.md](../ENGINEERING.md) · [Development](DEVELOPMENT.md) · [Validation](VALIDATION.md) · [Release](RELEASE.md) · [Architecture decisions](adr/README.md) · [PR template](../.github/pull_request_template.md) · [Factory review guide](../scripts/factory/README.md)

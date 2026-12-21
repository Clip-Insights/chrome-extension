import assert from 'node:assert/strict';
import test from 'node:test';
import { requiredCases, validate } from './chat-matrix.mjs';

const identity = {
  head: 'candidate', tested: 'merge', manifest_sha256: 'digest', run: '10', attempt: '1',
  clients: { current: 'harness', 'v4.0.5': 'older', 'v4.1.0': 'latest' },
};
function report() {
  return {
    identity,
    results: Object.fromEntries(Object.keys(identity.clients).map(name => [name, {
      ok: true, passed: requiredCases(name), failed: [],
    }])),
  };
}

test('requires all wire and UI results for every pinned client', () => {
  const complete = report();
  validate(complete, identity);
  assert.equal(complete.results.current.passed.length, 11);
  assert.equal(complete.results['v4.1.0'].passed.length, 7);
  const incomplete = report();
  incomplete.results.current.passed.pop();
  assert.throws(() => validate(incomplete, identity), /incomplete/);
  delete complete.results['v4.0.5'];
  assert.throws(() => validate(complete, identity), /missing/);
});

test('rejects a failed test and a report from another run, commit, harness or manifest', () => {
  const failure = report();
  failure.results.current.failed.push('wire success');
  assert.throws(() => validate(failure, identity), /failed/);
  for (const field of Object.keys(identity)) {
    assert.throws(() => validate(report(), { ...identity, [field]: 'changed' }), /Stale/);
  }
});

import { describe, expect, it } from 'vitest';
import { INITIAL_SYNC_STATE, parseSyncState } from './state';

describe('parseSyncState', () => {
  it('falls back to the initial state for missing or corrupt values', () => {
    expect(parseSyncState(undefined)).toEqual(INITIAL_SYNC_STATE);
    expect(parseSyncState('nope')).toEqual(INITIAL_SYNC_STATE);
    expect(parseSyncState({ mode: 'turbo', retryAt: 'soon', cursor: 7 })).toEqual(INITIAL_SYNC_STATE);
  });

  it('reads a stored state', () => {
    const stored = {
      mode: 'read_only',
      owner: '42',
      cursor: 'abc',
      deleteAfter: '2027-03-01T00:00:00Z',
      retryAt: 10,
      failures: 2,
      lastSyncedAt: 5,
      lastError: 'network',
    };
    expect(parseSyncState(stored)).toEqual(stored);
  });
});

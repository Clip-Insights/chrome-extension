import { getValidAccessToken, tokenUserId } from '@/core/auth/tokens';
import { isPurgeDue } from '@/core/storage/retention';
import { readSyncState, type SyncMode, type SyncState, updateSyncState } from '@/core/sync/state';
import { fetchStatus, SyncApiError } from './api';
import { dropPreviousAccount, evictStale, queueLocalRecords, releaseToLocal, retryErrors } from './db';
import { exclusive } from './lock';
import { drainOutbox } from './outbox';
import { pullChanges } from './pull';
import { backoffMs, planTransition } from './rules';

/**
 * One sync run: check the mode, settle mode changes, send the outbox, pull.
 * Runs in the service worker on alarms, after local writes, and at sign-in.
 */

/** `chrome.storage.local` key: epoch ms of the last daily maintenance (eviction, error retry). */
export const LAST_MAINTENANCE_KEY = 'clipinsights_lastSyncMaintenanceAt';

const RATE_LIMIT_FALLBACK_MS = 60_000;

async function enterMode(state: SyncState, mode: SyncMode, owner: string | null, deleteAfter: string | null): Promise<SyncState> {
  const plan = planTransition(state, { mode, owner });
  // Publish the mode first, so panel writes made from now on already get the new status.
  const next = await updateSyncState({ mode, owner: owner ?? state.owner, deleteAfter, ...(plan.resetCursor ? { cursor: null } : {}) });
  await exclusive(async () => {
    if (plan.dropPreviousAccount) await dropPreviousAccount();
    if (plan.releaseToLocal) await releaseToLocal();
    if (plan.queueLocal) await retryErrors();
  });
  return next;
}

async function maintenanceIfDue(mode: SyncMode, now: number): Promise<void> {
  const stored = await chrome.storage.local.get(LAST_MAINTENANCE_KEY);
  if (!isPurgeDue(stored[LAST_MAINTENANCE_KEY], now)) return;
  await exclusive(async () => {
    if (mode === 'enabled') await retryErrors();
    await evictStale(now);
  });
  await chrome.storage.local.set({ [LAST_MAINTENANCE_KEY]: Date.now() });
}

async function recordFailure(state: SyncState, error: unknown): Promise<void> {
  const now = Date.now();
  if (error instanceof SyncApiError) {
    if (error.status === 401) {
      await updateSyncState({ mode: 'signed_out', lastError: 'signed_out' });
      return;
    }
    if (error.status === 429 && error.reason === 'rate_limited') {
      await updateSyncState({ retryAt: error.retryAt ?? now + RATE_LIMIT_FALLBACK_MS, lastError: 'rate_limited' });
      return;
    }
    if (error.status === 429 && (error.reason === 'sync_not_available' || error.reason === 'sync_read_only')) {
      // The plan changed under us; the next run picks the new mode up from status/.
      await enterMode(state, error.reason === 'sync_read_only' ? 'read_only' : 'unavailable', state.owner, state.deleteAfter);
      return;
    }
  }
  console.warn('Clip Insights sync: run failed', error);
  const failures = state.failures + 1;
  await updateSyncState({
    failures,
    retryAt: now + backoffMs(failures),
    lastError: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200),
  });
}

async function runOnce(force: boolean): Promise<void> {
  let state = await readSyncState();
  const now = Date.now();
  if (!force && now < state.retryAt) return;
  const token = await getValidAccessToken();
  if (!token) {
    if (state.mode !== 'signed_out') await updateSyncState({ mode: 'signed_out' });
    return;
  }
  const runUserId = tokenUserId(token);
  try {
    const status = await fetchStatus(runUserId);
    state = await enterMode(state, status.mode, runUserId, status.delete_after);
    if (state.mode === 'enabled') {
      // Catches records written while the frame still saw the old mode.
      await exclusive(() => queueLocalRecords());
    }
    if (state.mode === 'enabled' || state.mode === 'read_only') {
      await maintenanceIfDue(state.mode, now);
      await drainOutbox(state.mode, runUserId);
      await pullChanges(runUserId);
    }
    await updateSyncState({ failures: 0, retryAt: 0, lastError: null, lastSyncedAt: Date.now() });
  } catch (error) {
    if (error instanceof SyncApiError && error.status === 401) {
      if (error.reason === 'account_changed') {
        again = true;
        againForced = true;
        return;
      }
      const activeUserId = tokenUserId(await getValidAccessToken());
      if (activeUserId && runUserId && activeUserId !== runUserId) {
        again = true;
        againForced = true;
        return;
      }
    }
    await recordFailure(await readSyncState(), error);
  }
}

let running: Promise<void> | null = null;
let again = false;
let againForced = false;

/**
 * Start a sync run, or ask the running one to go once more when it ends.
 * `force` ignores the backoff (the user just signed in).
 */
export function requestSync(force = false): Promise<void> {
  if (running) {
    again = true;
    againForced ||= force;
    return running;
  }
  running = (async () => {
    let nextForce = force;
    do {
      again = false;
      await runOnce(nextForce);
      nextForce = againForced;
      againForced = false;
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

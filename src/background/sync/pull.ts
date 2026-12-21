import { readSyncState, updateSyncState } from '@/core/sync/state';
import { fetchChanges, type ServerItem, SyncApiError } from './api';
import { applyServerItems, removeUnseenSynced } from './db';
import { exclusive } from './lock';

/**
 * Incremental pull of `changes/` (backend docs/NOTES_SYNC.md, "Incremental
 * pull"). Items for content this device holds are applied by last-write-wins;
 * others only mark their content evicted, so opening it fetches everything.
 */

const MAX_PAGES_PER_RUN = 50;

const isCursorGone = (error: unknown): boolean =>
  error instanceof SyncApiError && ((error.status === 410 && error.reason === 'cursor_expired') || (error.status === 400 && error.reason === 'invalid_cursor'));

export async function pullChanges(expectedUserId?: string | null): Promise<void> {
  let cursor = (await readSyncState()).cursor;
  // Starting from scratch: afterwards, synced records the server did not list are gone there.
  let full = cursor === null;
  const seen: ServerItem[] = [];
  for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
    let response;
    try {
      response = await fetchChanges(cursor, 200, expectedUserId);
    } catch (error) {
      if (!isCursorGone(error) || full) throw error;
      // Our cursor is older than the server keeps tombstones: resync from scratch.
      cursor = null;
      full = true;
      await updateSyncState({ cursor: null });
      continue;
    }
    const { items, next_cursor: next, has_more: more } = response;
    await exclusive(() => applyServerItems(items, Date.now()));
    if (full) seen.push(...items);
    cursor = next;
    await updateSyncState({ cursor });
    if (!more) {
      if (full) await exclusive(() => removeUnseenSynced(seen));
      return;
    }
  }
  // More pages remain; the next run continues from the saved cursor (a full
  // resync then finishes without the unseen-record sweep, which is only an optimisation).
}

/**
 * The sync state shared by the service worker (which writes it) and the
 * storage frame (which reads the mode to decide how new records are stored).
 * Kept in `chrome.storage.local` under one key. Worker-safe.
 */

/**
 * `enabled`, `read_only` and `unavailable` are the server's modes
 * (backend docs/NOTES_SYNC.md, "Access by plan"). `signed_out` means nobody is
 * signed in, or the last status check has not happened yet.
 */
export type SyncMode = 'enabled' | 'read_only' | 'unavailable' | 'signed_out';

export interface SyncState {
  mode: SyncMode;
  /** Account the synced records belong to (JWT `user_id`). */
  owner: string | null;
  /** `next_cursor` of the last applied `changes/` page; null before the first pull. */
  cursor: string | null;
  /** In `read_only`: when the server deletes the data (ISO-8601). */
  deleteAfter: string | null;
  /** Epoch ms before which the worker must not call the API (backoff, rate limit). */
  retryAt: number;
  /** Consecutive failed runs, for exponential backoff. */
  failures: number;
  /** Epoch ms of the last run that finished without error. */
  lastSyncedAt: number | null;
  /** Short description of the last failure, for the status UI. */
  lastError: string | null;
}

export const SYNC_STATE_KEY = 'clipinsights_syncState';

export const INITIAL_SYNC_STATE: SyncState = {
  mode: 'signed_out',
  owner: null,
  cursor: null,
  deleteAfter: null,
  retryAt: 0,
  failures: 0,
  lastSyncedAt: null,
  lastError: null,
};

const MODES: readonly SyncMode[] = ['enabled', 'read_only', 'unavailable', 'signed_out'];

/** Read a stored value defensively: anything unexpected falls back to the initial state. */
export function parseSyncState(value: unknown): SyncState {
  if (typeof value !== 'object' || value === null) return { ...INITIAL_SYNC_STATE };
  const v = value as Partial<Record<keyof SyncState, unknown>>;
  const str = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);
  const num = (x: unknown, fallback: number): number => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);
  return {
    mode: MODES.includes(v.mode as SyncMode) ? (v.mode as SyncMode) : 'signed_out',
    owner: str(v.owner),
    cursor: str(v.cursor),
    deleteAfter: str(v.deleteAfter),
    retryAt: num(v.retryAt, 0),
    failures: num(v.failures, 0),
    lastSyncedAt: typeof v.lastSyncedAt === 'number' ? v.lastSyncedAt : null,
    lastError: str(v.lastError),
  };
}

export async function readSyncState(): Promise<SyncState> {
  const stored = await chrome.storage.local.get(SYNC_STATE_KEY);
  return parseSyncState(stored[SYNC_STATE_KEY]);
}

/** Merge `patch` into the stored state. Only the service worker writes it. */
export async function updateSyncState(patch: Partial<SyncState>): Promise<SyncState> {
  const next = { ...(await readSyncState()), ...patch };
  await chrome.storage.local.set({ [SYNC_STATE_KEY]: next });
  return next;
}

let cachedMode: Promise<SyncMode> | null = null;
let listening = false;

/**
 * The current mode, cached and kept fresh through `chrome.storage.onChanged`.
 * Used by the storage frame on every write, so it must be cheap.
 */
export function currentSyncMode(): Promise<SyncMode> {
  if (!listening && typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    listening = true;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && SYNC_STATE_KEY in changes) {
        cachedMode = Promise.resolve(parseSyncState(changes[SYNC_STATE_KEY].newValue).mode);
      }
    });
  }
  cachedMode ??= readSyncState().then(
    (state) => state.mode,
    () => {
      cachedMode = null;
      return 'signed_out' as SyncMode;
    },
  );
  return cachedMode;
}

export type SyncMode = 'enabled' | 'read_only' | 'unavailable' | 'signed_out';

export interface SyncState {
  mode: SyncMode;
  owner: string | null;
  cursor: string | null;
  deleteAfter: string | null;
  retryAt: number;
  failures: number;
  lastSyncedAt: number | null;
  lastError: string | null;
}

const SYNC_STATE_KEY = 'clipinsights_syncState';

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

export async function updateSyncState(patch: Partial<SyncState>): Promise<SyncState> {
  const next = { ...(await readSyncState()), ...patch };
  await chrome.storage.local.set({ [SYNC_STATE_KEY]: next });
  return next;
}

let cachedMode: Promise<SyncMode> | null = null;
let listening = false;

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

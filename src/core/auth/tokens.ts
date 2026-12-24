import { requestAccessTokenRefresh } from '@/core/api/client';
import { notifyAuthChanged } from '@/core/sync/messages';
import { clearTokens, getToken, getTokens, storeTokenPair } from './tokenStore';

export type AuthStatus = 'logged-in' | 'logged-out';

export const AUTH_REFRESH_MSG = 'clipinsights:auth-refresh' as const;
export const AUTH_SET_TOKENS_MSG = 'clipinsights:auth-set-tokens' as const;
export const AUTH_CLEAR_TOKENS_MSG = 'clipinsights:auth-clear-tokens' as const;

export interface AuthRefreshRequest {
  type: typeof AUTH_REFRESH_MSG;
  failedAccessToken?: string;
}

export interface AuthSetTokensRequest {
  type: typeof AUTH_SET_TOKENS_MSG;
  access: string;
  refresh: string;
}

export interface AuthClearTokensRequest {
  type: typeof AUTH_CLEAR_TOKENS_MSG;
}

export type AuthCoordinatorRequest =
  | AuthRefreshRequest
  | AuthSetTokensRequest
  | AuthClearTokensRequest;

export interface AuthRefreshResponse {
  ok: boolean;
}

export function isAuthRefreshRequest(message: unknown): message is AuthRefreshRequest {
  if (typeof message !== 'object' || message === null) return false;
  const candidate = message as Record<string, unknown>;
  if (candidate.type !== AUTH_REFRESH_MSG) return false;
  if (
    candidate.failedAccessToken !== undefined &&
    (typeof candidate.failedAccessToken !== 'string' || !candidate.failedAccessToken.trim())
  ) {
    return false;
  }
  return true;
}

export function isAuthSetTokensRequest(message: unknown): message is AuthSetTokensRequest {
  if (typeof message !== 'object' || message === null) return false;
  const candidate = message as Record<string, unknown>;
  return (
    candidate.type === AUTH_SET_TOKENS_MSG &&
    typeof candidate.access === 'string' &&
    candidate.access.trim().length > 0 &&
    typeof candidate.refresh === 'string' &&
    candidate.refresh.trim().length > 0
  );
}

export function isAuthClearTokensRequest(message: unknown): message is AuthClearTokensRequest {
  if (typeof message !== 'object' || message === null) return false;
  return (message as Record<string, unknown>).type === AUTH_CLEAR_TOKENS_MSG;
}

export function isAuthCoordinatorRequest(message: unknown): message is AuthCoordinatorRequest {
  return (
    isAuthRefreshRequest(message) ||
    isAuthSetTokensRequest(message) ||
    isAuthClearTokensRequest(message)
  );
}

const EXPIRY_BUFFER_MS = 30_000;
const SW_REFRESH_LOCK_NAME = 'clipinsights:sw-auth-refresh';
const SW_MUTATION_LOCK_NAME = 'clipinsights:sw-auth-mutation';

function jwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload: unknown = JSON.parse(atob(part));
    return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function isTokenExpired(token: string | null): boolean {
  if (!token) return true;
  const exp = jwtPayload(token)?.exp;
  if (typeof exp !== 'number') return true;
  return Date.now() >= exp * 1000 - EXPIRY_BUFFER_MS;
}

export function tokenUserId(token: string | null): string | null {
  const id = token ? jwtPayload(token)?.user_id : undefined;
  return typeof id === 'number' || (typeof id === 'string' && id !== '') ? String(id) : null;
}

let isServiceWorkerCoordinator = false;
let localRefreshLockTail: Promise<unknown> = Promise.resolve();
let localMutationLockTail: Promise<unknown> = Promise.resolve();
let authMutationEpoch = 0;

export function markServiceWorkerRefreshCoordinator(enabled = true): void {
  isServiceWorkerCoordinator = enabled;
}

function enqueueLock<T>(
  lockName: string,
  getTail: () => Promise<unknown>,
  setTail: (tail: Promise<unknown>) => void,
  fn: () => Promise<T>,
): Promise<T> {
  const runInOrder = async (): Promise<T> => {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (typeof locks?.request === 'function') {
      return locks.request(lockName, () => fn()) as Promise<T>;
    }
    return fn();
  };
  const next = getTail().then(runInOrder, runInOrder);
  setTail(next.catch(() => undefined));
  return next;
}

// Lock ordering invariant (deadlock-free):
// `withRefreshLock` may acquire `withMutationLock` internally for short local
// read/encrypt/write sections, never across network I/O. `withMutationLock`
// never acquires `withRefreshLock`, so login/logout never deadlock or stall
// behind an in-flight refresh fetch.
function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  return enqueueLock(
    SW_REFRESH_LOCK_NAME,
    () => localRefreshLockTail,
    (tail) => {
      localRefreshLockTail = tail;
    },
    fn,
  );
}

function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  return enqueueLock(
    SW_MUTATION_LOCK_NAME,
    () => localMutationLockTail,
    (tail) => {
      localMutationLockTail = tail;
    },
    fn,
  );
}

function hasUsableSameUserAccess(
  access: string | null,
  refresh: string | null,
  expectedUserId: string | null,
  failedAccessToken?: string,
): boolean {
  if (!access || !refresh) return false;
  if (expectedUserId) {
    const refreshUser = tokenUserId(refresh);
    const accessUser = tokenUserId(access);
    if ((refreshUser && refreshUser !== expectedUserId) || (accessUser && accessUser !== expectedUserId)) {
      return false;
    }
  }
  if (failedAccessToken && access === failedAccessToken) return false;
  return !isTokenExpired(access);
}

/**
 * Serialized atomic token-pair write for login/Google sign-in.
 * Holds the mutation lock across encryption and chrome.storage.local.set so
 * refresh re-read + persist cannot overwrite or mix tokens across accounts.
 */
export function performSerializedSetTokens(tokens: { access: string; refresh: string }): Promise<boolean> {
  if (!tokens.access.trim() || !tokens.refresh.trim()) return Promise.resolve(false);
  return withMutationLock(async (): Promise<boolean> => {
    authMutationEpoch += 1;
    await storeTokenPair({ access: tokens.access, refresh: tokens.refresh });
    return true;
  });
}

/**
 * Serialized atomic token clear for logout.
 * Holds the mutation lock so an in-flight refresh cannot resurrect a logged-out session.
 */
export function performSerializedClearTokens(): Promise<boolean> {
  return withMutationLock(async (): Promise<boolean> => {
    authMutationEpoch += 1;
    await clearTokens();
    return true;
  });
}

/**
 * Single serialized refresh flight with atomic read/verify/encrypt/persist
 * sections under the shared mutation lock. Executed inside the extension
 * service worker (or directly in unit tests).
 */
export function performSerializedRefresh(failedAccessToken?: string): Promise<boolean> {
  return withRefreshLock(async (): Promise<boolean> => {
    const failedUserId = tokenUserId(failedAccessToken ?? null);

    // Phase 1: snapshot current tokens under the mutation lock (no network I/O).
    type Snapshot =
      | { action: 'return'; result: boolean; notify?: boolean }
      | { action: 'refresh'; refresh: string; refreshUserId: string | null; epochBefore: number };

    const snapshot = await withMutationLock(async (): Promise<Snapshot> => {
      const epochBefore = authMutationEpoch;
      const { access: currentAccess, refresh } = await getTokens();
      if (!refresh) return { action: 'return', result: false };

      const refreshUserId = tokenUserId(refresh);
      if (failedUserId && refreshUserId && refreshUserId !== failedUserId) {
        return { action: 'return', result: false };
      }

      if (currentAccess) {
        const currentUserId = tokenUserId(currentAccess);
        if (failedUserId && currentUserId && currentUserId !== failedUserId) {
          return { action: 'return', result: false };
        }
        if ((!failedAccessToken || currentAccess !== failedAccessToken) && !isTokenExpired(currentAccess)) {
          return { action: 'return', result: true };
        }
      }

      if (isTokenExpired(refresh)) {
        authMutationEpoch += 1;
        await clearTokens();
        return { action: 'return', result: false, notify: true };
      }

      return { action: 'refresh', refresh, refreshUserId, epochBefore };
    });

    if (snapshot.action === 'return') {
      if (snapshot.notify) notifyAuthChanged();
      return snapshot.result;
    }

    // Phase 2: network refresh with mutation lock released so login/logout never deadlock.
    const outcome = await requestAccessTokenRefresh(snapshot.refresh);

    // Phase 3: re-read, guard, encrypt, and commit atomically under the same mutation lock.
    let shouldNotify = false;
    const ok = await withMutationLock(async (): Promise<boolean> => {
      const { access: latestAccess, refresh: latestRefresh } = await getTokens();

      if (authMutationEpoch !== snapshot.epochBefore || latestRefresh !== snapshot.refresh) {
        const sameUser = Boolean(
          latestRefresh &&
            snapshot.refreshUserId &&
            tokenUserId(latestRefresh) === snapshot.refreshUserId,
        );
        if (
          sameUser &&
          latestAccess &&
          (!failedAccessToken || latestAccess !== failedAccessToken) &&
          !isTokenExpired(latestAccess)
        ) {
          return true;
        }
        return false;
      }

      if (!outcome.ok) {
        if (outcome.rejected) {
          authMutationEpoch += 1;
          await clearTokens();
          shouldNotify = true;
        }
        return false;
      }

      const nextAccessUser = tokenUserId(outcome.access);
      const nextRefreshUser = outcome.refresh ? tokenUserId(outcome.refresh) : null;
      if (
        snapshot.refreshUserId &&
        ((nextAccessUser && nextAccessUser !== snapshot.refreshUserId) ||
          (nextRefreshUser && nextRefreshUser !== snapshot.refreshUserId))
      ) {
        return false;
      }

      await storeTokenPair(
        outcome.refresh ? { access: outcome.access, refresh: outcome.refresh } : { access: outcome.access },
      );
      return true;
    });

    if (shouldNotify) notifyAuthChanged();
    return ok;
  });
}

function shouldDelegateToServiceWorker(): boolean {
  return (
    !isServiceWorkerCoordinator &&
    typeof window !== 'undefined' &&
    typeof chrome !== 'undefined' &&
    typeof chrome.runtime?.sendMessage === 'function'
  );
}

async function requestServiceWorkerRefresh(failedAccessToken?: string): Promise<boolean> {
  const failedUserId = tokenUserId(failedAccessToken ?? null);
  const request: AuthRefreshRequest = failedAccessToken
    ? { type: AUTH_REFRESH_MSG, failedAccessToken }
    : { type: AUTH_REFRESH_MSG };

  try {
    const response: unknown = await chrome.runtime.sendMessage(request);
    if (
      typeof response === 'object' &&
      response !== null &&
      typeof (response as { ok?: unknown }).ok === 'boolean'
    ) {
      return (response as AuthRefreshResponse).ok;
    }
  } catch {
    // Message channel closed or service worker restarted mid-flight.
    // Never clear tokens here; check if the SW persisted a fresh pair before closing.
  }

  const { access, refresh } = await getTokens();
  return hasUsableSameUserAccess(access, refresh, failedUserId, failedAccessToken);
}

const SW_MUTATION_MAX_ATTEMPTS = 2;

async function sendCoordinatorMutation(
  request: AuthSetTokensRequest | AuthClearTokensRequest,
  isAlreadyCommitted: () => Promise<boolean>,
  failureMessage: string,
): Promise<void> {
  for (let attempt = 0; attempt < SW_MUTATION_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response: unknown = await chrome.runtime.sendMessage(request);
      if (typeof response === 'object' && response !== null) {
        const ok = (response as { ok?: unknown }).ok;
        if (ok === true) return;
        if (ok === false) throw new Error(failureMessage);
      }
    } catch (error) {
      if (error instanceof Error && error.message === failureMessage) throw error;
    }

    // Channel closed or service worker restarted without replying: check whether
    // the coordinator already committed the requested state before retrying once.
    if (await isAlreadyCommitted()) return;
  }

  throw new Error(failureMessage);
}

export async function setSessionTokens(tokens: { access: string; refresh: string }): Promise<void> {
  if (!tokens.access.trim() || !tokens.refresh.trim()) {
    throw new Error('Could not save sign-in session.');
  }
  if (shouldDelegateToServiceWorker()) {
    await sendCoordinatorMutation(
      {
        type: AUTH_SET_TOKENS_MSG,
        access: tokens.access,
        refresh: tokens.refresh,
      },
      async () => {
        const stored = await getTokens();
        return stored.access === tokens.access && stored.refresh === tokens.refresh;
      },
      'Could not save sign-in session.',
    );
    return;
  }

  const ok = await performSerializedSetTokens(tokens);
  if (!ok) throw new Error('Could not save sign-in session.');
}

export async function clearSessionTokens(): Promise<void> {
  if (shouldDelegateToServiceWorker()) {
    await sendCoordinatorMutation(
      { type: AUTH_CLEAR_TOKENS_MSG },
      async () => {
        const stored = await getTokens();
        return stored.access === null && stored.refresh === null;
      },
      'Could not clear sign-in session.',
    );
    return;
  }
  await performSerializedClearTokens();
}

export async function tryRefresh(failedAccessToken?: string): Promise<boolean> {
  if (shouldDelegateToServiceWorker()) {
    return requestServiceWorkerRefresh(failedAccessToken);
  }
  return performSerializedRefresh(failedAccessToken);
}

export async function checkAuthStatus(): Promise<AuthStatus> {
  const { access, refresh } = await getTokens();
  if (!access || !refresh) return 'logged-out';

  if (isTokenExpired(refresh) || isTokenExpired(access)) {
    return (await tryRefresh()) ? 'logged-in' : 'logged-out';
  }
  return 'logged-in';
}

export async function getValidAccessToken(): Promise<string | null> {
  if ((await checkAuthStatus()) !== 'logged-in') return null;
  return getToken('access');
}

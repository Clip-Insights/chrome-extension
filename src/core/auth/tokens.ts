import { requestAccessTokenRefresh } from '@/core/api/client';
import { notifyAuthChanged } from '@/core/sync/messages';
import { clearTokens, getToken, getTokens, storeTokenPair } from './tokenStore';

export type AuthStatus = 'logged-in' | 'logged-out';

export const AUTH_REFRESH_MSG = 'clipinsights:auth-refresh' as const;

export interface AuthRefreshRequest {
  type: typeof AUTH_REFRESH_MSG;
  failedAccessToken?: string;
}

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

const EXPIRY_BUFFER_MS = 30_000;
const SW_REFRESH_LOCK_NAME = 'clipinsights:sw-auth-refresh';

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
let localLockTail: Promise<unknown> = Promise.resolve();

export function markServiceWorkerRefreshCoordinator(enabled = true): void {
  isServiceWorkerCoordinator = enabled;
}

function withCoordinatorLock<T>(fn: () => Promise<T>): Promise<T> {
  const runInOrder = async (): Promise<T> => {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (typeof locks?.request === 'function') {
      return locks.request(SW_REFRESH_LOCK_NAME, () => fn()) as Promise<T>;
    }
    return fn();
  };
  const next = localLockTail.then(runInOrder, runInOrder);
  localLockTail = next.catch(() => undefined);
  return next;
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
 * Single serialized read -> refresh -> atomic-persist critical section.
 * Executed inside the extension service worker (or directly in unit tests).
 */
export function performSerializedRefresh(failedAccessToken?: string): Promise<boolean> {
  return withCoordinatorLock(async (): Promise<boolean> => {
    const failedUserId = tokenUserId(failedAccessToken ?? null);
    const { access: currentAccess, refresh } = await getTokens();
    if (!refresh) return false;

    const refreshUserId = tokenUserId(refresh);
    if (failedUserId && refreshUserId && refreshUserId !== failedUserId) return false;

    if (currentAccess) {
      const currentUserId = tokenUserId(currentAccess);
      if (failedUserId && currentUserId && currentUserId !== failedUserId) return false;
      if ((!failedAccessToken || currentAccess !== failedAccessToken) && !isTokenExpired(currentAccess)) {
        return true;
      }
    }

    if (isTokenExpired(refresh)) {
      const latest = await getTokens();
      if (latest.refresh === refresh) {
        await clearTokens();
        notifyAuthChanged();
      }
      return false;
    }

    const outcome = await requestAccessTokenRefresh(refresh);
    const { access: latestAccess, refresh: latestRefresh } = await getTokens();

    if (latestRefresh !== refresh) {
      const sameUser = Boolean(
        latestRefresh &&
          refreshUserId &&
          tokenUserId(latestRefresh) === refreshUserId,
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
        await clearTokens();
        notifyAuthChanged();
      }
      return false;
    }

    const nextAccessUser = tokenUserId(outcome.access);
    const nextRefreshUser = outcome.refresh ? tokenUserId(outcome.refresh) : null;
    if (
      refreshUserId &&
      ((nextAccessUser && nextAccessUser !== refreshUserId) ||
        (nextRefreshUser && nextRefreshUser !== refreshUserId))
    ) {
      return false;
    }

    await storeTokenPair(
      outcome.refresh ? { access: outcome.access, refresh: outcome.refresh } : { access: outcome.access },
    );
    return true;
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

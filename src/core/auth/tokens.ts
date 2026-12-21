import { requestAccessTokenRefresh } from '@/core/api/client';
import { notifyAuthChanged } from '@/core/sync/messages';
import { clearTokens, getToken, storeToken } from './tokenStore';

/**
 * Token lifecycle shared by the panel and the service worker. Worker-safe: no
 * DOM APIs, and no sign-in UI (that lives in `session.ts`).
 */

export type AuthStatus = 'logged-in' | 'logged-out';

// Treat tokens as expired slightly early so a token that would lapse mid-flight
// is refreshed before the request, not after a 401. Matters with 5-min tokens.
const EXPIRY_BUFFER_MS = 30_000;

function jwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload: unknown = JSON.parse(atob(part));
    return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Decode a JWT's `exp` claim and report whether it has (nearly) passed. */
export function isTokenExpired(token: string | null): boolean {
  if (!token) return true;
  const exp = jwtPayload(token)?.exp;
  if (typeof exp !== 'number') return true;
  return Date.now() >= exp * 1000 - EXPIRY_BUFFER_MS;
}

/** The account id a token was issued for (SimpleJWT's `user_id` claim), or null. */
export function tokenUserId(token: string | null): string | null {
  const id = token ? jwtPayload(token)?.user_id : undefined;
  return typeof id === 'number' || (typeof id === 'string' && id !== '') ? String(id) : null;
}

let refreshing: { refreshToken: string; promise: Promise<boolean> } | null = null;

/**
 * Swap the refresh token for a new access token. Concurrent callers sharing the
 * same refresh token share one request; if `failedAccessToken` was already
 * superseded by a fresher stored access token for the same account, skip the
 * redundant refresh. Guards all storage mutations against concurrent sign-out /
 * account switches, and notifies listeners whenever stored tokens are cleared.
 */
export async function tryRefresh(failedAccessToken?: string): Promise<boolean> {
  const failedUserId = tokenUserId(failedAccessToken ?? null);
  const [currentAccess, refresh] = await Promise.all([getToken('access'), getToken('refresh')]);
  if (!refresh) return false;
  const refreshUserId = tokenUserId(refresh);
  if (failedUserId && refreshUserId && refreshUserId !== failedUserId) return false;
  if (failedAccessToken && currentAccess) {
    const currentUserId = tokenUserId(currentAccess);
    if (failedUserId && currentUserId && currentUserId !== failedUserId) return false;
    if (currentAccess !== failedAccessToken && !isTokenExpired(currentAccess)) return true;
  }
  if (refreshing && refreshing.refreshToken === refresh) return refreshing.promise;

  const promise = (async (): Promise<boolean> => {
    if (isTokenExpired(refresh)) {
      if ((await getToken('refresh')) === refresh) {
        await clearTokens();
        notifyAuthChanged();
      }
      return false;
    }
    const outcome = await requestAccessTokenRefresh(refresh);
    // Abort without mutating storage if the user signed out or switched accounts
    // while the refresh request was in flight.
    if ((await getToken('refresh')) !== refresh) return false;
    if (!outcome.ok) {
      if (outcome.rejected) {
        await clearTokens();
        notifyAuthChanged();
      }
      return false;
    }
    await storeToken('access', outcome.access);
    return true;
  })().finally(() => {
    if (refreshing?.promise === promise) refreshing = null;
  });

  refreshing = { refreshToken: refresh, promise };
  return promise;
}

/** Current auth status, refreshing the access token when possible. */
export async function checkAuthStatus(): Promise<AuthStatus> {
  const access = await getToken('access');
  const refresh = await getToken('refresh');
  if (!access || !refresh) return 'logged-out';

  if (isTokenExpired(refresh)) {
    if ((await getToken('refresh')) === refresh) {
      await clearTokens();
      notifyAuthChanged();
    }
    return 'logged-out';
  }
  if (isTokenExpired(access)) {
    return (await tryRefresh()) ? 'logged-in' : 'logged-out';
  }
  return 'logged-in';
}

/** Returns a valid access token (refreshing if needed), or null. */
export async function getValidAccessToken(): Promise<string | null> {
  if ((await checkAuthStatus()) !== 'logged-in') return null;
  return getToken('access');
}

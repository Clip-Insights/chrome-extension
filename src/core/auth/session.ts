import { ContractError } from '@/core/api/contracts';
import { login as apiLogin, googleLogin as apiGoogleLogin, registerTokenRefresher } from '@/core/api/client';
import { getGoogleIdToken } from '@/core/auth/googleLogin';
import { GOOGLE_EXTENSION_CLIENT_ID } from '@/core/api/env';
import { notifyAuthChanged } from '@/core/sync/messages';
import { clearTokens, getToken, storeToken } from './tokenStore';
import { tokenUserId, tryRefresh } from './tokens';

export type { AuthStatus } from './tokens';
export { checkAuthStatus, getValidAccessToken, isTokenExpired } from './tokens';

export interface LoginResult {
  ok: boolean;
  message: string;
}

export async function login(email: string, password: string): Promise<LoginResult> {
  try {
    const outcome = await apiLogin(email, password);
    // Shown verbatim: a 403 tells the user to verify their email first.
    if (!outcome.ok) return { ok: false, message: outcome.message };
    await storeToken('access', outcome.token.access);
    await storeToken('refresh', outcome.token.refresh);
    notifyAuthChanged();
    return { ok: true, message: 'Signed in' };
  } catch {
    return { ok: false, message: 'An error occurred while logging in. Please try again.' };
  }
}

export async function googleLogin(): Promise<LoginResult> {
  if (!GOOGLE_EXTENSION_CLIENT_ID) {
    return { ok: false, message: 'Google sign-in is not configured for this build.' };
  }
  try {
    const idToken = await getGoogleIdToken(GOOGLE_EXTENSION_CLIENT_ID);
    const outcome = await apiGoogleLogin(idToken);
    if (!outcome.ok) return { ok: false, message: outcome.message };
    await storeToken('access', outcome.token.access);
    await storeToken('refresh', outcome.token.refresh);
    notifyAuthChanged();
    return { ok: true, message: 'Signed in' };
  } catch (err) {
    // A contract mismatch is written for developers, not for the user.
    const msg = err instanceof Error && !(err instanceof ContractError) ? err.message.trim() : '';
    return { ok: false, message: msg || 'Google sign-in failed. Please try again.' };
  }
}

export async function logout(): Promise<void> {
  await clearTokens();
  notifyAuthChanged();
}

// Let the API client recover from a 401 mid-session (token revoked or expired
// despite the proactive check) by refreshing once and retrying the request,
// provided the refreshed token still belongs to the same account.
registerTokenRefresher(async (failedToken) => {
  if (!(await tryRefresh(failedToken))) return null;
  const fresh = await getToken('access');
  const expectedUser = tokenUserId(failedToken ?? null);
  if (expectedUser && fresh && tokenUserId(fresh) !== expectedUser) return null;
  return fresh;
});

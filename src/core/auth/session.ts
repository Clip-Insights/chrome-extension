import { ContractError } from '@/core/api/contracts';
import { login as apiLogin, googleLogin as apiGoogleLogin, registerTokenRefresher } from '@/core/api/client';
import { getGoogleIdToken } from '@/core/auth/googleLogin';
import { GOOGLE_EXTENSION_CLIENT_ID } from '@/core/api/env';
import { notifyAuthChanged } from '@/core/sync/messages';
import { getToken } from './tokenStore';
import { clearSessionTokens, setSessionTokens, tokenUserId, tryRefresh } from './tokens';

export type { AuthStatus } from './tokens';
export { checkAuthStatus, getValidAccessToken } from './tokens';

export interface LoginResult {
  ok: boolean;
  message: string;
}

export async function login(email: string, password: string): Promise<LoginResult> {
  try {
    const outcome = await apiLogin(email, password);
    if (!outcome.ok) return { ok: false, message: outcome.message };
    await setSessionTokens({ access: outcome.token.access, refresh: outcome.token.refresh });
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
    await setSessionTokens({ access: outcome.token.access, refresh: outcome.token.refresh });
    notifyAuthChanged();
    return { ok: true, message: 'Signed in' };
  } catch (err) {
    // A contract mismatch is written for developers, not for the user.
    const msg = err instanceof Error && !(err instanceof ContractError) ? err.message.trim() : '';
    return { ok: false, message: msg || 'Google sign-in failed. Please try again.' };
  }
}

export async function logout(): Promise<void> {
  await clearSessionTokens();
  notifyAuthChanged();
}

registerTokenRefresher(async (failedToken) => {
  if (!(await tryRefresh(failedToken))) return null;
  const fresh = await getToken('access');
  const expectedUser = tokenUserId(failedToken ?? null);
  if (expectedUser && fresh && tokenUserId(fresh) !== expectedUser) return null;
  return fresh;
});

import { useCallback, useEffect, useState } from 'react';
import { type AuthStatus, checkAuthStatus, googleLogin as sessionGoogleLogin, login as sessionLogin, logout as sessionLogout, type LoginResult } from '@/core/auth/session';

interface UseAuth {
  status: AuthStatus | 'unknown';
  login: (email: string, password: string) => Promise<LoginResult>;
  googleLogin: () => Promise<LoginResult>;
  logout: () => Promise<boolean>;
  refresh: () => Promise<void>;
}

export function useAuth(): UseAuth {
  const [status, setStatus] = useState<AuthStatus | 'unknown'>('unknown');

  const refresh = useCallback(async () => {
    setStatus(await checkAuthStatus());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (email: string, password: string) => {
      const result = await sessionLogin(email, password);
      if (result.ok) await refresh();
      return result;
    },
    [refresh],
  );

  const googleLogin = useCallback(async () => {
    const result = await sessionGoogleLogin();
    if (result.ok) await refresh();
    return result;
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      await sessionLogout();
      setStatus('logged-out');
      return true;
    } catch {
      await refresh();
      return false;
    }
  }, [refresh]);

  return { status, login, googleLogin, logout, refresh };
}

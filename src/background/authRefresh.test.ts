import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFRESH_TIMEOUT_MS } from '@/core/api/client';
import { login, logout } from '@/core/auth/session';
import {
  AUTH_CLEAR_TOKENS_MSG,
  AUTH_REFRESH_MSG,
  AUTH_SET_TOKENS_MSG,
  isAuthCoordinatorRequest,
  isAuthRefreshRequest,
  markServiceWorkerRefreshCoordinator,
  performSerializedClearTokens,
  performSerializedRefresh,
  performSerializedSetTokens,
  tryRefresh,
} from '@/core/auth/tokens';
import { clearTokens, getToken, getTokens, storeTokenPair } from '@/core/auth/tokenStore';
import { createFakeChrome } from '@/core/storage/testing/fakeChrome';
import { handleAuthMessage, handleAuthRefreshMessage } from './authRefresh';

const chromeEnv = createFakeChrome();
const EXT_ID = 'ccgechmifoecebnimnccgahnoklklilj';
const NOW_SEC = 1_800_000_000;

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const EXPIRED_A = makeJwt({ user_id: 'u-a', exp: NOW_SEC - 60, jti: 'acc-a-exp' });
const FRESH_A_1 = makeJwt({ user_id: 'u-a', exp: NOW_SEC + 300, jti: 'acc-a-1' });
const FRESH_A_2 = makeJwt({ user_id: 'u-a', exp: NOW_SEC + 600, jti: 'acc-a-2' });
const REFRESH_A_1 = makeJwt({ user_id: 'u-a', exp: NOW_SEC + 86_400, jti: 'ref-a-1' });
const REFRESH_A_2 = makeJwt({ user_id: 'u-a', exp: NOW_SEC + 172_800, jti: 'ref-a-2' });
const ACCESS_B = makeJwt({ user_id: 'u-b', exp: NOW_SEC + 300, jti: 'acc-b-1' });
const REFRESH_B = makeJwt({ user_id: 'u-b', exp: NOW_SEC + 86_400, jti: 'ref-b-1' });

function installTrustedMessageBus() {
  const runtime = chromeEnv.chrome.runtime as unknown as {
    id: string;
    sendMessage: (message: unknown) => Promise<unknown>;
  };
  runtime.id = EXT_ID;
  runtime.sendMessage = async (message: unknown) => {
    chromeEnv.sentMessages.push(message);
    if (isAuthCoordinatorRequest(message)) {
      return handleAuthMessage(message, { id: EXT_ID } as chrome.runtime.MessageSender);
    }
    return undefined;
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_SEC * 1000);
  chromeEnv.reset();
  markServiceWorkerRefreshCoordinator(false);
  installTrustedMessageBus();
  vi.stubGlobal('chrome', chromeEnv.chrome);
});

afterEach(() => {
  markServiceWorkerRefreshCoordinator(false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('service worker auth refresh coordinator', () => {
  it('serializes simultaneous YouTube tabs and SW sync refreshes under strict rotation+blacklist without signing out', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    vi.stubGlobal('window', {} as Window & typeof globalThis);

    const active = new Set([REFRESH_A_1]);
    const blacklisted = new Set<string>();
    const gate = deferred<void>();
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (_input: string | URL, init?: RequestInit) => {
      refreshCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as { refresh?: string };
      if (!body.refresh || blacklisted.has(body.refresh) || !active.has(body.refresh)) {
        return jsonResponse({ detail: 'Token is blacklisted', code: 'token_not_valid' }, 401);
      }
      await gate.promise;
      active.delete(body.refresh);
      blacklisted.add(body.refresh);
      active.add(REFRESH_A_2);
      return jsonResponse({ access: FRESH_A_1, refresh: REFRESH_A_2 });
    });

    // Simulate 2 YouTube content scripts (delegating via chrome.runtime.sendMessage)
    // plus the service worker sync loop calling performSerializedRefresh simultaneously.
    const tab1 = tryRefresh(EXPIRED_A);
    const tab2 = tryRefresh(EXPIRED_A);
    const swSync = performSerializedRefresh(EXPIRED_A);

    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1);
    });
    gate.resolve();

    expect(await Promise.all([tab1, tab2, swSync])).toEqual([true, true, true]);
    expect(refreshCalls).toBe(1);
    expect(await getTokens()).toEqual({ access: FRESH_A_1, refresh: REFRESH_A_2 });
    expect(chromeEnv.sentMessages.filter(isAuthRefreshRequest)).toHaveLength(2);
  });

  it('atomically writes rotated access and refresh tokens in a single chrome.storage.local.set call', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    const setSpy = vi.spyOn(chromeEnv.chrome.storage.local, 'set');

    vi.stubGlobal('fetch', async () => jsonResponse({ access: FRESH_A_1, refresh: REFRESH_A_2 }));

    expect(await performSerializedRefresh(EXPIRED_A)).toBe(true);
    expect(setSpy).toHaveBeenCalledTimes(1);
    const storedKeys = Object.keys(setSpy.mock.calls[0][0] as Record<string, unknown>);
    expect(storedKeys).toEqual(['clipinsights_accessToken', 'clipinsights_refreshToken']);
    expect(await getTokens()).toEqual({ access: FRESH_A_1, refresh: REFRESH_A_2 });
  });

  it('enforces extension trust boundaries: rejects foreign senders and malformed messages without exposing tokens', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    const fetchSpy = vi.fn(async () => jsonResponse({ access: FRESH_A_1, refresh: REFRESH_A_2 }));
    vi.stubGlobal('fetch', fetchSpy);

    const foreign = await handleAuthRefreshMessage(
      { type: AUTH_REFRESH_MSG, failedAccessToken: EXPIRED_A },
      { id: 'untrusted-extension-id' } as chrome.runtime.MessageSender,
    );
    expect(foreign).toEqual({ ok: false });

    const malformed = await handleAuthRefreshMessage(
      { type: AUTH_REFRESH_MSG, failedAccessToken: '   ' },
      { id: EXT_ID } as chrome.runtime.MessageSender,
    );
    expect(malformed).toEqual({ ok: false });
    expect(fetchSpy).not.toHaveBeenCalled();

    const valid = await handleAuthRefreshMessage(
      { type: AUTH_REFRESH_MSG, failedAccessToken: EXPIRED_A },
      { id: EXT_ID } as chrome.runtime.MessageSender,
    );
    expect(valid).toEqual({ ok: true });
    expect(Object.keys(valid)).toEqual(['ok']);
  });

  it('handles lost network responses safely and preserves replay protection on the next rejected attempt', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    let calls = 0;

    vi.stubGlobal('fetch', async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Failed to fetch');
      return jsonResponse({ detail: 'Token is blacklisted', code: 'token_not_valid' }, 401);
    });

    // Lost response: do not clear tokens on transient failure.
    expect(await performSerializedRefresh(EXPIRED_A)).toBe(false);
    expect(await getToken('refresh')).toBe(REFRESH_A_1);

    // Next attempt hits server and receives 401 (server had already rotated+blacklisted) -> clears cleanly.
    expect(await performSerializedRefresh(EXPIRED_A)).toBe(false);
    expect(await getTokens()).toEqual({ access: null, refresh: null });
  });

  it('recovers when the SW message channel closes after persisting tokens and preserves tokens if SW died before persisting', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    vi.stubGlobal('window', {} as Window & typeof globalThis);

    const runtime = chromeEnv.chrome.runtime as unknown as {
      sendMessage: (message: unknown) => Promise<unknown>;
    };

    // Case 1: SW died before writing -> content script returns false without clearing storage.
    runtime.sendMessage = async () => {
      throw new Error('The message port closed before a response was received.');
    };
    expect(await tryRefresh(EXPIRED_A)).toBe(false);
    expect(await getTokens()).toEqual({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    // Case 2: SW wrote fresh tokens right before the message port closed -> content script sees fresh pair and succeeds.
    runtime.sendMessage = async () => {
      await storeTokenPair({ access: FRESH_A_1, refresh: REFRESH_A_2 });
      throw new Error('The message port closed before a response was received.');
    };
    expect(await tryRefresh(EXPIRED_A)).toBe(true);
    expect(await getTokens()).toEqual({ access: FRESH_A_1, refresh: REFRESH_A_2 });
  });

  it('never overwrites a switched account or revives a signed-out session when an older refresh resolves late', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    const gate = deferred<Response>();

    vi.stubGlobal('fetch', async () => gate.promise);

    const inFlight = performSerializedRefresh(EXPIRED_A);
    await Promise.resolve();

    // User signs out and signs in as User B while User A refresh is in flight.
    await storeTokenPair({ access: ACCESS_B, refresh: REFRESH_B });
    gate.resolve(jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }));

    expect(await inFlight).toBe(false);
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });

    // Also verify sign-out during in-flight refresh does not revive User A.
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    const gate2 = deferred<Response>();
    vi.stubGlobal('fetch', async () => gate2.promise);

    const inFlight2 = performSerializedRefresh(EXPIRED_A);
    await Promise.resolve();
    await clearTokens();
    gate2.resolve(jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }));

    expect(await inFlight2).toBe(false);
    expect(await getTokens()).toEqual({ access: null, refresh: null });
  });

  it('supports non-rotating backend responses (access only) without clearing the existing refresh token', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    vi.stubGlobal('fetch', async () => jsonResponse({ access: FRESH_A_1 }));

    expect(await performSerializedRefresh(EXPIRED_A)).toBe(true);
    expect(await getTokens()).toEqual({ access: FRESH_A_1, refresh: REFRESH_A_1 });
  });

  it('rejects foreign senders and malformed login/logout coordinator messages without mutating tokens', async () => {
    await storeTokenPair({ access: FRESH_A_1, refresh: REFRESH_A_1 });

    expect(
      await handleAuthMessage(
        { type: AUTH_SET_TOKENS_MSG, access: ACCESS_B, refresh: REFRESH_B },
        { id: 'untrusted-extension-id' } as chrome.runtime.MessageSender,
      ),
    ).toEqual({ ok: false });
    expect(
      await handleAuthMessage(
        { type: AUTH_CLEAR_TOKENS_MSG },
        { id: 'untrusted-extension-id' } as chrome.runtime.MessageSender,
      ),
    ).toEqual({ ok: false });
    expect(
      await handleAuthMessage(
        { type: AUTH_SET_TOKENS_MSG, access: '   ', refresh: REFRESH_B },
        { id: EXT_ID } as chrome.runtime.MessageSender,
      ),
    ).toEqual({ ok: false });

    expect(await getTokens()).toEqual({ access: FRESH_A_1, refresh: REFRESH_A_1 });
  });

  it('completes login and logout immediately without deadlocking while a refresh fetch is paused', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    vi.stubGlobal('window', {} as Window & typeof globalThis);

    const fetchGate = deferred<Response>();
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input).endsWith('/api/account/login/')) {
        return jsonResponse({ token: { access: ACCESS_B, refresh: REFRESH_B } });
      }
      return fetchGate.promise;
    });

    const refreshInFlight = tryRefresh(EXPIRED_A);
    await Promise.resolve();

    // Login as B must complete while A's refresh fetch is still pending (no deadlock).
    expect(await login('b@example.test', 'password')).toEqual({ ok: true, message: 'Signed in' });
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });

    // Resolving A's refresh late must not overwrite B.
    fetchGate.resolve(jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }));
    expect(await refreshInFlight).toBe(false);
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });

    // Logout must also complete immediately while another refresh fetch is pending.
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });
    const fetchGate2 = deferred<Response>();
    vi.stubGlobal('fetch', async () => fetchGate2.promise);

    const refreshInFlight2 = tryRefresh(EXPIRED_A);
    await Promise.resolve();
    await logout();
    expect(await getTokens()).toEqual({ access: null, refresh: null });

    fetchGate2.resolve(jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }));
    expect(await refreshInFlight2).toBe(false);
    expect(await getTokens()).toEqual({ access: null, refresh: null });
  });

  it('times out a stalled refresh response body and releases the shared coordinator lock', async () => {
    await storeTokenPair({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    let calls = 0;
    const bodyReadStarted = deferred<void>();
    vi.stubGlobal('fetch', async () => {
      calls += 1;
      if (calls === 1) {
        // Headers arrive immediately as 200 OK, but body stalls forever.
        return {
          ok: true,
          status: 200,
          json: () => {
            bodyReadStarted.resolve();
            return new Promise<never>(() => undefined);
          },
        } as unknown as Response;
      }
      return jsonResponse({ access: FRESH_A_1, refresh: REFRESH_A_2 });
    });

    const stalledRefresh = performSerializedRefresh(EXPIRED_A);
    await bodyReadStarted.promise;
    await vi.advanceTimersByTimeAsync(REFRESH_TIMEOUT_MS + 10);
    expect(await stalledRefresh).toBe(false);
    expect(await getTokens()).toEqual({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    // Shared lock must have been released so the next refresh succeeds immediately.
    expect(await performSerializedRefresh(EXPIRED_A)).toBe(true);
    expect(await getTokens()).toEqual({ access: FRESH_A_1, refresh: REFRESH_A_2 });
  });
});

describe('deterministic real-crypto races after refresh re-read (M1)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.spyOn(Date, 'now').mockReturnValue(NOW_SEC * 1000);
    chromeEnv.reset();
    markServiceWorkerRefreshCoordinator(false);
    installTrustedMessageBus();
    vi.stubGlobal('chrome', chromeEnv.chrome);
    vi.stubGlobal('window', {} as Window & typeof globalThis);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    markServiceWorkerRefreshCoordinator(false);
    vi.unstubAllGlobals();
  });

  /**
   * Intercepts the exact post-fetch re-read inside `performSerializedRefresh`
   * (2nd `chrome.storage.local.get` call) while using real WebCrypto PBKDF2 + AES-GCM
   * encryption/decryption, and triggers `concurrentAction` deterministically right
   * as the re-read finishes (before refresh's crypto/persistence completes).
   */
  async function runRaceAfterReRead(
    refreshResponse: Response,
    concurrentAction: () => Promise<unknown>,
  ) {
    await performSerializedSetTokens({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    const originalGet = chromeEnv.chrome.storage.local.get.bind(chromeEnv.chrome.storage.local);
    let getCount = 0;
    let concurrentPromise: Promise<unknown> | null = null;
    vi.spyOn(chromeEnv.chrome.storage.local, 'get').mockImplementation(async (keys) => {
      getCount += 1;
      const result = await originalGet(keys);
      if (getCount === 2 && !concurrentPromise) {
        concurrentPromise = concurrentAction();
      }
      return result;
    });

    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input).endsWith('/api/account/login/')) {
        return jsonResponse({ token: { access: ACCESS_B, refresh: REFRESH_B } });
      }
      return refreshResponse;
    });

    const refreshResult = await tryRefresh(EXPIRED_A);
    expect(concurrentPromise).not.toBeNull();
    await concurrentPromise;
    return refreshResult;
  }

  it('case 1: B login after re-read + rotated A response must not overwrite B (real crypto)', async () => {
    await runRaceAfterReRead(
      jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }),
      () => login('user-b@example.test', 'synthetic'),
    );
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });
  });

  it('case 2: B login after re-read + access-only A response must not mix A access with B refresh (real crypto)', async () => {
    await runRaceAfterReRead(
      jsonResponse({ access: FRESH_A_2 }),
      () => login('user-b@example.test', 'synthetic'),
    );
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });
  });

  it('case 3: logout after re-read must not resurrect A (real crypto)', async () => {
    await runRaceAfterReRead(
      jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }),
      () => logout(),
    );
    expect(await getTokens()).toEqual({ access: null, refresh: null });
  });

  it('case 4: rejected A after re-read + B login must not clear B (real crypto)', async () => {
    await runRaceAfterReRead(
      jsonResponse({ detail: 'Token is blacklisted', code: 'token_not_valid' }, 401),
      () => login('user-b@example.test', 'synthetic'),
    );
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });
  });

  it('case 4b: rejected A after re-read + direct coordinator clear/set still preserves B (real crypto)', async () => {
    await runRaceAfterReRead(
      jsonResponse({ detail: 'Token is blacklisted', code: 'token_not_valid' }, 401),
      async () => {
        await performSerializedClearTokens();
        await performSerializedSetTokens({ access: ACCESS_B, refresh: REFRESH_B });
      },
    );
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });
  });
});

describe('worker-unavailable no-reply isolation (no unsafe local fallback)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.spyOn(Date, 'now').mockReturnValue(NOW_SEC * 1000);
    chromeEnv.reset();
    markServiceWorkerRefreshCoordinator(false);
    installTrustedMessageBus();
    vi.stubGlobal('chrome', chromeEnv.chrome);
    vi.stubGlobal('window', {} as Window & typeof globalThis);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    markServiceWorkerRefreshCoordinator(false);
    vi.unstubAllGlobals();
  });

  it('forced no-reply on User B login during in-flight User A refresh never mixes A access with B refresh', async () => {
    // Load an independent module instance to simulate the SW JS realm (separate
    // lock tail & authMutationEpoch from the YouTube content script, sharing only chrome.storage.local).
    vi.resetModules();
    const swTokens = await import('@/core/auth/tokens');
    swTokens.markServiceWorkerRefreshCoordinator(true);
    await swTokens.performSerializedSetTokens({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    // Intercept SW Phase 3 right after its post-fetch re-read (2nd storage.get)
    // and hold it while the content script attempts login as User B with forced SW no-reply.
    const originalGet = chromeEnv.chrome.storage.local.get.bind(chromeEnv.chrome.storage.local);
    let getCount = 0;
    const swAfterReRead = deferred<void>();
    const releaseSwPersist = deferred<void>();
    vi.spyOn(chromeEnv.chrome.storage.local, 'get').mockImplementation(async (keys) => {
      getCount += 1;
      const result = await originalGet(keys);
      if (getCount === 2) {
        swAfterReRead.resolve();
        await releaseSwPersist.promise;
      }
      return result;
    });

    const runtime = chromeEnv.chrome.runtime as unknown as {
      sendMessage: (message: unknown) => Promise<unknown>;
    };
    runtime.sendMessage = async () => undefined;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input).endsWith('/api/account/login/')) {
        return jsonResponse({ token: { access: ACCESS_B, refresh: REFRESH_B } });
      }
      // Non-rotating access-only refresh response for User A.
      return jsonResponse({ access: FRESH_A_2 });
    });

    const swRefreshPromise = swTokens.performSerializedRefresh(EXPIRED_A);
    await swAfterReRead.promise;

    // Content script attempts login as User B while SW is unavailable / returns no reply.
    const loginResult = await login('user-b@example.test', 'synthetic');
    releaseSwPersist.resolve();
    await swRefreshPromise;

    // Login MUST fail cleanly rather than falling back to an unserialized local write.
    expect(loginResult.ok).toBe(false);
    // Storage MUST stay coherent for User A (never A access + B refresh!).
    expect(await getTokens()).toEqual({ access: FRESH_A_2, refresh: REFRESH_A_1 });
  });

  it('forced no-reply on logout during in-flight refresh rejects instead of bypassing SW lock, while already-signed-out state succeeds', async () => {
    vi.resetModules();
    const swTokens = await import('@/core/auth/tokens');
    swTokens.markServiceWorkerRefreshCoordinator(true);
    await swTokens.performSerializedSetTokens({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    const originalGet = chromeEnv.chrome.storage.local.get.bind(chromeEnv.chrome.storage.local);
    let getCount = 0;
    const swAfterReRead = deferred<void>();
    const releaseSwPersist = deferred<void>();
    vi.spyOn(chromeEnv.chrome.storage.local, 'get').mockImplementation(async (keys) => {
      getCount += 1;
      const result = await originalGet(keys);
      if (getCount === 2) {
        swAfterReRead.resolve();
        await releaseSwPersist.promise;
      }
      return result;
    });

    const runtime = chromeEnv.chrome.runtime as unknown as {
      sendMessage: (message: unknown) => Promise<unknown>;
    };
    runtime.sendMessage = async () => {
      throw new Error('The message port closed before a response was received.');
    };

    vi.stubGlobal('fetch', async () => jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }));

    const swRefreshPromise = swTokens.performSerializedRefresh(EXPIRED_A);
    await swAfterReRead.promise;

    await expect(logout()).rejects.toThrow(/clear sign-in session/i);
    releaseSwPersist.resolve();
    await swRefreshPromise;
    expect(await getTokens()).toEqual({ access: FRESH_A_2, refresh: REFRESH_A_2 });

    // When storage is already cleared (signed-out state or SW cleared before port closed),
    // logout resolves cleanly even if no reply arrived.
    vi.restoreAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(NOW_SEC * 1000);
    await swTokens.performSerializedClearTokens();
    await expect(logout()).resolves.toBeUndefined();
    expect(await getTokens()).toEqual({ access: null, refresh: null });
  });

  it('retries once on transient SW disconnect and preserves cross-account isolation on logout then re-login', async () => {
    await performSerializedSetTokens({ access: EXPIRED_A, refresh: REFRESH_A_1 });

    const runtime = chromeEnv.chrome.runtime as unknown as {
      sendMessage: (message: unknown) => Promise<unknown>;
    };
    let disconnectOnce = true;
    runtime.sendMessage = async (message: unknown) => {
      chromeEnv.sentMessages.push(message);
      if (disconnectOnce && isAuthCoordinatorRequest(message)) {
        disconnectOnce = false;
        throw new Error('The message port closed before a response was received.');
      }
      if (isAuthCoordinatorRequest(message)) {
        return handleAuthMessage(message, { id: EXT_ID } as chrome.runtime.MessageSender);
      }
      return undefined;
    };

    const fetchGate = deferred<Response>();
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (String(input).endsWith('/api/account/login/')) {
        return jsonResponse({ token: { access: ACCESS_B, refresh: REFRESH_B } });
      }
      return fetchGate.promise;
    });

    const staleRefresh = performSerializedRefresh(EXPIRED_A);
    await Promise.resolve();

    // First sendMessage throws (SW restarted), retry succeeds via SW coordinator.
    await expect(logout()).resolves.toBeUndefined();
    expect(await getTokens()).toEqual({ access: null, refresh: null });

    disconnectOnce = true;
    expect(await login('user-b@example.test', 'synthetic')).toEqual({ ok: true, message: 'Signed in' });
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });

    fetchGate.resolve(jsonResponse({ access: FRESH_A_2, refresh: REFRESH_A_2 }));
    expect(await staleRefresh).toBe(false);
    expect(await getTokens()).toEqual({ access: ACCESS_B, refresh: REFRESH_B });
  });
});

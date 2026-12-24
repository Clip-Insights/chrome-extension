import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiAuthError, fetchMyPlan, fetchProfile, fetchSummary, type MyPlanResponse, type UserProfile } from '@/core/api/client';
import { createFakeChrome } from '@/core/storage/testing/fakeChrome';
import { SYNC_AUTH_CHANGED } from '@/core/sync/messages';
import { checkAuthStatus, getValidAccessToken, login } from './session';
import { getToken, storeToken } from './tokenStore';

const chromeEnv = createFakeChrome();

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

function bearerOf(init?: RequestInit): string | null {
  const headers = init?.headers as Record<string, string> | undefined;
  const auth = headers?.Authorization ?? headers?.authorization ?? null;
  return auth?.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null;
}

const NOW_SEC = 1_800_000_000;
const EXPIRED_ACCESS = makeJwt({ user_id: 'u-1', exp: NOW_SEC - 60, jti: 'acc-expired' });
const REVOKED_BUT_UNEXPIRED_ACCESS = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 300, jti: 'acc-revoked' });
const FRESH_ACCESS = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 300, jti: 'acc-fresh' });
const VALID_REFRESH = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 86_400, jti: 'ref-valid' });
const EXPIRED_REFRESH = makeJwt({ user_id: 'u-1', exp: NOW_SEC - 10, jti: 'ref-expired' });

const SAMPLE_PROFILE: UserProfile = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'user@example.test',
  name: 'Test User',
};
const SAMPLE_PLAN: MyPlanResponse = {
  plan: {
    slug: 'pro',
    name: 'Pro',
    description: '',
    monthly_price_usd: 9.99,
    daily_summaries: 100,
    daily_chat_messages: 500,
    max_chat_query_chars: 4000,
    transcript_token_budget: 32_000,
    storage_limit_mb: 1024,
    max_file_size_mb: 50,
    max_note_chars: 5000,
    max_notes_per_video: 300,
    max_screenshots_per_video: 100,
    cloud_sync: true,
  },
  usage: {
    summary: { used: 1, limit: 100, remaining: 99, resets_at: null },
    chat: { used: 0, limit: 500, remaining: 500, resets_at: null },
  },
};

function summaryBody(summary: string, keypoints: string[], youtubeUrl: string) {
  return {
    success: true,
    message: 'Your response has been generated successfully.',
    youtube_url: youtubeUrl,
    summary,
    keypoints,
    slice_time: -1,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_SEC * 1000);
  chromeEnv.reset();
  vi.stubGlobal('chrome', chromeEnv.chrome);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('email login through the session', () => {
  it('passes verification guidance through to the user without signing in', async () => {
    const message = 'Please verify your email before logging in.';
    vi.stubGlobal('fetch', async () => jsonResponse({ errors: { non_field_errors: [message] } }, 403));
    expect(await login('user@example.test', 'synthetic')).toEqual({ ok: false, message });
    expect(await getToken('access')).toBeNull();
    expect(await getToken('refresh')).toBeNull();
  });

  it('rejects an incomplete token pair before writing either token', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ token: { access: FRESH_ACCESS, refresh: ' ' } }));
    expect((await login('user@example.test', 'synthetic')).ok).toBe(false);
    expect(await getToken('access')).toBeNull();
    expect(await getToken('refresh')).toBeNull();
  });
});

describe('auth refresh recovery (session + client + tokens)', () => {
  it('refreshes once on 401, retries the original write, and succeeds without duplicate writes', async () => {
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    let refreshCalls = 0;
    let summaryRequests = 0;
    let committedWrites = 0;

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ access: FRESH_ACCESS });
      }
      if (url.endsWith('/api/textutils/summary/')) {
        summaryRequests += 1;
        if (bearerOf(init) !== FRESH_ACCESS) {
          return jsonResponse({ detail: 'Token expired' }, 401);
        }
        committedWrites += 1;
        return jsonResponse(summaryBody('Concise summary', ['k1'], 'https://example.test/watch?v=1'));
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const result = await fetchSummary('https://example.test/watch?v=1', 'Transcript text', EXPIRED_ACCESS);

    expect(result).toEqual(summaryBody('Concise summary', ['k1'], 'https://example.test/watch?v=1'));
    expect(refreshCalls).toBe(1);
    expect(summaryRequests).toBe(2);
    expect(committedWrites).toBe(1);
    expect(await getToken('access')).toBe(FRESH_ACCESS);
    expect(await checkAuthStatus()).toBe('logged-in');
  });

  it('clears the session and throws ApiAuthError without looping when refresh is rejected (401)', async () => {
    await storeToken('access', REVOKED_BUT_UNEXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    let profileCalls = 0;
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/account/profile/')) {
        profileCalls += 1;
        return jsonResponse({ detail: 'Token revoked' }, 401);
      }
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ detail: 'Token is invalid or expired', code: 'token_not_valid' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(fetchProfile(REVOKED_BUT_UNEXPIRED_ACCESS)).rejects.toBeInstanceOf(ApiAuthError);

    expect(profileCalls).toBe(1);
    expect(refreshCalls).toBe(1);
    expect(await getToken('access')).toBeNull();
    expect(await getToken('refresh')).toBeNull();
    expect(chromeEnv.sentMessages).toContainEqual({ type: SYNC_AUTH_CHANGED });
    expect(await checkAuthStatus()).toBe('logged-out');
    expect(await getValidAccessToken()).toBeNull();
    expect(refreshCalls).toBe(1);
  });

  it('clears an already-expired refresh token on 401 without calling the refresh endpoint', async () => {
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', EXPIRED_REFRESH);

    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/account/profile/')) return jsonResponse({ detail: 'Unauthorized' }, 401);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ detail: 'Expired' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(fetchProfile(EXPIRED_ACCESS)).rejects.toBeInstanceOf(ApiAuthError);

    expect(refreshCalls).toBe(0);
    expect(await getToken('access')).toBeNull();
    expect(await getToken('refresh')).toBeNull();
    expect(chromeEnv.sentMessages).toContainEqual({ type: SYNC_AUTH_CHANGED });
    expect(await checkAuthStatus()).toBe('logged-out');
  });

  it('does not loop if the retried request also returns 401 after a successful refresh', async () => {
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    let profileCalls = 0;
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/account/profile/')) {
        profileCalls += 1;
        return jsonResponse({ detail: 'Account disabled' }, 401);
      }
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ access: FRESH_ACCESS });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(fetchProfile(EXPIRED_ACCESS)).rejects.toBeInstanceOf(ApiAuthError);

    expect(refreshCalls).toBe(1);
    expect(profileCalls).toBe(2);
  });

  it('preserves stored tokens on a transient 503 from the refresh endpoint while throwing ApiAuthError', async () => {
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/account/profile/')) return jsonResponse({ detail: 'Unauthorized' }, 401);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ detail: 'Service unavailable' }, 503);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(fetchProfile(EXPIRED_ACCESS)).rejects.toBeInstanceOf(ApiAuthError);

    expect(refreshCalls).toBe(1);
    expect(await getToken('refresh')).toBe(VALID_REFRESH);
  });

  it('coalesces overlapping concurrent 401 requests into a single token refresh', async () => {
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    const refreshGate = deferred<Response>();
    let refreshCalls = 0;
    let committedSummaries = 0;

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return refreshGate.promise;
      }
      if (bearerOf(init) !== FRESH_ACCESS) {
        return jsonResponse({ detail: 'Expired' }, 401);
      }
      if (url.endsWith('/api/account/profile/')) return jsonResponse(SAMPLE_PROFILE);
      if (url.endsWith('/api/plans/me/')) return jsonResponse(SAMPLE_PLAN);
      if (url.endsWith('/api/textutils/summary/')) {
        committedSummaries += 1;
        return jsonResponse(summaryBody('Done', [], 'https://example.test/watch?v=2'));
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const p1 = fetchProfile(EXPIRED_ACCESS);
    const p2 = fetchMyPlan(EXPIRED_ACCESS);
    const p3 = fetchSummary('https://example.test/watch?v=2', 'Transcript', EXPIRED_ACCESS);

    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1);
    });
    refreshGate.resolve(jsonResponse({ access: FRESH_ACCESS }));

    const [profile, plan, summary] = await Promise.all([p1, p2, p3]);
    expect(profile).toEqual(SAMPLE_PROFILE);
    expect(plan).toEqual(SAMPLE_PLAN);
    expect(summary).toEqual(summaryBody('Done', [], 'https://example.test/watch?v=2'));
    expect(refreshCalls).toBe(1);
    expect(committedSummaries).toBe(1);
  });

  it('avoids a redundant refresh when a staggered concurrent 401 arrives after another request already refreshed the token', async () => {
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    const secondInitial401Gate = deferred<Response>();
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ access: FRESH_ACCESS });
      }
      if (url.endsWith('/api/account/profile/')) {
        if (bearerOf(init) !== FRESH_ACCESS) return jsonResponse({ detail: 'Expired' }, 401);
        return jsonResponse(SAMPLE_PROFILE);
      }
      if (url.endsWith('/api/plans/me/')) {
        if (bearerOf(init) !== FRESH_ACCESS) return secondInitial401Gate.promise;
        return jsonResponse(SAMPLE_PLAN);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const first = fetchProfile(EXPIRED_ACCESS);
    const second = fetchMyPlan(EXPIRED_ACCESS);

    expect(await first).toEqual(SAMPLE_PROFILE);
    expect(refreshCalls).toBe(1);

    secondInitial401Gate.resolve(jsonResponse({ detail: 'Expired' }, 401));
    expect(await second).toEqual(SAMPLE_PLAN);

    expect(refreshCalls).toBe(1);
  });

  it('does not wipe a newer account sign-in when an earlier account refresh is rejected', async () => {
    const userBAccess = makeJwt({ user_id: 'u-2', exp: NOW_SEC + 300, jti: 'acc-b' });
    const userBRefresh = makeJwt({ user_id: 'u-2', exp: NOW_SEC + 86_400, jti: 'ref-b' });
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    const refreshGate = deferred<Response>();
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/account/profile/')) return jsonResponse({ detail: 'Expired' }, 401);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return refreshGate.promise;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const userARequest = fetchProfile(EXPIRED_ACCESS);
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1);
    });

    await storeToken('access', userBAccess);
    await storeToken('refresh', userBRefresh);
    chromeEnv.sentMessages.length = 0;

    refreshGate.resolve(jsonResponse({ detail: 'Token is invalid or expired' }, 401));
    await expect(userARequest).rejects.toBeInstanceOf(ApiAuthError);

    expect(await getToken('access')).toBe(userBAccess);
    expect(await getToken('refresh')).toBe(userBRefresh);
    expect(chromeEnv.sentMessages).toEqual([]);
  });

  it('does not overwrite a newer account access token when an earlier account refresh succeeds', async () => {
    const userBAccess = makeJwt({ user_id: 'u-2', exp: NOW_SEC + 300, jti: 'acc-b' });
    const userBRefresh = makeJwt({ user_id: 'u-2', exp: NOW_SEC + 86_400, jti: 'ref-b' });
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    const refreshGate = deferred<Response>();
    let refreshCalls = 0;
    let profileCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/account/profile/')) {
        profileCalls += 1;
        return jsonResponse({ detail: 'Expired' }, 401);
      }
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return refreshGate.promise;
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const userARequest = fetchProfile(EXPIRED_ACCESS);
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1);
    });

    await storeToken('access', userBAccess);
    await storeToken('refresh', userBRefresh);

    refreshGate.resolve(jsonResponse({ access: FRESH_ACCESS }));
    await expect(userARequest).rejects.toBeInstanceOf(ApiAuthError);

    expect(await getToken('access')).toBe(userBAccess);
    expect(await getToken('refresh')).toBe(userBRefresh);
    expect(profileCalls).toBe(1);
  });

  it('does not retry an earlier account 401 under a newly signed-in account token', async () => {
    const userBAccess = makeJwt({ user_id: 'u-2', exp: NOW_SEC + 300, jti: 'acc-b' });
    const userBRefresh = makeJwt({ user_id: 'u-2', exp: NOW_SEC + 86_400, jti: 'ref-b' });
    await storeToken('access', userBAccess);
    await storeToken('refresh', userBRefresh);

    const seenBearers: Array<string | null> = [];
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return jsonResponse({ access: FRESH_ACCESS });
      }
      if (url.endsWith('/api/account/profile/')) {
        seenBearers.push(bearerOf(init));
        return jsonResponse({ detail: 'Expired' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await expect(fetchProfile(EXPIRED_ACCESS)).rejects.toBeInstanceOf(ApiAuthError);

    expect(refreshCalls).toBe(0);
    expect(seenBearers).toEqual([EXPIRED_ACCESS]);
    expect(await getToken('access')).toBe(userBAccess);
    expect(await getToken('refresh')).toBe(userBRefresh);
  });

  it('persists a rotated refresh token and sends it on the next refresh', async () => {
    const rotatedRefresh = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 172_800, jti: 'ref-rotated-1' });
    const rotatedRefresh2 = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 259_200, jti: 'ref-rotated-2' });
    const freshAccess2 = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 600, jti: 'acc-fresh-2' });
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    const seenRefreshTokens: string[] = [];
    let activeAccess = FRESH_ACCESS;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/account/refresh-token/')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { refresh?: string };
        seenRefreshTokens.push(body.refresh ?? '');
        if (body.refresh === VALID_REFRESH) {
          return jsonResponse({ access: FRESH_ACCESS, refresh: rotatedRefresh });
        }
        if (body.refresh === rotatedRefresh) {
          activeAccess = freshAccess2;
          return jsonResponse({ access: freshAccess2, refresh: rotatedRefresh2 });
        }
        return jsonResponse({ detail: 'Token is blacklisted', code: 'token_not_valid' }, 401);
      }
      if (url.endsWith('/api/account/profile/')) {
        if (bearerOf(init) === activeAccess) return jsonResponse(SAMPLE_PROFILE);
        return jsonResponse({ detail: 'Expired' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    expect(await fetchProfile(EXPIRED_ACCESS)).toEqual(SAMPLE_PROFILE);
    expect(await getToken('access')).toBe(FRESH_ACCESS);
    expect(await getToken('refresh')).toBe(rotatedRefresh);

    activeAccess = freshAccess2;
    expect(await fetchProfile(FRESH_ACCESS)).toEqual(SAMPLE_PROFILE);
    expect(seenRefreshTokens).toEqual([VALID_REFRESH, rotatedRefresh]);
    expect(await getToken('access')).toBe(freshAccess2);
    expect(await getToken('refresh')).toBe(rotatedRefresh2);
  });

  it('recovers when another context rotates the same user refresh token while a refresh is in flight', async () => {
    const rotatedRefresh = makeJwt({ user_id: 'u-1', exp: NOW_SEC + 172_800, jti: 'ref-other-ctx' });
    await storeToken('access', EXPIRED_ACCESS);
    await storeToken('refresh', VALID_REFRESH);

    const refreshGate = deferred<Response>();
    let refreshCalls = 0;

    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/account/refresh-token/')) {
        refreshCalls += 1;
        return refreshGate.promise;
      }
      if (url.endsWith('/api/account/profile/')) {
        if (bearerOf(init) === FRESH_ACCESS) return jsonResponse(SAMPLE_PROFILE);
        return jsonResponse({ detail: 'Expired' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const profilePromise = fetchProfile(EXPIRED_ACCESS);
    await vi.waitFor(() => {
      expect(refreshCalls).toBe(1);
    });

    await storeToken('access', FRESH_ACCESS);
    await storeToken('refresh', rotatedRefresh);

    refreshGate.resolve(jsonResponse({ detail: 'Token is blacklisted', code: 'token_not_valid' }, 401));

    expect(await profilePromise).toEqual(SAMPLE_PROFILE);
    expect(await getToken('access')).toBe(FRESH_ACCESS);
    expect(await getToken('refresh')).toBe(rotatedRefresh);
  });
});

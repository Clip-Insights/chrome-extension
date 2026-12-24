import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiAuthError,
  ApiLimitError,
  fetchMyPlan,
  fetchPlans,
  fetchProfile,
  fetchSummary,
  fetchTokenLimit,
  googleLogin,
  login,
  registerTokenRefresher,
  requestAccessTokenRefresh,
  streamChat,
} from './client';
import {
  ContractError,
  loginErrorMessage,
  parseIsoTimestamp,
  parseLimitRefusal,
  parseLoginResponse,
  parseMyPlanResponse,
  parsePlanListResponse,
  parseRefreshedToken,
  parseSummaryResponse,
  parseTokenLimit,
  parseUserProfile,
  type MyPlanResponse,
  type RefreshedToken,
  type UserProfile,
} from './contracts';

const CONTRACT_DIR = resolve(fileURLToPath(new URL('../../../contracts/http', import.meta.url)));

interface Sample {
  status: number;
  body: unknown;
  response_headers?: Record<string, string>;
}

interface InvalidSample extends Sample {
  violations: { path: string; expected: string; actual: string }[];
}

interface Operation {
  id: string;
  response_kind?: string;
  success: Sample;
  error: Record<string, Sample>;
  null: Sample;
  extra_field: Sample;
  invalid_type: Record<string, InvalidSample>;
  variants?: Record<string, Sample>;
}

interface ContractFile {
  contract: string;
  version: string;
  operations: Operation[];
}

interface Lock {
  repository: string;
  revision: string;
  sha256: Record<string, string>;
}

function readBytes(name: string): Buffer {
  return readFileSync(resolve(CONTRACT_DIR, name));
}

function operation(file: string, id: string): Operation {
  const contract = JSON.parse(readBytes(file).toString('utf8')) as ContractFile;
  const op = contract.operations.find((o) => o.id === id);
  if (!op) throw new Error(`${id} missing from ${file}`);
  return op;
}

const lock = JSON.parse(readBytes('lock.json').toString('utf8')) as Lock;

const loginOp = operation('email_login.json', 'email_login');
const profileOp = operation('profile.json', 'profile_get');
const plansMeOp = operation('my_plan_and_quota.json', 'plans_me');
const summaryOp = operation('my_plan_and_quota.json', 'summary_create');
const chatRefusalOp = operation('my_plan_and_quota.json', 'chat_limit_refusal');

const googleLoginOp = operation('account.json', 'google_login');
const tokenRefreshOp = operation('account.json', 'token_refresh');
const plansListOp = operation('public_catalog.json', 'plans_list');
const tokenLimitOp = operation('token_limit.json', 'token_limit');

/**
 * Every parser and the operation whose 2xx (or envelope) body it reads. `unread`
 * names samples that break a field the extension never reads, so they pass.
 */
const PARSED: { op: Operation; parse: (body: unknown) => unknown; unread?: string[] }[] = [
  { op: loginOp, parse: parseLoginResponse },
  { op: profileOp, parse: parseUserProfile },
  { op: plansMeOp, parse: parseMyPlanResponse },
  { op: summaryOp, parse: parseSummaryResponse },
  { op: chatRefusalOp, parse: parseLimitRefusal },
  { op: googleLoginOp, parse: parseLoginResponse, unread: ['numeric_msg'] },
  { op: tokenRefreshOp, parse: parseRefreshedToken },
  { op: plansListOp, parse: parsePlanListResponse },
  { op: tokenLimitOp, parse: parseTokenLimit },
];

function acceptedSamples(op: Operation): [string, Sample][] {
  const samples: [string, Sample][] = [
    ['success', op.success],
    ['null', op.null],
    ['extra_field', op.extra_field],
    ...Object.entries(op.variants ?? {}),
  ];
  return samples.filter(([, s]) => op.response_kind === 'error_envelope' || (s.status >= 200 && s.status < 300));
}

function jsonResponse(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function serve(sample: Sample): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => jsonResponse(sample.body, sample.status, sample.response_headers)),
  );
}

afterEach(() => {
  registerTokenRefresher(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('contracts/http lock', () => {
  it('pins an immutable backend revision', () => {
    expect(lock.repository).toBe('Clip-Insights/backend');
    expect(lock.revision).toMatch(/^[0-9a-f]{40}$/);
  });

  it('matches the SHA-256 of every pinned file', () => {
    for (const [name, digest] of Object.entries(lock.sha256)) {
      expect(createHash('sha256').update(readBytes(name)).digest('hex'), name).toBe(digest);
    }
  });

  it('pins every contract file the parsers replay', () => {
    expect(Object.keys(lock.sha256)).toEqual(
      expect.arrayContaining([
        'account.json',
        'email_login.json',
        'my_plan_and_quota.json',
        'profile.json',
        'public_catalog.json',
        'token_limit.json',
      ]),
    );
  });
});

describe('parsers replay the pinned samples', () => {
  for (const { op, parse, unread = [] } of PARSED) {
    describe(op.id, () => {
      for (const [name, sample] of acceptedSamples(op)) {
        it(`accepts ${name}`, () => {
          expect(() => parse(sample.body)).not.toThrow();
        });
      }

      it('ignores unknown fields instead of passing them through', () => {
        expect(parse(op.extra_field.body)).toEqual(parse(op.success.body));
        expect(JSON.stringify(parse(op.extra_field.body))).not.toContain('future_field');
      });

      for (const name of unread) {
        it(`ignores invalid_type.${name}, a field it does not read`, () => {
          expect(parse(op.invalid_type[name].body)).toEqual(parse(op.success.body));
        });
      }

      for (const [name, sample] of Object.entries(op.invalid_type)) {
        if (unread.includes(name)) continue;
        it(`rejects invalid_type.${name} at the violating path`, () => {
          let caught: unknown;
          try {
            parse(sample.body);
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(ContractError);
          expect((caught as ContractError).path).toBe(sample.violations[0].path);
        });
      }
    });
  }

  it('reads the structured 429 bodies of summary_create errors', () => {
    for (const [name, sample] of Object.entries(summaryOp.error)) {
      if (sample.status !== 429) continue;
      expect(() => parseLimitRefusal(sample.body), name).not.toThrow();
    }
  });
});

describe('typed surfaces', () => {
  it('keeps the profile id a UUID string', () => {
    const profile: UserProfile = parseUserProfile(profileOp.success.body);
    const id: string = profile.id;
    expect(id).toBe('00000000-0000-4000-8000-0000000000a1');
    expect(parseUserProfile(profileOp.null.body).name).toBe('');
  });

  it('rejects a non-UUID id string', () => {
    expect(() => parseUserProfile({ id: '17', email: 'a@example.test', name: '' })).toThrow(ContractError);
  });

  it('keeps the server allowances exactly', () => {
    const me: MyPlanResponse = parseMyPlanResponse(plansMeOp.success.body);
    expect(me.usage.summary).toEqual({ used: 2, limit: 5, remaining: 3, resets_at: '2026-01-16T10:00:00+00:00' });
    expect(me.usage.chat).toEqual({ used: 1, limit: 15, remaining: 14, resets_at: '2026-01-16T10:30:00+00:00' });
    expect(me.plan.daily_summaries).toBe(5);
    expect(me.plan.cloud_sync).toBe(false);
  });

  it('keeps null resets_at while nothing is counted', () => {
    const me = parseMyPlanResponse(plansMeOp.null.body);
    expect(me.usage.summary.resets_at).toBeNull();
    expect(me.usage.chat).toEqual({ used: 0, limit: 15, remaining: 15, resets_at: null });
  });

  it('reads a zero limit as no allowance and no reset', () => {
    const me = parseMyPlanResponse(plansMeOp.variants?.zero_limit.body);
    expect(me.plan.slug).toBe('guest');
    expect(me.usage.summary).toEqual({ used: 0, limit: 0, remaining: 0, resets_at: null });
  });

  it('rejects an omitted resets_at on /me, where the key is always present', () => {
    const body = structuredClone(plansMeOp.success.body) as { usage: { chat: Record<string, unknown> } };
    delete body.usage.chat.resets_at;
    expect(() => parseMyPlanResponse(body)).toThrow(ContractError);
  });

  it('returns an empty key point list rather than null', () => {
    const result = parseSummaryResponse(summaryOp.null.body);
    expect(result.success && result.keypoints).toEqual([]);
  });

  it('reads a failed generation as a message', () => {
    expect(
      parseSummaryResponse({ success: false, error: 'API error: x', message: 'Sorry, there was some error.' }),
    ).toEqual({ success: false, message: 'Sorry, there was some error.' });
  });

  it('returns only the tokens from a login', () => {
    expect(parseLoginResponse(loginOp.success.body)).toEqual({ token: { access: '<jwt>', refresh: '<jwt>' } });
  });

  it('handles optional refresh token in token_refresh for both default and rotated modes', async () => {
    const defaultReply: RefreshedToken = parseRefreshedToken(tokenRefreshOp.success.body);
    expect(defaultReply).toEqual({ access: '<jwt>' });
    const rotatedReply: RefreshedToken = parseRefreshedToken(tokenRefreshOp.variants?.rotated.body);
    expect(rotatedReply).toEqual({ access: '<jwt>', refresh: '<jwt>' });

    serve(tokenRefreshOp.success);
    expect(await requestAccessTokenRefresh('<jwt>')).toEqual({ ok: true, access: '<jwt>' });
    serve(tokenRefreshOp.variants?.rotated as Sample);
    expect(await requestAccessTokenRefresh('<jwt>')).toEqual({ ok: true, access: '<jwt>', refresh: '<jwt>' });
    serve(tokenRefreshOp.error.rotated_token);
    expect(await requestAccessTokenRefresh('<jwt>')).toEqual({ ok: false, rejected: true });
  });
});

describe('account requests against the pinned samples', () => {
  it('returns the Google tokens and refuses a 200 without them', async () => {
    serve(googleLoginOp.success);
    expect(await googleLogin('google-id-token')).toEqual({ ok: true, token: { access: '<jwt>', refresh: '<jwt>' } });
    serve(googleLoginOp.invalid_type.missing_access);
    await expect(googleLogin('google-id-token')).rejects.toBeInstanceOf(ContractError);
  });

  it.each(Object.entries(googleLoginOp.error))('shows the server guidance for Google error %s', async (_name, sample) => {
    serve(sample);
    expect(await googleLogin('google-id-token')).toEqual({
      ok: false,
      status: sample.status,
      message: (sample.body as { error: string }).error,
    });
  });

  it('falls back when a Google refusal is not readable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })));
    expect(await googleLogin('google-id-token')).toEqual({ ok: false, status: 502, message: 'Google login failed.' });
  });

  it('refreshes, and ends the session only when the server refuses the token', async () => {
    serve(tokenRefreshOp.success);
    expect(await requestAccessTokenRefresh('<jwt>')).toEqual({ ok: true, access: '<jwt>' });
    for (const sample of Object.values(tokenRefreshOp.error)) {
      serve(sample);
      expect(await requestAccessTokenRefresh('<jwt>')).toEqual({ ok: false, rejected: true });
    }
    for (const sample of Object.values(tokenRefreshOp.invalid_type)) {
      serve(sample);
      expect(await requestAccessTokenRefresh('<jwt>')).toEqual({ ok: false, rejected: false });
    }
  });

  it('reads the catalogue and refuses a malformed one', async () => {
    serve(plansListOp.success);
    expect((await fetchPlans()).map((plan) => plan.slug)).toContain('guest');
    serve(Object.values(plansListOp.invalid_type)[0]);
    await expect(fetchPlans()).rejects.toBeInstanceOf(ContractError);
  });

  it('never returns a transcript budget it could not read', async () => {
    serve(tokenLimitOp.success);
    expect(await fetchTokenLimit()).toEqual({ tokens: 8000, charPerToken: 3 });
    serve(tokenLimitOp.error.rejected_token);
    await expect(fetchTokenLimit('<access-token>')).rejects.toThrow('Failed to load the transcript limit');
    expect(() => parseTokenLimit({ tokens: 8000, charPerToken: 0 })).toThrow(ContractError);
  });

  it('refreshes a rejected token and asks for the budget again', async () => {
    const answers = [tokenLimitOp.error.rejected_token, tokenLimitOp.variants?.pro as Sample];
    vi.stubGlobal('fetch', vi.fn(async () => {
      const sample = answers.shift() as Sample;
      return jsonResponse(sample.body, sample.status);
    }));
    registerTokenRefresher(async () => '<fresh-token>');
    expect(await fetchTokenLimit('<access-token>')).toEqual({ tokens: 16000, charPerToken: 3 });
  });
});

describe('parseIsoTimestamp', () => {
  it('accepts both UTC forms the backend emits as the same instant', () => {
    const plus = parseIsoTimestamp('2026-01-16T10:00:00+00:00');
    const zulu = parseIsoTimestamp('2026-01-16T10:00:00Z');
    expect(plus?.toISOString()).toBe('2026-01-16T10:00:00.000Z');
    expect(zulu?.getTime()).toBe(plus?.getTime());
    expect(parseIsoTimestamp('2026-01-16T10:00:00.123456Z')?.toISOString()).toBe('2026-01-16T10:00:00.123Z');
  });

  it('honours a non-UTC offset', () => {
    expect(parseIsoTimestamp('2026-01-16T15:00:00+05:00')?.toISOString()).toBe('2026-01-16T10:00:00.000Z');
  });

  it.each([
    ['epoch number', 1768557600],
    ['naive local time', '2026-01-16T10:00:00'],
    ['date only', '2026-01-16'],
    ['garbage', 'tomorrow'],
    ['invalid leap day', '2026-02-29T10:00:00Z'],
    ['impossible date', '2026-13-40T10:00:00Z'],
    ['null', null],
    ['empty', ''],
  ])('rejects %s', (_label, value) => {
    expect(parseIsoTimestamp(value)).toBeNull();
  });

  it('accepts Z-form timestamps in parsed bodies', () => {
    const body = structuredClone(plansMeOp.success.body) as { usage: { summary: Record<string, unknown> } };
    body.usage.summary.resets_at = '2026-01-16T10:00:00Z';
    expect(parseMyPlanResponse(body).usage.summary.resets_at).toBe('2026-01-16T10:00:00Z');
    expect(parseLimitRefusal({ ...(chatRefusalOp.success.body as object), resets_at: '2026-01-16T09:00:00Z' }).resets_at).toBe(
      '2026-01-16T09:00:00Z',
    );
  });
});

describe('error guidance from the pinned error samples', () => {
  it('shows the email-verification instruction on 403', async () => {
    serve(loginOp.error.verification_required);
    expect(await login('contract.user@example.test', 'synthetic-password-1')).toEqual({
      ok: false,
      status: 403,
      message: 'Please verify your email before logging in.',
    });
  });

  it('shows the shared invalid-credentials message on 401', async () => {
    serve(loginOp.error.invalid_credentials);
    const outcome = await login('contract.user@example.test', 'wrong-password');
    expect(outcome).toEqual({ ok: false, status: 401, message: 'Invalid Email or Password' });
  });

  it('shows the first field message on 400', async () => {
    serve(loginOp.error.invalid_email_format);
    expect(await login('not-an-email', 'synthetic-password-1')).toMatchObject({ ok: false, message: 'Enter a valid email address.' });
    serve(loginOp.null);
    expect(await login('contract.user@example.test', '')).toMatchObject({ ok: false, message: 'This field may not be null.' });
  });

  it('returns the tokens on success and ignores extra fields', async () => {
    serve(loginOp.extra_field);
    expect(await login('contract.user@example.test', 'synthetic-password-1')).toEqual({
      ok: true,
      token: { access: '<jwt>', refresh: '<jwt>' },
    });
  });

  it('throws ContractError for a malformed 200 so no token is stored', async () => {
    serve(loginOp.invalid_type.missing_access);
    await expect(login('contract.user@example.test', 'synthetic-password-1')).rejects.toBeInstanceOf(ContractError);
  });

  it('falls back when the refusal carries no readable message', () => {
    expect(loginErrorMessage(401, null)).toBe('Sign-in failed. Check your email and password.');
    expect(loginErrorMessage(502, '<html>')).toBe('An error occurred while logging in. Please try again.');
    expect(loginErrorMessage(401, { errors: { detail: 'Given token not valid for any token type' } })).toBe(
      'Given token not valid for any token type',
    );
    expect(loginErrorMessage(401, { detail: 'Bare detail.' })).toBe('Bare detail.');
    expect(loginErrorMessage(400, { errors: { non_field_errors: [] } })).toBe('Sign-in failed. Check your email and password.');
  });

  it('treats the wrapped profile 401 as signed out', async () => {
    serve(profileOp.error.unauthenticated);
    await expect(fetchProfile('<access-token>')).rejects.toBeInstanceOf(ApiAuthError);
  });

  it('treats the bare /me 401 as signed out', async () => {
    serve(plansMeOp.error.unauthenticated);
    await expect(fetchMyPlan('<access-token>')).rejects.toBeInstanceOf(ApiAuthError);
  });

  it('rejects an invalid /me or profile body instead of showing it', async () => {
    serve(plansMeOp.invalid_type.used_as_string);
    await expect(fetchMyPlan('<access-token>')).rejects.toBeInstanceOf(ContractError);
    serve(profileOp.invalid_type.numeric_id);
    await expect(fetchProfile('<access-token>')).rejects.toBeInstanceOf(ContractError);
  });

  it('explains a daily summary limit with an upgrade and the reset time', async () => {
    serve(summaryOp.error.daily_limit_exceeded);
    const error = await fetchSummary('https://example.test/watch?v=contract-v1', 'Short transcript.', '<access-token>').catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiLimitError);
    const limit = error as ApiLimitError;
    expect(limit.reason).toBe('daily_summary_limit');
    expect(limit.cta).toBe('upgrade');
    expect(limit.resetsAt?.toISOString()).toBe('2026-01-16T09:00:00.000Z');
    expect(limit.message).toMatch(/^You have used all 5 summaries .*Upgrade your plan for more\. Your limit resets /);
  });

  it('does not promise a reset when the plan has no summaries', async () => {
    serve(summaryOp.error.feature_not_available);
    const error = (await fetchSummary('u', 't', '<access-token>').catch((e: unknown) => e)) as ApiLimitError;
    expect(error).toBeInstanceOf(ApiLimitError);
    expect(error.reason).toBe('summary_not_available');
    expect(error.resetsAt).toBeNull();
    expect(error.message).toBe('Your Guest plan does not include summaries. Upgrade to unlock this feature.');
  });

  it('reads a 400 summary refusal as a failed generation', async () => {
    serve(summaryOp.error.missing_transcription);
    expect(await fetchSummary('u', '', '<access-token>')).toEqual({
      success: false,
      message: 'An error occurred while fetching the summary.',
    });
  });

  it('shows a provider failure message from a 500', async () => {
    serve({ status: 500, body: { success: false, message: 'Sorry, there was some error in generating the response.' } });
    expect(await fetchSummary('u', 't', '<access-token>')).toEqual({
      success: false,
      message: 'Sorry, there was some error in generating the response.',
    });
  });

  it('throws ContractError for a malformed summary 200', async () => {
    serve(summaryOp.invalid_type.keypoints_as_null);
    await expect(fetchSummary('u', 't', '<access-token>')).rejects.toBeInstanceOf(ContractError);
  });

  it.each([
    ['upgrade', chatRefusalOp.success, 'upgrade', '2026-01-16T09:00:00.000Z'],
    ['no chat on the plan', chatRefusalOp.null, 'upgrade', null],
    ['premium waits', chatRefusalOp.variants?.premium_wait as Sample, 'wait', '2026-01-16T09:00:00.000Z'],
  ])('refuses a chat before the stream starts: %s', async (_label, sample, cta, resetsAt) => {
    serve(sample);
    const onToken = vi.fn();
    const error = (await streamChat(
      {
        youtube_url: 'https://example.test/watch?v=contract-v1',
        query: 'Explain the key point',
        transcription: 'Short transcript.',
        stream: true,
        chat_memory_enabled: false,
        chat_history: [],
      },
      { onToken },
      '<access-token>',
    ).catch((e: unknown) => e)) as ApiLimitError;
    expect(error).toBeInstanceOf(ApiLimitError);
    expect(error.cta).toBe(cta);
    expect(error.resetsAt?.toISOString() ?? null).toBe(resetsAt);
    expect(error.message.startsWith((sample.body as { message: string }).message)).toBe(true);
    expect(onToken).not.toHaveBeenCalled();
  });

  it('shows a generic limit message for an unreadable 429 body', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    serve({ status: 429, body: chatRefusalOp.invalid_type.resets_at_as_number.body });
    const error = (await fetchSummary('u', 't', '<access-token>').catch((e: unknown) => e)) as ApiLimitError;
    expect(error).toBeInstanceOf(ApiLimitError);
    expect(error.message).toBe('You have reached your plan limit. Please try again later.');
    expect(error.resetsAt).toBeNull();
  });
});

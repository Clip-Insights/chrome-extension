import type { components } from '../../../contracts/http/schema';

/**
 * Runtime parsers for the backend HTTP payloads pinned in `contracts/http/`
 * (backend `contracts/http/v1`). Response bodies are untrusted: each parser
 * checks the fields the extension reads and rejects wrong types instead of
 * coercing them, while ignoring fields it does not know so additive backend
 * changes keep working.
 */

type Schemas = components['schemas'];

export type PlanLimits = Schemas['Plan'];
export type UsageCounter = Schemas['UsageCounter'];
export type MyPlanResponse = Schemas['MyPlanResponse'];
export type UserProfile = Schemas['UserProfile'];
export type TokenPair = Schemas['TokenPair'];
/** Token budget used to slice long transcripts before sending to the AI. */
export type TokenLimit = Schemas['TokenLimitResponse'];
/** Only `token` is read; `msg` is informational and clients must not branch on it. */
export type LoginTokens = Pick<Schemas['LoginResponse'], 'token'>;

/**
 * `POST /api/videos/summary/`. The OpenAPI document does not model this body
 * yet (K2 pending coverage), so the shape follows the `summary_create` samples.
 */
export interface SummarySuccess {
  success: true;
  message: string;
  youtube_url: string;
  summary: string;
  keypoints: string[];
  slice_time: number;
}

export interface SummaryFailure {
  success: false;
  message: string;
}

export type SummaryResult = SummarySuccess | SummaryFailure;

/**
 * The structured 429 refusal shared by plan limits and throttling (differs by
 * `reason`). Not modeled in the OpenAPI document yet; follows the
 * `chat_limit_refusal` and `summary_create` samples.
 */
export interface LimitRefusal {
  code: string;
  reason: string;
  message: string;
  cta: string;
  /** Omitted by the server when waiting does not help (a zero limit, storage, sync). */
  resets_at?: string;
}

/** A response body that does not match the pinned contract. */
export class ContractError extends Error {
  constructor(readonly path: string, expected: string) {
    super(`Unexpected server response: ${path || '<root>'} should be ${expected}`);
    this.name = 'ContractError';
  }
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

function object(value: unknown, path: string): JsonObject {
  if (!isObject(value)) throw new ContractError(path, 'an object');
  return value;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') throw new ContractError(path, 'a string');
  return value;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw new ContractError(path, 'a boolean');
  return value;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ContractError(path, 'a number');
  return value;
}

function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new ContractError(path, 'a non-negative integer');
  }
  return value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(value: unknown, path: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new ContractError(path, 'a UUID string');
  return value;
}

// An explicit offset is required: the backend renders UTC both as `+00:00`
// (Python isoformat, plan usage and 429 bodies) and as `Z` (DRF DateTimeField).
// A naive timestamp would be read in the viewer's local zone, so it is refused.
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Parse an ISO-8601 timestamp with a `Z` or `±hh:mm` offset; null when it is not one. */
export function parseIsoTimestamp(value: unknown): Date | null {
  if (typeof value !== 'string' || !ISO_DATETIME.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  // Date normalizes February 30 into March. Validate the calendar day before applying the offset.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day) ? date : null;
}

function isoDatetime(value: unknown, path: string): string {
  if (parseIsoTimestamp(value) === null) throw new ContractError(path, 'an ISO-8601 date-time with an offset');
  return value as string;
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value)) throw new ContractError(path, 'an array');
  return value.map((item, i) => string(item, `${path}[${i}]`));
}

export function parsePlanLimits(value: unknown, path = ''): PlanLimits {
  const body = object(value, path);
  const n = (key: string) => count(body[key], at(path, key));
  return {
    slug: string(body.slug, at(path, 'slug')),
    name: string(body.name, at(path, 'name')),
    description: string(body.description, at(path, 'description')),
    monthly_price_usd: finiteNumber(body.monthly_price_usd, at(path, 'monthly_price_usd')),
    daily_summaries: n('daily_summaries'),
    daily_chat_messages: n('daily_chat_messages'),
    max_chat_query_chars: n('max_chat_query_chars'),
    transcript_token_budget: n('transcript_token_budget'),
    storage_limit_mb: n('storage_limit_mb'),
    max_file_size_mb: n('max_file_size_mb'),
    max_note_chars: n('max_note_chars'),
    max_notes_per_video: n('max_notes_per_video'),
    max_screenshots_per_video: n('max_screenshots_per_video'),
    cloud_sync: boolean(body.cloud_sync, at(path, 'cloud_sync')),
  };
}

export function parseUsageCounter(value: unknown, path = ''): UsageCounter {
  const body = object(value, path);
  const resetsAt = body.resets_at;
  return {
    used: count(body.used, at(path, 'used')),
    limit: count(body.limit, at(path, 'limit')),
    // The server's own `remaining` is shown as-is rather than recomputed, so
    // the panel's allowance always matches what the backend will enforce.
    remaining: count(body.remaining, at(path, 'remaining')),
    // JSON null (not an omitted key) while nothing is counted in the window.
    resets_at: resetsAt === null ? null : isoDatetime(resetsAt, at(path, 'resets_at')),
  };
}

/** `GET /api/plans/me/`. */
export function parseMyPlanResponse(value: unknown): MyPlanResponse {
  const body = object(value, '');
  const usage = object(body.usage, 'usage');
  return {
    plan: parsePlanLimits(body.plan, 'plan'),
    usage: {
      summary: parseUsageCounter(usage.summary, 'usage.summary'),
      chat: parseUsageCounter(usage.chat, 'usage.chat'),
    },
  };
}

/** `GET /api/plans/`. An empty list means pricing is unavailable. */
export function parsePlanListResponse(value: unknown): PlanLimits[] {
  const { plans } = object(value, '');
  if (!Array.isArray(plans)) throw new ContractError('plans', 'an array');
  return plans.map((plan, i) => parsePlanLimits(plan, `plans[${i}]`));
}

/**
 * `GET /api/videos/tokenlimit/`. A budget of 0 accepts no transcript. The slicer
 * compares against both numbers, so a missing one would send the whole transcript.
 */
export function parseTokenLimit(value: unknown): TokenLimit {
  const body = object(value, '');
  const charPerToken = count(body.charPerToken, 'charPerToken');
  if (charPerToken < 1) throw new ContractError('charPerToken', 'at least 1');
  return { tokens: count(body.tokens, 'tokens'), charPerToken };
}

/** `GET /api/account/profile/`. The id is a UUID string, never a number. */
export function parseUserProfile(value: unknown): UserProfile {
  const body = object(value, '');
  return {
    id: uuid(body.id, 'id'),
    email: string(body.email, 'email'),
    name: string(body.name, 'name'),
  };
}

function credential(value: unknown, path: string): string {
  const token = string(value, path);
  if (!token.trim()) throw new ContractError(path, 'a non-empty token');
  return token;
}

/** A 200 from `POST /api/account/login/` or `POST /api/account/google-login/`. */
export function parseLoginResponse(value: unknown): LoginTokens {
  const body = object(value, '');
  const token = object(body.token, 'token');
  return {
    token: {
      access: credential(token.access, 'token.access'),
      refresh: credential(token.refresh, 'token.refresh'),
    },
  };
}

/** A 200 from `POST /api/account/refresh-token/`. */
export function parseRefreshedToken(value: unknown): Schemas['RefreshedToken'] {
  return { access: credential(object(value, '').access, 'access') };
}

/** A 200 from `POST /api/videos/summary/`. */
export function parseSummaryResponse(value: unknown): SummaryResult {
  const body = object(value, '');
  if (!boolean(body.success, 'success')) {
    return { success: false, message: string(body.message, 'message') };
  }
  return {
    success: true,
    message: string(body.message, 'message'),
    youtube_url: string(body.youtube_url, 'youtube_url'),
    summary: string(body.summary, 'summary'),
    // An empty list when there are no key points, never null.
    keypoints: stringArray(body.keypoints, 'keypoints'),
    slice_time: finiteNumber(body.slice_time, 'slice_time'),
  };
}

/** A structured 429 body (plan limit or throttling). */
export function parseLimitRefusal(value: unknown): LimitRefusal {
  const body = object(value, '');
  const refusal: LimitRefusal = {
    code: string(body.code, 'code'),
    reason: string(body.reason, 'reason'),
    message: string(body.message, 'message'),
    cta: string(body.cta, 'cta'),
  };
  if (body.resets_at !== undefined) refusal.resets_at = isoDatetime(body.resets_at, 'resets_at');
  return refusal;
}

const LOGIN_FALLBACK = 'Sign-in failed. Check your email and password.';
const LOGIN_SERVER_ERROR = 'An error occurred while logging in. Please try again.';

function firstString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    if (typeof first === 'string' && first.trim()) return first;
  }
  return null;
}

/** The message to show for a failed `POST /api/account/google-login/`, which answers `{error}`. */
export function googleLoginErrorMessage(body: unknown): string {
  return (isObject(body) && firstString(body.error)) || 'Google login failed.';
}

/**
 * The message to show for a failed `POST /api/account/login/`. The server's
 * text is shown verbatim because it carries the guidance: `403` asks the user
 * to verify their email, `401` covers wrong credentials. Account routes wrap
 * errors in `errors` (`non_field_errors`, a field name, or a re-wrapped
 * `detail`); a bare DRF `detail` is accepted too.
 */
export function loginErrorMessage(status: number, body: unknown): string {
  if (isObject(body)) {
    const errors = body.errors;
    if (isObject(errors)) {
      const nonField = firstString(errors.non_field_errors);
      if (nonField) return nonField;
      const detail = firstString(errors.detail);
      if (detail) return detail;
      for (const messages of Object.values(errors)) {
        const fieldMessage = firstString(messages);
        if (fieldMessage) return fieldMessage;
      }
    }
    const detail = firstString(body.detail);
    if (detail) return detail;
  }
  return status >= 500 ? LOGIN_SERVER_ERROR : LOGIN_FALLBACK;
}

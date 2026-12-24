import { formatResetTime } from '@/core/time';
import {
  googleLoginErrorMessage,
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
  type LimitRefusal,
  type MyPlanResponse,
  type PlanLimits,
  type SummaryResult,
  type TokenLimit,
  type TokenPair,
  type UserProfile,
} from './contracts';
import { API_URL } from './env';
import { decodeSseToken, parseSseError, splitSseEvents } from './sse';

export type { MyPlanResponse, PlanLimits, SummaryResult, TokenLimit, TokenPair, UsageCounter, UserProfile } from './contracts';

type LoginOutcome = { ok: true; token: TokenPair } | { ok: false; status: number; message: string };

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  youtube_url: string;
  query: string;
  transcription: string;
  stream: boolean;
  chat_memory_enabled: boolean;
  chat_history: ChatMessage[];
}

export class ApiAuthError extends Error {
  constructor() {
    super('You need an account to use this feature.');
    this.name = 'ApiAuthError';
  }
}

export class ApiLimitError extends Error {
  constructor(
    message: string,
    readonly reason: string,
    readonly cta: string,
    readonly resetsAt: Date | null = null,
  ) {
    super(message);
    this.name = 'ApiLimitError';
  }
}

function authHeaders(accessToken?: string | null): Record<string, string> {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

type TokenRefresher = (failedAccessToken?: string) => Promise<string | null>;
let tokenRefresher: TokenRefresher | null = null;

export function registerTokenRefresher(refresher: TokenRefresher | null): void {
  tokenRefresher = refresher;
}

async function fetchWithAuth(url: string, init: RequestInit, accessToken: string): Promise<Response> {
  const request = (token: string) =>
    fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), ...authHeaders(token) },
    });

  let response = await request(accessToken);
  if (response.status === 401 && tokenRefresher) {
    const freshToken = await tokenRefresher(accessToken);
    if (freshToken) response = await request(freshToken);
  }
  return response;
}

async function throwForLimitErrors(response: Response): Promise<Response> {
  if (response.status === 401) throw new ApiAuthError();
  if (response.status === 429) {
    const body: unknown = await response.json().catch(() => null);
    let refusal: LimitRefusal | null = null;
    try {
      refusal = parseLimitRefusal(body);
    } catch (error) {
      console.warn('Unrecognised 429 body; showing a generic limit message', error);
    }
    const resetsAt = refusal?.resets_at ? parseIsoTimestamp(refusal.resets_at) : null;
    let message = refusal?.message ?? 'You have reached your plan limit. Please try again later.';
    if (resetsAt) message += ` Your limit resets ${formatResetTime(resetsAt)}.`;
    throw new ApiLimitError(message, refusal?.reason ?? 'limit_exceeded', refusal?.cta ?? 'upgrade', resetsAt);
  }
  return response;
}

/** The caller's transcript budget; the guest plan's without a token. */
export async function fetchTokenLimit(accessToken?: string | null): Promise<TokenLimit> {
  const url = `${API_URL}/api/textutils/tokenlimit/`;
  const response = accessToken ? await fetchWithAuth(url, {}, accessToken) : await fetch(url);
  if (!response.ok) throw new Error('Failed to load the transcript limit');
  return parseTokenLimit(await response.json());
}

export async function fetchPlans(): Promise<PlanLimits[]> {
  const response = await fetch(`${API_URL}/api/plans/`);
  if (!response.ok) throw new Error('Failed to load plans');
  return parsePlanListResponse(await response.json());
}

export async function fetchMyPlan(accessToken: string): Promise<MyPlanResponse> {
  const response = await throwForLimitErrors(
    await fetchWithAuth(`${API_URL}/api/plans/me/`, {}, accessToken),
  );
  if (!response.ok) throw new Error('Failed to load plan');
  return parseMyPlanResponse(await response.json());
}

export async function fetchProfile(accessToken: string): Promise<UserProfile> {
  const response = await throwForLimitErrors(
    await fetchWithAuth(`${API_URL}/api/account/profile/`, {}, accessToken),
  );
  if (!response.ok) throw new Error('Failed to load profile');
  return parseUserProfile(await response.json());
}

export async function login(email: string, password: string): Promise<LoginOutcome> {
  const response = await fetch(`${API_URL}/api/account/login/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    credentials: 'include',
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    return { ok: false, status: response.status, message: loginErrorMessage(response.status, body) };
  }
  return { ok: true, token: parseLoginResponse(await response.json()).token };
}

/** Google sign-in, with the same outcomes as `login`. */
export async function googleLogin(idToken: string): Promise<LoginOutcome> {
  const response = await fetch(`${API_URL}/api/account/google-login/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: idToken }),
    credentials: 'include',
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    return { ok: false, status: response.status, message: googleLoginErrorMessage(body) };
  }
  return { ok: true, token: parseLoginResponse(await response.json()).token };
}

export const REFRESH_TIMEOUT_MS = 15_000;

type RefreshTokenOutcome =
  | { ok: true; access: string; refresh?: string }
  | {
      ok: false;
      rejected: boolean;
    };

export async function requestAccessTokenRefresh(
  refresh: string,
  timeoutMs = REFRESH_TIMEOUT_MS,
): Promise<RefreshTokenOutcome> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error('Refresh request timed out'));
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([
      fetch(`${API_URL}/api/account/refresh-token/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh }),
        ...(controller ? { signal: controller.signal } : {}),
      }),
      timeoutPromise,
    ]);
    if (!response.ok) {
      return { ok: false, rejected: response.status === 400 || response.status === 401 || response.status === 403 };
    }
    const data: unknown = await Promise.race([response.json(), timeoutPromise]);
    const parsed = parseRefreshedToken(data);
    return parsed.refresh
      ? { ok: true, access: parsed.access, refresh: parsed.refresh }
      : { ok: true, access: parsed.access };
  } catch {
    // Network errors, timeouts (headers or stalled body), and unusable 200 bodies
    // say nothing about the refresh token, so the session is preserved.
    return { ok: false, rejected: false };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function fetchSummary(
  contentUrl: string,
  transcription: string,
  accessToken: string,
): Promise<SummaryResult> {
  const response = await throwForLimitErrors(
    await fetchWithAuth(
      `${API_URL}/api/textutils/summary/`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ youtube_url: contentUrl, transcription }),
      },
      accessToken,
    ),
  );
  if (response.ok) return parseSummaryResponse(await response.json());
  const body: unknown = await response.json().catch(() => null);
  const message =
    typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string'
      ? body.message
      : 'An error occurred while fetching the summary.';
  return { success: false, message };
}

export async function uploadPdf(blob: Blob, fileName: string, accessToken: string): Promise<{ ok: boolean; error?: string }> {
  const formData = new FormData();
  formData.append('file', blob, fileName);
  const response = await fetchWithAuth(
    `${API_URL}/api/userspace/files/`,
    { method: 'POST', body: formData },
    accessToken,
  );
  if (response.ok) return { ok: true };
  const result = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return { ok: false, error: result.message ?? result.error ?? 'Unknown error' };
}

interface ChatStreamHandlers {
  onToken: (token: string) => void;
  onError?: (message: string) => void;
  onComplete?: () => void;
}

export async function streamChat(
  request: ChatRequest,
  handlers: ChatStreamHandlers,
  accessToken: string,
): Promise<boolean> {
  const response = await throwForLimitErrors(
    await fetchWithAuth(
      `${API_URL}/api/textutils/chat/`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      },
      accessToken,
    ),
  );
  if (!response.ok || !response.body) throw new Error('Network response was not ok');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = false;
  let buffer = '';

  const processEvents = (events: string[]): 'done' | 'error' | 'continue' => {
    for (const event of events) {
      if (!event.startsWith('data: ')) continue;
      const content = event.slice('data: '.length);

      if (content === '[DONE]') {
        handlers.onComplete?.();
        return 'done';
      }
      const errorMessage = parseSseError(content);
      if (errorMessage !== null) {
        handlers.onError?.(errorMessage);
        return 'error';
      }
      handlers.onToken(decodeSseToken(content));
      received = true;
    }
    return 'continue';
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      const { events } = splitSseEvents(buffer);
      const outcome = processEvents(events);
      if (outcome === 'done') return true;
      if (outcome === 'error') return false;
      handlers.onError?.(
        received
          ? 'Connection interrupted before the answer finished.'
          : 'Connection closed before a response was received.',
      );
      return false;
    }

    buffer += decoder.decode(value, { stream: true });
    const { events, rest } = splitSseEvents(buffer);
    buffer = rest;

    const outcome = processEvents(events);
    if (outcome === 'done') return true;
    if (outcome === 'error') return false;
  }
}

import { API_URL } from '@/core/api/env';
import { getValidAccessToken, tokenUserId, tryRefresh } from '@/core/auth/tokens';
import { getToken } from '@/core/auth/tokenStore';

/**
 * Client for the backend sync API (`/api/sync/`, backend docs/NOTES_SYNC.md,
 * "API contract"). Runs in the service worker. Timestamps are epoch ms.
 */

export type ServerMode = 'enabled' | 'read_only' | 'unavailable';

export interface StatusResponse {
  mode: ServerMode;
  plan: string;
  read_only_since: string | null;
  delete_after: string | null;
}

interface ServerBase {
  platform: string;
  content_id: string;
  updated_at: number;
  deleted: boolean;
}

export interface ServerNote extends ServerBase {
  type: 'note';
  client_id: string;
  text: string;
  video_timestamp: number;
  created_at: number;
}

export interface ServerScreenshot extends ServerBase {
  type: 'screenshot';
  client_id: string;
  video_timestamp: number;
  width: number | null;
  height: number | null;
  created_at: number;
  content_type: string;
  size_bytes: number | null;
  status: 'pending' | 'committed';
  image_url: string | null;
}

export interface ServerInsight extends ServerBase {
  type: 'summary' | 'keypoints';
  client_id: null;
  text: string;
}

export type ServerItem = ServerNote | ServerScreenshot | ServerInsight;

/** A write the outbox sends through `push/`. */
export type PushItem =
  | { type: 'note'; client_id: string; platform: string; content_id: string; text: string; video_timestamp: number; created_at: number; updated_at: number; deleted: boolean }
  | { type: 'summary' | 'keypoints'; platform: string; content_id: string; text: string; updated_at: number; deleted: boolean }
  | { type: 'screenshot'; client_id: string; platform: string; content_id: string; updated_at: number; deleted: true };

export type PushResult =
  | { type: string; client_id: string | null; content_id: string; status: 'applied' | 'unchanged' | 'stale'; item: ServerItem }
  | { type: string; client_id: string | null; content_id: string; status: 'rejected'; reason: string; message?: string };

export interface UploadRequest {
  client_id: string;
  platform: string;
  content_id: string;
  video_timestamp: number;
  width: number;
  height: number;
  created_at: number;
  updated_at: number;
  content_type: string;
  size_bytes: number;
}

export type UploadUrlResponse =
  | { status: 'already_committed'; screenshot: ServerScreenshot; upload: null }
  | { status: 'upload_required'; screenshot: ServerScreenshot; upload: { method: 'PUT'; url: string; headers: Record<string, string>; expires_in: number } };

export interface ChangesResponse {
  items: ServerItem[];
  next_cursor: string;
  has_more: boolean;
}

/**
 * A failed sync call. `status` 0 is a network failure. `reason` is the
 * backend's `reason` (e.g. `storage_limit`, `rate_limited`) when it sent one.
 */
export class SyncApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
    /** Epoch ms after which a retry may succeed (`resets_at` / `Retry-After`). */
    readonly retryAt: number | null = null,
  ) {
    super(message);
    this.name = 'SyncApiError';
  }
}

async function errorFrom(response: Response): Promise<SyncApiError> {
  const body = (await response.json().catch(() => ({}))) as { reason?: unknown; message?: unknown; detail?: unknown; resets_at?: unknown };
  let retryAt: number | null = null;
  if (typeof body.resets_at === 'string') {
    const t = Date.parse(body.resets_at);
    if (Number.isFinite(t)) retryAt = t;
  }
  const retryAfter = Number(response.headers.get('Retry-After'));
  if (retryAt === null && Number.isFinite(retryAfter) && retryAfter > 0) retryAt = Date.now() + retryAfter * 1000;
  const reason = typeof body.reason === 'string' ? body.reason : `http_${response.status}`;
  const message = typeof body.message === 'string' ? body.message : typeof body.detail === 'string' ? body.detail : `HTTP ${response.status}`;
  return new SyncApiError(response.status, reason, message, retryAt);
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw new SyncApiError(0, 'network', error instanceof Error ? error.message : String(error));
  }
}

/** Authenticated JSON call with one refresh-and-retry on 401 and account-switch guard. */
async function call<T>(path: string, init: RequestInit = {}, expectedUserId?: string | null): Promise<T> {
  const token = await getValidAccessToken();
  if (!token) throw new SyncApiError(401, 'signed_out', 'Not signed in');
  const requiredUserId = expectedUserId ?? tokenUserId(token);
  if (expectedUserId && tokenUserId(token) !== expectedUserId) {
    throw new SyncApiError(401, 'account_changed', 'Signed-in account changed during sync');
  }
  const attempt = (access: string) =>
    send(`${API_URL}/api/sync/${path}`, {
      ...init,
      headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${access}` },
    });
  let response = await attempt(token);
  if (response.status === 401 && (await tryRefresh(token))) {
    const fresh = await getToken('access');
    if (fresh) {
      if (requiredUserId && tokenUserId(fresh) !== requiredUserId) {
        throw new SyncApiError(401, 'account_changed', 'Signed-in account changed during sync');
      }
      response = await attempt(fresh);
    }
  }
  if (!response.ok) throw await errorFrom(response);
  return (await response.json()) as T;
}

const post = <T>(path: string, body: unknown, expectedUserId?: string | null): Promise<T> =>
  call<T>(path, { method: 'POST', body: JSON.stringify(body) }, expectedUserId);

export const fetchStatus = (expectedUserId?: string | null): Promise<StatusResponse> =>
  call('status/', {}, expectedUserId);

export const push = (items: PushItem[], expectedUserId?: string | null): Promise<{ results: PushResult[] }> =>
  post('push/', { items }, expectedUserId);

export const requestUploadUrl = (body: UploadRequest, expectedUserId?: string | null): Promise<UploadUrlResponse> =>
  post('screenshots/upload-url/', body, expectedUserId);

export const commitUpload = (
  clientId: string,
  expectedUserId?: string | null,
): Promise<{ status: string; screenshot: ServerScreenshot }> =>
  post('screenshots/commit/', { client_id: clientId }, expectedUserId);

export function fetchChanges(
  since: string | null,
  limit = 200,
  expectedUserId?: string | null,
): Promise<ChangesResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (since) params.set('since', since);
  return call(`changes/?${params.toString()}`, {}, expectedUserId);
}

export function fetchContent(
  platform: string,
  contentId: string,
  expectedUserId?: string | null,
): Promise<{ items: ServerItem[] }> {
  const params = new URLSearchParams({ platform, content_id: contentId });
  return call(`content/?${params.toString()}`, {}, expectedUserId);
}

export const fetchImageUrl = (
  clientId: string,
  expectedUserId?: string | null,
): Promise<{ image_url: string; expires_in: number }> =>
  call(`screenshots/${encodeURIComponent(clientId)}/image-url/`, {}, expectedUserId);

/** PUT the image to its presigned URL (the bucket, not our API: no auth header). */
export async function putObject(url: string, headers: Record<string, string>, blob: Blob): Promise<void> {
  const response = await send(url, { method: 'PUT', headers, body: blob });
  if (!response.ok) throw new SyncApiError(response.status, 'upload_failed', `Image upload failed (HTTP ${response.status})`);
}

/** GET image bytes from a presigned URL. */
export async function getObject(url: string): Promise<Blob> {
  const response = await send(url, {});
  if (!response.ok) throw new SyncApiError(response.status, 'download_failed', `Image download failed (HTTP ${response.status})`);
  return response.blob();
}

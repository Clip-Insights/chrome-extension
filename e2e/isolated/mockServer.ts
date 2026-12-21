import type { BrowserContext, Request, Route } from '@playwright/test';

export const SYNTHETIC_API_ORIGIN = 'https://api.e2e.invalid';
export const SYNTHETIC_VIDEO_ID = 'e3isolated1';
export const SYNTHETIC_VIDEO_URL = `https://www.youtube.com/watch?v=${SYNTHETIC_VIDEO_ID}`;
// A UUID string, as the profile contract requires (contracts/http/profile.json).
export const SYNTHETIC_USER_ID = '00000000-0000-4000-8000-0000000000e3';
export const SYNTHETIC_EMAIL = 'pro@e2e.invalid';
export const SYNTHETIC_PASSWORD = 'synthetic-e3-password';

const SYNTHETIC_INNERTUBE_KEY = 'synthetic-innertube-key';

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
  readonly settled: () => boolean;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  let isSettled = false;
  const promise = new Promise<T>((res, rej) => {
    resolve = (value) => {
      if (isSettled) return;
      isSettled = true;
      res(value);
    };
    reject = (reason) => {
      if (isSettled) return;
      isSettled = true;
      rej(reason);
    };
  });
  return { promise, resolve, reject, settled: () => isSettled };
}

function base64UrlEncode(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

/**
 * Create a structurally valid synthetic JWT with `user_id` and future `exp`
 * claims matching SimpleJWT's payload shape read by `src/core/auth/tokens.ts`.
 */
export function makeSyntheticJwt(userId = SYNTHETIC_USER_ID, ttlSeconds = 3600): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      token_type: 'access',
      user_id: userId,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    }),
  );
  return `${header}.${payload}.synthetic-e3-signature`;
}

export interface SyntheticPlanLimits {
  slug: string;
  name: string;
  description: string;
  monthly_price_usd: number;
  daily_summaries: number;
  daily_chat_messages: number;
  max_chat_query_chars: number;
  transcript_token_budget: number;
  storage_limit_mb: number;
  max_file_size_mb: number;
  max_note_chars: number;
  max_notes_per_video: number;
  max_screenshots_per_video: number;
  cloud_sync: boolean;
}

export const GUEST_PLAN: SyntheticPlanLimits = {
  slug: 'guest',
  name: 'Guest',
  description: 'Offline guest plan',
  monthly_price_usd: 0,
  daily_summaries: 0,
  daily_chat_messages: 0,
  max_chat_query_chars: 0,
  transcript_token_budget: 0,
  storage_limit_mb: 0,
  max_file_size_mb: 0,
  max_note_chars: 500,
  max_notes_per_video: 10,
  max_screenshots_per_video: 10,
  cloud_sync: false,
};

export const PRO_PLAN: SyntheticPlanLimits = {
  slug: 'pro',
  name: 'Pro',
  description: 'Synthetic E3 Pro plan with cloud sync',
  monthly_price_usd: 9,
  daily_summaries: 50,
  daily_chat_messages: 50,
  max_chat_query_chars: 2000,
  transcript_token_budget: 12000,
  storage_limit_mb: 500,
  max_file_size_mb: 10,
  max_note_chars: 2000,
  max_notes_per_video: 200,
  max_screenshots_per_video: 100,
  cloud_sync: true,
};

export interface SyntheticPushItem {
  type: 'note' | 'summary' | 'keypoints' | 'screenshot';
  client_id?: string | null;
  platform: string;
  content_id: string;
  text?: string;
  video_timestamp?: number;
  created_at?: number;
  updated_at: number;
  deleted: boolean;
}

export interface SyntheticServerNote {
  type: 'note';
  client_id: string;
  platform: string;
  content_id: string;
  text: string;
  video_timestamp: number;
  created_at: number;
  updated_at: number;
  deleted: boolean;
}

export type SyntheticServerItem = SyntheticServerNote;

export interface SyntheticPushResult {
  type: string;
  client_id: string | null;
  content_id: string;
  status: 'applied' | 'unchanged' | 'stale' | 'rejected';
  item?: SyntheticServerItem;
  reason?: string;
  message?: string;
}

export interface ChatResponseSpec {
  status?: number;
  contentType?: string;
  body: string;
}

export interface RecordedApiCall {
  method: string;
  path: string;
  body?: unknown;
}

/**
 * Minimal synthetic YouTube watch page HTML providing the exact DOM anchors
 * `YouTubeAdapter` and `fetchYouTubeTranscript` expect, with zero external assets.
 */
export function buildSyntheticWatchHtml(videoId: string, panelWidth = 360): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Clip Insights Synthetic Watch Page (${videoId})</title>
    <link rel="icon" href="data:," />
    <script type="application/json" id="ytcfg">{"INNERTUBE_API_KEY":"${SYNTHETIC_INNERTUBE_KEY}"}</script>
    <style>
      html, body {
        margin: 0;
        padding: 0;
        background: #ffffff;
        font-family: system-ui, sans-serif;
      }
      #watch-shell {
        display: flex;
        align-items: flex-start;
        gap: 24px;
        padding: 16px;
        box-sizing: border-box;
      }
      #primary {
        flex: 1 1 auto;
        min-width: 0;
      }
      #e3-video {
        display: block;
        width: 640px;
        max-width: 100%;
        height: 360px;
        background: #111827;
      }
      #secondary-inner {
        flex: 0 0 auto;
        width: ${panelWidth}px;
        box-sizing: border-box;
      }
    </style>
  </head>
  <body>
    <main id="watch-shell">
      <section id="primary">
        <video id="e3-video" width="640" height="360"></video>
        <h1 class="ytd-watch-metadata">
          <yt-formatted-string>Clip Insights Synthetic Watch Video</yt-formatted-string>
        </h1>
      </section>
      <aside id="secondary">
        <div id="secondary-inner" class="style-scope ytd-watch-flexy"></div>
      </aside>
    </main>
  </body>
</html>`;
}

const SYNTHETIC_TRANSCRIPT_XML = `<?xml version="1.0" encoding="utf-8" ?>
<transcript>
  <text start="0.0" dur="5.0">Welcome to the isolated offline browser harness for Clip Insights.</text>
  <text start="5.0" dur="6.0">This synthetic transcript verifies chat streaming errors without any external network traffic.</text>
</transcript>`;

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers()['origin'];
  if (origin) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      Vary: 'Origin',
    };
  }
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  };
}

function parseJsonBody(request: Request): unknown {
  const raw = request.postData();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export class IsolatedNetworkController {
  readonly unexpectedRequests: string[] = [];
  readonly apiCalls: RecordedApiCall[] = [];

  panelWidth = 360;
  syncMode: 'enabled' | 'read_only' | 'unavailable' = 'enabled';
  chatRemaining = 50;

  chatHandler: (requestBody: Record<string, unknown>) => Promise<ChatResponseSpec> | ChatResponseSpec = () => ({
    status: 200,
    contentType: 'text/event-stream; charset=utf-8',
    body: 'data: "Hi"\n\ndata: "\\nworld"\n\ndata: [DONE]\n\n',
  });

  pushHandler: (
    items: SyntheticPushItem[],
  ) => Promise<{ results: SyntheticPushResult[] }> | { results: SyntheticPushResult[] } = (items) => ({
    results: items.map((item) => ({
      type: item.type,
      client_id: item.client_id ?? null,
      content_id: item.content_id,
      status: 'applied' as const,
      item:
        item.type === 'note'
          ? {
              type: 'note' as const,
              client_id: item.client_id ?? '',
              platform: item.platform,
              content_id: item.content_id,
              text: item.text ?? '',
              video_timestamp: item.video_timestamp ?? 0,
              created_at: item.created_at ?? item.updated_at,
              updated_at: item.updated_at,
              deleted: item.deleted,
            }
          : undefined,
    })),
  });

  changesHandler: (
    since: string | null,
  ) =>
    | Promise<{ items: SyntheticServerItem[]; next_cursor: string; has_more: boolean }>
    | { items: SyntheticServerItem[]; next_cursor: string; has_more: boolean } = () => ({
    items: [],
    next_cursor: 'cursor-1',
    has_more: false,
  });

  contentHandler: (
    platform: string,
    contentId: string,
  ) => Promise<{ items: SyntheticServerItem[] }> | { items: SyntheticServerItem[] } = () => ({
    items: [],
  });

  private readonly pendingCancels = new Set<() => void>();

  /** Register a cleanup hook for any deferred held inside a test route handler. */
  trackDeferred<T>(deferred: Deferred<T>, fallbackValue: T): Deferred<T> {
    const cancel = () => deferred.resolve(fallbackValue);
    this.pendingCancels.add(cancel);
    void deferred.promise.finally(() => this.pendingCancels.delete(cancel));
    return deferred;
  }

  /** Unblock any held route handlers before closing the browser context. */
  releaseAllPending(): void {
    for (const cancel of [...this.pendingCancels]) cancel();
    this.pendingCancels.clear();
  }

  async install(context: BrowserContext): Promise<void> {
    await context.route('**/*', (route) => this.handleRoute(route));
    // `context.route` only sees HTTP(S). Refuse every WebSocket and record it so
    // the afterEach assertion fails instead of a real connection being attempted.
    await context.routeWebSocket(/.*/, async (ws) => {
      this.unexpectedRequests.push(`WEBSOCKET ${ws.url()}`);
      await ws.close({ code: 1008, reason: 'Blocked by isolated e2e' });
    });
  }

  private async handleRoute(route: Route): Promise<void> {
    const request = route.request();
    const urlStr = request.url();

    if (
      urlStr.startsWith('chrome-extension://') ||
      urlStr.startsWith('data:') ||
      urlStr.startsWith('blob:') ||
      urlStr.startsWith('about:')
    ) {
      await route.continue();
      return;
    }

    let url: URL;
    try {
      url = new URL(urlStr);
    } catch {
      this.unexpectedRequests.push(`${request.method()} ${urlStr}`);
      await route.abort('blockedbyclient');
      return;
    }

    if (url.origin === 'https://www.youtube.com') {
      if (url.pathname === '/watch' && url.searchParams.has('v')) {
        const videoId = url.searchParams.get('v') ?? SYNTHETIC_VIDEO_ID;
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: buildSyntheticWatchHtml(videoId, this.panelWidth),
        });
        return;
      }
      if (url.pathname === '/youtubei/v1/player' && request.method() === 'POST') {
        const body = (parseJsonBody(request) ?? {}) as { videoId?: string };
        const videoId = body.videoId ?? SYNTHETIC_VIDEO_ID;
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    languageCode: 'en',
                    baseUrl: `https://www.youtube.com/api/timedtext?v=${encodeURIComponent(videoId)}&lang=en`,
                  },
                ],
              },
            },
          }),
        });
        return;
      }
      if (url.pathname === '/api/timedtext' && request.method() === 'GET') {
        await route.fulfill({
          status: 200,
          contentType: 'application/xml; charset=utf-8',
          body: SYNTHETIC_TRANSCRIPT_XML,
        });
        return;
      }
    }

    if (url.origin === SYNTHETIC_API_ORIGIN) {
      await this.handleApiRoute(route, request, url);
      return;
    }

    this.unexpectedRequests.push(`${request.method()} ${urlStr}`);
    await route.abort('blockedbyclient');
  }

  private async handleApiRoute(route: Route, request: Request, url: URL): Promise<void> {
    const headers = corsHeaders(request);
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers, body: '' });
      return;
    }

    const body = parseJsonBody(request);
    this.apiCalls.push({ method: request.method(), path: url.pathname, body });

    const json = (payload: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json; charset=utf-8',
        headers,
        body: JSON.stringify(payload),
      });

    switch (url.pathname) {
      case '/api/plans/':
        await json({ plans: [GUEST_PLAN, PRO_PLAN] });
        return;

      case '/api/plans/me/':
        await json({
          plan: PRO_PLAN,
          usage: {
            summary: { used: 0, limit: PRO_PLAN.daily_summaries, remaining: PRO_PLAN.daily_summaries, resets_at: null },
            chat: {
              used: PRO_PLAN.daily_chat_messages - this.chatRemaining,
              limit: PRO_PLAN.daily_chat_messages,
              remaining: this.chatRemaining,
              resets_at: null,
            },
          },
        });
        return;

      case '/api/account/profile/':
        await json({ id: SYNTHETIC_USER_ID, email: SYNTHETIC_EMAIL, name: 'E3 Pro User' });
        return;

      case '/api/account/login/':
        await json({
          token: {
            access: makeSyntheticJwt(SYNTHETIC_USER_ID, 3600),
            refresh: makeSyntheticJwt(SYNTHETIC_USER_ID, 86400),
          },
          msg: 'Login successful',
        });
        return;

      case '/api/account/refresh-token/':
        await json({ access: makeSyntheticJwt(SYNTHETIC_USER_ID, 3600) });
        return;

      case '/api/textutils/tokenlimit/':
        await json({ tokens: PRO_PLAN.transcript_token_budget, charPerToken: 4 });
        return;

      case '/api/textutils/chat/': {
        const spec = await this.chatHandler((body ?? {}) as Record<string, unknown>);
        await route.fulfill({
          status: spec.status ?? 200,
          contentType: spec.contentType ?? 'text/event-stream; charset=utf-8',
          headers,
          body: spec.body,
        });
        return;
      }

      case '/api/sync/status/':
        await json({
          mode: this.syncMode,
          plan: this.syncMode === 'enabled' ? 'pro' : 'free',
          read_only_since: null,
          delete_after: null,
        });
        return;

      case '/api/sync/push/': {
        const payload = (body ?? { items: [] }) as { items?: SyntheticPushItem[] };
        const result = await this.pushHandler(payload.items ?? []);
        await json(result);
        return;
      }

      case '/api/sync/changes/': {
        const since = url.searchParams.get('since');
        const result = await this.changesHandler(since);
        await json(result);
        return;
      }

      case '/api/sync/content/': {
        const platform = url.searchParams.get('platform') ?? 'youtube';
        const contentId = url.searchParams.get('content_id') ?? '';
        const result = await this.contentHandler(platform, contentId);
        await json(result);
        return;
      }

      default:
        this.unexpectedRequests.push(`${request.method()} ${url.href}`);
        await route.abort('blockedbyclient');
    }
  }
}

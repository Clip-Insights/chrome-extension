import { fetchMyPlan, fetchPlans, type MyPlanResponse, type PlanLimits } from '@/core/api/client';
import { getValidAccessToken } from '@/core/auth/session';

export interface PlanInfo {
  limits: PlanLimits;
  usage: MyPlanResponse['usage'] | null;
  isGuest: boolean;
}

const OFFLINE_FALLBACK: PlanInfo = {
  limits: {
    slug: 'guest',
    name: 'Guest',
    description: '',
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
  },
  usage: null,
  isGuest: true,
};

const PLAN_CACHE_TTL_MS = 60_000;

let cached: { info: PlanInfo; fetchedAt: number } | null = null;
let inflight: Promise<PlanInfo> | null = null;

async function loadPlanInfo(): Promise<PlanInfo> {
  const token = await getValidAccessToken();
  if (token) {
    const { plan, usage } = await fetchMyPlan(token);
    return { limits: plan, usage, isGuest: false };
  }
  const plans = await fetchPlans();
  const guest = plans.find((p) => p.slug === 'guest');
  if (!guest) throw new Error('Guest plan missing from catalogue');
  return { limits: guest, usage: null, isGuest: true };
}

export async function getPlanInfo(): Promise<PlanInfo> {
  if (cached && Date.now() - cached.fetchedAt < PLAN_CACHE_TTL_MS) return cached.info;
  inflight ??= loadPlanInfo()
    .then((info) => {
      cached = { info, fetchedAt: Date.now() };
      return info;
    })
    .catch(() => cached?.info ?? OFFLINE_FALLBACK)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function invalidatePlanInfo(): void {
  cached = null;
}

type LimitTone = 'normal' | 'warning' | 'depleted';

export function limitTone(remaining: number, warnAt = 2): LimitTone {
  if (remaining <= 0) return 'depleted';
  if (remaining <= warnAt) return 'warning';
  return 'normal';
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyPlanResponse, PlanLimits } from '@/core/api/client';

vi.mock('@/core/api/client', () => ({
  fetchMyPlan: vi.fn(),
  fetchPlans: vi.fn(),
}));
vi.mock('@/core/auth/session', () => ({
  getValidAccessToken: vi.fn(),
}));

import { fetchMyPlan, fetchPlans } from '@/core/api/client';
import { getValidAccessToken } from '@/core/auth/session';
import { getPlanInfo, invalidatePlanInfo, limitTone } from './limitService';

function makePlan(overrides: Partial<PlanLimits> = {}): PlanLimits {
  return {
    slug: 'free',
    name: 'Free',
    description: '',
    monthly_price_usd: 0,
    daily_summaries: 5,
    daily_chat_messages: 15,
    max_chat_query_chars: 1000,
    transcript_token_budget: 8000,
    storage_limit_mb: 100,
    max_file_size_mb: 10,
    max_note_chars: 1000,
    max_notes_per_video: 100,
    max_screenshots_per_video: 40,
    cloud_sync: false,
    ...overrides,
  };
}

function makeMyPlan(overrides: Partial<PlanLimits> = {}): MyPlanResponse {
  return {
    plan: makePlan(overrides),
    usage: {
      summary: { used: 1, limit: 5, remaining: 4, resets_at: null },
      chat: { used: 0, limit: 15, remaining: 15, resets_at: null },
    },
  };
}

beforeEach(() => {
  invalidatePlanInfo();
  vi.mocked(getValidAccessToken).mockReset();
  vi.mocked(fetchMyPlan).mockReset();
  vi.mocked(fetchPlans).mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getPlanInfo', () => {
  it('returns the user plan with usage when logged in', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token');
    vi.mocked(fetchMyPlan).mockResolvedValue(makeMyPlan());

    const info = await getPlanInfo();

    expect(info.isGuest).toBe(false);
    expect(info.limits.slug).toBe('free');
    expect(info.usage?.summary.remaining).toBe(4);
  });

  it('returns the guest plan without usage when logged out', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue(null);
    vi.mocked(fetchPlans).mockResolvedValue([
      makePlan({ slug: 'guest', daily_summaries: 0, max_note_chars: 500 }),
      makePlan(),
    ]);

    const info = await getPlanInfo();

    expect(info.isGuest).toBe(true);
    expect(info.usage).toBeNull();
    expect(info.limits.max_note_chars).toBe(500);
  });

  it('caches the result until invalidated', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('token');
    vi.mocked(fetchMyPlan).mockResolvedValue(makeMyPlan());

    await getPlanInfo();
    await getPlanInfo();
    expect(fetchMyPlan).toHaveBeenCalledTimes(1);

    invalidatePlanInfo();
    await getPlanInfo();
    expect(fetchMyPlan).toHaveBeenCalledTimes(2);
  });

  it('falls back to guest defaults when the backend is unreachable', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue(null);
    vi.mocked(fetchPlans).mockRejectedValue(new Error('offline'));

    const info = await getPlanInfo();

    expect(info.isGuest).toBe(true);
    expect(info.limits.max_note_chars).toBe(500);
    expect(info.limits.daily_summaries).toBe(0);
    expect(info.limits.cloud_sync).toBe(false);
  });
});

describe('getPlanInfo capability matrix (guest, Free, paid with sync disabled, downgraded)', () => {
  it('1. Guest (signed out): returns guest plan with cloud_sync disabled and no AI usage', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue(null);
    vi.mocked(fetchPlans).mockResolvedValue([
      makePlan({ slug: 'guest', name: 'Guest', daily_summaries: 0, daily_chat_messages: 0, cloud_sync: false }),
      makePlan({ slug: 'free', name: 'Free', cloud_sync: false }),
      makePlan({ slug: 'pro', name: 'Pro', monthly_price_usd: 9.99, cloud_sync: true }),
    ]);

    const info = await getPlanInfo();
    expect(info.isGuest).toBe(true);
    expect(info.usage).toBeNull();
    expect(info.limits.slug).toBe('guest');
    expect(info.limits.cloud_sync).toBe(false);
    expect(fetchMyPlan).not.toHaveBeenCalled();
  });

  it('2. Free: returns Free plan with cloud_sync: false and live usage counters', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('free-token');
    vi.mocked(fetchMyPlan).mockResolvedValue(makeMyPlan({ slug: 'free', name: 'Free', monthly_price_usd: 0, cloud_sync: false }));

    const info = await getPlanInfo();
    expect(info.isGuest).toBe(false);
    expect(info.limits.slug).toBe('free');
    expect(info.limits.cloud_sync).toBe(false);
    expect(info.usage).not.toBeNull();
  });

  it('3. Paid plan with sync disabled: preserves returned cloud_sync flag without hardcoding by plan slug', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('pro-token');
    vi.mocked(fetchMyPlan).mockResolvedValue(
      makeMyPlan({
        slug: 'pro',
        name: 'Pro',
        monthly_price_usd: 9.99,
        daily_summaries: 100,
        storage_limit_mb: 1024,
        cloud_sync: false,
      }),
    );

    const disabledInfo = await getPlanInfo();
    expect(disabledInfo.isGuest).toBe(false);
    expect(disabledInfo.limits.slug).toBe('pro');
    expect(disabledInfo.limits.monthly_price_usd).toBe(9.99);
    expect(disabledInfo.limits.daily_summaries).toBe(100);
    expect(disabledInfo.limits.cloud_sync).toBe(false);

    // Contrast: same paid plan when cloud_sync is true.
    invalidatePlanInfo();
    vi.mocked(fetchMyPlan).mockResolvedValue(
      makeMyPlan({
        slug: 'pro',
        name: 'Pro',
        monthly_price_usd: 9.99,
        daily_summaries: 100,
        storage_limit_mb: 1024,
        cloud_sync: true,
      }),
    );
    const enabledInfo = await getPlanInfo();
    expect(enabledInfo.limits.cloud_sync).toBe(true);
  });

  it('4. Downgraded account: reflects cloud_sync: false after invalidation from a previously cached paid plan', async () => {
    vi.mocked(getValidAccessToken).mockResolvedValue('user-token');
    vi.mocked(fetchMyPlan).mockResolvedValueOnce(
      makeMyPlan({ slug: 'pro', name: 'Pro', monthly_price_usd: 9.99, cloud_sync: true }),
    );
    const beforeDowngrade = await getPlanInfo();
    expect(beforeDowngrade.limits.cloud_sync).toBe(true);

    invalidatePlanInfo();
    vi.mocked(fetchMyPlan).mockResolvedValueOnce(
      makeMyPlan({ slug: 'free', name: 'Free', monthly_price_usd: 0, cloud_sync: false }),
    );
    const afterDowngrade = await getPlanInfo();
    expect(afterDowngrade.isGuest).toBe(false);
    expect(afterDowngrade.limits.slug).toBe('free');
    expect(afterDowngrade.limits.cloud_sync).toBe(false);
  });
});

describe('limitTone', () => {
  it('is depleted at zero', () => {
    expect(limitTone(0)).toBe('depleted');
  });

  it('warns at or below the threshold', () => {
    expect(limitTone(2)).toBe('warning');
    expect(limitTone(1, 2)).toBe('warning');
  });

  it('is normal above the threshold', () => {
    expect(limitTone(5)).toBe('normal');
  });
});

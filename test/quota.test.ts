import { describe, expect, it } from 'vitest';
import { toQuota } from '../src/core/agent/quota';

describe('toQuota', () => {
  it('liste les fenêtres connues d’un abonnement', () => {
    const quota = toQuota({
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 42, resets_at: '2026-12-09T20:00:00Z' }, seven_day: null, seven_day_opus: { utilization: 130, resets_at: null } },
    } as never);
    expect(quota.available).toBe(true);
    expect(quota.plan).toBe('max');
    expect(quota.windows.map((w) => [w.id, w.percent])).toEqual([['five_hour', 42], ['seven_day_opus', 100]]);
  });

  it('signale l’absence de limites hors abonnement', () => {
    const quota = toQuota({ subscription_type: null, rate_limits_available: false, rate_limits: null } as never);
    expect(quota).toEqual({ available: false, plan: null, windows: [] });
  });
});

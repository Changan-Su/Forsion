import { afterEach, expect, it } from 'vitest';

import { __resetQuotaRelay, noteQuotaExhausted, quotaExhaustedUntil } from './quotaRelay.js';

afterEach(__resetQuotaRelay);

it('rechecks the selected model after a rechargeable Forsion quota error', () => {
  const error = new Error('token_quota_exceeded · 可充值积分 / Top up points');
  expect(noteQuotaExhausted('hosted', error)).toBeUndefined();
  expect(quotaExhaustedUntil('hosted')).toBeNull();
});

it('remembers an upstream quota error until its reported reset', () => {
  const resetsAt = Date.now() + 60_000;
  const error = Object.assign(new Error('usage_limit_reached'), { resetsAt });
  expect(noteQuotaExhausted('subscription', error)).toBe(resetsAt);
  expect(quotaExhaustedUntil('subscription')).toBe(resetsAt);
});

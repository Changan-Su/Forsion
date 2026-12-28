import * as runtime from '../seams/runtime.js';
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { choose, initial, state, updatePreferences } from './superAgent.js';
import { setProtection } from './superCenter.js';
import { userCalendarEntries, LOADOUT_REVIEW_PROMPT } from './muse.js';
import type { ScheduleEntry } from './agentSchedule.js';
import { admitMuse } from './superBudget.js';
import { hostedQuota, admissionPass, allowed, parseBalance, restriction, sourceOf, unchanged } from './superQuota.js';
import { DIRECT_MARK } from '../llm/openaiCompat.js';

const account = {
  dailyLimit: 100,
  dailyRemaining: 65,
  weeklyLimit: 100,
  weeklyRemaining: 40,
  dailyPercent: 35,
  weeklyPercent: 60,
  weeklyResetAt: '2026-12-22',
};
const bg = { ...account, modelId: 'writer', autoMain: false };
const guard = { background: 20, main: 10, paused: false };
const balance = (change = {}, main = {}) => parseBalance({ ...account, ...main, background: { ...bg, ...change } }, 1)!;

describe('Super Agent quota protection', () => {
  it('uses actual remaining, handles unlimited, zero, unknown, below one percent, and ignores used percentages', () => {
    expect(balance().main).toEqual({ daily: 65, weekly: 40 });
    expect(balance({ dailyLimit: -1, weeklyLimit: 0 }).background).toEqual({ daily: 'unlimited', weekly: 0, none: true });
    expect(balance({ dailyRemaining: undefined, weeklyRemaining: 0.2 }).background).toEqual({
      daily: null,
      weekly: 0.2,
    });
    expect(parseBalance({}, 1)).toBeUndefined();
    expect(parseBalance({ background: { modelId: false } }, 1)).toBeUndefined();
  });
  it('hostedQuota: which bucket pays, whether it is used up and when it resets (Beijing midnight)', () => {
    const at = Date.parse('2026-12-24T03:00:00Z');
    const q = (change = {}, main = {}) => parseBalance({ ...account, ...main, weeklyResetAt: '2026-12-28', background: { ...bg, ...change } }, at);
    const id = q()!.backgroundId!;
    const weekly = Date.parse('2026-12-27T16:00:00Z');
    expect(hostedQuota(q(), id, true)).toMatchObject({ background: true, out: false, resetAt: null });
    expect(hostedQuota(q({ weeklyRemaining: 0 }), id, true)).toEqual({ background: true, out: true, period: 'weekly', resetAt: weekly });
    expect(hostedQuota(q({ dailyRemaining: 0 }), id, true)).toEqual({ background: true, out: true, period: 'daily', resetAt: Date.parse('2026-12-24T16:00:00Z') });
    // 同一个模型不带后台标签 / 别的模型带着后台标签:都扣 AI 额度
    expect(hostedQuota(q({ weeklyRemaining: 0 }), id, false)).toMatchObject({ background: false, out: false });
    expect(hostedQuota(q({ weeklyRemaining: 0 }), 'other', true)).toMatchObject({ background: false, out: false });
    // 「用完后改用 AI 额度继续」:两份都空才算用完
    expect(hostedQuota(q({ weeklyRemaining: 0, autoMain: true }), id, true)).toMatchObject({ out: false });
    expect(hostedQuota(q({ weeklyRemaining: 0, autoMain: true }, { dailyRemaining: 0 }), id, true)).toMatchObject({ out: true, resetAt: Date.parse('2026-12-24T16:00:00Z') });
    // 份额是 0:重置日过了也不会有,不报时刻;读不懂 = 不知道
    expect(hostedQuota(q({ weeklyLimit: 0, weeklyRemaining: 0 }), id, true)).toMatchObject({ out: true, resetAt: null });
    expect(hostedQuota(q({ dailyRemaining: undefined }), id, true)).toBeUndefined();
    expect(hostedQuota(undefined, id, true)).toBeUndefined();
  });
  it('stops at either threshold and requires both periods to have recovered', () => {
    for (const daily of [100, 10, 20])
      expect(restriction('background', guard, balance({ dailyRemaining: daily, weeklyRemaining: 20 }))).toBe(
        'background',
      );
    expect(restriction('background', guard, balance({ dailyRemaining: 20 }))).toBe('background');
    expect(restriction('background', guard, balance({ dailyRemaining: 20.1 }))).toBeUndefined();
    expect(restriction('background', guard, balance({ weeklyLimit: -1 }))).toBeUndefined();
    // A low background balance alone must not stop the independent main pool.
    expect(restriction('main', guard, balance({ dailyRemaining: 0 }))).toBeUndefined();
    for (const remaining of [0, 9, 10]) {
      expect(restriction('main', guard, balance({}, { dailyRemaining: remaining }))).toBe('main');
      expect(restriction('main', guard, balance({}, { weeklyRemaining: remaining }))).toBe('main');
    }
    expect(restriction('main', guard, balance({}, { weeklyRemaining: 10.1 }))).toBeUndefined();
  });
  it('honors authorized spillover, and missing balances only stop protected sources', async () => {
    expect(restriction('background', guard, balance({ autoMain: true }, { weeklyRemaining: 7 }))).toBe('main');
    expect(restriction('background', guard, balance({ autoMain: false }, { weeklyRemaining: 7 }))).toBeUndefined();
    expect(restriction('background', guard, balance({ dailyRemaining: null }))).toBe('unknown');
    expect(restriction('unknown', guard)).toBe('unknown');
    expect(restriction('unknown', { ...guard, background: 0, main: 0 })).toBeUndefined();
    expect(restriction('main', { ...guard, main: 0 }, balance({}, { weeklyRemaining: null }))).toBeUndefined();
    const s = initial();
    s.protection = guard;
    expect(sourceOf({ id: 'writer' }, balance())).toBe('background');
    expect(sourceOf({ id: 'chat' }, balance())).toBe('main');
    expect(sourceOf({ id: 'writer', [DIRECT_MARK]: true }, balance())).toBe('direct');
    expect(await allowed(s, 'direct', { [DIRECT_MARK]: true })).toBe(true);
  });
  it('shares a tick reading but reads again immediately before submission', async () => {
    let owner = 'a';
    const request = vi.fn()
      .mockResolvedValueOnce({ status: 200, json: { ...account, background: bg } })
      .mockResolvedValueOnce({ status: 200, json: { ...account, background: { ...bg, dailyRemaining: 20 } } });
    const stub = vi.spyOn(runtime, 'deps').mockReturnValue({
      brain: { cloud: { accountBinding: () => owner, request } },
    } as unknown as ReturnType<typeof runtime.deps>);
    try {
      const s = initial();
      s.protection = guard;
      const pass = admissionPass(new AbortController().signal);
      expect(await pass(s, 'a', { id: 'writer' })).toBe(true);
      expect(await pass(s, 'b', { id: 'writer' })).toBe(true);
      expect(request).toHaveBeenCalledTimes(1);
      expect(await pass(s, 'a', { id: 'writer' }, true)).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);
      owner = 'b';
      expect(await pass(s, 'a', { [DIRECT_MARK]: true }, true)).toBe(false);
    } finally {
      stub.mockRestore();
    }
  });
  it('isolates user calendar deliveries and never exempts a heartbeat or cache renewal', async () => {
    const calendar = { id: 'user', prompt: 'Send the requested summary', description: '' } as ScheduleEntry;
    const maintenance = { ...calendar, id: 'seed', prompt: LOADOUT_REVIEW_PROMPT };
    const unknown = { ...calendar, id: 'unknown', originRunId: 'unverified' };
    expect(await userCalendarEntries([maintenance, calendar, unknown], 'owner')).toEqual([calendar]);
    const s = initial();
    setProtection(s, { key: 'paused', value: true });
    const charge = (phase: string, scheduledOnly: boolean, n = 10) =>
      admitMuse(s, 50, 0, 1000, { billable: 0, gross: 0 }, n, 'id', phase, scheduledOnly);
    expect(charge('cycle', false)).toBeUndefined();
    expect(charge('keepalive', true)).toBeUndefined();
    expect(charge('cycle', true, 1001)).toBeUndefined();
    expect(charge('cycle', true)).toBeTruthy();
  });
  it('keeps individual pause, existing research, and enablement when the group resumes', () => {
    const s = initial();
    updatePreferences(s, 'aria', { enabled: true });
    const prev = structuredClone(s);
    setProtection(s, { key: 'paused', value: true, slug: 'aria' });
    setProtection(s, { key: 'paused', value: true });
    expect(choose(s, ['aria'], Date.now())).toHaveLength(0);
    expect(admitMuse(s, 50, 0, 1000, { billable: 0, gross: 0 }, 10, 'id', 'keepalive')).toBeUndefined();
    setProtection(s, { key: 'paused', value: false });
    expect(unchanged(prev, s, 'aria')).toBe(false);
    expect(s.profiles.aria).toEqual(prev.profiles.aria);
    expect(choose(s, ['aria'], Date.now())).toHaveLength(0);
    setProtection(s, { key: 'paused', value: false, slug: 'aria' });
    expect(choose(s, ['aria'], Date.now())).toHaveLength(1);
    setProtection(s, { key: 'main', value: 20 });
    expect(unchanged(prev, s, 'aria')).toBe(false);
    for (const value of [-1, 100, 20.1, NaN]) expect(() => setProtection(s, { key: 'main', value })).toThrow();
  });
  it('sets shared lane shares from the center without touching any member profile', () => {
    const s = initial();
    updatePreferences(s, 'aria', { enabled: true });
    const profiles = structuredClone(s.profiles);
    setProtection(s, { key: 'shares', life: 30, socialShare: 70 });
    expect([s.life, s.social]).toEqual([30, 70]);
    expect(s.profiles).toEqual(profiles);
    expect(s.protection).toBeUndefined();
    for (const [life, socialShare] of [[-1, 0], [0, 101], [1.5, 0], [NaN, 0], [31, 70]])
      expect(() => setProtection(s, { key: 'shares', life, socialShare })).toThrow();
    expect([s.life, s.social]).toEqual([30, 70]);
  });
  it('preserves opt outs across restart and refuses to overwrite unreadable policy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'super-policy-')),
      file = join(dir, 'policy.json');
    try {
      expect(state(undefined, file).protection).toBeUndefined();
      state((s) => setProtection(s, { key: 'main', value: 15 }), file);
      expect(state(undefined, file).protection).toEqual({ ...guard, main: 15, background: 0 });
      const bad = JSON.stringify({ ...initial(), protection: { ...guard, main: null } });
      writeFileSync(file, bad);
      expect(() => state((s) => setProtection(s, { key: 'main', value: 20 }), file)).toThrow();
      expect(readFileSync(file, 'utf8')).toBe(bad);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Muse 的 manage_automation:ask / agent 档只提规则卡,一条规则都不写;auto 档直接建并提醒它说一声。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  cards: [] as any[],
  pending: [] as any[],
  upserts: [] as any[],
  opts: [] as any[],
  existing: [] as any[],
}));

vi.mock('../src/services/museCards.js', () => ({
  postMuseCard: async (_u: string, c: any) => { h.cards.push(c); return { ok: true, id: 'c1' }; },
  listMuseCards: async () => h.pending,
}));
vi.mock('../src/services/museTriggers.js', async (orig) => ({
  ...(await orig<any>()),
  upsertTrigger: async (v: any, _id: string, o: any) => {
    h.upserts.push(v);
    h.opts.push(o);
    const trigger = { ...v, id: 'w-1' };
    h.existing = [trigger];
    return { ok: true, created: true, trigger };
  },
  loadTriggers: async () => h.existing,
}));

vi.mock('../src/agents/agentRegistry.js', async (orig) => ({ ...(await orig<any>()), getAgent: async () => ({ slug: 'default' }) }));

import { manageAutomationProvider } from '../src/tools/builtin/manageAutomation.js';

const tool = manageAutomationProvider.tools()[0];
const ask = { muse: true, approvalMode: 'auto-edit', cwd: '/tmp', userId: 'u' } as any;
const auto = { ...ask, approvalMode: 'full-auto' };
const run = (a: Record<string, unknown>, ctx: any = ask): Promise<string> => tool.execute(a, ctx) as Promise<string>;
const remind = { action: 'set', desc: 'stretch', cond_type: 'computer.app_opened', params: { app: 'Figma' }, actions: [{ type: 'remind', title: 'stretch' }] };

beforeEach(() => { h.cards.length = 0; h.pending = []; h.upserts.length = 0; h.opts.length = 0; h.existing = []; });

describe('ask / agent 档', () => {
  it('提醒规则 = 只发卡,不写规则;卡上带校验过的规则和入参', async () => {
    expect(await run(remind)).toMatch(/^Proposed\./);
    expect(h.upserts).toHaveLength(0);
    expect(h.cards[0].kind).toBe('rule');
    expect(h.cards[0].payload.rule.cond).toEqual({ type: 'computer.app_opened', params: { app: 'Figma' } });
    expect(h.cards[0].payload.input).toMatchObject({ cond_type: 'computer.app_opened', cooldown_hours: 2 });
    expect(h.cards[0].payload.input.action).toBeUndefined();
  });

  it('叫醒自己:电脑上 / 日历可以提,时间类是自激回路', async () => {
    expect(await run({ action: 'set', desc: 'w', cond_type: 'computer.returned', params: { minutes: 30 }, prompt: 'catch up' })).toMatch(/^Proposed\./);
    expect(await run({ action: 'set', desc: 'w', cond_type: 'every', interval: '2h', prompt: 'x' })).toMatch(/self-trigger loop/);
    expect(h.cards).toHaveLength(1);
  });

  it('只许提醒 / 通知 / 叫醒自己:别的动作、改已有规则、删规则都拒', async () => {
    const outs = [
      await run({ ...remind, actions: [{ type: 'agent_run', agentSlug: 'default', prompt: 'x' }] }),
      await run({ ...remind, id: 'w-1' }),
      await run({ action: 'remove', id: 'w-1' }),
    ];
    for (const o of outs) expect(o).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
    expect(h.upserts).toHaveLength(0);
  });

  it('卡上只写得下一步:带两个动作的不提', async () => {
    const out = await run({ ...remind, actions: [{ type: 'remind', title: 'a' }, { type: 'notify', title: 'b' }] });
    expect(out).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
  });

  it('建卡时的目录随卡存', async () => {
    await run(remind, { ...ask, cwd: '/proj' });
    expect(h.cards[0].payload.cwd).toBe('/proj');
  });

  it('list 照常;已有三张待回的规则卡就不再提', async () => {
    expect(await run({ action: 'list' })).not.toMatch(/^Error/);
    h.pending = [{ kind: 'rule' }, { kind: 'rule' }, { kind: 'rule' }, { kind: 'plugin' }];
    expect(await run(remind)).toMatch(/already waiting/);
    expect(h.cards).toHaveLength(0);
  });
});

describe('auto 档', () => {
  it('直接建,不发卡,工具结果让它在私聊说一声', async () => {
    const out = await run(remind, auto);
    expect(out).toMatch(/^Created automation/);
    expect(out).toContain('message_user');
    expect(h.upserts).toHaveLength(1);
    expect(h.cards).toHaveLength(0);
  });

  it('自己建的规则会跑 Agent、调工具或写表:缺省先观察,工具结果说明白', async () => {
    const out = await run({ action: 'set', desc: 'd', cond_type: 'daily_at', time: '09:00', actions: [{ type: 'agent_run', agentSlug: 'default', prompt: 'x' }] }, auto);
    expect(out).toContain('observing');
    expect(h.upserts[0].observe).toBe(true);
    expect(h.opts[0]).toMatchObject({ observeBy: 'muse' });
  });

  it('传 observe:false 也不能跳过观察;观察中的规则工具转不了启用', async () => {
    const agent = [{ type: 'agent_run', agentSlug: 'default', prompt: 'x' }];
    await run({ action: 'set', desc: 'd', cond_type: 'daily_at', time: '09:00', actions: agent, observe: false }, auto);
    expect(h.upserts[0].observe).toBe(true);
    h.upserts.length = 0;
    h.existing = [{ id: 'w-1', observe: true, enabled: true, cond: { type: 'daily_at', time: '09:00' } }];
    const off = await run({ action: 'set', id: 'w-1', desc: 'd', cond_type: 'daily_at', time: '09:00', actions: agent, observe: false }, auto);
    const once = await run({ action: 'set', id: 'w-1', desc: 'd', cond_type: 'at', datetime: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 16).replace('T', ' '), actions: agent }, auto);
    expect(off).toMatch(/only the user/);
    expect(once).toMatch(/only the user/);
    expect(h.upserts).toHaveLength(0);
  });

  it('只发提醒、一次性规则、改已有规则:不缺省观察', async () => {
    const agent = [{ type: 'agent_run', agentSlug: 'default', prompt: 'x' }];
    await run(remind, auto);
    await run({ action: 'set', desc: 'd', cond_type: 'at', datetime: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 16).replace('T', ' '), actions: agent }, auto);
    await run({ action: 'set', id: 'w-1', desc: 'd', cond_type: 'daily_at', time: '09:00', actions: agent }, auto);
    expect(h.upserts.map((v) => v.observe)).toEqual([undefined, undefined, undefined]);
  });
});

it('shows the actual next trigger only for enabled executable rules, with no delivery claim', async () => {
  const ctx = { ...auto, muse: false, timeZone: 'Asia/Tokyo' };
  const args = { action: 'set', desc: 'wake up', cond_type: 'daily_at', time: '09:15@Europe/London', actions: [{ type: 'notify', title: 'hello' }] };
  const answer = await run(args, ctx);
  expect(answer).toContain('Next due');
  expect(answer).toContain('09:15 Europe/London');
  expect(answer).toContain('Execution and delivery are unverified');
  expect(await run({ ...args, enabled: false }, ctx)).not.toContain('Next due');
  expect(await run({ ...args, actions: [{ type: 'agent_run', agentSlug: 'default', prompt: 'do it' }] }, auto)).not.toContain('Next due');
  const current = h.existing[0];
  await run({ ...args, id: current.id }, ctx);
  expect(h.opts.at(-1).expectedRev).toMatch(/^[0-9a-f]{16}$/);
});

it('reports only a slot the real clock evaluator accepts, including weekend and overnight gates', async () => {
  const { evaluateTriggers } = await import('../src/services/museTriggers.js');
  vi.useFakeTimers();
  try {
    const saturday = new Date(2026, 11, 12, 8);
    vi.setSystemTime(saturday);
    const rule = { id: 'w-day', enabled: true, desc: 'weekly', createdAt: new Date(2026, 11, 1).toISOString(),
      cooldownHours: 0, lastFiredAt: null, cond: { type: 'daily_at', time: '09:00' } };
    const check = async (only: any, expected: Date, extra = {}) => {
      h.existing = [{ ...rule, only, ...extra }];
      const result = await run({ action: 'list' });
      expect(result).toContain(expected.toISOString());
      expect(await evaluateTriggers(h.existing, { now: expected })).toHaveLength(1);
    };
    await check({ weekdays: [1, 2, 3, 4, 5] }, new Date(2026, 11, 14, 9));
    await check({ hours: { start: 11, end: 14 } }, new Date(2026, 11, 12, 11));
    await check({ hours: { start: 22, end: 6 } }, new Date(2026, 11, 12, 22));
    await check({}, new Date(2026, 11, 13, 9), { maxPerDay: 1, firedDay: { day: '2026-12-12', n: 1 } });
    await check({ weekdays: [1], hours: { start: 10, end: 11 } }, new Date(2026, 11, 14, 10), {
      cond: { type: 'at', datetime: '2026-12-12T12:00' },
    });
    h.existing = [{ ...rule, only: { hours: { start: 6, end: 8 } } }];
    expect(await run({ action: 'list' })).not.toContain('Next due');
  } finally { vi.useRealTimers(); }
});

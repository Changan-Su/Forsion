/** 卜算子与其他本机主 Agent 提议设置，只能出卡。 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ owner: 'a'.repeat(64), cards: [] as any[], muse: {} as any }));
vi.mock('../../seams/runtime.js', () => ({ deps: () => ({ brain: { amadeus: { accountNamespace: () => h.owner } } }) }));
vi.mock('../../services/specialAgentsConfig.js', () => ({ loadSpecialAgentsConfig: () => ({ muse: h.muse }) }));
vi.mock('../../agents/agentRegistry.js', () => ({ MUSE_AGENT_SLUG: 'muse' }));
vi.mock('../../services/museCards.js', async () => {
  const fields = ['heartbeatMinutes', 'activeHours', 'notify', 'maxDmPerDay'];
  return {
    postMuseCard: async (_u: string, c: any) => { h.cards.push(c); return { ok: true }; },
    pickMuseSettings: (cur: any, w: any) => {
      const changes = fields.filter((f) => f in w && JSON.stringify(w[f]) !== JSON.stringify(cur[f])).map((field) => ({ field, from: cur[field], to: w[field] }));
      return { changes, patch: Object.fromEntries(changes.map((c) => [c.field, c.to])) };
    },
  };
});

import { museSettingsProvider } from './museSettings.js';

const tool = (museSettingsProvider.tools() as any[])[0];
const run = (args: any) => tool.execute(args, { userId: 'u', agentSlug: 'muse' });
const profile = { capabilities: { hostExec: true } };

beforeEach(() => { h.cards.length = 0; h.muse = { heartbeatMinutes: 120, activeHours: null, notify: 'immediate', maxDmPerDay: 0 }; });

describe('propose_muse_settings', () => {
  it('只给 Muse,子代理没有', () => {
    expect(tool.isEnabledFor(profile, { agentSlug: 'muse' })).toBe(true);
    expect(tool.isEnabledFor(profile, { agentSlug: 'xyra' })).toBe(false);
    expect(tool.isEnabledFor(profile, { agentSlug: 'muse', subAgentDepth: 1 })).toBe(false);
    expect(tool.isEnabledFor({ capabilities: {} }, { agentSlug: 'muse' })).toBe(false);
  });
  it('出一张卡,旧值 → 新值,不写配置', async () => {
    expect(await run({ active_hours: { start: 9, end: 23 } })).toMatch(/Nothing changes until they tap/);
    expect(h.cards[0]).toMatchObject({ kind: 'settings', uncapped: true });
    expect(h.cards[0].payload.changes).toEqual([{ field: 'activeHours', from: null, to: { start: 9, end: 23 } }]);
    expect(h.muse.activeHours).toBeNull();
  });
  it.each([['mode'], ['granted_folders'], ['max_iterations_per_cycle']])('%s 不能经卡片改', async (k) => {
    expect(await run({ [k]: 'auto', notify: 'digest' })).toMatch(/Use propose_muse_config/);
    expect(h.cards).toEqual([]);
  });
  it('值已经是这样:不出卡', async () => {
    expect(await run({ heartbeat_minutes: 120 })).toMatch(/nothing to change/);
    expect(h.cards).toEqual([]);
  });
  it.each([[{ heartbeat_minutes: -5 }], [{ max_messages_per_day: 99 }], [{ notify: 'loud' }], [{ active_hours: { start: 9, end: 9 } }], [{ active_hours: { start: 25, end: 3 } }]])('超范围拒绝:%j', async (a) => {
    expect(await run(a)).toMatch(/out of range/);
    expect(h.cards).toEqual([]);
  });
  it('all_day 把作息改回全天', async () => {
    h.muse.activeHours = { start: 9, end: 21 };
    await run({ all_day: true });
    expect(h.cards[0].payload.patch).toEqual({ activeHours: null });
  });
});

describe('propose_muse_cloud', () => {
  const cloud = (museSettingsProvider.tools() as any[])[1];
  const ctx = { userId: 'u', agentSlug: 'xyra', runOrigin: 'local' };
  it.each(['xyra', 'muse', 'coder'])('only proposes the requested fields for %s', async agentSlug => {
    const local = { ...ctx, agentSlug };
    expect(cloud.isEnabledFor(profile, local)).toBe(true);
    await cloud.execute({ heartbeat_mode: 'cloud' }, local);
    expect(h.cards[0].payload.changes).toEqual([{ field: 'heartbeatMode', from: 120, to: 'cloud' }]);
    expect(h.cards[0].payload.cloudProposal.source).toBe(agentSlug);
    expect(h.muse.heartbeatMode).toBeUndefined();
  });
  it.each([{ runOrigin: undefined }, { inDiscussion: true }, { planMode: true }, { subAgentDepth: 1 }, { remote: {} }, { standIn: {} }, { runOrigin: 'channel' }, { runOrigin: 'unattended' }, { automationOrigin: 'job' }])('rejects %j', async extra => {
    expect(cloud.isEnabledFor(profile, { ...ctx, ...extra })).toBe(false);
    expect(await cloud.execute({ heartbeat_mode: 'cloud' }, { ...ctx, ...extra })).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
  });
  it('keeps the previous account and cloud heartbeat out of unrelated proposals', async () => {
    Object.assign(h.muse, { heartbeatMode: 'cloud', heartbeatOwner: 'b'.repeat(64), cacheMode: 'cloud' });
    expect(await cloud.execute({ cache_mode: 'off' }, ctx)).toMatch(/^Error/);
    expect(await run({ heartbeat_minutes: 60 })).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
    h.muse.heartbeatOwner = h.owner;
    await cloud.execute({ cache_mode: 'off' }, ctx);
    expect(h.cards[0].payload.changes).toEqual([{ field: 'cacheMode', from: 'cloud', to: 'off' }]);
  });
  it('requires a manual mode and interval together and never treats a number as off', async () => {
    for (const args of [{ manual_minutes: 1 }, { cache_mode: 'off', manual_minutes: 1 },
      { cache_mode: 'manual', manual_minutes: 0 }, { cache_mode: 'manual', manual_minutes: 20, heartbeat_mode: 'cloud' }])
      expect(await cloud.execute(args, ctx)).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
    expect(await cloud.execute({ cache_mode: 'manual', manual_minutes: 25 }, ctx)).toContain('25 minutes');
    expect(h.cards[0].payload.configProposal).toMatchObject({ source: 'xyra', key: 'cacheKeepaliveMinutes', value: 25 });
  });
  it('cannot silently switch the heartbeat, set manual rates, or grant permissions', async () => {
    expect(cloud.isEnabledFor({ capabilities: {} }, ctx)).toBe(false);
    for (const input of [{ cache_mode: 'cloud' }, { cache_mode: 'manual' }, { heartbeat_mode: 'cloud', mode: 'auto' },
      { cache_mode: 'cloud', heartbeat_minutes: 30 }, { heartbeat_mode: 'cloud', allowedFolders: ['/'] }])
      expect(await cloud.execute(input, ctx)).toMatch(/^Error/);
    h.owner = '';
    try { expect(await cloud.execute({ heartbeat_mode: 'cloud' }, ctx)).toMatch(/Sign in/); }
    finally { h.owner = 'a'.repeat(64); }
    expect(h.cards).toHaveLength(0);
  });
});

describe('propose_muse_routine', () => {
  const routine = (museSettingsProvider.tools() as any[]).find(t => t.name === 'propose_muse_routine');
  const ctx = { userId: 'u', agentSlug: 'aria', runOrigin: 'local' };
  it.each(['aria', 'xyra', 'custom'])('attributes an overnight proposal to %s without changing any preference', async agentSlug => {
    const local = { ...ctx, agentSlug };
    expect(routine.isEnabledFor(profile, local)).toBe(true);
    const before = structuredClone(h.muse);
    await routine.execute({ heartbeat_minutes: 60, active_hours: { start: 22, end: 6 }, notify: 'digest' }, local);
    expect(h.muse).toEqual(before);
    expect(h.cards).toHaveLength(1);
    expect(h.cards[0].payload.routineProposal.source).toBe(agentSlug);
    expect(h.cards[0].payload.changes).toEqual([
      { field: 'heartbeatMinutes', from: 120, to: 60 },
      { field: 'activeHours', from: null, to: { start: 22, end: 6 } },
      { field: 'notify', from: 'immediate', to: 'digest' },
    ]);
  });
  it.each([{ runOrigin: undefined }, { runOrigin: 'remote' }, { runOrigin: 'unattended' }, { runOrigin: 'channel' },
    { agentSlug: 'muse' }, { agentSlug: '' }, { subAgentDepth: 1 }, { remote: {} }, { standIn: {} },
    { automationOrigin: 'job' }, { inDiscussion: true }, { planMode: true }])('excludes %j', async extra => {
    const origin = { ...ctx, ...extra };
    expect(routine.isEnabledFor(profile, origin)).toBe(false);
    expect(await routine.execute({ notify: 'digest' }, origin)).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
  });
  it('rejects permissions and invalid routine choices', async () => {
    expect(routine.isEnabledFor({ capabilities: {} }, ctx)).toBe(false);
    expect(await tool.execute({ max_messages_per_day: 1 }, ctx)).toMatch(/^Error/);
    for (const input of [{ max_messages_per_day: 25 }, { max_messages_per_day: -1 }, { max_messages_per_day: 0.1 }, { mode: 'auto' }, { allowedFolders: [] }, { cache_mode: 'off' },
      { heartbeat_minutes: -1 }, { heartbeat_minutes: 1.5 }, { heartbeat_minutes: 10081 }, { active_hours: { start: 0, end: 24 } },
      { active_hours: { start: 10, end: 10 } }, { active_hours: { start: 2, end: 6, mode: 'auto' } },
      { all_day: true, active_hours: { start: 2, end: 6 } }, { notify: 'loud' }, { all_day: 'true' }])
      expect(await routine.execute({ notify: 'digest', ...input }, ctx)).toMatch(/^Error/);
    expect(await routine.execute({ heartbeat_minutes: 120, all_day: true }, ctx)).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
  });
  it('shows when fixed mode replaces cloud control and supports all-day hours', async () => {
    Object.assign(h.muse, { heartbeatMode: 'cloud', heartbeatOwner: h.owner, activeHours: { start: 8, end: 22 } });
    expect(await routine.execute({ heartbeat_minutes: 60, all_day: true }, ctx)).toMatch(/confirm/);
    expect(h.cards.shift().payload.changes[0]).toEqual({ field: 'heartbeatMinutes', from: 'cloud', to: 60 });
    await routine.execute({ all_day: true }, ctx);
    expect(h.cards[0].payload.changes).toEqual([{ field: 'activeHours', from: { start: 8, end: 22 }, to: null }]);
  });
});


describe('local Muse settings parity', () => {
  const config = (museSettingsProvider.tools() as any[]).find(t => t.name === 'propose_muse_config');
  const ctx = { agentSlug: 'aria', userId: 'u', runOrigin: 'local' };
  it.each(['muse', 'aria', 'custom'])('offers off and daily unlimited for %s without applying', async agentSlug => {
    const local = { ...ctx, agentSlug };
    const settings = (museSettingsProvider.tools() as any[]).find(t => t.name === (agentSlug === 'muse' ? 'propose_muse_settings' : 'propose_muse_routine'));
    Object.assign(h.muse, { maxDmPerDay: 4, mode: 'ask', allowedFolders: [] });
    expect(settings.isEnabledFor(profile, local)).toBe(true);
    await settings.execute({ heartbeat_minutes: 0, max_messages_per_day: 0 }, local);
    expect(h.cards[0].payload.changes).toEqual([{ field: 'heartbeatMinutes', from: 120, to: 0 }, { field: 'maxDmPerDay', from: 4, to: 0 }]);
    expect(config.isEnabledFor(profile, local)).toBe(true);
    await config.execute({ mode: 'auto' }, local);
    expect(h.cards[1].payload.configProposal).toMatchObject({ source: agentSlug, key: 'mode', value: 'auto' });
    expect(h.muse).toMatchObject({ maxDmPerDay: 4, heartbeatMinutes: 120, mode: 'ask' });
  });
  it.each([{ remote: {} }, { subAgentDepth: 1 }, { runOrigin: 'unattended' }, { runOrigin: 'channel' }, { standIn: {} },
    { inDiscussion: true }, { automationOrigin: 'job' }, { planMode: true }, { runOrigin: undefined }])('rejects %j even at execution', async extra => {
    const origin = { ...ctx, ...extra };
    expect(config.isEnabledFor(profile, origin)).toBe(false);
    expect(await config.execute({ mode: 'auto' }, origin)).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
  });
  it('names every activity permission that enabling Muse switches on, even with nothing stored yet', async () => {
    Object.assign(h.muse, { enabled: false, mode: 'ask', modelId: '', allowedFolders: [] });
    await config.execute({ enabled: true }, ctx);
    expect(h.cards[0].payload.configProposal).toMatchObject({ key: 'enabled', activates: true });
    expect(h.cards[0].payload.changes).toEqual([
      { field: 'enabled', from: false, to: true },
      ...['social', 'share', 'autoShare'].map(field => ({ field, from: false, to: true })),
    ]);
  });
  it('never blindly applies a generic patch', async () => {
    expect(config.isEnabledFor({ capabilities: {} }, ctx)).toBe(false);
    for (const invalid of [{ mode: 'auto', enabled: true }, { mode: 'full' }, { maxTokensPerWindow: -1 }, { allowedFolders: ['/'] },
      { addFolder: '../' }, { maxDmPerDay: 1 }, { heartbeatOwner: h.owner }, { heartbeatFirstRun: true }, { inboxAutoRead: ['approval'] },
      { cacheKeepaliveMinutes: 1 }, { cacheKeepaliveMinutes: 10081 }, { chatStarters: 'true' }, { project: '/tmp' }, { read: true }, { share: 1 }])
      expect(await config.execute(invalid, ctx)).toMatch(/^Error/);
    expect(h.cards).toHaveLength(0);
  });
});

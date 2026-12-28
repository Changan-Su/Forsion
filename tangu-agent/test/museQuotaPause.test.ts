/**
 * 后台模型的订阅额度用完:停住、说一声、到点补上(services/museQuota.ts)。
 * 真 SQLite(内存)+ 真巡检 + 假时钟;模型那一步用 enqueueRun 桩,run 的终态由 finish() 写。
 *
 * 钉住的不变量:
 *   - 被挡下的规则和日程不标成处理过;标成「没补」的一定写进信里。
 *   - 只有「额度用完且一个工具都没调用」的轮次退回未处理;动过工具的、别的失败都不重做。
 *   - 状态读不出 = 不知道,照常起跑;重启后还认得同一次停摆和同一封信。
 *   - 退回时以用户在这期间的改动为准。
 * 跑:cd Forsion-Genesis/tangu-agent && npx vitest run test/museQuotaPause.test.ts
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';

const cfg = vi.hoisted(() => ({
  modelId: 'codex/gpt-6-luna', heartbeatMinutes: 120, relay: {} as Record<string, unknown>,
  /** 卜算子开没开;follow = 没指定模型的自动化落到的后台模型;account = 云端余额接口回的那份(null = 读不到)。 */
  enabled: true, follow: 'codex/gpt-6-luna', account: null as Record<string, any> | null, fallbackOn: true, memory: {} as Record<string, unknown>,
  launched: [] as string[], forwarded: [] as unknown[],
}));
vi.mock('../src/services/agentLoop.js', async (orig) => ({
  ...(await orig<typeof import('../src/services/agentLoop.js')>()),
  enqueueRun: (_sid: string, runId: string) => { cfg.launched.push(runId); },
}));
vi.mock('../src/channels/forward.js', () => ({ forwardInboxToChannels: (m: unknown) => { cfg.forwarded.push(m); } }));
vi.mock('../src/core/config.js', async (orig) => {
  const real = await orig<typeof import('../src/core/config.js')>();
  return { ...real, getRawSection: (k: string) => (k === 'models' ? cfg.relay : real.getRawSection(k as never)) };
});
vi.mock('../src/services/specialAgentsConfig.js', async (orig) => {
  const real = await orig<typeof import('../src/services/specialAgentsConfig.js')>();
  const base = real.SPECIAL_AGENTS_DEFAULTS;
  return {
    ...real, resolveBackgroundModelId: async (id: string) => id || cfg.follow, memoryUpkeepModelId: async () => cfg.modelId, chatModelFallbackOn: () => cfg.fallbackOn,
    loadSpecialAgentsConfig: () => ({ ...base, memory: { ...base.memory, ...cfg.memory }, muse: { ...base.muse, enabled: cfg.enabled, modelId: cfg.modelId, activeHours: null,
      heartbeatMinutes: cfg.heartbeatMinutes, heartbeatMode: 'fixed', heartbeatFirstRun: false, notify: 'off', cacheKeepalive: false, maxRestartsPerWindow: 500, maxTokensPerWindow: 0 } }),
  };
});

const realRead = fsp.readFile.bind(fsp);
const home = mkdtempSync(join(tmpdir(), 'muse-quota-'));
const user = 'local';
const T0 = Date.parse('2026-12-21T21:00:00Z');
const H = 3_600_000;
const M = 60_000;
const at = (iso: string): number => Date.parse(iso);
const RESET = at('2026-12-26T22:03:41.000Z');
const limit = (reset?: number): string => `The usage limit has been reached${reset ? ` (resets in ~10 min, at ${new Date(reset).toISOString()})` : ''}`;

let db: ReturnType<typeof createSqliteHost>['db'];
let mods: {
  muse: typeof import('../src/services/muse.js');
  trig: typeof import('../src/services/museTriggers.js');
  sched: typeof import('../src/services/agentSchedule.js');
};
const load = async (): Promise<void> => {
  mods = {
    muse: await import('../src/services/muse.js'),
    trig: await import('../src/services/museTriggers.js'),
    sched: await import('../src/services/agentSchedule.js'),
  };
};
/** 起周期时存 muse-state.json 不等写完;排到它后面等一下,否则迟到的写会落进下一条用例,下一条就以为刚跑过、不起周期。 */
const stateWritten = async (): Promise<void> => (await import('../src/services/museState.js')).patchMuseState({});
/** 引擎重启:进程内状态全丢,只剩盘上的。 */
const restart = async (): Promise<void> => {
  await stateWritten();
  vi.resetModules();
  const rt = await import('../src/seams/runtime.js');
  rt.configureTangu({ host, brain: brain as never, billing: {} as never, profile });
  await load();
};
let host: ReturnType<typeof createSqliteHost>['host'];
const brain = { cloud: { request: async () => (cfg.account ? { status: 200, json: cfg.account } : { status: 503, json: null }) } };
const profile = createTanguProfile({ sandboxMode: 'none' });

beforeAll(async () => {
  vi.stubEnv('TANGU_HOME', home);
  vi.stubEnv('TANGU_USER_ID', user);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  mkdirSync(join(home, 'agents', 'muse', 'Library'), { recursive: true });
  writeFileSync(join(home, 'agents', 'muse', 'config.toml'), 'name = "Muse"\n');
  writeFileSync(join(home, 'agents', 'muse', '.seeded-loadout-review-v1'), 'test');
  const local = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: user });
  ({ db, host } = local);
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: brain as never, billing: {} as never, profile });
  await runMigration();
});
afterAll(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
beforeEach(async () => {
  await stateWritten();
  for (const t of ['agent_runs', 'agent_run_events', 'agent_steps', 'chat_sessions', 'chat_messages', 'inbox_messages', 'automation_executions', 'muse_cards']) db.exec(`DELETE FROM ${t}`);
  try { db.exec('DELETE FROM muse_quota_pauses'); } catch { /* 没有这张表 = 还没实现 */ }
  rmSync(join(home, 'muse-state.json'), { force: true });
  rmSync(join(home, 'agents', 'muse', 'triggers.json'), { force: true });
  rmSync(join(home, 'agents', 'muse', 'CALENDAR.db'), { force: true });
  Object.assign(cfg, { modelId: 'codex/gpt-6-luna', heartbeatMinutes: 120, relay: {}, launched: [], forwarded: [], enabled: true, follow: 'codex/gpt-6-luna', account: null, fallbackOn: true, memory: {} });
  vi.setSystemTime(T0);
  await restart();
});

const tick = (ms?: number): Promise<void> => {
  if (ms) vi.setSystemTime(ms);
  mods.muse.__museAliveBeatForTests(Date.now()); // 假时钟一跳几天不算「刚睡醒」
  return mods.muse.__museTickForTests();
};
/** 睡醒稳定期挡一分钟:跳时间后先让它过去。 */
const awakeUntil = (ms: number): void => {
  for (let t = ms - 2 * M; t <= ms; t += 10_000) mods.muse.__museAliveBeatForTests(t);
  vi.setSystemTime(ms);
};
const go = async (ms: number): Promise<void> => { awakeUntil(ms); await tick(ms); };
const sql = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const lastRun = (): string => cfg.launched[cfg.launched.length - 1];
const finish = async (status: string, error: string | null = null, opts: { tool?: boolean; relayedTo?: string } = {}): Promise<void> => {
  const id = lastRun();
  if (opts.tool) await query("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 1, 'tool_call', '{}')", [id]);
  if (opts.relayedTo) await query("INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 2, 'status', ?)", [id, JSON.stringify({ phase: 'model_fallback', reason: 'quota', to: opts.relayedTo })]);
  await query('UPDATE agent_runs SET status = ?, error = ?, updated_at = ? WHERE id = ?', [status, error, sql(Date.now()), id]);
};
const stampCreated = async (): Promise<void> => { await query('UPDATE agent_runs SET created_at = ? WHERE id = ?', [sql(Date.now()), lastRun()]); };
/** 起一轮、让它撞上额度、再巡检一次(= run 终态催的那次)。 */
const hitQuota = async (reset: number | undefined, opts: { tool?: boolean } = {}): Promise<void> => {
  await stampCreated();
  await finish('failed', limit(reset), opts);
  await tick();
};
const succeed = async (opts: { relayedTo?: string } = {}): Promise<void> => {
  await stampCreated();
  await finish('done', null, opts);
  await tick();
};
const inputOf = async (id = lastRun()): Promise<any> => JSON.parse((await query<any[]>('SELECT input FROM agent_runs WHERE id = ?', [id]))[0].input);
const letters = (): Promise<any[]> => query<any[]>("SELECT * FROM inbox_messages WHERE sender_id = 'muse' ORDER BY created_at");
const pause = async () => (await mods.muse.museStatus()).quotaPause;

const rule = (id: string, cond: any, extra: Record<string, unknown> = {}): any =>
  ({ id, desc: `rule ${id}`, cond, cooldownHours: 0, lastFiredAt: null, enabled: true, createdAt: new Date(T0 - 40 * 24 * H).toISOString(), ...extra });
const rules = (...list: any[]): Promise<void> => mods.trig.saveTriggers(list);
const ruleById = async (id: string): Promise<any> => (await mods.trig.loadTriggers()).find((t) => t.id === id);
const entry = async (name: string, date: string, repeat = ''): Promise<void> => {
  const { manageScheduleProvider } = await import('../src/tools/builtin/manageSchedule.js');
  const out = String(await manageScheduleProvider.tools()[0].execute({ action: 'set', auto: true, name, date: `${date}@UTC`, ...(repeat ? { repeat } : {}), prompt: `Do ${name}` },
    { userId: user, appId: 'tangu', agentSlug: 'muse', timeZone: 'UTC', runId: 'setup', profile, execMode: 'host' } as never));
  if (/^Error/.test(out)) throw new Error(out);
};
const entryByName = async (name: string): Promise<any> => mods.sched.entriesOf((await mods.sched.loadSchedule('muse'))!).find((e) => e.name === name);
const weekly = (): Promise<void> => entry('Weekly review', '2026-12-21T21:00', '7d');

it('停住:撞上额度后不起新轮;那一轮带的规则和日程退回未处理;到点合成一轮补上', async () => {
  await weekly();
  await rules(rule('once', { type: 'at', datetime: '2026-12-21T20:58', timeZone: 'UTC' }));
  await tick();
  expect(cfg.launched).toHaveLength(1);
  expect((await entryByName('Weekly review')).lastRun).not.toBe('');
  expect(await ruleById('once')).toMatchObject({ enabled: false });

  await hitQuota(RESET);
  expect((await entryByName('Weekly review')).lastRun).toBe('');
  expect(await ruleById('once')).toMatchObject({ enabled: true, lastFiredAt: null });
  for (let t = T0 + 2 * H; t < RESET; t += 9 * H) await go(t);
  expect(cfg.launched).toHaveLength(1);
  expect((await entryByName('Weekly review')).lastRun).toBe('');
  expect(await pause()).toMatchObject({ chatgpt: true, resetAt: RESET, startedAt: T0 });
  expect((await pause())!.owed.map((o: any) => o.name).sort()).toEqual(['Weekly review', 'rule once']);

  await go(RESET + 30_000);
  expect(cfg.launched).toHaveLength(2);
  const input = await inputOf();
  expect(input.museTrigger).toBe('catchup');
  expect(input.scheduleOccurrences).toHaveLength(1);
  expect(input.scheduleOccurrences[0].dueAt).toBe('2026-12-21T21:00:00.000Z');
  expect(input.ephemeralHint).toContain('Do Weekly review');
  expect(input.ephemeralHint).not.toContain('[Watch triggers fired'); // 五天前的一次性提醒:过时,不交给它做
  await succeed();
  expect(await ruleById('once')).toMatchObject({ enabled: false }); // 没补 = 标成已处理
  expect(await pause()).toBeNull();
  await go(RESET + 30 * M);
  expect(cfg.launched).toHaveLength(2); // 例行心跳没到点,欠的已清
});

it('信:停下时只有一封、不转发、带停摆编号;恢复后原信改写成结果,有没补的重新变未读', async () => {
  await weekly();
  await rules(rule('once', { type: 'at', datetime: '2026-12-21T20:58', timeZone: 'UTC' }));
  await tick();
  await hitQuota(RESET);
  const [first, ...rest] = await letters();
  expect(rest).toHaveLength(0);
  expect(first.title).toBe('后台停下了：ChatGPT 额度用完');
  expect(first.title_en).toBe('Background runs paused: ChatGPT quota used up');
  expect(first.body_en).toMatch(/^Your ChatGPT quota ran out on /);
  expect(first.body_en).toContain('Paused: Muse. It picks up by itself then.');
  expect(first.body).toContain('停着的：卜算子。到点会自己接着跑。');
  expect(JSON.parse(first.thread)).toEqual({ kind: 'quota-pause', pauseId: (await pause())!.id });
  expect(cfg.forwarded).toHaveLength(0);
  await query('UPDATE inbox_messages SET read_at = ? WHERE id = ?', [sql(Date.now()), first.id]);
  for (const h of [2, 30, 90]) await go(T0 + h * H);
  expect(await letters()).toHaveLength(1);
  await go(RESET + 30_000);
  await succeed();
  const [done, ...more] = await letters();
  expect(more).toHaveLength(0);
  expect(done.id).toBe(first.id);
  expect(done.title).toBe('后台已恢复：ChatGPT 额度回来了');
  expect(done.body).toContain('补上 1 件：Weekly review');
  expect(done.body).toContain('没补 1 件，已经过时：');
  expect(done.body).toContain('rule once');
  expect(done.read_at).toBeNull();
  expect(done.created_at > first.created_at || done.created_at === sql(Date.now())).toBe(true);
});

it('全补上了:原信改写,已读状态不动,不排到最前', async () => {
  await weekly();
  await tick();
  await hitQuota(RESET);
  const [first] = await letters();
  const readAt = sql(Date.now());
  await query('UPDATE inbox_messages SET read_at = ? WHERE id = ?', [readAt, first.id]);
  await go(RESET + 30_000);
  await succeed();
  const [done] = await letters();
  expect(done).toMatchObject({ title: '后台已恢复：ChatGPT 额度回来了', read_at: readAt, created_at: first.created_at });
});

it.each([['deleted_at'], ['archived_at']])('用户已经处理掉的信(%s):不恢复、不改写、不重发', async (col) => {
  await rules(rule('once', { type: 'at', datetime: '2026-12-21T20:58', timeZone: 'UTC' }));
  await tick();
  await hitQuota(RESET);
  const [first] = await letters();
  await query(`UPDATE inbox_messages SET ${col} = ? WHERE id = ?`, [sql(Date.now()), first.id]);
  await go(RESET + 30_000);
  await succeed();
  const rows = await letters();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ title: first.title, read_at: null });
  expect(rows[0][col]).not.toBeNull();
});

it('已经动过工具的那一轮不退回、不重做,结果里列为做到一半', async () => {
  await weekly();
  await rules(rule('once', { type: 'at', datetime: '2026-12-21T20:58', timeZone: 'UTC' }));
  await tick();
  await hitQuota(RESET, { tool: true });
  expect((await entryByName('Weekly review')).lastRun).not.toBe('');
  expect(await ruleById('once')).toMatchObject({ enabled: false });
  await go(RESET + 30_000);
  const input = await inputOf();
  expect(input.scheduleOccurrences).toBeUndefined();
  expect(input.ephemeralHint).not.toContain('[Watch triggers fired');
  await succeed();
  expect((await letters())[0].body).toMatch(/做到一半 2 件/);
});

it('查不出那一轮动没动过工具 → 不退回', async () => {
  await weekly();
  await tick();
  await stampCreated();
  await finish('failed', limit(RESET));
  db.exec('ALTER TABLE agent_run_events RENAME TO agent_run_events_gone');
  try { await tick(); } finally { db.exec('ALTER TABLE agent_run_events_gone RENAME TO agent_run_events'); }
  expect((await entryByName('Weekly review')).lastRun).not.toBe('');
});

it('别的失败照旧不重放,也不停', async () => {
  await weekly();
  await tick();
  await stampCreated();
  await finish('failed', 'upstream 529');
  await tick();
  expect(await pause()).toBeNull();
  expect((await entryByName('Weekly review')).lastRun).not.toBe('');
  await go(T0 + 2 * H + 5 * M);
  expect(cfg.launched).toHaveLength(2);
  expect((await inputOf()).museTrigger).toBe('heartbeat');
  expect(await letters()).toHaveLength(0);
});

it('十二小时的边界:正好十二小时还补,多一分钟就不补;一周一次的晚多久都补;三天一次的按看时候算', async () => {
  await tick();
  const reset = at('2026-12-23T09:00:00.000Z');
  await hitQuota(reset);
  await entry('Exactly', '2026-12-22T21:00');
  await entry('Over', '2026-12-22T20:59');
  await entry('Weekly', '2026-12-22T01:00', '7d');
  await entry('Every three days', '2026-12-22T01:00', '3d');
  await go(at('2026-12-23T00:00:00Z'));
  await go(reset + 30_000);
  const names = (await inputOf()).scheduleOccurrences.map((s: any) => s.summary.split(' · ')[1]).sort();
  expect(names).toEqual(['Exactly', 'Weekly']);
  await succeed();
  expect((await entryByName('Over')).lastRun).not.toBe('');
  const { body } = (await letters())[0];
  expect(body).toContain('没补 2 件，已经过时：');
  expect(body).toContain('Over');
  expect(body).toContain('Every three days');
});

it('迟到只算到额度回来那一刻:恢复之后电脑没开造成的迟到维持现在的行为', async () => {
  await tick();
  const reset = at('2026-12-22T09:00:00.000Z');
  await hitQuota(reset);
  await entry('Morning', '2026-12-22T08:00');
  await go(at('2026-12-22T08:10:00Z'));
  await go(at('2026-12-23T12:00:00Z')); // 额度早回来了,电脑第二天中午才开
  expect((await inputOf()).scheduleOccurrences).toHaveLength(1);
});

it('活动类规则:只看近一天的活动日志,停摆期间命中的也要记下来', async () => {
  await tick();
  await hitQuota(RESET);
  await rules(rule('seen', { type: 'event_seen', match: 'opened report' }));
  const p = (n: number): string => String(n).padStart(2, '0');
  const seenAt = new Date(T0 + 3 * H);
  const stamp = `${seenAt.getFullYear()}${p(seenAt.getMonth() + 1)}${p(seenAt.getDate())}${p(seenAt.getHours())}${p(seenAt.getMinutes())}`;
  const { activityDir } = await import('../src/services/userActivity.js');
  const file = join(activityDir(), `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}.log`);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${stamp} doc.open opened report\n`);
  await go(T0 + 4 * H);
  expect((await pause())!.owed).toMatchObject([{ name: 'rule seen' }]);
  await go(RESET + 30_000);
  await succeed();
  expect((await letters())[0].body).toContain('rule seen');
});

it('晚了也有用的规则:停摆期间不推进,恢复后补一次,只补一次', async () => {
  await tick();
  await hitQuota(RESET);
  const file = join(home, 'notes.md');
  writeFileSync(file, 'x'.repeat(50));
  await rules(rule('file', { type: 'file_chars_gte', path: file, n: 10 }, { cooldownHours: 24 }));
  await go(T0 + 5 * H);
  expect(await ruleById('file')).toMatchObject({ lastFiredAt: null });
  rmSync(file); // 之后条件不再成立,欠着的仍然算数
  await go(RESET + 30_000);
  expect((await inputOf()).ephemeralHint).toContain('rule file');
  await succeed();
  await go(RESET + 10 * M);
  expect(cfg.launched).toHaveLength(2);
});

it('数据库改动触发的:停着时不推进游标;改动五天后补一次,之后不再报', async () => {
  const vault = join(home, 'vault');
  mkdirSync(vault, { recursive: true });
  const table = (...ids: string[]): void => writeFileSync(join(vault, 'orders.db'), JSON.stringify({ version: 1, columns: [{ id: 'c1', name: 'Name', type: 'text' }], rows: ids.map((id) => ({ id, cells: { c1: id } })) }));
  table('a');
  vi.stubEnv('FORSION_AMADEUS_VAULT', vault);
  await rules(rule('rows', { type: 'db_changed', path: 'orders.db', vault, event: 'row_added' }));
  await tick(); // 播种游标
  await hitQuota(RESET);
  const { loadCursors } = await import('../src/services/dbCursors.js');
  const before = JSON.stringify(await loadCursors());
  table('a', 'b');
  await go(T0 + 2 * H);
  expect((await pause())!.owed).toMatchObject([{ name: 'rule rows', lasting: true }]);
  expect(JSON.stringify(await loadCursors())).toBe(before);
  await go(RESET + 30_000);
  expect((await inputOf()).ephemeralHint).toContain('rule rows');
  await succeed();
  expect((await letters())[0].body).toContain('补上 1 件：rule rows');
  await go(RESET + 20 * M);
  expect(cfg.launched).toHaveLength(2);
  vi.stubEnv('FORSION_AMADEUS_VAULT', '');
});

it('停摆期间用户改过或删掉的规则和日程,以用户的为准', async () => {
  await weekly();
  await entry('Gone', '2026-12-21T20:30');
  await rules(
    rule('edited', { type: 'at', datetime: '2026-12-21T20:58', timeZone: 'UTC' }),
    rule('removed', { type: 'at', datetime: '2026-12-21T20:59', timeZone: 'UTC' }),
  );
  await tick();
  const edited = { ...(await ruleById('edited')), cond: { type: 'at', datetime: '2027-01-05T09:00', timeZone: 'UTC' }, enabled: false };
  await rules(edited);
  await mods.sched.removeEntry('muse', (await entryByName('Gone')).id);
  await hitQuota(RESET);
  expect(await ruleById('edited')).toMatchObject({ enabled: false, cond: { datetime: '2027-01-05T09:00' } });
  expect((await pause())!.owed.map((o: any) => o.name)).toEqual(['Weekly review']);
  await go(RESET + 30_000);
  expect((await inputOf()).ephemeralHint).not.toMatch(/rule (edited|removed)/);
  expect((await inputOf()).scheduleOccurrences).toHaveLength(1);
});

it('换到别的来源:下一次巡检立刻解除并补一轮,没有欠的也起;信写明是换了模型', async () => {
  await tick();
  await hitQuota(RESET);
  cfg.modelId = 'kimi/k3';
  expect(await pause()).toBeNull();
  await go(T0 + 20 * M);
  expect(cfg.launched).toHaveLength(2);
  expect((await inputOf()).museTrigger).toBe('catchup');
  await succeed();
  expect((await letters())[0].title).toBe('后台已恢复：换了后台模型');
});

it('换到同一份订阅的别的模型:允许试一次,没成只更新状态,还是同一封信', async () => {
  await tick();
  await hitQuota(RESET);
  cfg.modelId = 'codex/gpt-6.2-sol';
  expect(await pause()).not.toBeNull();
  await go(T0 + 20 * M);
  expect(cfg.launched).toHaveLength(2);
  const later = RESET + 24 * H;
  await hitQuota(later);
  await go(T0 + 40 * M);
  expect(cfg.launched).toHaveLength(2);
  expect(await pause()).toMatchObject({ modelId: 'codex/gpt-6.2-sol', resetAt: later, startedAt: T0 });
  const rows = await letters();
  expect(rows).toHaveLength(1);
  // 信里写的是本地日期,同一时刻在不同时区可能是 27 号或 28 号
  expect(rows[0].body_en).toContain(`resets on ${new Date(later).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`);
});

it('没说几点恢复:用完就发信;每小时试一次,一直是同一封', async () => {
  await tick();
  await hitQuota(undefined);
  const [first] = await letters();
  expect(first.body).toContain('没说几点恢复');
  expect(first.body).toContain('额度回来后会自己接着跑');
  await go(T0 + 50 * M);
  expect(cfg.launched).toHaveLength(1);
  for (let h = 1; h <= 3; h++) {
    await go(T0 + h * H + h * 5 * M);
    expect(cfg.launched).toHaveLength(1 + h);
    await hitQuota(undefined);
  }
  const rows = await letters();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: first.id, body: first.body });
});

it('六小时内能恢复的不发信,到点自己接着跑', async () => {
  await tick();
  const reset = T0 + 6 * H;
  await hitQuota(reset);
  await go(T0 + 5 * H);
  expect(cfg.launched).toHaveLength(1);
  await go(reset + 30_000);
  expect(cfg.launched).toHaveLength(2);
  await succeed();
  expect(await letters()).toHaveLength(0);
});

it('手动试一次:照常放行;没成写试过了、退回欠的、不发新信', async () => {
  await weekly();
  await tick();
  await hitQuota(RESET);
  awakeUntil(T0 + H);
  mods.muse.requestMuseWake();
  await tick();
  expect(cfg.launched).toHaveLength(2);
  expect((await inputOf()).museTrigger).toBe('manual');
  expect((await inputOf()).scheduleOccurrences).toHaveLength(1);
  await hitQuota(RESET);
  expect(await pause()).toMatchObject({ triedAt: T0 + H });
  expect((await entryByName('Weekly review')).lastRun).toBe('');
  expect(await letters()).toHaveLength(1);
  await go(T0 + 2 * H);
  expect(cfg.launched).toHaveLength(2);
});

it('设过后备模型:不停、不发信;开着「换之前先问我」按停下处理;后备也用完就停', async () => {
  await tick();
  await hitQuota(RESET);
  cfg.relay = { quotaFallback: 'kimi/k3' };
  expect(await pause()).toBeNull();
  await go(T0 + 20 * M);
  expect(cfg.launched).toHaveLength(2);
  await stampCreated();
  await finish('failed', limit(RESET), { relayedTo: 'kimi/k3' });
  await tick();
  expect(await pause()).not.toBeNull();
  await go(T0 + 40 * M);
  expect(cfg.launched).toHaveLength(2);
  cfg.relay = { quotaFallback: 'kimi/k9', quotaFallbackAsk: true };
  await go(T0 + 60 * M);
  expect(cfg.launched).toHaveLength(2);
});

it('引擎重启后还认得这次停摆:不起新轮、不重发信,到点照样补', async () => {
  await weekly();
  await tick();
  await hitQuota(RESET);
  const [first] = await letters();
  await restart();
  await go(T0 + 3 * H);
  expect(cfg.launched).toHaveLength(1);
  expect((await letters()).map((l) => l.id)).toEqual([first.id]);
  await restart();
  await go(RESET + 30_000);
  expect(cfg.launched).toHaveLength(2);
  await restart();
  await succeed();
  expect((await letters())[0]).toMatchObject({ id: first.id, title: '后台已恢复：ChatGPT 额度回来了' });
});

it('跑着的时候引擎重启:失败后照样退回', async () => {
  await weekly();
  await tick();
  await restart();
  await hitQuota(RESET);
  expect((await entryByName('Weekly review')).lastRun).toBe('');
  expect((await pause())!.owed).toHaveLength(1);
});

it('读不到停摆状态 = 不知道:照常起跑,不当停着;状态丢了也不会发第二封信', async () => {
  await tick();
  await hitQuota(RESET);
  const [first] = await letters();
  db.exec('ALTER TABLE muse_quota_pauses RENAME TO muse_quota_pauses_gone');
  try {
    expect(await pause()).toBeUndefined();
    await go(T0 + 3 * H);
    expect(cfg.launched).toHaveLength(2);
    await stampCreated();
    await finish('failed', limit(RESET));
  } finally { db.exec('ALTER TABLE muse_quota_pauses_gone RENAME TO muse_quota_pauses'); }
  db.exec('DELETE FROM muse_quota_pauses');
  await tick();
  expect((await letters()).map((l) => l.id)).toEqual([first.id]);
  expect(await pause()).toMatchObject({ startedAt: T0 });
});

it('状态读不到的那段时间连着两轮撞上额度:读得到之后,每一轮带走的事都退回', async () => {
  await weekly();
  await tick();
  db.exec('ALTER TABLE muse_quota_pauses RENAME TO muse_quota_pauses_gone');
  try {
    await hitQuota(RESET);
    await go(T0 + 3 * H);
    expect(cfg.launched).toHaveLength(2);
    await stampCreated();
    await finish('failed', limit(RESET));
  } finally { db.exec('ALTER TABLE muse_quota_pauses_gone RENAME TO muse_quota_pauses'); }
  await tick();
  expect((await entryByName('Weekly review')).lastRun).toBe('');
  expect((await pause())!.owed).toHaveLength(1);
  expect(cfg.launched).toHaveLength(2);
});

it('状态读不到的那段时间,撞上额度之后又有一轮因为别的原因没成:读得到之后,撞上额度那轮带走的事照样退回', async () => {
  await weekly();
  await tick();
  db.exec('ALTER TABLE muse_quota_pauses RENAME TO muse_quota_pauses_gone');
  try {
    await hitQuota(RESET);
    await go(T0 + 3 * H);
    expect(cfg.launched).toHaveLength(2);
    await stampCreated();
    await finish('failed', 'fetch failed');
  } finally { db.exec('ALTER TABLE muse_quota_pauses_gone RENAME TO muse_quota_pauses'); }
  await tick();
  expect((await entryByName('Weekly review')).lastRun).toBe('');
  expect((await pause())!.owed).toHaveLength(1);
  await go(RESET + 30_000);
  expect((await inputOf()).museCarry.items).toMatchObject([{ name: 'Weekly review' }]);
  await succeed();
  expect((await entryByName('Weekly review')).lastRun).not.toBe('');
});

it('规则表读不出:欠着的规则留着,不起一轮不带规则的补跑;读得到了再补', async () => {
  cfg.heartbeatMinutes = 0;
  await rules(rule('w', { type: 'every', interval: '7d' }));
  await tick();
  await hitQuota(RESET);
  const file = join(home, 'agents', 'muse', 'triggers.json');
  const good = readFileSync(file, 'utf8');
  const real = mods.trig.peekTriggers;
  const spy = vi.spyOn(fsp, 'readFile').mockImplementation(((path: any, ...rest: any[]) =>
    String(path) === file ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' })) : (realRead as any)(path, ...rest)) as any);
  try {
    expect(await real()).toBeUndefined();
    await go(RESET + 30_000);
    await go(RESET + 10 * M);
    expect(cfg.launched).toHaveLength(1);
  } finally { spy.mockRestore(); }
  expect(readFileSync(file, 'utf8')).toBe(good);
  await go(RESET + 20 * M);
  expect(cfg.launched).toHaveLength(2);
  expect((await inputOf()).museCarry.items).toMatchObject([{ id: 'w' }]);
});

it.each(['Upstream error: 402 Payment Required', 'token_quota_exceeded'])('只写状态码或代号的额度报错也认:%s', async (error) => {
  await tick();
  await stampCreated();
  await finish('failed', error);
  await tick();
  expect(await pause()).toMatchObject({ phase: 'stopped', resetAt: null });
});

it('设着后备却没换过去的额度失败(接力不认的报错):按停下处理,不每次巡检都起一轮', async () => {
  cfg.relay = { quotaFallback: 'deepseek/v4' };
  await tick();
  await stampCreated();
  await finish('failed', 'Upstream error: 402 Payment Required');
  await tick();
  expect(await pause()).toMatchObject({ phase: 'stopped' });
  await go(T0 + 10 * M);
  expect(cfg.launched).toHaveLength(1);
});

it('补跑那一轮的简报点名哪些已经做到一半,不许再做', async () => {
  await weekly();
  await tick();
  await hitQuota(RESET, { tool: true });
  await go(RESET + 30_000);
  const input = JSON.stringify(await inputOf());
  const [msg] = await query<any[]>("SELECT content FROM chat_messages ORDER BY timestamp DESC LIMIT 1");
  expect(input + String(msg?.content ?? '')).toMatch(/already started before the quota ran out[^"]*Weekly review/);
});

it('恢复后的第一轮因为别的原因没成:没有心跳也会隔一小时再起一轮,成了才收尾', async () => {
  cfg.heartbeatMinutes = 0;
  await weekly();
  await tick();
  await hitQuota(RESET);
  await go(RESET + 30_000);
  expect(cfg.launched).toHaveLength(2);
  await stampCreated();
  await finish('failed', 'fetch failed');
  await tick();
  expect(await pause()).toBeNull();
  await go(RESET + 30 * M);
  expect(cfg.launched).toHaveLength(2);
  await go(RESET + 62 * M);
  expect(cfg.launched).toHaveLength(3);
  await succeed();
  const [letter] = await letters();
  expect(letter.title).toBe('后台已恢复：ChatGPT 额度回来了');
  expect(letter.body).toContain('做到一半 1 件，没有重做：Weekly review');
  await go(RESET + 5 * H);
  expect(cfg.launched).toHaveLength(3);
});

it('补跑没带上的日程还欠着:不收尾,下一轮接着补,结果里都列出来', async () => {
  await weekly();
  await tick();
  await hitQuota(RESET);
  await go(RESET + 30_000);
  await entry('Late addition', '2026-12-21T09:00', '14d');
  await go(RESET + 2 * M); // 补跑还在跑:记下来
  await succeed();
  expect(cfg.launched).toHaveLength(3);
  expect((await letters())[0].title).toBe('后台停下了：ChatGPT 额度用完');
  awakeUntil(RESET + 5 * M);
  await succeed();
  expect((await letters())[0].body).toContain('补上 2 件：Weekly review、Late addition');
});

it('退回做到一半断电、这条日程已经被新的一轮接走:再退一次不抹掉新的记录', async () => {
  await weekly();
  await tick();
  const first = lastRun();
  await hitQuota(RESET);
  const [row] = await query<any[]>('SELECT * FROM muse_quota_pauses');
  const slot = (await inputOf(first)).scheduleOccurrences[0];
  await query("INSERT INTO automation_executions (id, user_id, trigger_id, origin, status, steps) VALUES (?, ?, 'sched:muse:x', 'auto', 'done', ?)", [slot.occurrenceId, user, JSON.stringify([{ ...slot, executionRunId: 'newer' }])]);
  const taken = new Date(T0 + 5 * M);
  await mods.sched.markEntryFired('muse', slot.entryId, taken);
  await query('UPDATE muse_quota_pauses SET state = ?', [JSON.stringify({ ...JSON.parse(row.state), releaseRunId: first })]);
  await go(T0 + 10 * M);
  expect((await entryByName('Weekly review')).lastRun).toBe(taken.toISOString());
});

it('后备模型和后台模型是同一份订阅:接不住,照样停', async () => {
  cfg.relay = { quotaFallback: 'codex/gpt-6.2-sol' };
  await tick();
  await hitQuota(RESET);
  expect(await pause()).not.toBeNull();
  await go(T0 + 20 * M);
  expect(cfg.launched).toHaveLength(1);
});

it('卜算子不能把这封信标成已读,也不列进简报和清单', async () => {
  await tick();
  await hitQuota(RESET);
  const [first] = await letters();
  const { museInboxProvider } = await import('../src/tools/builtin/museInbox.js');
  const { inboxHint, inboxListItems } = await import('../src/services/museCards.js');
  const [read, mark] = museInboxProvider.tools();
  const ctx = { userId: user, agentSlug: 'muse', profile } as never;
  expect(String(await read.execute({}, ctx))).not.toContain(first.id);
  expect(String(await mark.execute({ ids: [first.id], read: true }, ctx))).toContain('Marked as read: 0');
  expect((await letters())[0].read_at).toBeNull();
  expect(await inboxHint(user, { inboxIgnored: [], inboxAutoRead: ['muse'] } as never)).toBe('');
  expect(await inboxListItems(user, [{ id: first.id, note: 'x' }])).toHaveLength(0);
});

it('信里的卡:列表带停摆编号,按编号读得到现状;远程来源不给', async () => {
  await weekly();
  await tick();
  await hitQuota(RESET);
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json());
  app.use((await import('../src/routes/inbox.js')).default);
  app.use((await import('../src/routes/special.js')).default);
  const srv = app.listen(0);
  try {
    const call = async (path: string, headers: Record<string, string> = {}) => {
      const r = await fetch(`http://127.0.0.1:${(srv.address() as any).port}${path}`, { headers: { Authorization: 'Bearer x', ...headers } });
      return { status: r.status, body: await r.json() as any };
    };
    const { thread } = (await call('/agent/inbox')).body.messages[0];
    expect(thread).toMatchObject({ kind: 'quota-pause' });
    const before = (await call('/agent/inbox/unread-count')).body;
    expect(before.revision).toBeUndefined();
    const url = `/agent/special/muse/pause/${thread.pauseId}`;
    expect((await call(url)).body.pause).toMatchObject({ phase: 'stopped', chatgpt: true, resetAt: RESET, owed: [{ name: 'Weekly review' }], result: null });
    expect((await call(url, { 'x-forsion-remote': 'tunnel' })).status).toBe(403);
    expect((await call('/agent/special/muse/pause/none')).status).toBe(404);
    await go(RESET + 30_000);
    await succeed();
    expect((await call(url)).body.pause).toMatchObject({ phase: 'done', result: { via: 'quota', sessionId: expect.stringMatching(/.+/), done: [{ name: 'Weekly review' }], skipped: [] } });
    const after = (await call('/agent/inbox/unread-count')).body;
    expect(after.revision).toBeTruthy(); // 改写过:桌面据此重拉列表
    expect(after.latestAt).toBe(before.latestAt); // 全补上了:不重新提醒
  } finally { srv.close(); }
});

it('最近几轮:停下的那一轮写停到几点,补跑的那一轮列出补了什么、没补什么', async () => {
  await weekly();
  await rules(rule('once', { type: 'at', datetime: '2026-12-21T20:58', timeZone: 'UTC' }));
  await tick();
  await hitQuota(RESET);
  expect((await mods.muse.museRecentRounds(3))[0]).toMatchObject({ quota: 'chatgpt', stopped: { until: null } });
  await go(RESET + 30_000);
  await succeed();
  const [catchup, stopped] = await mods.muse.museRecentRounds(3);
  expect(catchup).toMatchObject({ trigger: 'catchup', caught: { done: [{ name: 'Weekly review' }], skipped: [{ name: 'rule once' }], half: [] } });
  expect(stopped.stopped!.until).toBeGreaterThanOrEqual(RESET);
});

// ── 自动化自己撞上额度、信的内容、云端额度的恢复时刻(automationQuota.ts、superQuota.ts hostedQuota)────────────
const HOSTED = 'cloud-luna';
const BEIJING_MIDNIGHT = at('2026-12-27T16:00:00Z'); // 北京 12-28 零点
const account = (left: number, extra: Record<string, unknown> = {}): Record<string, any> => ({
  dailyLimit: -1, dailyRemaining: -1, weeklyLimit: 100, weeklyRemaining: 72, weeklyResetAt: '2026-12-28',
  background: { dailyLimit: -1, dailyRemaining: -1, weeklyLimit: 15, weeklyRemaining: left, autoMain: false, modelId: HOSTED, ...extra },
});
/** 建一个 Agent,给它几条自动日程。 */
const agentWith = async (slug: string, entries: string[], model = ''): Promise<void> => {
  mkdirSync(join(home, 'agents', slug), { recursive: true });
  writeFileSync(join(home, 'agents', slug, 'config.toml'), `name = "${slug}"\n${model ? `model = "${model}"\n` : ''}`);
  const { manageScheduleProvider } = await import('../src/tools/builtin/manageSchedule.js');
  for (const name of entries) {
    const out = String(await manageScheduleProvider.tools()[0].execute({ action: 'set', auto: true, name, date: '2027-01-05T09:00@UTC', repeat: '1d', prompt: `Do ${name}` },
      { userId: user, appId: 'tangu', agentSlug: slug, timeZone: 'UTC', runId: 'setup', profile, execMode: 'host' } as never));
    if (/^Error/.test(out)) throw new Error(out);
  }
};
let autoN = 0;
/** 一轮收尾了的自动化。 */
const autoRun = async (status: string, error: string | null, model = HOSTED, ms = Date.now(), kind = 'automation'): Promise<string> => {
  const id = `auto-${++autoN}`;
  const sid = kind === 'automation' ? 'AUTO' : 'DRAFT';
  await query("INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, ?, 'tangu', 'Auto', ?, ?) ON CONFLICT (id) DO NOTHING", [sid, user, model, kind]);
  await query('INSERT INTO agent_runs (id, session_id, user_id, app_id, status, error, model_id, input, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, sid, user, 'tangu', status, error, model, JSON.stringify({ client: 'automation/1', agentConfig: { automationOrigin: 'sched:aria:x' } }), sql(ms), sql(ms)]);
  return id;
};
const gone = 'token_quota_exceeded';
const onlyAutomations = (): void => { Object.assign(cfg, { enabled: false, follow: HOSTED, modelId: HOSTED, account: account(0), memory: { fillIn: true, summary: true } }); };

it('卜算子关着,自动化因后台额度用完没跑成:也有一封信,写明停了哪些、几点恢复、记忆改用对话的模型;连着失败还是同一封;到点改写成结果', async () => {
  onlyAutomations();
  await agentWith('aria', ['Morning brief', 'Evening brief']);
  await agentWith('kimi', ['Own model'], 'kimi/k3');
  await autoRun('failed', gone);
  await tick();
  const [first, ...rest] = await letters();
  expect(rest).toHaveLength(0);
  expect(first.title).toBe('后台停下了：后台额度用完');
  expect(first.title_en).toBe('Background runs paused: background quota used up');
  expect(first.body).toMatch(/^本周后台额度在 .+ 用完，.+ 恢复。/);
  expect(first.body).toContain('停着的：2 个自动化。');
  expect(first.body).toContain('记忆照常：补记和摘要先用你正在聊的模型，计入它的额度。');
  expect(first.body_en).toContain('Paused: 2 automations.');
  expect(cfg.launched).toHaveLength(0);
  const [row] = await query<any[]>('SELECT * FROM muse_quota_pauses');
  expect(JSON.parse(row.state)).toMatchObject({ kind: 'automation', resetAt: BEIJING_MIDNIGHT });
  expect(await pause()).toBeNull(); // 不是卜算子停着
  for (const h of [3, 27]) { vi.setSystemTime(T0 + h * H); await autoRun('failed', gone); await go(T0 + h * H + M); }
  await restart();
  await go(T0 + 30 * H);
  expect(await letters()).toHaveLength(1);
  cfg.account = account(15);
  await go(BEIJING_MIDNIGHT + M);
  const rows = await letters();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: first.id, title: '后台已恢复：额度回来了' });
  expect(rows[0].body).toContain('这段时间有 3 次没跑成，不会补跑。');
  await go(BEIJING_MIDNIGHT + 2 * H);
  expect(await letters()).toHaveLength(1); // 旧失败不会再开一次
  vi.setSystemTime(BEIJING_MIDNIGHT + 60 * H);
  cfg.account = { ...account(0), weeklyResetAt: '2027-01-04' };
  await autoRun('failed', gone);
  await go(BEIJING_MIDNIGHT + 60 * H + M);
  expect(await letters()).toHaveLength(2); // 下一周又用完 = 新的一次
});

it('开关关着:信里写记忆停着;补记和摘要都关着就不提记忆;拨了开关原信跟着改', async () => {
  onlyAutomations();
  cfg.fallbackOn = false;
  await autoRun('failed', gone);
  await tick();
  expect((await letters())[0].body).toContain('记忆停着：补记和摘要等额度恢复后继续。');
  cfg.fallbackOn = true;
  await go(T0 + 10 * M);
  expect((await letters())[0].body).toContain('记忆照常');
  cfg.memory = { fillIn: false, summary: false };
  await go(T0 + 20 * M);
  const rows = await letters();
  expect(rows).toHaveLength(1);
  expect(rows[0].body).not.toContain('记忆');
});

it('额度提前回来(转入、重置卡):不等到重置日就改写', async () => {
  onlyAutomations();
  await autoRun('failed', gone);
  await tick();
  cfg.account = account(4);
  await go(T0 + 10 * M);
  expect((await letters())[0].title).toBe('后台已恢复：额度回来了');
});

it('自动化跑成了一轮、换了后台模型:都收信', async () => {
  onlyAutomations();
  cfg.account = null; // 读不到余额:没有恢复时刻
  await autoRun('failed', gone);
  await tick();
  expect((await letters())[0].body).toContain('没说几点恢复。');
  await go(T0 + 5 * H);
  expect((await letters())[0].title).toContain('后台停下了');
  await autoRun('done', null);
  await go(T0 + 6 * H);
  expect((await letters())[0].title).toBe('后台已恢复：额度回来了');
  await autoRun('failed', gone, HOSTED, T0 + 7 * H);
  await go(T0 + 7 * H);
  expect(await letters()).toHaveLength(2);
  Object.assign(cfg, { follow: 'kimi/k3', modelId: 'kimi/k3' });
  await go(T0 + 8 * H);
  expect((await letters()).map((l) => l.title)).toContain('后台已恢复：换了后台模型');
});

it('替自动化写消息的那种轮次撞上额度:一样有信,也数进停着的', async () => {
  onlyAutomations();
  rmSync(join(home, 'agents', 'aria'), { recursive: true, force: true }); // 前面几条留下的日程也会数进去
  await agentWith('aria', []);
  await (await import('../src/services/museTriggers.js')).saveTriggers([{ id: 'w-note', createdAt: new Date().toISOString(), lastFiredAt: null, ...{ desc: 'Morning note', cond: { type: 'daily_at', time: '08:00' }, enabled: true, cooldownHours: 1, actions: [{ type: 'send_message', source: 'agent', agentSlug: 'aria', delivery: 'inbox', prompt: 'Say hi' }] } } as any]);
  await autoRun('failed', gone, HOSTED, Date.now(), 'automation_draft');
  await tick();
  expect((await letters())[0].body).toContain('停着的：1 个自动化。');
});

it('没说几点恢复、自动化也没有下一轮:记忆用同一个模型跑成了,那封信就收掉', async () => {
  onlyAutomations();
  Object.assign(cfg, { follow: 'grok/fast', modelId: 'grok/fast' });
  await agentWith('aria', ['Morning brief']);
  await autoRun('failed', 'usage_limit_reached', 'grok/fast');
  await tick();
  expect((await letters())[0].title).toBe('后台停下了：后台模型的额度用完');
  await go(T0 + 90 * M);
  expect((await letters())[0].title).toBe('后台停下了：后台模型的额度用完');
  const { withQuotaFallback } = await import('../src/services/memoryQuotaFallback.js');
  await withQuotaFallback({ userId: user, modelId: 'grok/fast', client: 'muse/1', chat: async () => null, log: () => {} }, async () => 'ok');
  await go(T0 + 95 * M);
  const rows = await letters();
  expect(rows).toHaveLength(1);
  expect(rows[0].title).toBe('后台已恢复：额度回来了');
});

it('不发:六小时内恢复的、别的原因失败的、自己选了别的模型的、早就过去的', async () => {
  onlyAutomations();
  cfg.account = { ...account(5), background: { ...account(5).background, dailyLimit: 5, dailyRemaining: 0 } };
  vi.setSystemTime(at('2026-12-21T12:00:00Z')); // 北京 20 点,四小时后换日
  await autoRun('failed', gone);
  await tick();
  expect(await letters()).toHaveLength(0);
  vi.setSystemTime(T0 + 24 * H);
  cfg.account = account(15);
  await autoRun('failed', 'fetch failed');
  await autoRun('failed', limit(RESET), 'kimi/k3');
  await go(T0 + 24 * H + M);
  expect(await letters()).toHaveLength(0);
});

it('自动化先撞上、卜算子后撞上同一份额度:接手原来那封,不发第二封;卡指到卜算子那次停摆', async () => {
  Object.assign(cfg, { follow: HOSTED, modelId: HOSTED, account: account(0), memory: { fillIn: true } });
  await agentWith('aria', ['Morning brief']);
  await autoRun('failed', gone);
  await tick(); // 同一次巡检里卜算子的心跳也起了一轮
  const [first] = await letters();
  expect(first.body).toMatch(/停着的：\d+ 个自动化/);
  expect(cfg.launched).toHaveLength(1);
  await stampCreated();
  await finish('failed', gone);
  await tick();
  const rows = await letters();
  expect(rows).toHaveLength(1);
  expect(rows[0].id).toBe(first.id);
  expect(rows[0].body).toMatch(/停着的：卜算子、\d+ 个自动化。到点会自己接着跑。/);
  expect(JSON.parse(rows[0].thread).pauseId).toBe((await pause())!.id);
  expect((await pause())!.resetAt).toBe(BEIJING_MIDNIGHT);
  await autoRun('failed', gone);
  await go(T0 + 3 * H);
  expect(await letters()).toHaveLength(1);
  expect(cfg.launched).toHaveLength(1);
  cfg.account = account(15);
  await go(BEIJING_MIDNIGHT + M);
  await succeed();
  const done = await letters();
  expect(done).toHaveLength(1);
  expect(done[0]).toMatchObject({ id: first.id, title: '后台已恢复：额度回来了' });
});

it('卜算子先停:自动化再失败不另发;云端额度提前回来,下一次巡检就接着跑,不等到重置日', async () => {
  Object.assign(cfg, { follow: HOSTED, modelId: HOSTED, account: account(0) });
  await tick();
  await stampCreated();
  await finish('failed', gone);
  await tick();
  expect(await pause()).toMatchObject({ resetAt: BEIJING_MIDNIGHT });
  await autoRun('failed', gone);
  await go(T0 + 2 * H);
  expect(await letters()).toHaveLength(1);
  expect(cfg.launched).toHaveLength(1); // 有了恢复时刻就不再每小时撞一次
  cfg.account = account(4);
  await go(T0 + 3 * H);
  expect(cfg.launched).toHaveLength(2);
});

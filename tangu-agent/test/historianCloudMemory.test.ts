// 云端按轮那一半(网关跑,服务 web/安卓 tangu 会话;12-04 方案 B 同一套规则):worker 上报 run done →
// 第一轮只看用户的话起标题;主模型几轮没记就补记一次(没记的轮数从库里现算)。不再写当天日志。
// 扣用户主额度(网关这条扣费路还不分桶,补记的用量打 muse/ 标签)。真 SQLite(内存)+ 真 SqlStateStore 监听 + 真 express(设置端点)。
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

vi.mock('../src/agents/cloudAgentStore.js', () => ({
  cloudGetAgent: async (_u: string, slug: string) => (slug === 'gone' ? null : { slug, shareDefaultMemory: false }),
}));

import { configureTangu, deps } from '../src/seams/runtime.js';
import { createAiStudioProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { currentAgentSlug } from '../src/seams/runContext.js';
import { startHistorian, stopHistorian } from '../src/services/historian.js';
import { setHistorianConfig, saveUserHistorianConfig } from '../src/services/historianConfig.js';
import specialRouter from '../src/routes/special.js';

const U = 'u';
let db: ReturnType<typeof createSqliteHost>['db'];
let mem: { slug: string | undefined; text: string }[];
let logs: { slug: string | undefined; text: string }[];
let prompts: string[];
let models: string[];
let charged: number[];
let usage: string[];
let clients: unknown[];
let quotaOk: boolean;
let reply: string;
let beforeReply: (() => Promise<void>) | undefined;
let seq = 0;
let sid = '';

const settle = () => new Promise((r) => setTimeout(r, 30));
/** 模拟 worker 跑完一轮:插 run + 用户消息,经 SqlStateStore 把 run 写成 done(= state-API 上报)。 */
async function finishRun(sessionId = sid): Promise<string> {
  const id = `r${String(++seq).padStart(4, '0')}`;
  await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status) VALUES (?, ?, ?, 'tangu', 'running')`, [id, sessionId, U]);
  // 和生产一样每个 run 都有事件(状态帧):补记的游标在同一秒里按事件的自增 id 排先后
  await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 0, 'status', '{"state":"running"}')`, [id]);
  await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, ?, 'user', '以后代码都用 TypeScript', ?)`, [`m${seq}`, sessionId, Date.now() + seq]);
  await deps().state.updateRunStatus(id, 'done');
  await settle();
  return id;
}
// 会话 id 每次都新:lastRound 去重表是模块级,跨用例共享
async function newSession(agentConfig: string | null = '{"agentSlug":"aria"}', extra: { app?: string; kind?: string } = {}): Promise<string> {
  const id = `s${++seq}`;
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, agent_config, kind) VALUES (?, ?, ?, 'New Chat', ?, ?)`, [id, U, extra.app || 'tangu', agentConfig, extra.kind || 'user']);
  return id;
}

beforeEach(async () => {
  const local = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: U });
  db = local.db;
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  mem = []; logs = []; prompts = []; models = []; charged = []; usage = []; clients = []; quotaOk = true;
  beforeReply = undefined;
  reply = JSON.stringify({
    title: '新标题',
    log: '确定团队只用 TypeScript',
    memory: ['用户团队只用 TypeScript', '用户的数据库密码是 hunter2', 'Build uses sk-abcdefghijklmnopqrstuvwx1234 style ids', 'x'.repeat(301), '第四条记忆内容', '第五条记忆内容'],
  });
  configureTangu({
    host: local.host,
    profile: createAiStudioProfile({ sandboxMode: 'none' }), // 网关:非 hostExec
    brain: {
      llm: {
        resolveModelAndKey: async (id: string) => { models.push(id); return { model: { name: id, provider: 'p' }, apiKey: 'k', baseUrl: 'b', apiModelId: id }; },
        buildProviderPayload: async (p: any) => { prompts.push(p.messages.at(-1).content); return p; },
        streamProviderCompletion: async () => { await beforeReply?.(); return { content: reply, usage: { prompt_tokens: 100, completion_tokens: 10 } }; },
      },
      users: { getUserById: async () => ({ username: 'alice' }) },
      models: { listModelsForProject: async (app: string) => ({ models: [], defaultModelId: 'chat-default', backgroundModelId: app === 'tangu' ? 'tangu-bg' : 'other-bg' }) },
      memory: {
        getMemory: async () => ({ content: '已有:用户住在杭州', updatedAt: null }),
        appendMemoryEntry: async (_u: string, text: string) => { mem.push({ slug: currentAgentSlug(), text }); return { appended: true, length: 0 }; },
        appendLogEntry: async (_u: string, text: string) => { logs.push({ slug: currentAgentSlug(), text }); return {}; },
      },
    } as any,
    billing: {
      calculateCost: async (_m: string, tin: number, tout: number) => Math.round(tin + tout),
      canConsumeTokenPoints: async () => ({ ok: quotaOk }),
      consumeTokenPoints: async (_u: string, n: number) => { charged.push(n); return { ok: true }; },
      logApiUsage: async (...a: any[]) => { usage.push(String(a[8])); clients.push(a[11]); },
    } as any,
  });
  await runMigration();
  await setHistorianConfig({ enabled: true, modelId: '', idleMinutes: 10 });
  startHistorian(3_600_000);
  sid = await newSession();
});
afterEach(() => { stopHistorian(); db.close(); });

const titleOf = async (id = sid) => (await query<any[]>(`SELECT title FROM chat_sessions WHERE id = ?`, [id]))[0].title;
const fillMarks = async (id = sid) => (await query<any[]>(`SELECT detail FROM special_agent_log WHERE session_ref = ? AND action = 'memory_fillin'`, [id])).length;

describe('cloud per-round upkeep (tangu sessions)', () => {
  it('defaults to choosing an emoji with the title; keeps a manual icon set while the model runs', async () => {
    reply = JSON.stringify({ title: '新标题', emoji: '🔬', memory: [] });
    await finishRun();
    expect((await query<any[]>(`SELECT emoji FROM chat_sessions WHERE id = ?`, [sid]))[0].emoji).toBe('🔬');
    sid = await newSession();
    beforeReply = async () => { await query(`UPDATE chat_sessions SET emoji = '🎨' WHERE id = ?`, [sid]); };
    await finishRun();
    expect((await query<any[]>(`SELECT emoji FROM chat_sessions WHERE id = ?`, [sid]))[0].emoji).toBe('🎨');
  });
  it('opt-out blocks unsolicited emojis and survives reload', async () => {
    await saveUserHistorianConfig(U, { autoEmoji: false });
    reply = JSON.stringify({ title: '新标题', emoji: '🔬', memory: [] });
    await finishRun();
    expect((await query<any[]>(`SELECT emoji FROM chat_sessions WHERE id = ?`, [sid]))[0].emoji).toBeNull();
  });
  it('turning auto emoji off while the model runs prevents its write', async () => {
    reply = JSON.stringify({ title: '新标题', emoji: '🔬', memory: [] });
    beforeReply = async () => { await saveUserHistorianConfig(U, { autoEmoji: false }); };
    await finishRun();
    expect((await query<any[]>(`SELECT emoji FROM chat_sessions WHERE id = ?`, [sid]))[0].emoji).toBeNull();
  });

  it('round 1: title from the user\'s words + a fill-in; then the fill-in waits for 3 rounds without a write; no daily log', async () => {
    await finishRun();
    expect(models).toEqual(['tangu-bg', 'tangu-bg']); // 起标题 + 补记;模型跟随 tangu 的辅助槽(不是网关基线 app 的)
    expect(prompts[0]).toContain("[User's messages]\nUser: 以后代码都用 TypeScript");
    expect(prompts[0]).not.toContain('Assistant');
    expect(prompts[1]).toContain('[Existing memory]\n已有:用户住在杭州');
    expect(await titleOf()).toBe('新标题');
    // ≤3 条、超 300 字丢、提到凭据的整条丢、令牌形状脱敏;都落 aria 的记忆域
    expect(mem.slice(0, 3).map((m) => m.text)).toEqual(['用户团队只用 TypeScript', expect.stringContaining('[REDACTED]'), '第四条记忆内容']);
    expect(mem.every((m) => m.slug === 'aria')).toBe(true);
    expect(mem.some((m) => m.text.includes('hunter2') || m.text.includes('sk-abc'))).toBe(false);
    expect(logs).toEqual([]); // 当天日志撤掉
    expect(usage).toEqual(['tangu-historian', 'tangu-historian']);
    expect(clients[0]).toBeUndefined();                    // 标题留在 AI 额度(不打 muse/)
    expect(String(clients[1])).toMatch(/^muse\//);         // 补记打 muse/ 标签
    expect(charged).toHaveLength(2);                       // 网关这条扣费路还不分桶:两样都扣主额度
    expect(await fillMarks()).toBe(1);
    await finishRun(); await finishRun();                  // 第 2、3 轮:标题起过,没记的轮数 1、2
    expect(models).toHaveLength(2);
    await finishRun();                                     // 第 4 轮:没记的轮数到 3
    expect(models).toHaveLength(3);
    expect(await fillMarks()).toBe(2);
  });

  it('a successful remember in a round restarts the count; a memory list does not', async () => {
    await finishRun();                                     // 第 1 轮:标题 + 补记
    // 事件在 run 跑的时候写下(done 之前);这里补在 done 之后,只影响「这一轮记没记」,不影响先后
    const remember = (runId: string, result: string) =>
      query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 1, 'tool_result', ?)`, [runId, JSON.stringify({ name: 'remember', isError: false, result })]);
    await finishRun();
    await remember(await finishRun(), '{"content":"x","supportedActions":["list","add"]}'); // 第 3 轮只查了
    await finishRun();                                     // 第 4 轮:没记的轮数 3 → 补
    expect(models).toHaveLength(3);
    await finishRun();
    await remember(await finishRun(), '已记入长期记忆。');  // 第 6 轮主模型自己记了(云端只追加那一版的回执)
    await finishRun();                                     // 第 7 轮:从第 6 轮之后数,只 1 轮
    expect(models).toHaveLength(3);
  });

  it('respects the user\'s own settings (rounds / off) and model choice', async () => {
    await saveUserHistorianConfig(U, { everyRounds: 2, modelId: 'my-model' });
    await finishRun();
    expect(models).toEqual(['my-model', 'my-model']);
    await finishRun();
    expect(models).toHaveLength(2);
    await finishRun();
    expect(models).toHaveLength(3);
    await saveUserHistorianConfig(U, { enabled: false });
    await finishRun(); await finishRun();
    expect(models).toHaveLength(3);
  });

  it('admin master switch off / quota exhausted → no model request, no charge', async () => {
    await setHistorianConfig({ enabled: false });
    await finishRun();
    expect(models).toHaveLength(0);
    await setHistorianConfig({ enabled: true });
    quotaOk = false;
    await finishRun(await newSession());
    expect(models).toHaveLength(2); // 解析了模型做预检(标题、补记各一次)
    expect(prompts).toHaveLength(0); // 但没发请求
    expect(charged).toHaveLength(0);
  });

  it('a failed title (upstream error) is retried when the same round is re-reported, without holding up the fill-in; titles are redacted', async () => {
    let fail = true;
    const llm = deps().brain.llm as any;
    const orig = llm.streamProviderCompletion;
    llm.streamProviderCompletion = async (...a: any[]) => { if (fail) { fail = false; throw new Error('upstream 502'); } return orig(...a); };
    reply = JSON.stringify({ title: 'key sk-abcdefghijklmnopqrstuvwx1234', memory: [] });
    await finishRun();
    expect(await titleOf()).toBe('New Chat');
    expect(await fillMarks()).toBe(1); // 标题那次上游报错,补记照跑完
    const run = (await query<any[]>(`SELECT id FROM agent_runs WHERE session_id = ? LIMIT 1`, [sid]))[0];
    await deps().state.updateRunStatus(run.id, 'done');
    await settle();
    expect(await titleOf()).toContain('[REDACTED]');
    expect(await titleOf()).not.toContain('sk-abc');
    expect(await fillMarks()).toBe(1);
  });

  it('a re-reported done for the same round does not run twice', async () => {
    await finishRun();
    const run = (await query<any[]>(`SELECT id FROM agent_runs WHERE session_id = ? LIMIT 1`, [sid]))[0];
    await deps().state.updateRunStatus(run.id, 'done');
    await settle();
    expect(models).toHaveLength(2);
  });

  it('skips non-tangu / non-user sessions; unresolvable agent → title only, no memory', async () => {
    await finishRun(await newSession(null, { app: 'ai-studio' }));
    await finishRun(await newSession(null, { kind: 'historian' }));
    expect(models).toHaveLength(0);
    const gone = await newSession('{"agentSlug":"gone"}');
    await finishRun(gone);
    expect(models).toHaveLength(1);
    expect(mem).toHaveLength(0);
    expect(logs).toHaveLength(0);
    expect(await titleOf(gone)).toBe('新标题');
  });

  it('a title that is not a placeholder is left alone', async () => {
    await query(`UPDATE chat_sessions SET title = '我起的名字' WHERE id = ?`, [sid]);
    await finishRun();
    expect(models).toEqual(['tangu-bg']); // 只有补记
    expect(await titleOf()).toBe('我起的名字');
  });

  // 12-05 记忆页第 2 步:一个开关拆成「补记」和「第一轮起标题」两样,各管各的;都关才整轮不做
  it('fill-in off → title only; title off → fill-in only; both off → nothing', async () => {
    await saveUserHistorianConfig(U, { fillIn: false });
    await finishRun();
    expect(models).toEqual(['tangu-bg']);
    expect(await titleOf()).toBe('新标题');
    expect(await fillMarks()).toBe(0);
    expect(mem).toHaveLength(0);
    await saveUserHistorianConfig(U, { fillIn: true, autoTitle: false });
    sid = await newSession();
    await finishRun();
    expect(models).toHaveLength(2);
    expect(await titleOf()).toBe('New Chat');
    expect(await fillMarks()).toBe(1);
    await saveUserHistorianConfig(U, { fillIn: false, autoTitle: false });
    sid = await newSession();
    await finishRun();
    expect(models).toHaveLength(2);
  });
});

describe('GET/POST /agent/special/config on cloud (per-user)', () => {
  let srv: Server;
  let base = '';
  beforeEach(() => {
    const app = express();
    app.use(express.json());
    app.use(specialRouter);
    srv = app.listen(0);
    base = `http://127.0.0.1:${(srv.address() as any).port}`;
  });
  afterEach(() => new Promise<void>((r) => srv.close(() => r())));
  const call = async (method: string, body?: any) => {
    const r = await fetch(`${base}/agent/special/config`, { method, headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  };

  it('GET derives config.memory from the per-user record (not the desktop static defaults); historian.modelId is the fill-in / title model', async () => {
    const g = await call('GET');
    expect(g.body.config.memory).toEqual({
      fillIn: true, everyRounds: 3, autoTitle: true, autoEmoji: true,
      summary: false, titleFollows: false, remember: true, pastSessions: true, dailyTidy: false, harnessCandidates: false,
    });
    expect(g.body.config.historian.modelId).toBe('');
    expect(g.body.config.historian).not.toHaveProperty('fillIn');
    const p = await call('POST', { memory: { fillIn: false, everyRounds: 99, autoEmoji: false }, historian: { modelId: 'my-model' } });
    expect(p.status).toBe(200);
    expect(p.body.cloud).toBe(true);
    // 云端每用户那份照旧收 1–100(旧接口的范围;别把存过的大值悄悄压到 20)
    expect(p.body.config.memory).toMatchObject({ fillIn: false, autoTitle: true, everyRounds: 99, autoEmoji: false, dailyTidy: false });
    expect(p.body.config.historian).toMatchObject({ modelId: 'my-model', enabled: true, everyRounds: 99, autoEmoji: false });
    expect((await call('GET')).body.config.memory.fillIn).toBe(false);
  });

  it('legacy historian.enabled maps onto both, but only when the old UI really flipped it; an explicit memory key wins', async () => {
    // 新界面单独关了补记;旧界面整包保存(带回它读到的 enabled:true)不能把补记又打开
    await call('POST', { memory: { fillIn: false } });
    const stale = await call('POST', { historian: { enabled: true, everyRounds: 4, modelId: '', firstRoundTrigger: true, autoEmoji: true } });
    expect(stale.body.config.memory).toMatchObject({ fillIn: false, autoTitle: true, everyRounds: 4 });
    // 旧界面真的把总开关关掉 → 两样都关,老字段跟着
    const off = await call('POST', { historian: { enabled: false } });
    expect(off.body.config.memory).toMatchObject({ fillIn: false, autoTitle: false });
    expect(off.body.config.historian.enabled).toBe(false);
    // 再打开 → 两样都开
    expect((await call('POST', { historian: { enabled: true } })).body.config.memory).toMatchObject({ fillIn: true, autoTitle: true });
    // 同一次显式给了 memory 的以它为准
    const mixed = await call('POST', { historian: { enabled: false }, memory: { fillIn: true } });
    expect(mixed.body.config.memory).toMatchObject({ fillIn: true, autoTitle: false });
    expect(mixed.body.config.historian.enabled).toBe(true); // enabled = fillIn || autoTitle,老读者照旧对
  });

  it('an old stored record without the new keys follows its enabled at read time (not rewritten)', async () => {
    await query(`INSERT INTO global_settings ("key", value) VALUES (?, ?)`, [`agent_historian.user.${U}`, JSON.stringify({ enabled: false, modelId: '', everyRounds: 50, firstRoundTrigger: true, autoEmoji: true })]);
    const g = await call('GET');
    expect(g.body.config.memory).toMatchObject({ fillIn: false, autoTitle: false, everyRounds: 50 });
    const raw = (await query<any[]>(`SELECT value FROM global_settings WHERE "key" = ?`, [`agent_historian.user.${U}`]))[0].value;
    expect(JSON.parse(raw)).not.toHaveProperty('fillIn');
  });

  it('returns desktop defaults with cloud:true; POST keeps the user-configurable historian keys', async () => {
    const g = await call('GET');
    expect(g.status).toBe(200);
    expect(g.body.cloud).toBe(true);
    expect(g.body.config.historian).toMatchObject({ enabled: true, modelId: '', everyRounds: 3, firstRoundTrigger: true, autoEmoji: true });
    expect(g.body.config.muse.enabled).toBe(false);
    // 旧版前端整包 POST:muse / mode / prompt 一律忽略
    const p = await call('POST', { historian: { everyRounds: 5, autoEmoji: false, mode: 'fork', prompt: 'x' }, muse: { enabled: true } });
    expect(p.status).toBe(200);
    expect(p.body.config.historian).toMatchObject({ everyRounds: 5, mode: 'independent' });
    expect(p.body.config.muse.enabled).toBe(false);
    expect((await call('GET')).body.config.historian.everyRounds).toBe(5);
    expect((await call('GET')).body.config.historian.autoEmoji).toBe(false);
  });
});

/**
 * 史官退场第 1 步(12-04 方案 B,docs/ToBeImproved/记忆体系与后台整理方案_2026-12-04 第五节)的本机钉子:
 *   ① 补记从头数:上一次补记或主模型**成功**记过(remember 增 / 改 / 删)之后数完成的轮;查 / 出错 / log_event 不算;
 *   ② 摘要按总轮数自己的节奏,不被补记的从头数带偏;同一轮都到点 = 一次调用;
 *   ③ 补记 / 摘要的模型调用一律 muse/(后台额度),哪怕起它的 run 是 desktop/;后台额度用完 → 补记停、不落标记,标题照起;
 *      卜算子总开关关着补记照跑;分身不补记;
 *   ④ 起标题只看用户发的话(不读回复、不读 /branch 继承的旧消息),太短等下一句,失败下一轮再试,最多到第 3 句,起过就不再起。
 * 真 SQLite(内存)+ TANGU_HOME 临时目录 + 脚本化模型。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { runWithClientTag } from '../src/seams/runContext.js';
import { FILLIN_ACTION, byRunOrder, fillInCursor, fillInDue, fillInDetail } from '../src/services/memoryFillIn.js';
import { onUserRunDone, onUserRunStart, resetHistorianConsolidationState, userTurns, isPlaceholderTitle, forceHistorianForSession } from '../src/services/localHistorian.js';
import { appendCandidates } from '../src/services/memoryCandidates.js';

// 自动整理(Dream)只记下「起了没有、带什么参数」,不真跑(真跑要模型 + 记忆后端,和这里要证的开关无关)
const dream = vi.hoisted(() => ({ starts: [] as Array<{ slug: string; opts: any }> }));
vi.mock('../src/services/memoryDream.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/services/memoryDream.js')>()),
  startMemoryDream: (_userId: string, slug: string, opts: any = {}) => { dream.starts.push({ slug, opts }); return { state: 'idle', running: false }; },
}));

const USER = 'u1';
const DESKTOP = 'desktop/9.9.9';
const LONG = '这是一段足够长的实质对话内容,用来越过一百二十字的实质增量地板,免得补记和摘要被当成琐碎轮跳过。'.repeat(3);
const SECRET_REPLY = 'ASSISTANT-ONLY-REPLY-TEXT';

let home: string;
let seq: number;
/** 每次模型调用:哪种活、带的客户端标签、发出去的全文、这一次的任务(最后一条消息;补记的隐藏会话会带着前几次的任务)。 */
let calls: Array<{ kind: 'title' | 'upkeep' | 'other'; client?: string; text: string; last: string }>;
/** 后台额度用完:muse/ 的调用一律被拒(服务端那边的样子)。 */
let backgroundQuotaGone: boolean;
let titleFails: number;
let titleReply: string;
let upkeepReply: (() => string) | null;

const kindOf = (text: string): 'title' | 'upkeep' | 'other' =>
  text.includes('Write a title for a chat session') ? 'title' : text.includes('You work in the background on one conversation') ? 'upkeep' : 'other';

function writeConfig(memory: Record<string, unknown> = {}, muse: Record<string, unknown> = {}): void {
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    specialAgents: {
      historian: { enabled: true, modelId: 'old-historian-model', everyRounds: 3 },
      muse: { enabled: true, modelId: 'm-muse', ...muse },
      memory: { fillIn: true, summary: true, autoTitle: true, titleFollows: false, everyRounds: 3, autoEmoji: false, harnessCandidates: false, ...memory },
    },
  }), 'utf8');
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-fillin-'));
  process.env.TANGU_HOME = home;
  seq = 0;
  calls = [];
  backgroundQuotaGone = false;
  titleFails = 0;
  titleReply = '复习升降算符';
  upkeepReply = null;
  dream.starts = [];
  resetHistorianConsolidationState();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const brain: any = {
    llm: {
      resolveModelAndKey: async (id: string) => ({ model: { provider: 'test', name: id }, apiKey: 'k', baseUrl: 'b', apiModelId: id }),
      buildProviderPayload: async (o: any) => ({ messages: o.messages, client: o.client, model: o.apiModelId }),
      streamProviderCompletion: async (o: any) => {
        const text = JSON.stringify(o.payload.messages);
        const last = String(o.payload.messages.at(-1)?.content ?? '');
        const kind = kindOf(text);
        calls.push({ kind, client: o.payload.client, text, last });
        if (backgroundQuotaGone && String(o.payload.client || '').startsWith('muse/')) throw new Error('402 background quota exhausted');
        if (kind === 'title') {
          if (titleFails > 0) { titleFails--; throw new Error('upstream 503'); }
          return { content: titleReply, usage: { prompt_tokens: 1, completion_tokens: 1 } };
        }
        if (upkeepReply) return { content: upkeepReply(), usage: { prompt_tokens: 1, completion_tokens: 1 } };
        return { content: JSON.stringify({ summary: `第 ${seq} 轮之后的一段完整摘要,讲清楚这段对话在做什么`, memory_candidates: [] }), usage: { prompt_tokens: 1, completion_tokens: 1 } };
      },
    },
    users: { getUserById: async () => ({ username: 'u' }) },
    memory: { getMemory: async () => ({ content: '' }), getLog: async () => ({ date: 'd', content: '' }), appendLogEntry: async () => ({ date: 'd', time: 't' }), setMemory: async () => ({}) },
  };
  const billing: any = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  configureTangu({ host, brain, billing, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  writeConfig();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', ?, 'tangu', 'New Chat', 'm1', 'user')`, [USER]);
});

afterEach(() => {
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

type RoundOpts = { remember?: string; tool?: string; isError?: boolean; status?: string; message?: string; attachments?: Array<{ name: string }>; input?: Record<string, unknown>; session?: string };

/** 起一轮(还没收尾):run 行带用户原话 + 一条状态帧(生产里每个 run 都有事件,游标在同一秒里按事件 id 排先后)。 */
async function startRound(o: RoundOpts = {}): Promise<string> {
  const n = ++seq;
  const id = `R${String(n).padStart(4, '0')}`;
  const sid = o.session ?? 'S';
  const message = o.message ?? `第 ${n} 轮:${LONG}`;
  await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, input) VALUES (?, ?, ?, 'tangu', 'running', ?)`,
    [id, sid, USER, JSON.stringify(o.input ?? { message, attachments: o.attachments ?? [] })]);
  await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 0, 'status', '{"state":"running"}')`, [id]);
  if (o.remember != null) {
    await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 1, 'tool_result', ?)`,
      [id, JSON.stringify({ name: o.tool ?? 'remember', isError: !!o.isError, result: o.remember })]);
  }
  // 消息时间往后放:地板按 created_at(秒级)比,别让同一秒里的标记把这轮的话挡掉
  await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, created_at) VALUES (?, ?, 'user', ?, ?, datetime('now', ?))`,
    [`u${n}`, sid, message, n * 10, `+${n} minutes`]);
  return id;
}
async function finishRound(id: string, status = 'done', sid = 'S'): Promise<void> {
  await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, created_at) VALUES (?, ?, 'model', ?, ?, datetime('now', ?))`,
    [`a${id}`, sid, `${SECRET_REPLY} ${LONG}`, seq * 10 + 1, `+${seq} minutes`]);
  await query(`UPDATE agent_runs SET status = ? WHERE id = ?`, [status, id]);
}
/** 一整轮 + 收尾钩子(在 desktop/ 的对话上下文里调,和 agentLoop 一样)。 */
async function round(o: RoundOpts = {}, memScopeSlug?: string): Promise<string> {
  const id = await startRound(o);
  await finishRound(id, o.status ?? 'done', o.session ?? 'S');
  await runWithClientTag(DESKTOP, () => onUserRunDone(o.session ?? 'S', USER, memScopeSlug));
  return id;
}
const ADD = JSON.stringify({ ok: true, action: 'add', id: 'e1' });
const marks = async (): Promise<string[]> => (await query<any[]>(
  `SELECT detail FROM special_agent_log WHERE session_ref = 'S' AND action = ? ORDER BY created_at, detail`, [FILLIN_ACTION])).map((r) => String(r.detail));
const upkeep = () => calls.filter((c) => c.kind === 'upkeep');
const wantsMemory = (c: { last: string }) => c.last.includes('"memory_candidates": an array');
const wantsSummary = (c: { last: string }) => c.last.includes('"summary": an updated summary');

describe('① 补记从头数(纯游标)', () => {
  it('第 1 轮主模型记了 → 不补;之后数到 3 才补;补记标记和成功的记忆写入都从头数', async () => {
    const r1 = await startRound({ remember: ADD }); await finishRound(r1);
    let c = await fillInCursor('S');
    expect(c).toMatchObject({ rounds: 1, sinceRounds: 0, rememberedThisRound: true, lastDoneRunId: r1 });
    expect(fillInDue(c, 3)).toBe(false);
    for (const want of [1, 2]) {
      const r = await startRound(); await finishRound(r);
      c = await fillInCursor('S');
      expect(c.sinceRounds).toBe(want);
      expect(fillInDue(c, 3)).toBe(false);
    }
    const r4 = await startRound(); await finishRound(r4);
    c = await fillInCursor('S');
    expect(c).toMatchObject({ rounds: 4, sinceRounds: 3, rememberedThisRound: false, lastDoneRunId: r4 });
    expect(fillInDue(c, 3)).toBe(true);
    // 补记跑完落标记 → 从第 4 轮之后数
    await query(`INSERT INTO special_agent_log (id, user_id, agent, action, detail, session_ref) VALUES ('k1', ?, 'historian', ?, ?, 'S')`, [USER, FILLIN_ACTION, fillInDetail(r4, 'candidates=0')]);
    expect((await fillInCursor('S')).sinceRounds).toBe(0);
    const r5 = await startRound({ remember: JSON.stringify({ ok: true, action: 'forget', id: 'e1' }) }); await finishRound(r5);
    expect(await fillInCursor('S')).toMatchObject({ sinceRounds: 0, rememberedThisRound: true });
  });

  it('查、出错、被拦下、log_event、别的工具都不算记过;改 / 删 / 重复(已经记着)算', async () => {
    const notReset: RoundOpts[] = [
      { remember: JSON.stringify({ content: 'x', supportedActions: ['list', 'add'] }) },          // 只查
      { remember: JSON.stringify({ ok: false, error: 'version mismatch' }) },                       // 写失败
      { remember: 'Error: memory locked', isError: true },                                          // 工具报错
      { remember: JSON.stringify({ ok: true, action: 'add' }), tool: 'log_event' },                 // 当天日志不算长期记忆
      { remember: JSON.stringify({ ok: true, action: 'add' }), tool: 'remember_project' },          // 别的工具名里带 remember
    ];
    for (const [i, o] of notReset.entries()) {
      const r = await startRound(o); await finishRound(r);
      expect((await fillInCursor('S')).sinceRounds, JSON.stringify(o)).toBe(i + 1);
    }
    for (const result of [
      JSON.stringify({ ok: true, action: 'update', id: 'e1' }),
      JSON.stringify({ ok: true, action: 'add', duplicate: true, id: 'e1' }),
      '已记入长期记忆。',
      '已存在相同记忆，无需重复记录。',
    ]) {
      const r = await startRound({ remember: result }); await finishRound(r);
      expect((await fillInCursor('S')).sinceRounds, result).toBe(0);
    }
  });

  it('没收尾的轮(出错 / 被打断 / 还在跑)不算一轮;标记指向不存在的 run 不算从头数', async () => {
    const a = await startRound(); await finishRound(a);
    const b = await startRound(); await finishRound(b, 'error');
    await startRound(); // 还在跑
    await query(`INSERT INTO special_agent_log (id, user_id, agent, action, detail, session_ref) VALUES ('k9', ?, 'historian', ?, 'run:nope candidates=0', 'S')`, [USER, FILLIN_ACTION]);
    expect(await fillInCursor('S')).toMatchObject({ rounds: 1, sinceRounds: 1, lastDoneRunId: a });
  });

  it('fillInDue:第 1 轮就看;没记的轮数 0 不看;every 非法按 1', () => {
    expect(fillInDue({ rounds: 1, sinceRounds: 1 }, 3)).toBe(true);
    expect(fillInDue({ rounds: 1, sinceRounds: 0 }, 3)).toBe(false);
    expect(fillInDue({ rounds: 5, sinceRounds: 2 }, 3)).toBe(false);
    expect(fillInDue({ rounds: 5, sinceRounds: 3 }, 3)).toBe(true);
    expect(fillInDue({ rounds: 5, sinceRounds: 1 }, 0)).toBe(true);
  });
});

describe('② 补记 × 摘要的节奏(onUserRunDone)', () => {
  it('摘要按总轮数(1、3、6…),补记按没记的轮数;同一轮都到点只调一次', async () => {
    await round();                    // 1:补记(第 1 轮)+ 摘要(第 1 轮)→ 一次调用两样都要
    expect(upkeep()).toHaveLength(1);
    expect(wantsMemory(upkeep()[0]) && wantsSummary(upkeep()[0])).toBe(true);
    await round({ remember: ADD });   // 2:主模型记了;摘要不到点 → 不调
    expect(upkeep()).toHaveLength(1);
    await round();                    // 3:摘要到点(3 % 3);补记只数到 1 → 只要摘要
    expect(upkeep()).toHaveLength(2);
    expect(wantsSummary(upkeep()[1])).toBe(true);
    expect(wantsMemory(upkeep()[1])).toBe(false);
    await round();                    // 4:都不到点
    expect(upkeep()).toHaveLength(2);
    await round();                    // 5:补记数到 3 → 只补记(摘要不到点)
    expect(upkeep()).toHaveLength(3);
    expect(wantsMemory(upkeep()[2])).toBe(true);
    expect(wantsSummary(upkeep()[2])).toBe(false);
    await round();                    // 6:摘要到点;补记刚在 5 补过,只数到 1
    expect(upkeep()).toHaveLength(4);
    expect(wantsSummary(upkeep()[3]) && !wantsMemory(upkeep()[3])).toBe(true);
    expect(await marks()).toEqual([fillInDetail('R0001', 'candidates=0'), fillInDetail('R0005', 'candidates=0')]);
  });

  it('正对照:到点那一轮主模型自己记了 → 补记不跑(哪怕带纠正信号)', async () => {
    await round(); await round(); await round();
    const before = upkeep().length;
    const r = await startRound({ remember: ADD }); await finishRound(r);
    await runWithClientTag(DESKTOP, () => onUserRunDone('S', USER, undefined, false, ['The user corrected the agent.']));
    expect(upkeep().slice(before).filter(wantsMemory)).toHaveLength(0);
  });

  it('补记关着:摘要照自己的节奏;都关着:一次都不调', async () => {
    writeConfig({ fillIn: false });
    await round(); await round(); await round();
    expect(upkeep()).toHaveLength(2);
    expect(upkeep().some(wantsMemory)).toBe(false);
    writeConfig({ fillIn: false, summary: false });
    calls = [];
    await round(); await round(); await round();
    expect(calls).toHaveLength(0);
  });
});

describe('③ 计费:muse/ 进后台额度', () => {
  it('补记 / 摘要在 desktop/ 的对话里起,调用照样打 muse/,用卜算子那一格模型', async () => {
    await round();
    await round(); await round();
    expect(upkeep().length).toBeGreaterThan(0);
    for (const c of upkeep()) expect(c.client).toMatch(/^muse\//);
    expect(calls.every((c) => !c.text.includes('old-historian-model'))).toBe(true);
  });

  it('后台额度用完:补记停、不落标记、下一轮接着数;标题照样起(走对话的 AI 额度)', async () => {
    backgroundQuotaGone = true;
    const r1 = await startRound({ message: '帮我复习量子力学里的升降算符' });
    const titled = await new Promise<string | null>((resolve) => {
      runWithClientTag(DESKTOP, () => onUserRunStart('S', USER, '帮我复习量子力学里的升降算符', undefined, resolve));
      setTimeout(() => resolve(null), 1500);
    });
    expect(titled).toBe('复习升降算符');
    expect(calls.find((c) => c.kind === 'title')?.client).toBe(DESKTOP);
    await finishRound(r1);
    await runWithClientTag(DESKTOP, () => onUserRunDone('S', USER));
    expect(upkeep()).toHaveLength(1);           // 试过一次,被拒
    expect(await marks()).toEqual([]);
    await round();
    expect((await fillInCursor('S')).sinceRounds).toBe(2); // 没落标记,接着数
    backgroundQuotaGone = false;
    await round();                               // 第 3 轮:没记的轮数 3 → 补
    expect(await marks()).toEqual([fillInDetail('R0003', 'candidates=0')]);
  });

  it('卜算子总开关关着,补记照跑(它只归记忆维护那组开关管)', async () => {
    writeConfig({}, { enabled: false });
    await round();
    expect(upkeep().filter(wantsMemory)).toHaveLength(1);
    expect(await marks()).toHaveLength(1);
  });

  it('分身(Stand-in)不补记,摘要照写', async () => {
    await round({}, 'aria-standin-wx1');
    expect(upkeep()).toHaveLength(1);
    expect(wantsMemory(upkeep()[0])).toBe(false);
    expect(wantsSummary(upkeep()[0])).toBe(true);
    expect(await marks()).toEqual([]);
  });
});

describe('④ 起标题:只看用户发的话', () => {
  const startTitle = (message: string, sid = 'S') => new Promise<string | null>((resolve) => {
    runWithClientTag(DESKTOP, () => onUserRunStart(sid, USER, message, undefined, resolve));
    setTimeout(() => resolve(null), 600);
  });
  const titleCalls = () => calls.filter((c) => c.kind === 'title');

  it('第一句太短 → 等下一句;第二句起的时候只带两句用户原话,不带 Agent 的回复', async () => {
    const r1 = await startRound({ message: 'hi' });
    expect(await startTitle('hi')).toBeNull();
    expect(titleCalls()).toHaveLength(0);
    await finishRound(r1);
    await startRound({ message: '我在复习升降算符,除了角动量还有别的吗' });
    expect(await startTitle('我在复习升降算符,除了角动量还有别的吗')).toBe('复习升降算符');
    const [t] = titleCalls();
    expect(t.text).toContain('User: hi');
    expect(t.text).toContain('除了角动量还有别的吗');
    expect(t.text).not.toContain(SECRET_REPLY);
  });

  it('只有附件:用文件名,等到第 3 句还没字就用手上有的', async () => {
    const r1 = await startRound({ message: '', attachments: [{ name: 'lecture-7.pdf' }] });
    expect(await startTitle('')).toBeNull();
    await finishRound(r1);
    const r2 = await startRound({ message: '?' });
    expect(await startTitle('?')).toBeNull();
    await finishRound(r2);
    await startRound({ message: '嗯' });
    expect(await startTitle('嗯')).toBe('复习升降算符');
    expect(titleCalls()[0].text).toContain('lecture-7.pdf');
  });

  it('失败 → 下一轮再试(仍只看用户的话);起过就不再起;第 4 轮起不再试', async () => {
    titleFails = 1;
    const r1 = await startRound({ message: '帮我复习量子力学里的升降算符' });
    expect(await startTitle('帮我复习量子力学里的升降算符')).toBeNull();
    await finishRound(r1);
    await startRound({ message: '继续讲讲' });
    expect(await startTitle('继续讲讲')).toBe('复习升降算符');
    expect(titleCalls()).toHaveLength(2);
    expect(titleCalls()[1].text).not.toContain(SECRET_REPLY);
    await query(`UPDATE agent_runs SET status = 'done' WHERE status = 'running'`);
    await startRound({ message: '再来一题' });
    expect(await startTitle('再来一题')).toBeNull();
    expect(titleCalls()).toHaveLength(2);

    // 另一个会话:一直失败,到第 4 句就不再花 AI 额度
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('T', ?, 'tangu', 'New Chat', 'm1', 'user')`, [USER]);
    titleFails = 99;
    for (const m of ['第一句话说得比较长一点', '第二句', '第三句']) {
      const r = await startRound({ message: m, session: 'T' });
      await startTitle(m, 'T');
      await finishRound(r, 'done', 'T');
    }
    const before = titleCalls().length;
    await startRound({ message: '第四句', session: 'T' });
    expect(await startTitle('第四句', 'T')).toBeNull();
    expect(titleCalls().length).toBe(before);
  });

  it('/branch 出来的会话:用分支里用户发的第一句,不读继承来的旧消息', async () => {
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, parent_session_id) VALUES ('B', ?, 'tangu', 'New Chat', 'm1', 'user', 'S')`, [USER]);
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES ('bu0', 'B', 'user', 'PARENT-USER-TEXT 继承来的旧问题', 1), ('ba0', 'B', 'model', 'PARENT-REPLY 继承来的旧回答', 2)`);
    await startRound({ message: '换个思路:用矩阵表示讲一遍', session: 'B' });
    expect(await startTitle('换个思路:用矩阵表示讲一遍', 'B')).toBe('复习升降算符');
    const t = titleCalls()[0].text;
    expect(t).toContain('用矩阵表示讲一遍');
    expect(t).not.toContain('PARENT-USER-TEXT');
    expect(t).not.toContain('PARENT-REPLY');
  });

  it('标题已经不是占位 / 用户手改过 / 起标题关着:都不调模型', async () => {
    await query(`UPDATE chat_sessions SET title = '我自己起的' WHERE id = 'S'`);
    await startRound({ message: '帮我复习量子力学里的升降算符' });
    expect(await startTitle('帮我复习量子力学里的升降算符')).toBeNull();
    await query(`UPDATE chat_sessions SET title = 'New Chat', title_manual = TRUE WHERE id = 'S'`);
    expect(await startTitle('帮我复习量子力学里的升降算符')).toBeNull();
    await query(`UPDATE chat_sessions SET title_manual = FALSE WHERE id = 'S'`);
    writeConfig({ autoTitle: false });
    expect(await startTitle('帮我复习量子力学里的升降算符')).toBeNull();
    expect(titleCalls()).toHaveLength(0);
  });

  it('图标和标题同一次起;用户手选过图标就只要标题', async () => {
    writeConfig({ autoEmoji: true });
    titleReply = JSON.stringify({ title: '复习升降算符', emoji: '🧲' });
    await startRound({ message: '帮我复习量子力学里的升降算符' });
    expect(await startTitle('帮我复习量子力学里的升降算符')).toBe('复习升降算符');
    expect(titleCalls()).toHaveLength(1);
    expect(titleCalls()[0].text).toContain('"title\\": the title');
    await new Promise((r) => setTimeout(r, 50));
    expect((await query<any[]>(`SELECT emoji FROM chat_sessions WHERE id = 'S'`))[0].emoji).toBe('🧲');
  });

  it('userTurns 跳过机器起的轮(子会话回报 / 会话消息 / 自动续跑 / 后台更新);isPlaceholderTitle 认前端写的原话前 30 字', async () => {
    await startRound({ input: { message: '子会话回报', childReport: true } });
    await startRound({ input: { message: '自动续跑', trigger: 'recovery' } });
    await startRound({ input: { message: '真正的用户第一句' } });
    expect((await userTurns('S')).map((t) => t.text)).toEqual(['真正的用户第一句']);
    expect(isPlaceholderTitle('真正的用户第一', '真正的用户第一句')).toBe(true);
    expect(isPlaceholderTitle('New Chat', 'x')).toBe(true);
    expect(isPlaceholderTitle('复习升降算符', '帮我复习量子力学里的升降算符')).toBe(false);
  });
});

describe('⑤ Codex 评审后补的钉子', () => {
  it('轮的先后按时刻比,不按字符串:PostgreSQL 给的 Date 跨了星期也排得对;同一秒按第一条事件', () => {
    // 按本地时间造:String(Date) 输出的是本地时区的星期,写死 UTC 时刻的话换个时区这两个时刻就落在同一天
    const thu = { id: 'R1', created_at: new Date(2026, 11, 3, 23, 59, 59), first_ev: 1 };
    const fri = { id: 'R2', created_at: new Date(2026, 11, 4, 0, 0, 1), first_ev: 2 };
    expect(String(fri.created_at) < String(thu.created_at)).toBe(true); // 字符串比会把周五排到周四前面
    expect([fri, thu].sort(byRunOrder).map((r) => r.id)).toEqual(['R1', 'R2']);
    const a = { id: 'Rb', created_at: '2026-12-04 10:00:00', first_ev: 5 };
    const b = { id: 'Ra', created_at: '2026-12-04 10:00:00', first_ev: 9 };
    const queued = { id: 'R0', created_at: '2026-12-04 10:00:00', first_ev: null };
    expect([queued, b, a].sort(byRunOrder).map((r) => r.id)).toEqual(['Rb', 'Ra', 'R0']);
  });

  it('上一轮晚到的事件(异步标题帧)不会把它排到下一轮后面', async () => {
    const r1 = await startRound({ remember: ADD }); await finishRound(r1);
    const r2 = await startRound(); await finishRound(r2);
    await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 9, 'session_title', '{}')`, [r1]); // r1 的事件比 r2 的都新
    expect(await fillInCursor('S')).toMatchObject({ sinceRounds: 1, rememberedThisRound: false, lastDoneRunId: r2 });
  });

  it('回答里没有候选字段(只回了摘要):摘要照写,补记不落标记,下一轮再来', async () => {
    upkeepReply = () => JSON.stringify({ summary: '只回了摘要的一段完整摘要,讲清楚这段对话在做什么' });
    await round();
    expect(upkeep()).toHaveLength(1);
    expect(await marks()).toEqual([]);
    expect((await query<any[]>(`SELECT summary FROM chat_sessions WHERE id = 'S'`))[0].summary).toContain('只回了摘要');
  });

  it('第一份摘要不被 run 起点写下的图标挡住(长问题配短回复)', async () => {
    writeConfig({ fillIn: false });
    const id = `R${String(++seq).padStart(4, '0')}`;
    await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, input) VALUES (?, 'S', ?, 'tangu', 'done', '{"message":"q"}')`, [id, USER]);
    await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 0, 'status', '{}')`, [id]);
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, created_at) VALUES ('uq', 'S', 'user', ?, 1, datetime('now', '-1 minutes'))`, [LONG]);
    await query(`INSERT INTO special_agent_log (id, user_id, agent, action, detail, session_ref) VALUES ('ic', ?, 'historian', 'icon_updated', '🧲', 'S')`, [USER]);
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, created_at) VALUES ('aq', 'S', 'model', '好的。', 2, datetime('now', '+1 minutes'))`);
    await runWithClientTag(DESKTOP, () => onUserRunDone('S', USER));
    expect(upkeep()).toHaveLength(1);
  });

  it('起标题:回了 JSON 却没给标题 → 算没起成,下一轮再试;机器轮不占「最多等到第 3 句」的名额', async () => {
    const startTitle = (message: string) => new Promise<string | null>((resolve) => {
      runWithClientTag(DESKTOP, () => onUserRunStart('S', USER, message, undefined, resolve));
      setTimeout(() => resolve(null), 600);
    });
    writeConfig({ autoEmoji: true });
    titleReply = '{}';
    const r1 = await startRound({ message: '帮我复习量子力学里的升降算符' });
    expect(await startTitle('帮我复习量子力学里的升降算符')).toBeNull();
    expect((await query<any[]>(`SELECT title FROM chat_sessions WHERE id = 'S'`))[0].title).toBe('New Chat');
    await finishRound(r1);
    // 三个机器轮(子会话回报 / 会话消息 / 自动续跑)之后用户才说第二句:仍在窗口里
    for (const input of [{ message: '回报', childReport: true }, { message: '传话', fromSession: 's2' }, { message: '续跑', trigger: 'recovery' }]) {
      const r = await startRound({ input }); await finishRound(r);
    }
    titleReply = JSON.stringify({ title: '复习升降算符', emoji: '🧲' });
    await startRound({ message: '再讲讲谐振子' });
    expect(await startTitle('再讲讲谐振子')).toBe('复习升降算符');
  });
});

// 12-05 记忆页第 2 步:「让 Agent 记住你」关 → 补记(含项目记忆 / 工作方法提名)和自动整理都停,摘要照常;
// 「每天整理一次」关 → 只有自动整理不起(补记照跑);私聊「新会话(先总结记忆)」的强制补记也看「记住你」。
describe('⑥ 设置 › 记忆:记住你 / 每天整理', () => {
  /** 收件箱里攒够 5 条候选 → 每个做过事的轮都会去看要不要自动整理。 */
  const seedInbox = () => appendCandidates('xyra', 'S', ['用户住在杭州', '用户喜欢喝茶', '用户用 Vim', '用户每周五发版', '用户的猫叫团子']);

  it('正对照:都开着 → 补记 + 摘要一次调用,攒够候选后起自动整理(automatic)', async () => {
    seedInbox();
    await round();
    expect(upkeep()).toHaveLength(1);
    expect(wantsMemory(upkeep()[0]) && wantsSummary(upkeep()[0])).toBe(true);
    expect(dream.starts).toEqual([{ slug: 'xyra', opts: expect.objectContaining({ automatic: true }) }]);
  });

  it('记住你关:补记不跑、不落标记,摘要照写;自动整理不起;强制补记也不起', async () => {
    writeConfig({ remember: false });
    seedInbox();
    await round();
    expect(upkeep()).toHaveLength(1);
    expect(wantsMemory(upkeep()[0])).toBe(false);
    expect(wantsSummary(upkeep()[0])).toBe(true);
    expect(await marks()).toEqual([]);
    expect(dream.starts).toEqual([]);
    expect(forceHistorianForSession('S', USER)).toBeNull();
    // 补记和摘要都关着的那条路(只看要不要整理)同样不起
    writeConfig({ remember: false, fillIn: false, summary: false });
    await round();
    expect(dream.starts).toEqual([]);
  });

  it('每天整理关:补记照跑,只有自动整理不起;补记和摘要都关着的那条路也不起', async () => {
    writeConfig({ dailyTidy: false });
    seedInbox();
    await round();
    expect(upkeep().filter(wantsMemory)).toHaveLength(1);
    expect(await marks()).toHaveLength(1);
    expect(dream.starts).toEqual([]);
    writeConfig({ dailyTidy: false, fillIn: false, summary: false });
    await round();
    expect(dream.starts).toEqual([]);
    // 对照:同一条路在每天整理开着时会起
    writeConfig({ fillIn: false, summary: false });
    await round();
    expect(dream.starts).toHaveLength(1);
  });
});

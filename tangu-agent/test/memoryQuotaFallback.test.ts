/**
 * 记忆的退路:后台模型的额度用完时,补记 / 摘要 / 起标题改用这个对话的模型(services/memoryQuotaFallback.ts)。
 * 真 SQLite(内存)+ TANGU_HOME 临时目录 + 脚本化模型;断言打在发出去的模型和标签上。
 * 跑:cd Forsion-Genesis/tangu-agent && npx vitest run test/memoryQuotaFallback.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { LlmError } from '../src/core/types.js';
import { DEFAULT_AGENT_SLUG } from '../src/core/tanguHome.js';
import { currentRunClientTag, runWithClientTag } from '../src/seams/runContext.js';
import { FILLIN_ACTION } from '../src/services/memoryFillIn.js';
import { forceHistorianForSession, onUserRunDone, onUserRunStart, resetHistorianConsolidationState } from '../src/services/localHistorian.js';
import { memoryModelOut } from '../src/services/memoryQuotaFallback.js';
import { appendCandidates, readCandidates } from '../src/services/memoryCandidates.js';

const dream = vi.hoisted(() => ({ starts: [] as unknown[] }));
vi.mock('../src/services/memoryDream.js', async (orig) => ({
  ...(await orig<typeof import('../src/services/memoryDream.js')>()),
  startMemoryDream: (...a: unknown[]) => { dream.starts.push(a); return { state: 'idle', running: false }; },
}));

const USER = 'u1';
const DESKTOP = 'desktop/9.9.9';
const CHAT = 'kimi/k3';
const HOSTED = 'cloud-luna';
const LONG = '这是一段足够长的实质对话内容,用来越过一百二十字的实质增量地板,免得补记和摘要被当成琐碎轮跳过。'.repeat(3);
const limit = () => new LlmError(429, 'The usage limit has been reached (resets in ~600 min, at 2099-01-01T00:00:00.000Z)');
const hostedOut = () => new LlmError(402, 'token_quota_exceeded');

let home: string;
let seq: number;
let calls: Array<{ title: boolean; model: string; client?: string; logged?: string }>;
/** 这次调用要抛的错;null = 正常回答。 */
let refuse: (c: { model: string; client?: string }) => Error | null;
let reply: () => string;
let account: Record<string, any> | null;

const memoryCfg = { fillIn: true, summary: true, autoTitle: true, titleFollows: false, everyRounds: 1, autoEmoji: false, harnessCandidates: false };
const writeConfig = (memory: Record<string, unknown> = {}, museModel = 'codex/luna'): void => writeFileSync(join(home, 'config.json'), JSON.stringify({
  specialAgents: { muse: { enabled: false, modelId: museModel }, memory: { ...memoryCfg, ...memory } },
}), 'utf8');

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-fallback-'));
  process.env.TANGU_HOME = home;
  seq = 0; calls = []; refuse = () => null; account = null; dream.starts = [];
  reply = () => JSON.stringify({ summary: `第 ${seq} 轮之后的一段完整摘要,讲清楚这段对话在做什么`, memory_candidates: [`群通知不超过三句话,第 ${seq} 条`] });
  resetHistorianConsolidationState();
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const brain: any = {
    cloud: { accountBinding: () => 'a', request: async () => (account ? { status: 200, json: account } : { status: 503, json: null }) },
    models: { hasDirectModel: (id: string) => id.includes('/'), listModels: async () => [] },
    llm: {
      resolveModelAndKey: async (id: string) => ({ model: { provider: 'test', name: id }, apiKey: 'k', baseUrl: 'b', apiModelId: id }),
      // 和真接缝一样:没显式给 client 就继承当前作用域的标签
      buildProviderPayload: async (o: any) => ({ messages: o.messages, client: o.client ?? currentRunClientTag(), model: o.apiModelId }),
      streamProviderCompletion: async ({ payload }: any) => {
        const title = JSON.stringify(payload.messages).includes('Write a title for a chat session');
        calls.push({ title, model: payload.model, client: payload.client });
        const err = refuse(payload);
        if (err) throw err;
        return { content: title ? '群通知的写法' : reply(), usage: { prompt_tokens: 1, completion_tokens: 1 } };
      },
    },
    users: { getUserById: async () => ({ username: 'u' }) },
    memory: { getMemory: async () => ({ content: '' }), getLog: async () => ({ date: 'd', content: '' }), appendLogEntry: async () => ({ date: 'd', time: 't' }), setMemory: async () => ({}) },
  };
  const billing: any = { calculateCost: async () => 0, logApiUsage: async (...a: any[]) => { calls.at(-1)!.logged = `${a[1]} ${a[11] ?? currentRunClientTag()}`; } };
  configureTangu({ host, brain, billing, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  writeConfig();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', ?, 'tangu', 'New Chat', ?, 'user')`, [USER, CHAT]);
});
afterEach(() => { delete process.env.TANGU_HOME; rmSync(home, { recursive: true, force: true }); });

async function round(o: { model?: string; client?: string | null; slug?: string; remote?: boolean; tool?: string } = {}): Promise<void> {
  const n = ++seq;
  const id = `R${n}`;
  const client = o.client === undefined ? DESKTOP : o.client;
  await query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, model_id, input) VALUES (?, 'S', ?, 'tangu', 'done', ?, ?)`,
    [id, USER, o.model ?? CHAT, JSON.stringify({ message: LONG, attachments: [], ...(client && { client }) })]);
  await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES (?, 0, 'status', '{}')`, [id]);
  for (const role of ['user', 'model']) {
    await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp, created_at) VALUES (?, 'S', ?, ?, ?, datetime('now', ?))`,
      [`${role}${n}`, role, `第 ${n} 轮 ${LONG}`, n * 10 + (role === 'user' ? 0 : 1), `+${n} minutes`]);
  }
  if (o.tool) await query('UPDATE chat_messages SET tool_calls = ? WHERE id = ?', [JSON.stringify([{ id: 'c', function: { name: o.tool } }]), `model${n}`]);
  await runWithClientTag(client ?? undefined, () => onUserRunDone('S', USER, o.slug, !!o.remote));
}
/** 用户紧接着又发一句(还在排队)。 */
const nextRound = (model: string): Promise<unknown> => query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, model_id, input) VALUES ('NEXT', 'S', ?, 'tangu', 'queued', ?, '{}')`, [USER, model]);
const marks = async (): Promise<number> => (await query<any[]>(`SELECT 1 FROM special_agent_log WHERE action = ?`, [FILLIN_ACTION])).length;
const candidates = (): string[] => readCandidates(DEFAULT_AGENT_SLUG).map((c) => c.text);
const seen = (): string[] => calls.map((c) => `${c.model} ${String(c.client).replace(/\/.*/, '')}`);
const bgOut = (err = limit) => { refuse = (c) => (c.model === 'codex/luna' ? err() : null); };

describe('额度用完 → 换成对话的模型', () => {
  it('换一次,带对话的标签,记账也记在对话模型上;候选和标记照落', async () => {
    bgOut();
    await round();
    expect(seen()).toEqual(['codex/luna muse', `${CHAT} desktop`]);
    expect(calls[1].logged).toBe(`${CHAT} ${DESKTOP}`);
    expect(candidates()).toHaveLength(1);
    expect(await marks()).toBe(1);
    expect((await query<any[]>(`SELECT summary FROM chat_sessions WHERE id = 'S'`))[0].summary).toContain('完整摘要');
  });

  it('已知没恢复:下一轮直接用对话的模型;换了后台模型马上换回去', async () => {
    bgOut();
    await round();
    await round();
    expect(seen()).toEqual(['codex/luna muse', `${CHAT} desktop`, `${CHAT} desktop`]);
    expect(await memoryModelOut(USER)).toBe(true);
    writeConfig({}, 'grok/fast');
    expect(await memoryModelOut(USER)).toBe(false);
    await round();
    expect(seen().at(-1)).toBe('grok/fast muse');
  });

  it('记一小时就忘:到点先试后台模型,成了就换回去', async () => {
    bgOut();
    await round();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 });
    try {
      refuse = () => null;
      await round();
      expect(seen().at(-1)).toBe('codex/luna muse');
      expect(await memoryModelOut(USER)).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('对话那一轮没有标签:换过去也不带 muse/', async () => {
    bgOut();
    await round({ client: null });
    expect(seen()).toEqual(['codex/luna muse', `${CHAT} undefined`]);
  });

  it('那一轮自己换过后备模型:用换过去的那个', async () => {
    bgOut();
    await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('R1', 9, 'status', ?)`, [JSON.stringify({ phase: 'model_fallback', reason: 'quota', to: 'grok/4' })]);
    await round();
    expect(seen().at(-1)).toBe('grok/4 desktop');
  });

  it('报错里写了恢复时刻、不到一小时的:到那一刻就先试回后台模型', async () => {
    const at = new Date(Date.now() + 10 * 60_000).toISOString();
    bgOut(() => new LlmError(429, `The usage limit has been reached (resets in ~10 min, at ${at})`));
    await round();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });
    try {
      refuse = () => null;
      await round();
      expect(seen().at(-1)).toBe('codex/luna muse');
    } finally { vi.useRealTimers(); }
  });

  it('私聊换新会话时的那次补记也有退路', async () => {
    writeConfig({ everyRounds: 20, summary: false });
    await round();
    calls = [];
    bgOut();
    await forceHistorianForSession('S', USER);
    expect(seen()).toEqual(['codex/luna muse', `${CHAT} desktop`]);
  });

  it('整理不换:候选留着,不起 Dream;额度还在时照常起', async () => {
    appendCandidates(DEFAULT_AGENT_SLUG, 'S', ['旧候选一', '旧候选二', '旧候选三', '旧候选四', '旧候选五']);
    bgOut();
    await round();
    expect(dream.starts).toHaveLength(0);
    expect(candidates()).toHaveLength(6);
    resetHistorianConsolidationState();
    refuse = () => null;
    await round();
    expect(dream.starts).toHaveLength(1);
  });
});

describe('不换的情况', () => {
  it.each([
    ['断网', () => new TypeError('fetch failed')],
    ['超时', () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')],
    ['限流', () => new LlmError(429, 'Rate limit reached for TPM. Please try again in 3.8s')],
    ['上游 500', () => new LlmError(500, 'internal error')],
  ])('%s:不换,不落标记', async (_name, err) => {
    bgOut(err as never);
    await round();
    expect(seen()).toEqual(['codex/luna muse']);
    expect(await marks()).toBe(0);
  });

  it('回答解析不了:不换', async () => {
    reply = () => 'not json';
    await round();
    expect(seen()).toEqual(['codex/luna muse']);
  });

  it('开关关着:停着,不落标记;恢复后下一轮就补', async () => {
    writeConfig({ chatModelFallback: false });
    bgOut();
    await round();
    expect(seen()).toEqual(['codex/luna muse']);
    expect(await marks()).toBe(0);
    expect(await memoryModelOut(USER)).toBe(true);
    refuse = () => null;
    await round();
    expect(await marks()).toBe(1);
  });

  it('对话的模型也用完了:这次不补、不落标记,下一轮接着数', async () => {
    refuse = limit;
    await round();
    expect(seen()).toEqual(['codex/luna muse', `${CHAT} desktop`]);
    expect(await marks()).toBe(0);
    expect(candidates()).toHaveLength(0);
    refuse = () => null;
    await round();
    expect(await marks()).toBe(1);
  });

  it('等后台模型回话时,用户换了别的模型又发一句:不发给刚换掉的那个', async () => {
    bgOut(() => { void nextRound('local/llama'); return limit(); });
    await round();
    expect(seen()).toEqual(['codex/luna muse']);
    expect(await marks()).toBe(0);
  });

  it('等后台模型回话时,会话调了电脑历史 / 关了「让 Agent 记住你」:手上的内容不再发出去', async () => {
    bgOut(() => { void query(`UPDATE chat_messages SET tool_calls = ? WHERE id = 'model1'`, [JSON.stringify([{ id: 'c', function: { name: 'read_computer_history' } }])]); return limit(); });
    await round();
    expect(seen()).toEqual(['codex/luna muse']);
    calls = [];
    await query(`UPDATE chat_messages SET tool_calls = NULL`);
    bgOut(() => { writeConfig({ remember: false }); return limit(); });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 });
    try { await round(); } finally { vi.useRealTimers(); }
    expect(seen()).toEqual(['codex/luna muse']);
    expect(candidates()).toHaveLength(0);
  });

  it('对话用的就是同一个自接模型:不重复撞', async () => {
    refuse = limit;
    await round({ model: 'codex/luna' });
    expect(seen()).toEqual(['codex/luna muse']);
  });
});

describe('几道闸照旧:退路不绕过', () => {
  const memoryAsked = (): boolean => candidates().length > 0;
  it('远程来源的一轮:摘要可以换模型写,候选不记', async () => {
    bgOut();
    await round({ remote: true });
    expect(seen()).toContain(`${CHAT} desktop`);
    expect(memoryAsked()).toBe(false);
    expect(await marks()).toBe(0);
  });
  it('分身不补记', async () => {
    bgOut();
    await round({ slug: 'aria-standin-wx1' });
    expect(readCandidates('aria-standin-wx1')).toHaveLength(0);
    expect(await marks()).toBe(0);
  });
  it('「让 Agent 记住你」关着不补记', async () => {
    writeConfig({ remember: false });
    bgOut();
    await round();
    expect(memoryAsked()).toBe(false);
    expect(await marks()).toBe(0);
  });
  it('调过电脑历史的会话不补记', async () => {
    bgOut();
    await round({ tool: 'read_computer_history' });
    expect(memoryAsked()).toBe(false);
    expect(await marks()).toBe(0);
  });
});

describe('托管模型:后台额度和 AI 额度是两桶', () => {
  const view = (bgLeft: number, mainLeft = 50) => ({
    dailyLimit: -1, dailyRemaining: -1, weeklyLimit: 100, weeklyRemaining: mainLeft, weeklyResetAt: '2099-01-05',
    background: { dailyLimit: -1, dailyRemaining: -1, weeklyLimit: 15, weeklyRemaining: bgLeft, autoMain: false, modelId: HOSTED },
  });
  beforeEach(() => { writeConfig({}, HOSTED); refuse = (c) => (c.model === HOSTED && c.client?.startsWith('muse/') ? hostedOut() : null); });

  it('对话用的就是云端后台模型:换掉标签就跑得动', async () => {
    account = view(0);
    await round({ model: HOSTED });
    expect(seen()).toEqual([`${HOSTED} muse`, `${HOSTED} desktop`]);
    expect(await marks()).toBe(1);
  });
  it('余额说后台额度回来了:下一轮马上换回去,不等一小时', async () => {
    account = view(0);
    await round();
    refuse = () => null;
    account = view(5);
    await round();
    expect(seen()).toEqual([`${HOSTED} muse`, `${CHAT} desktop`, `${HOSTED} muse`]);
  });
  it('AI 额度也空了:不去撞,免得动用积分', async () => {
    account = view(0, 0);
    await round({ model: HOSTED });
    expect(seen()).toEqual([`${HOSTED} muse`]);
    expect(await marks()).toBe(0);
  });
  it('开着「用积分继续」、AI 额度只剩一点:不换(超出的部分会扣积分);没开的照换', async () => {
    account = { ...view(0, 3), pointsAutoDeduct: true };
    await round({ model: HOSTED });
    expect(seen()).toEqual([`${HOSTED} muse`]);
    account = view(0, 3);
    await round({ model: HOSTED });
    expect(seen().at(-1)).toBe(`${HOSTED} desktop`);
  });
  it('余额读不到:不换到托管模型', async () => {
    account = null;
    await round({ model: HOSTED });
    expect(seen()).toEqual([`${HOSTED} muse`]);
  });
});

describe('起标题', () => {
  const title = (runId?: string): Promise<string | null> => new Promise((resolve) => {
    void query(`INSERT INTO agent_runs (id, session_id, user_id, app_id, status, model_id, input) VALUES ('T1', 'S', ?, 'tangu', 'running', ?, ?)`, [USER, CHAT, JSON.stringify({ message: '群通知怎么写', client: DESKTOP })])
      .then(() => runWithClientTag(DESKTOP, () => onUserRunStart('S', USER, '群通知怎么写', undefined, resolve, runId)));
    setTimeout(() => resolve(null), 800);
  });
  it('自己接的订阅用完了:用这个对话的模型起', async () => {
    bgOut();
    expect(await title()).toBe('群通知的写法');
    expect(seen()).toEqual(['codex/luna desktop', `${CHAT} desktop`]);
  });
  it('等的时候又排了一轮、选的是别的模型:标题不发给那一个', async () => {
    await query(`INSERT INTO agent_run_events (run_id, seq, type, payload) VALUES ('T1', 0, 'status', '{}')`); // 已经开跑的一轮排在还没开跑的前面
    bgOut(() => { void nextRound('grok/4'); return limit(); });
    expect(await title('T1')).toBeNull();
    expect(seen()).toEqual(['codex/luna desktop']);
  });
  it('开关关着:不换,留着占位', async () => {
    writeConfig({ chatModelFallback: false });
    bgOut();
    expect(await title()).toBeNull();
    expect(seen()).toEqual(['codex/luna desktop']);
  });
});

it('config.json 坏了:读不出 = 不知道,按关', async () => {
  const { chatModelFallbackOn } = await import('../src/services/specialAgentsConfig.js');
  expect(chatModelFallbackOn()).toBe(true); // 没设过 = 开
  writeFileSync(join(home, 'config.json'), '{ broken', 'utf8');
  for (const f of ['config.json.bak', 'config.json.lastgood']) rmSync(join(home, f), { force: true });
  expect(chatModelFallbackOn()).toBe(false);
});

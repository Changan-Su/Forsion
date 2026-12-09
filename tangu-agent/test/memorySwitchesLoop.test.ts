/**
 * 「设置 › 记忆」两个开关在真 loop 上(12-05 记忆页第 2 步):本机引擎在 run 起点读一次 config.json 的 memory 段,
 * 同一份值管系统提示和工具面。真内存 SQLite + 真本机记忆后端 + 真 loop,假模型每轮直接收尾、记下发出去的整包。
 *   记住你关:Agent 记忆 / 人的本子 / 画像都不进系统提示(人写的 AGENT.md 要求照给),个人文件夹那段不提 MEMORY.md,没有 remember;
 *   过去的对话关:没有 search_sessions / read_session,指引里不提它们;
 *   两项都开:和今天一样(正对照,同一份种子)。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { createLocalMemoryBrain } from '../src/adapters/standalone/localMemoryBrain.js';
import { createMemoryRepository } from '../src/services/memoryRepository.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { createRun, getRun } from '../src/services/runStore.js';
import { enqueueRun } from '../src/services/agentLoop.js';
import { saveAgent } from '../src/agents/agentRegistry.js';
import { MEMORY_LOG_GUIDANCE, memoryLogGuidance } from '../src/profiles/promptSections.js';

const AGENT_FACT = 'AGENT_FACT_KESTREL';
const HUMAN_NOTE = 'HUMAN_NOTE_LOQUAT';
const PORTRAIT = 'PORTRAIT_FACT_OSPREY';
const STANDING = 'STANDING_REQUEST_TERN';

let home: string | null = null;
let payloads: any[] = [];
afterEach(() => {
  delete process.env.TANGU_HOME;
  if (home) { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } home = null; }
});

async function setup(memory: Record<string, boolean>): Promise<string> {
  home = mkdtempSync(join(tmpdir(), 'tangu-memswitch-'));
  process.env.TANGU_HOME = home;
  payloads = [];
  writeFileSync(join(home, 'config.json'), JSON.stringify({ specialAgents: { memory } }));
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const brain: any = {
    llm: {
      resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
      buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
      streamProviderCompletion: async (o: any) => {
        payloads.push(o.payload);
        return { content: 'ok', reasoning: '', toolCalls: [], usage: { prompt_tokens: 5, completion_tokens: 5 }, finishReason: 'stop' };
      },
    },
    users: { getUserById: async () => ({ id: 'u1', username: 'u' }) },
    memory: createLocalMemoryBrain({ deviceId: 'test' }),
    models: { hasDirectModel: () => false },
  };
  const billing: any = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  configureTangu({ host, brain, billing, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  await saveAgent({ slug: 'aria', name: 'Aria', systemPrompt: 'fixture persona' });
  createMemoryRepository(join(home, 'agents', 'aria')).mutate({ action: 'add', fact: `The user codes in ${AGENT_FACT}.` });
  mkdirSync(join(home, 'human'), { recursive: true });
  writeFileSync(join(home, 'human', 'AGENT.md'), `- ${STANDING}: always answer briefly.\n`);
  writeFileSync(join(home, 'human', 'MEMORY.md'), `- ${HUMAN_NOTE}: I live in Hangzhou.\n`);
  writeFileSync(join(home, 'human', 'SOUL.md'), `- ${PORTRAIT}: likes concise replies.\n`);
  const cwd = join(home, 'work'); mkdirSync(cwd, { recursive: true });
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', 'u1', 'tangu', 't', 'm1', 'user')`);
  return cwd;
}

async function runOnce(cwd: string): Promise<{ system: string; tools: string[] }> {
  const runId = `R${payloads.length + 1}`;
  await createRun({
    id: runId, sessionId: 'S', userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: `${runId}-a`,
    input: { message: `What do I code in? ${AGENT_FACT}`, userMessageId: `${runId}-u`, attachments: [], agentConfig: { agentSlug: 'aria', execMode: 'host', cwd } },
  });
  enqueueRun('S', runId);
  const t0 = Date.now();
  for (;;) {
    const r = await getRun(runId);
    if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) { expect(r.status).toBe('done'); break; }
    if (Date.now() - t0 > 10_000) throw new Error('run did not finish');
    await new Promise((res) => setTimeout(res, 25));
  }
  const last = payloads.at(-1);
  // 召回的易变段缺省挂在最后一条用户消息尾部(volatilePlacement=tail):两处一起看
  const system = (last?.messages || []).map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  return { system, tools: ((last?.tools as any[]) || []).map((t) => t.function?.name) };
}

describe('loop 级:设置 › 记忆的两个开关', () => {
  it('正对照:两项都开 → 记忆、本子、画像、MEMORY.md 那行、remember、过去会话两件都在,指引逐字节是原来那段', async () => {
    const cwd = await setup({});
    const { system, tools } = await runOnce(cwd);
    for (const t of [AGENT_FACT, HUMAN_NOTE, PORTRAIT, STANDING, '- `MEMORY.md` — your long-term memory', MEMORY_LOG_GUIDANCE]) expect(system).toContain(t);
    expect(tools).toEqual(expect.arrayContaining(['remember', 'search_sessions', 'read_session', 'log_event']));
  });

  it('记住你关 → 记忆、本子、画像、MEMORY.md 那行都不进;AGENT.md 要求照给;没有 remember;日志照旧', async () => {
    const cwd = await setup({ remember: false });
    const { system, tools } = await runOnce(cwd);
    expect(system).toContain(STANDING);
    expect(system).toContain('- `LOG/<date>.md` — your daily logs');
    expect(system).toContain(memoryLogGuidance({ memoryOff: true }));
    for (const t of [HUMAN_NOTE, PORTRAIT, '- `MEMORY.md` — your long-term memory', 'My Long-Term Memory', 'Agent memory (stored evidence', 'Agent memory is currently unreadable']) expect(system).not.toContain(t);
    // 用户这句话本身带着那个词;记忆里那一整句不在
    expect(system).not.toContain(`The user codes in ${AGENT_FACT}.`);
    expect(tools).not.toContain('remember');
    expect(tools).toEqual(expect.arrayContaining(['log_event', 'read_log', 'search_sessions', 'read_session']));
  });

  it('过去的对话关 → 没有 search_sessions / read_session,指引不提它们;记忆照给', async () => {
    const cwd = await setup({ pastSessions: false });
    const { system, tools } = await runOnce(cwd);
    expect(system).toContain(`The user codes in ${AGENT_FACT}.`);
    expect(system).toContain(memoryLogGuidance({ pastSessionsOff: true }));
    expect(system).not.toContain('`search_sessions`');
    expect(system).not.toContain('Related past-message excerpts');
    expect(tools).toContain('remember');
    for (const n of ['search_sessions', 'read_session']) expect(tools).not.toContain(n);
  });
});

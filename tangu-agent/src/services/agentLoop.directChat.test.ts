/** 真 loop 接缝:私聊那一轮发给模型的 system 和 tools。工具面和契约各自有单测,这里钉的是 agentLoop 把两边接成同一个判定。 */
import { settleActivityWrites } from './userActivity.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../seams/runtime.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../db/schemaStandalone.js';
import { runMigration } from '../db/migrate.js';
import { query } from '../core/db.js';
import { createRun } from './runStore.js';
import { subscribe } from './eventBus.js';
import { saveAgent } from '../agents/agentRegistry.js';
import { abortRun, enqueueRun, waitForRunSettlement } from './agentLoop.js';

const TASKS = 'background tasks do the work'; // 只派活那份契约独有的一句
const runId = 'dm-1';
let home: string;
let sent: { messages: any[]; tools: any[] } | undefined;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-dm-'));
  process.env.TANGU_HOME = home;
  sent = undefined;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none' }),
    brain: {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: structuredClone(o.messages), tools: o.tools }),
        streamProviderCompletion: async (o: any) => {
          if (o.onToken) sent ??= o.payload;
          o.onToken?.('Done.');
          return { content: 'Done.', toolCalls: [], usage: { prompt_tokens: 100, completion_tokens: 2 }, finishReason: 'stop' };
        },
      },
      users: { getUserById: async () => ({ id: 'u1', username: 'u' }) }, memory: { getMemory: async () => ({ content: '' }) }, models: { hasDirectModel: () => false },
    } as any,
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} } as any,
  });
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES ('S', 'u1', 'tangu', 't', 'm1', 'user')`);
});
afterEach(async () => {
  abortRun(runId); await waitForRunSettlement(runId, 2000);
  delete process.env.TANGU_HOME; await settleActivityWrites(); rmSync(home, { recursive: true, force: true });
});

async function firstRequest(message: string, dm = true) {
  // 是不是私聊由会话存值定(bindSessionFacts),run 自己带的不算
  if (dm) {
    await saveAgent({ slug: 'heron', name: 'Heron', systemPrompt: 'Be brief.' } as any);
    await query(`UPDATE chat_sessions SET agent_config = ? WHERE id = 'S'`, [JSON.stringify({ soloAgentSlug: 'heron', agentSlug: 'heron' })]);
  }
  await createRun({ id: runId, sessionId: 'S', userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: 'a1',
    input: { message, origin: 'client', userMessageId: 'u1', attachments: [], agentConfig: { execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false } } } });
  const done = new Promise<void>((resolve, reject) => {
    const off = subscribe(runId, (event) => {
      if (event.type === 'error') { off(); reject(new Error(JSON.stringify(event.payload))); }
      if (event.type === 'done') { off(); resolve(); }
    });
  });
  enqueueRun('S', runId);
  await done; await waitForRunSettlement(runId, 2000);
  return {
    system: sent!.messages.filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join('\n'),
    tail: JSON.stringify(sent!.messages.filter((m) => m.role === 'user').at(-1)?.content),
    tools: sent!.tools.map((t) => t.function.name) as string[],
  };
}

it('私聊:system 是只派活的契约,工具里有 start_session、没有写文件和跑命令', async () => {
  const r = await firstRequest('做一个网页');
  expect(r.system).toContain(TASKS);
  expect(r.tools).toContain('start_session');
  for (const n of ['write_file', 'edit_file', 'run_bash', 'delegate']) expect(r.tools, n).not.toContain(n);
}, 15_000);

it('私聊里说了别开新任务:这一轮工具照旧、用原来的契约,并写明自己做', async () => {
  const r = await firstRequest('别开新任务,就在这里帮我写一个 hello.txt');
  expect(r.system).toContain('## Direct Chat');
  expect(r.system).not.toContain(TASKS);
  expect(r.tools).toContain('write_file');
  expect(r.tail).toContain('do the work yourself right here');
}, 15_000);

it('普通会话:没有私聊契约,工具照旧', async () => {
  const r = await firstRequest('做一个网页', false);
  expect(r.system).not.toContain('## Direct Chat');
  expect(r.tools).toContain('write_file');
}, 15_000);

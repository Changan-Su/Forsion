/** 任务卡选的模型与思考档走到子会话:POST /agent/sessions/:id/children 收 thinking_level、回实际用的模型;
 *  GET /agent/models?resolve= 只认名字(规则同一份 resolveChildModel),云端目录没读到时不说成「没有」。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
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
import { settleActivityWrites } from '../services/userActivity.js';
import { abortRun, waitForRunSettlement } from '../services/agentLoop.js';

let home: string, server: Server, base: string;
let reachable = true;
const cloud = [
  { id: 'pr-main', name: 'GPT 6 Luna', provider: 'openai' },
  { id: 'pr-kimi', name: 'Kimi K3', provider: 'moonshot' },
  { id: 'pr-kimi-fast', name: 'Kimi K3 Fast', provider: 'moonshot' },
];
const runs: string[] = [];

beforeEach(async () => {
  reachable = true; runs.length = 0;
  home = mkdtempSync(join(tmpdir(), 'tangu-child-model-'));
  process.env.TANGU_HOME = home;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, profile: createTanguProfile({ sandboxMode: 'none' }),
    brain: {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: o.messages, tools: o.tools }),
        streamProviderCompletion: async (o: any) => { o.onToken?.('Done.'); return { content: 'Done.', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' }; },
      },
      users: { getUserById: async () => ({ id: 'u1', username: 'u' }) }, memory: { getMemory: async () => ({ content: '' }) },
      models: { hasDirectModel: () => false, listModelsForProject: async () => (reachable ? { models: cloud, defaultModelId: 'pr-main' } : { models: [], reachable: false }) },
    } as any,
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} } as any });
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES ('S', 'u1', 'tangu', 't', 'pr-main', 'user', ?)`, [JSON.stringify({ thinkingLevel: 'high' })]);
  const app = express();
  app.use(express.json());
  app.use((await import('./sessions.js')).default);
  app.use((await import('./models.js')).default);
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterEach(async () => {
  for (const id of runs) { abortRun(id); await waitForRunSettlement(id, 2000); }
  await new Promise((r) => server.close(r));
  delete process.env.TANGU_HOME; await settleActivityWrites(); rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const call = async (path: string, body?: unknown): Promise<any> => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer x', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, ...(await r.json() as any) };
};
const child = async (body: Record<string, unknown>): Promise<any> => {
  const r = await call('/agent/sessions/S/children', { title: 'k', message: 'do it', ...body });
  expect(r.status, JSON.stringify(r)).toBe(200);
  runs.push(r.runId);
  const [row] = await query<any[]>('SELECT model_id, agent_config FROM chat_sessions WHERE id = ?', [r.sessionId]);
  const [run] = await query<any[]>('SELECT input FROM agent_runs WHERE id = ?', [r.runId]);
  return { reply: r, model: row.model_id, stored: JSON.parse(row.agent_config).thinkingLevel, run: JSON.parse(run.input) };
};

it('子会话按给的思考档存、按它起跑;不给或认不得就跟主会话', async () => {
  const low = await child({ model: 'pr-kimi', thinking_level: 'low' });
  expect([low.model, low.stored, low.run.agentConfig?.thinkingLevel ?? low.run.agent_config?.thinkingLevel]).toEqual(['pr-kimi', 'low', 'low']);
  expect(low.reply.model).toBe('pr-kimi');
  expect((await child({})).stored).toBe('high');
  expect((await child({ thinking_level: 'enormous' })).stored).toBe('high');
});

it('要的模型没用上时,回包写实际用的那个', async () => {
  const r = await child({ model: 'pr-gone' });
  expect([r.model, r.reply.model]).toEqual(['pr-main', 'pr-main']);
});

it('?resolve= 认名字:认得给 id 和名字,有歧义列候选,没有 / 没读到分开说', async () => {
  const ask = async (q: string) => (await call(`/agent/models?app_id=tangu&resolve=${encodeURIComponent(q)}`)).resolved;
  expect(await ask('gpt 6 luna')).toEqual({ id: 'pr-main', name: 'GPT 6 Luna' });
  expect(await ask('kimi')).toEqual({ reason: 'ambiguous', candidates: ['Kimi K3', 'Kimi K3 Fast'] });
  expect(await ask('claude')).toEqual({ reason: 'unknown' });
  reachable = false;
  expect(await ask('gpt 6 luna')).toEqual({ reason: 'catalog_error' });
  expect((await call('/agent/models?app_id=tangu')).childThinking).toBe(true);
});

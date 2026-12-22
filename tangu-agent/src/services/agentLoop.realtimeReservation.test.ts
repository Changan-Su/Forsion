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
import { createRun, getRun, listEventsFrom } from './runStore.js';
import { enqueueRun, reserveRealtimeActUi, waitForRunSettlement } from './agentLoop.js';
import { registerToolProvider, unregisterToolProvider } from '../tools/toolRegistry.js';

const USER = 'realtime-user';
const SESSION = 'realtime-session';
const RUN = 'realtime-run';
const PROVIDER = 'test:realtime-cu';
let home: string;
let gate!: { release(): void };
let releaseAction!: () => void;
let actionPaused = false;
let actionCalls = 0;
let modelCalls = 0;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-realtime-reservation-'));
  process.env.TANGU_HOME = home;
  actionCalls = 0;
  modelCalls = 0;
  actionPaused = false;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  gate = { release };
  let releaseNativeAction!: () => void;
  const nativeActionPaused = new Promise<void>((resolve) => { releaseNativeAction = resolve; });
  releaseAction = releaseNativeAction;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'test', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  registerToolProvider({
    id: PROVIDER,
    origin: 'plugin',
    ownerPlugin: 'computer-use',
    tools: () => [{
      name: 'act_ui', mode: 'host',
      capabilities: { sideEffect: 'system', approval: 'command' },
      definition: { type: 'function', function: { name: 'act_ui', description: 'test act', parameters: { type: 'object' } } },
      execute: async () => { actionCalls++; if (actionPaused) await nativeActionPaused; return 'clicked once'; },
    } as any],
  });
  configureTangu({
    host,
    profile: createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['act_ui', 'load_tools'] }),
    brain: {
      llm: {
        resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test', contextWindow: 128_000 }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
        buildProviderPayload: async (o: any) => ({ messages: structuredClone(o.messages), tools: o.tools }),
        streamProviderCompletion: async (o: any) => {
          if (!o.onToken) return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1 }, finishReason: 'stop' };
          modelCalls++;
          if (modelCalls > 1) return { content: 'done', reasoning: '', toolCalls: [], usage: { prompt_tokens: 10, completion_tokens: 2 }, finishReason: 'stop' };
          o.onToolCallDelta?.({ id: 'cu-call', name: 'act_ui', argsLen: 46, argsDelta: '{"stateId":"state-0","actions":[{"action":"click","x":1,"y":1}]}' });
          await paused;
          return {
            content: '', reasoning: '', finishReason: 'tool_calls',
            toolCalls: [{ id: 'cu-call', type: 'function', function: { name: 'act_ui', arguments: '{"stateId":"state-0","actions":[{"action":"click","x":1,"y":1}]}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 2 },
          };
        },
      },
      users: { getUserById: async () => ({ id: USER, username: 'test' }) },
      memory: { getMemory: async () => ({ content: '' }) },
      models: { hasDirectModel: () => false },
    },
    billing: { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} },
  } as any);
  await runMigration();
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind) VALUES (?, ?, 'tangu', 'realtime', 'm1', 'user')`, [SESSION, USER]);
});

afterEach(async () => {
  gate.release();
  releaseAction?.();
  await waitForRunSettlement(RUN, 2_000).catch(() => false);
  unregisterToolProvider(PROVIDER);
  delete process.env.TANGU_HOME;
  rmSync(home, { recursive: true, force: true });
});

async function waitForReservation(): Promise<any> {
  const args = { stateId: 'state-0', actions: [{ action: 'click', x: 1, y: 1 }] };
  const deadline = Date.now() + 3_000;
  for (;;) {
    const result = await reserveRealtimeActUi(RUN, USER, 'cu-call', args);
    if (result.status !== 'unavailable') return result;
    if (Date.now() > deadline) throw new Error(`reservation hook was not installed: ${JSON.stringify(result)}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

it('executes a streamed act_ui once and lets the ordinary loop claim its result', async () => {
  await createRun({ id: RUN, sessionId: SESSION, userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'realtime-assistant',
    input: { message: 'click once', userMessageId: 'realtime-user-message', attachments: [], agentConfig: { execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false } } } });
  enqueueRun(SESSION, RUN);
  const reserved = await waitForReservation();
  expect(reserved).toMatchObject({ callId: 'cu-call', status: 'executed', isError: false });
  expect(actionCalls).toBe(1);
  gate.release();
  const deadline = Date.now() + 5_000;
  while (String((await getRun(RUN))?.status) !== 'done') {
    if (Date.now() > deadline) throw new Error(`run did not finish: ${JSON.stringify(await getRun(RUN))}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  expect(actionCalls, 'claiming the streamed result must not click again').toBe(1);
  const events = await listEventsFrom(RUN, 0);
  expect(events.filter(e => e.type === 'tool_call' && e.payload.id === 'cu-call')).toHaveLength(1);
  expect(events.filter(e => e.type === 'tool_result' && e.payload.id === 'cu-call')).toHaveLength(1);
  const [row] = await query<any[]>(`SELECT tool_results FROM chat_messages WHERE id = ?`, ['realtime-assistant']);
  const stored = typeof row?.tool_results === 'string' ? JSON.parse(row.tool_results) : row?.tool_results;
  expect(stored.filter((item: any) => item.tool_call_id === 'cu-call')).toHaveLength(1);
});

it('does not reserve a late call after the run has been stopped', async () => {
  await createRun({ id: RUN, sessionId: SESSION, userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'realtime-assistant-stop',
    input: { message: 'stop', userMessageId: 'realtime-user-message-stop', attachments: [], agentConfig: { execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false } } } });
  enqueueRun(SESSION, RUN);
  const deadline = Date.now() + 3_000;
  while (String((await getRun(RUN))?.status) !== 'running') {
    if (Date.now() > deadline) throw new Error('run did not start');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const { abortRun } = await import('./agentLoop.js');
  abortRun(RUN, { byUser: true });
  const result = await reserveRealtimeActUi(RUN, USER, 'late-call', { stateId: 'state-0', actions: [{ action: 'click', x: 1, y: 1 }] });
  expect(['unavailable', 'stopped']).toContain(result.status);
  expect(actionCalls).toBe(0);
});

it('rejects a duplicate reservation while the first native action is still running', async () => {
  actionPaused = true;
  await createRun({ id: RUN, sessionId: SESSION, userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'realtime-assistant-duplicate',
    input: { message: 'click once', userMessageId: 'realtime-user-message-duplicate', attachments: [], agentConfig: { execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false } } } });
  enqueueRun(SESSION, RUN);
  const first = waitForReservation();
  const deadline = Date.now() + 3_000;
  while (actionCalls !== 1) {
    if (Date.now() > deadline) throw new Error('first realtime action did not start');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const duplicate = await reserveRealtimeActUi(RUN, USER, 'cu-call', { stateId: 'state-0', actions: [{ action: 'click', x: 1, y: 1 }] });
  expect(duplicate).toMatchObject({ callId: 'cu-call', status: 'rejected' });
  releaseAction();
  await expect(first).resolves.toMatchObject({ callId: 'cu-call', status: 'executed' });
  gate.release();
});

it('keeps an early realtime result in the assistant history when the run stops before the model frame', async () => {
  await createRun({ id: RUN, sessionId: SESSION, userId: USER, appId: 'tangu', modelId: 'm1', assistantMessageId: 'realtime-assistant-persist',
    input: { message: 'click once', userMessageId: 'realtime-user-message-persist', attachments: [], agentConfig: { execMode: 'host', cwd: home, approvalMode: 'full-auto', compaction: { enabled: false } } } });
  enqueueRun(SESSION, RUN);
  const reserved = await waitForReservation();
  expect(reserved.status).toBe('executed');
  const { abortRun } = await import('./agentLoop.js');
  abortRun(RUN, { byUser: true });
  gate.release();
  const deadline = Date.now() + 5_000;
  while (String((await getRun(RUN))?.status) === 'running') {
    if (Date.now() > deadline) throw new Error(`run did not stop: ${JSON.stringify(await getRun(RUN))}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const events = await listEventsFrom(RUN, 0);
  expect(events.filter(e => e.type === 'tool_call' && e.payload.id === 'cu-call')).toHaveLength(1);
  expect(events.filter(e => e.type === 'tool_result' && e.payload.id === 'cu-call')).toHaveLength(1);
  const [row] = await query<any[]>(`SELECT tool_results FROM chat_messages WHERE id = ?`, ['realtime-assistant-persist']);
  const stored = typeof row?.tool_results === 'string' ? JSON.parse(row.tool_results) : row?.tool_results;
  expect(stored.filter((item: any) => item.tool_call_id === 'cu-call')).toHaveLength(1);
});

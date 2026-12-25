/**
 * What the model of a workspace task is sent, on the real loop: real database, real stand-in, real memory backend; the model answers at once and
 * its payload is kept. The chat turn of the same stand-in is the control: it has everything the task must not have.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
import { ensureStandIn } from '../src/agents/standIn.js';
import { serializeHarness } from '../src/agents/harnessStore.js';
import { upsertEntry } from '../src/services/agentSchedule.js';
import { bindWorkspaceRun, type WorkspaceDomain } from '../src/workspace/runs.js';

const OWN = 'aria-standin-chat';
/** One marker per place, so a failure says which one came through. */
const PRIVATE = { memory: 'MEMORY_KESTREL', harness: 'HARNESS_MERLIN', human: 'COLLAB_LOQUAT', standing: 'STANDING_TERN', library: 'shared-osprey.md', schedule: 'SCHEDULE_HERON', past: 'PAST_AVOCET' };
let home: string | null = null;
let payloads: any[] = [];
afterEach(() => { delete process.env.TANGU_HOME; if (home) rmSync(home, { recursive: true, force: true }); home = null; });

async function setup(): Promise<string> {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'tangu-wloop-')));
  process.env.TANGU_HOME = home;
  payloads = [];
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
  mkdirSync(join(home, 'agents', 'aria', 'Library'), { recursive: true });
  writeFileSync(join(home, 'agents', 'aria', 'Library', PRIVATE.library), 'shared');
  await saveAgent({ slug: 'aria', name: 'Aria', systemPrompt: 'fixture persona', standInAgentMd: true, standInLibrary: [PRIVATE.library] });
  await ensureStandIn({ kind: 'standin', slug: OWN, bodySlug: 'aria', channel: 'chat' });
  const own = join(home, 'agents', OWN);
  createMemoryRepository(own).mutate({ action: 'add', fact: `The build uses ${PRIVATE.memory}.` });
  writeFileSync(join(own, 'HARNESS.md'), serializeHarness([{ id: 'h1', kind: 'note', title: PRIVATE.harness, body: 'do it this way', createdAt: '2026-01-01', updatedAt: '2026-01-01', version: 1 }]));
  writeFileSync(join(own, 'HUMAN.md'), `- ${PRIVATE.human}\n`);
  mkdirSync(join(home, 'human'), { recursive: true });
  writeFileSync(join(home, 'human', 'AGENT.md'), `- ${PRIVATE.standing}: answer briefly.\n`);
  await upsertEntry(OWN, { name: PRIVATE.schedule, date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), repeat: '', auto: false, prompt: '', description: '', todo: false });
  const cwd = join(home, 'workspaces', 'a'.repeat(32), 'copy'); mkdirSync(cwd, { recursive: true });
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES ('P', 'u1', 'tangu', 'earlier', 'm1', 'user', ?)`, [JSON.stringify({ agentSlug: OWN })]);
  await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES ('P1', 'P', 'user', ?, ?)`, [`the release build needs ${PRIVATE.past}`, Date.now() - 60_000]);
  return cwd;
}

async function run(cwd: string, work: WorkspaceDomain | null): Promise<{ sent: string; tools: string[] }> {
  const id = work ? 'W' : 'C';
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES (?, 'u1', 'tangu', 'New Chat', 'm1', 'user', ?)`, [id, JSON.stringify({ agentSlug: OWN })]);
  if (work) bindWorkspaceRun(`R${id}`, { domain: work, handle: {} });
  await createRun({
    id: `R${id}`, sessionId: id, userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: `${id}-a`,
    input: { message: 'fix the release build', userMessageId: `${id}-u`, attachments: [], source: { channel: 'chat' }, ...(work ? { workspaceTask: work.taskId } : {}), agentConfig: { agentSlug: OWN, execMode: 'host', cwd } },
  });
  enqueueRun(id, `R${id}`);
  const since = Date.now();
  for (;;) {
    const r = await getRun(`R${id}`);
    if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) { expect(r.status, JSON.stringify(r)).toBe('done'); break; }
    if (Date.now() - since > 15_000) throw new Error('run did not finish');
    await new Promise((res) => setTimeout(res, 25));
  }
  await new Promise((res) => setTimeout(res, 300)); // what follows a finished run is not awaited by it
  bindWorkspaceRun(`R${id}`, null);
  const sent = JSON.stringify(payloads);
  return { sent, tools: ((payloads.at(-1)?.tools as any[]) || []).map((t) => t.function?.name) };
}

describe('the prompt of a workspace task', () => {
  it('a chat turn of the stand-in has its own memory, notes, schedule and what the owner shared', async () => {
    const cwd = await setup();
    const { sent, tools } = await run(cwd, null);
    for (const [where, marker] of Object.entries(PRIVATE)) expect(sent, where).toContain(marker);
    expect(tools).toEqual(expect.arrayContaining(['remember', 'log_event', 'manage_harness', 'search_sessions']));
  });
  it('the task has none of it, no tool for it, and leaves nothing in the stand-in\'s folder', async () => {
    const cwd = await setup();
    const own = join(home!, 'agents', OWN);
    const before = readFileSync(join(own, 'MEMORY.md'), 'utf8');
    const { sent, tools } = await run(cwd, { taskId: 'a'.repeat(32), role: 'work', folder: 'app', root: cwd, git: true, shell: false, online: false });
    for (const [where, marker] of Object.entries(PRIVATE)) expect(sent, where).not.toContain(marker);
    expect(sent).not.toContain('Your Personal Folder'); expect(sent).not.toContain(own);
    expect(sent).toContain('Workspace Task');
    for (const n of ['remember', 'log_event', 'read_log', 'manage_schedule', 'manage_harness', 'search_sessions', 'read_session']) expect(tools, n).not.toContain(n);
    expect(readFileSync(join(own, 'MEMORY.md'), 'utf8')).toBe(before);
    expect(existsSync(join(own, 'LOG'))).toBe(false);
  });
});

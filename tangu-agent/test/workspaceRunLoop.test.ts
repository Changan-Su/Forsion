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
import { bindWorkspaceRun, WORKSPACE_KIND, type WorkspaceDomain } from '../src/workspace/runs.js';
import { ChannelService } from '../src/channels/service.js';
import { standInSlugFor } from '../src/agents/standIn.js';
import { forceHistorianForSession } from '../src/services/localHistorian.js';
import { saveSpecialAgentsConfig } from '../src/services/specialAgentsConfig.js';
import { buildAgentMemoryContext } from '../src/services/memoryRecall.js';
import { readSessionProvider } from '../src/tools/builtin/readSession.js';
import { searchSessionsProvider } from '../src/tools/builtin/searchSessions.js';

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
  await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES (?, 'u1', 'tangu', 'New Chat', 'm1', ?, ?)`, [id, work ? WORKSPACE_KIND : 'user', JSON.stringify({ agentSlug: OWN })]);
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
  it('work on another computer is not told where the engine keeps its files, nor anything of the folder it runs in', async () => {
    const cwd = await setup();
    writeFileSync(join(cwd, 'LISTED_DUNLIN.txt'), 'x'); writeFileSync(join(cwd, 'AGENTS.md'), 'PROJECT_DUNLIN');
    const { sent, tools } = await run(cwd, { taskId: 'a'.repeat(32), role: 'work', folder: '', root: '', git: false, shell: true, online: true, remote: '/work' });
    for (const [where, marker] of Object.entries(PRIVATE)) expect(sent, where).not.toContain(marker);
    expect(sent).not.toContain('DUNLIN'); expect(sent).not.toContain(home!); expect(sent).not.toContain('This computer:');
    expect(sent).toContain('Your working directory there is /work');
    expect(tools).toEqual(expect.arrayContaining(['workspace_run', 'workspace_read', 'workspace_hand_over']));
    for (const n of ['read_file', 'write_file', 'list_dir', 'use_skill', 'workspace_push']) expect(tools, n).not.toContain(n);
  });
});

describe('what a chat can read of other conversations', () => {
  const HERE = standInSlugFor('aria', 'chat', 'group-a');
  const THERE = standInSlugFor('aria', 'chat', 'group-b');
  const talk = async (id: string, slug: string, kind: string, text: string): Promise<void> => {
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, summary, model_id, kind, agent_config) VALUES (?, 'u1', 'tangu', ?, ?, 'm1', ?, ?)`, [id, `release build ${text}`, `summary ${text}`, kind, JSON.stringify({ agentSlug: slug })]);
    for (const [i, role] of (['user', 'model', 'user', 'model'] as const).entries()) await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)`, [`${id}-${i}`, id, role, `the release build, ${text} ${i}`, Date.now() - 60_000 + i]);
  };
  const ctx = { userId: 'u1', appId: 'tangu', sessionId: 'now', agentSlug: HERE } as any;
  const search = (args: any): Promise<string> => searchSessionsProvider.tools()[0].execute(args, ctx) as Promise<string>;
  const read = (args: any): Promise<string> => readSessionProvider.tools()[0].execute(args, ctx) as Promise<string>;
  async function conversations(): Promise<string> {
    await setup();
    const svc = new ChannelService({ kind: 'chat', driver: { kind: 'chat', onTaskEvent: async () => {} } as any, inboxDirName: 'chat-inbox', sessionTitle: 'Chat', multiPeer: true });
    const task: string = await (svc.tasks as any).host.createSession({ userId: 'u1', modelId: 'm1', title: 'release build TASK_PLOVER', cwd: join(home!, 'copy'), agentSlug: HERE });
    await query(`UPDATE chat_sessions SET summary = 'TASK_PLOVER' WHERE id = ?`, [task]);
    for (let i = 0; i < 4; i++) await query(`INSERT INTO chat_messages (id, session_id, role, content, timestamp) VALUES (?, ?, ?, ?, ?)`, [`task-${i}`, task, i % 2 ? 'model' : 'user', `the release build, TASK_PLOVER ${i}`, Date.now() - 50_000 + i]);
    await talk('now', HERE, 'user', 'NOW_WREN'); await talk('mine', HERE, 'user', 'MINE_ROBIN');
    await talk('other-group', THERE, 'user', 'GROUP_B_CROW'); await talk('owner', 'aria', 'user', 'OWNER_FINCH');
    expect(await svc.listProjectSessions('u1')).toEqual([]); // the list a chat can switch to
    return task;
  }

  it('neither finds nor reads the session of a background task, another group or the owner, even with its id', async () => {
    const task = await conversations();
    for (const args of [{}, { query: 'release' }, { query: 'build', limit: 50 }]) {
      const found = await search(args);
      expect(found).toContain('mine');
      for (const hidden of ['TASK_PLOVER', task, 'GROUP_B_CROW', 'OWNER_FINCH']) expect(found, JSON.stringify(args)).not.toContain(hidden);
    }
    expect(await read({ session_id: 'mine' })).toContain('MINE_ROBIN');
    for (const [id, message, text] of [[task, 'task-1', 'TASK_PLOVER'], ['other-group', 'other-group-1', 'GROUP_B_CROW'], ['owner', 'owner-1', 'OWNER_FINCH']]) {
      for (const args of [{ session_id: id }, { session_id: id, message_id: message }, { session_id: id, before_message_id: message }]) expect(await read(args), JSON.stringify(args)).not.toContain(text);
    }
  });
  it('is not reminded of it, and nothing is taken from it into memory', async () => {
    const task = await conversations();
    const recalled = JSON.stringify(await buildAgentMemoryContext({ userId: 'u1', appId: 'tangu', agentSlug: HERE, query: 'release build', excludeSessionId: 'now' } as any));
    expect(recalled).toContain('MINE_ROBIN');
    for (const hidden of ['TASK_PLOVER', 'GROUP_B_CROW', 'OWNER_FINCH']) expect(recalled).not.toContain(hidden);
    saveSpecialAgentsConfig({ muse: { modelId: 'm1' }, memory: { fillIn: true, summary: true } }); // the model for summaries
    for (const id of [task, 'mine']) {
      await createRun({ id: `run-${id}`, sessionId: id, userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: `${id}-3`, input: { message: 'x' } } as any);
      await query(`UPDATE agent_runs SET status = 'done' WHERE id = ?`, [`run-${id}`]);
    }
    payloads = [];
    await forceHistorianForSession(task, 'u1', HERE);
    expect(payloads).toEqual([]);
    await forceHistorianForSession('mine', 'u1', HERE);
    expect(JSON.stringify(payloads)).toContain('MINE_ROBIN');
  });
});

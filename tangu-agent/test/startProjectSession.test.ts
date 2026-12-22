/**
 * start_project_session(私聊里 @项目派遣,新工作区 × 轨道体系 P4):
 * 在项目目录里建一条**可见**用户会话(kind='user'、project_path/name、cwd=项目、agentSlug 随发起者;私聊里开的不挂父会话,别处开的 parent_session_id 指回发起会话)并起首个 run;
 * 参数校验(相对路径 / 不存在 / 非目录 → 文本错误,不建会话);子代理内 / 讨论 run 内 / 云端不可见;
 * agentLoop:run 带 mentionedProjects → 末条 user 消息尾部注入派遣指令(只闸 hostExec,不看 groupChat)。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile, createAiStudioProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { builtinAgentDef, saveAgent } from '../src/agents/agentRegistry.js';
import { DEFAULT_AGENT_SLUG } from '../src/core/tanguHome.js';
import { createRun, getRun } from '../src/services/runStore.js';
import { enqueueRun } from '../src/services/agentLoop.js';
import { dispatchProvider } from '../src/tools/builtin/startProjectSession.js';
import { getToolDefinitions } from '../src/tools/registry.js';

let home: string | null = null;
let llmPayloads: any[] = [];
afterEach(() => { delete process.env.TANGU_HOME; if (home) { try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ } home = null; } });

async function setup(): Promise<{ project: string }> {
  home = mkdtempSync(join(tmpdir(), 'tangu-dispatch-'));
  process.env.TANGU_HOME = home;
  llmPayloads = [];
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  const fakeLlm: any = {
    resolveModelAndKey: async () => ({ model: { provider: 'test', name: 'test' }, apiKey: 'k', baseUrl: 'b', apiModelId: 'm' }),
    buildProviderPayload: async (o: any) => ({ messages: o.messages.map((m: any) => ({ ...m })), tools: o.tools }),
    streamProviderCompletion: async (o: any) => { llmPayloads.push(o.payload); return { content: 'ok', reasoning: '', toolCalls: [], usage: { prompt_tokens: 5, completion_tokens: 5 }, finishReason: 'stop' }; },
  };
  const fakeBrain: any = { llm: fakeLlm, users: { getUserById: async () => ({ id: 'u1', username: 'u' }) }, memory: { getMemory: async () => ({ content: '' }) }, models: { hasDirectModel: () => false } };
  const fakeBilling: any = { canConsumeTokenPoints: async () => ({ ok: true }), consumeTokenPoints: async () => ({ ok: true }), calculateCost: async () => 0, logApiUsage: async () => {} };
  configureTangu({ host, brain: fakeBrain, billing: fakeBilling, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await runMigration();
  const b = builtinAgentDef(DEFAULT_AGENT_SLUG)!;
  await saveAgent({ slug: DEFAULT_AGENT_SLUG, name: b.name, description: b.description, systemPrompt: b.systemPrompt, soul: b.soul });
  const project = join(home, 'proj-a');
  mkdirSync(project, { recursive: true });
  return { project };
}
const tool = () => dispatchProvider.tools()[0];
const waitRun = async (runId: string): Promise<string> => {
  const t0 = Date.now();
  for (;;) {
    const r = await getRun(runId);
    if (r && ['done', 'failed', 'aborted'].includes(String(r.status))) return String(r.status);
    if (Date.now() - t0 > 8000) throw new Error('run 未结束');
    await new Promise((res) => setTimeout(res, 25));
  }
};

describe('start_project_session', () => {
  it('建可见项目会话(形状)+ 首个 run 跑完;普通会话派出的 parent_session_id 指回来源会话', async () => {
    const { project } = await setup();
    const ctx: any = { userId: 'u1', sessionId: 'solo-1', appId: 'tangu', modelId: 'm1', agentSlug: DEFAULT_AGENT_SLUG, profile: createTanguProfile({ sandboxMode: 'none' }), execMode: 'host', dispatchTargets: [realpathSync(project)] };
    const out = String(await tool().execute({ project_path: project, message: 'Write README', project_name: 'Proj A' }, ctx));
    expect(out).toMatch(/^Started session /);
    const sid = out.match(/Started session (\S+)/)![1];
    const row = (await query<any[]>(`SELECT * FROM chat_sessions WHERE id = ?`, [sid]))[0];
    expect(row.kind).toBe('user');
    expect(row.project_path).toBe(realpathSync(project));
    expect(row.project_name).toBe('Proj A');
    expect(!!row.projectless).toBe(false);
    expect(row.parent_session_id).toBe('solo-1');
    expect(row.title).toBe('Write README');
    expect(JSON.parse(row.agent_config)).toEqual({ execMode: 'host', cwd: realpathSync(project), preset: null, agentSlug: DEFAULT_AGENT_SLUG });
    const runId = out.match(/run (\S+)\)/)![1];
    expect(await waitRun(runId)).toBe('done');
    const msgs = await query<any[]>(`SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY timestamp`, [sid]);
    expect(msgs[0]).toMatchObject({ role: 'user', content: 'Write README' });
    const inputOf = async (id: string) => { const i = (await getRun(id))!.input; return typeof i === 'string' ? JSON.parse(i) : i; };
    expect((await inputOf(runId)).remote).toBeUndefined();
    // 派遣方来自远程设备页(ctx.remote):子 run 显式带上 remote,否则它拿着抄来的 desktop/ 标签就过了本机专属门禁(read_computer_history)
    const remoteOut = String(await tool().execute({ project_path: project, message: 'Write CHANGELOG' }, { ...ctx, remote: { via: 'tunnel', marked: true } }));
    const remoteRun = remoteOut.match(/run (\S+)\)/)![1];
    expect((await inputOf(remoteRun)).remote).toEqual({ via: 'tunnel', marked: true });
    await waitRun(remoteRun);
  });

  it('私聊派往项目的是普通会话:不挂在私聊下,回执说明结果不会回到这里', async () => {
    const { project } = await setup();
    const ctx: any = { userId: 'u1', sessionId: 'solo-1', appId: 'tangu', modelId: 'm1', agentSlug: DEFAULT_AGENT_SLUG, profile: createTanguProfile({ sandboxMode: 'none' }), execMode: 'host', directChat: true, dispatchTargets: [realpathSync(project)] };
    const out = String(await tool().execute({ project_path: project, message: 'Write README' }, ctx));
    expect(out).toContain('will not come back here');
    const row = (await query<any[]>(`SELECT parent_session_id, project_path, kind FROM chat_sessions WHERE id = ?`, [out.match(/Started session (\S+)/)![1]]))[0];
    expect(row).toEqual({ parent_session_id: null, project_path: realpathSync(project), kind: 'user' });
    expect(await waitRun(out.match(/run (\S+)\)/)![1])).toBe('done');
  });

  it('远程污点(C5):远程 run 派遣的项目会话首个 run 带 input.remote(项目默认档可能是完全通行);负对照:本机派遣不带', async () => {
    const { project } = await setup();
    const ctx: any = { userId: 'u1', sessionId: 'solo-1', appId: 'tangu', modelId: 'm1', agentSlug: DEFAULT_AGENT_SLUG, profile: createTanguProfile({ sandboxMode: 'none' }), execMode: 'host', dispatchTargets: [realpathSync(project)] };
    const inputOf = async (out: string): Promise<any> => { const r = await getRun(out.match(/run (\S+)\)/)![1]); return typeof r!.input === 'string' ? JSON.parse(r!.input) : r!.input; };
    const remoteOut = String(await tool().execute({ project_path: project, message: 'Write README' }, { ...ctx, remote: { via: 'tunnel', marked: true } }));
    expect((await inputOf(remoteOut)).remote).toEqual({ via: 'tunnel', marked: true });
    const localOut = String(await tool().execute({ project_path: project, message: 'Write README' }, ctx));
    expect((await inputOf(localOut)).remote).toBeUndefined();
  });

  it('参数校验:相对路径 / 不存在 / 非目录 / 不在本轮 @ 过的项目里 / 根目录与家目录 → 文本错误,不建会话', async () => {
    const { project } = await setup();
    const other = join(home!, 'other'); mkdirSync(other, { recursive: true });
    const ctx: any = { userId: 'u1', sessionId: 's', appId: 'tangu', modelId: 'm1', profile: createTanguProfile({ sandboxMode: 'none' }), dispatchTargets: [realpathSync(project), realpathSync(homedir()), '/'] };
    expect(String(await tool().execute({ project_path: 'rel/path', message: 'x' }, ctx))).toMatch(/absolute/);
    expect(String(await tool().execute({ project_path: join(project, 'nope'), message: 'x' }, ctx))).toMatch(/does not exist/);
    expect(String(await tool().execute({ project_path: project, message: '' }, ctx))).toMatch(/message is required/);
    expect(String(await tool().execute({ project_path: other, message: 'x' }, ctx))).toMatch(/@-mentioned/); // 存在但不在本轮提及里
    expect(String(await tool().execute({ project_path: homedir(), message: 'x' }, ctx))).toMatch(/refusing/); // 即便被 @ 了,家目录也拒
    expect(String(await tool().execute({ project_path: '/', message: 'x' }, ctx))).toMatch(/refusing/);
    expect((await query<any[]>(`SELECT COUNT(*) AS n FROM chat_sessions`))[0].n).toBe(0);
  });

  it('可见性:host 可见(deferred);子代理内 / 讨论 run 内不可见;云端 profile 不可见', async () => {
    await setup();
    const host = createTanguProfile({ sandboxMode: 'none' });
    const base: any = { userId: 'u1', sessionId: 's', appId: host.appId, profile: host, execMode: 'host', unlockTools: () => {}, dispatchTargets: ['/tmp/x'] };
    void getToolDefinitions;
    expect(tool().isEnabledFor!(host, base)).toBe(true);
    expect(tool().isEnabledFor!(host, { ...base, dispatchTargets: [] })).toBe(false); // 本轮没 @ 项目 → 不可见(任何 host 会话都能装载 = 任意目录升级成工作区)
    expect(tool().isEnabledFor!(host, { ...base, dispatchTargets: undefined })).toBe(false);
    expect(tool().isEnabledFor!(host, { ...base, subAgentDepth: 1 })).toBe(false);
    expect(tool().isEnabledFor!(host, { ...base, inDiscussion: true })).toBe(false);
    expect(tool().isEnabledFor!(createAiStudioProfile(), base)).toBe(false);
  });

  it('agentLoop:mentionedProjects 指令使用独立运行时载体,用户原文不变', async () => {
    const { project } = await setup();
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, projectless, agent_config) VALUES ('S', 'u1', 'tangu', 't', 'm1', 'user', 1, ?)`,
      [JSON.stringify({ soloAgentSlug: DEFAULT_AGENT_SLUG, agentSlug: DEFAULT_AGENT_SLUG, execMode: 'host', cwd: project })]);
    await createRun({ id: 'R1', sessionId: 'S', userId: 'u1', appId: 'tangu', modelId: 'm1', assistantMessageId: 'R1-a',
      input: { message: '去 @Proj A 把 README 写了', userMessageId: 'R1-u', attachments: [], agentConfig: { execMode: 'host', cwd: project, mentionedProjects: [{ name: 'Proj A', path: project }] } } });
    enqueueRun('S', 'R1');
    expect(await waitRun('R1')).toBe('done');
    const users = llmPayloads.at(-1)!.messages.filter((m: any) => m.role === 'user');
    expect(String(users[0].content)).toBe('去 @Proj A 把 README 写了');
    const lastUser = String(users.at(-1)!.content);
    expect(lastUser).not.toContain('去 @Proj A 把 README 写了');
    expect(lastUser).toContain('## Mentioned Projects for This Turn');
    expect(lastUser).toContain('start_project_session');
    expect(lastUser).toContain(project);
    expect(lastUser).toContain('not a background task of this chat'); // S 是私聊(soloAgentSlug)
    const rows = await query<any[]>(`SELECT content FROM chat_messages WHERE session_id = 'S' AND role = 'user'`);
    expect(rows.map((r) => r.content)).toEqual(['去 @Proj A 把 README 写了']);
  });
});

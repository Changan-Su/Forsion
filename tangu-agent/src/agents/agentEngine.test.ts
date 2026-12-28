/** 「由谁来跑」(config.toml `engine`,11-14 DSH 融合底层第 2 步)的读写与自带的 DSH:
 *  字段往返、保存只收认识的引擎、没提交就保留、内置 DSH 只在本机播种一次且删了不回来、名册里排在内置几位之后。
 *  独立文件 → ensureAgentsReady 的记忆化不被别的用例污染(每个用例 resetModules 重来)。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let home: string;
let dshStatus: 'not-installed' | 'needs-signin' | 'available';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tangu-agent-engine-'));
  process.env.TANGU_HOME = home;
  dshStatus = 'available';
  vi.resetModules();
});
afterEach(() => {
  delete process.env.TANGU_HOME;
  rmSync(home, { recursive: true, force: true });
});

async function configure(hostExec: boolean) {
  const { configureTangu } = await import('../seams/runtime.js');
  const { createTanguProfile } = await import('../profiles/index.js');
  const { createSqliteHost } = await import('../adapters/standalone/sqliteHost.js');
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: 'u1' });
  db.exec('CREATE TABLE chat_sessions (id TEXT, agent_config TEXT); CREATE TABLE chat_messages (session_id TEXT, agent_slug TEXT)');
  const profile = createTanguProfile({ sandboxMode: 'none', toolBuiltins: ['read_file'] });
  const engines = { list: () => [{ id: 'dsh', status: dshStatus }] };
  configureTangu({ host, engines, profile: hostExec ? profile : { ...profile, capabilities: { ...profile.capabilities, hostExec: false } } } as any);
  return db;
}

describe('engine 字段的读写', { timeout: 60_000 }, () => {
  it('config.toml 往返:engine / engine_model 原样留;tangu 与空串等于缺席', async () => {
    const { parseAgentConfig, serializeAgentConfig } = await import('./agentRegistry.js');
    const def = parseAgentConfig('a', 'name = "A"\nengine = "dsh"\nengine_model = "[\\"deepseek-account\\",\\"x\\"]"\ndeveloper_instructions = "hi"\n', '');
    expect(def.engine).toBe('dsh');
    expect(def.engineModel).toBe('["deepseek-account","x"]');
    const back = parseAgentConfig('a', serializeAgentConfig(def), '');
    expect(back.engine).toBe('dsh');
    expect(back.engineModel).toBe('["deepseek-account","x"]');
    expect(parseAgentConfig('a', 'name = "A"\nengine = "tangu"\n', '').engine).toBeUndefined();
    expect(parseAgentConfig('a', 'name = "A"\nengine = ""\n', '').engine).toBeUndefined();
    // 本版本不认识的值(新版本写的 / 手改的)照留,运行时按「不认识」明确失败,不当 Tangu
    expect(parseAgentConfig('a', 'name = "A"\nengine = "claude-code"\n', '').engine).toBe('claude-code');
  });

  it('保存只收认识的引擎;没提交就保留;tangu / 空串清掉;engineModel 空串清掉', async () => {
    const { buildAgentDef } = await import('./agentRegistry.js');
    const base = buildAgentDef('a', null, { name: 'A', systemPrompt: 'p', engine: 'dsh', engineModel: 'm1' });
    expect(base.engine).toBe('dsh');
    expect(base.engineModel).toBe('m1');
    const kept = buildAgentDef('a', base, { name: 'A', systemPrompt: 'p' });
    expect(kept.engine).toBe('dsh');
    expect(kept.engineModel).toBe('m1');
    expect(buildAgentDef('a', base, { name: 'A', systemPrompt: 'p', engine: 'tangu' }).engine).toBeUndefined();
    expect(buildAgentDef('a', base, { name: 'A', systemPrompt: 'p', engine: '' }).engine).toBeUndefined();
    expect(buildAgentDef('a', base, { name: 'A', systemPrompt: 'p', engineModel: '' }).engineModel).toBeUndefined();
    expect(() => buildAgentDef('a', base, { name: 'A', systemPrompt: 'p', engine: 'claude-code' })).toThrow(/unsupported engine/);
  });

  it('patchAgent 只改提交了的:改名不动 engine;换回 Tangu 时 Tangu 的 model 还在', async () => {
    await configure(true);
    const { saveAgent, patchAgent, getAgent } = await import('./agentRegistry.js');
    await saveAgent({ slug: 'mine', name: 'Mine', systemPrompt: 'p', model: 'tangu-model', engine: 'dsh', engineModel: 'dsh-model' });
    await patchAgent('mine', { name: 'Renamed' });
    expect((await getAgent('mine'))?.engine).toBe('dsh');
    await patchAgent('mine', { engine: '' });
    const back = await getAgent('mine');
    expect(back?.engine).toBeUndefined();
    expect(back?.model).toBe('tangu-model');
    expect(back?.engineModel).toBe('dsh-model');
  });
});

describe('自带的 DSH', { timeout: 60_000 }, () => {
  it('creates the preset only after detecting an installation, even without sign-in', async () => {
    dshStatus = 'not-installed';
    await configure(true);
    const { listAgents } = await import('./agentRegistry.js');
    expect((await listAgents()).some((a) => a.slug === 'dsh')).toBe(false);
    expect(existsSync(join(home, 'agents', 'dsh'))).toBe(false);
    expect(existsSync(join(home, 'agents', '.seeded-dsh-v1'))).toBe(false);

    dshStatus = 'needs-signin';
    const rosters = await Promise.all([listAgents(), listAgents()]);
    for (const roster of rosters) expect(roster.filter((a) => a.slug === 'dsh')).toHaveLength(1);
  });

  it('本机播种一次:跑在 DSH 上、名字叫 DSH;排在内置几位之后、Muse 之前', async () => {
    await configure(true);
    const { listAgents, DSH_AGENT_SLUG } = await import('./agentRegistry.js');
    const agents = await listAgents();
    const dsh = agents.find((a) => a.slug === DSH_AGENT_SLUG);
    expect(dsh?.engine).toBe('dsh');
    expect(dsh?.nameZh).toBe('DSH');
    expect(dsh?.nameEn).toBe('DSH');
    expect(existsSync(join(home, 'agents', '.seeded-dsh-v1'))).toBe(true);
    const order = agents.map((a) => a.slug);
    expect(order.indexOf('dsh')).toBeGreaterThan(order.indexOf('coding'));
    if (order.includes('muse')) expect(order.indexOf('dsh')).toBeLessThan(order.indexOf('muse'));
  });

  it('删了不再回来', async () => {
    await configure(true);
    let reg = await import('./agentRegistry.js');
    await reg.listAgents();
    rmSync(join(home, 'agents', 'dsh'), { recursive: true, force: true });
    vi.resetModules();
    await configure(true);
    reg = await import('./agentRegistry.js');
    expect((await reg.listAgents()).some((a) => a.slug === 'dsh')).toBe(false);
  });

  it('respects deletion of a manually created DSH before installation', async () => {
    dshStatus = 'not-installed';
    await configure(true);
    const { saveAgent, trashAgent, listAgents } = await import('./agentRegistry.js');
    await saveAgent({ slug: 'dsh', name: 'Imported DSH', systemPrompt: 'A custom agent' });
    expect((await trashAgent('dsh')).ok).toBe(true);
    dshStatus = 'available';
    expect((await listAgents()).some((a) => a.slug === 'dsh')).toBe(false);
  });

  it('hides an unused legacy preset without touching its files or a customized agent', async () => {
    await configure(true);
    const { listAgents, getAgent, patchAgent } = await import('./agentRegistry.js');
    await listAgents();
    const file = join(home, 'agents', 'dsh', 'config.toml');
    const shadow = join(home, 'agents', 'dsh', `.cloudsync-${'a'.repeat(64)}.json`);
    writeFileSync(shadow, '{}');
    const original = readFileSync(file, 'utf-8');
    dshStatus = 'not-installed';
    expect((await listAgents()).some((a) => a.slug === 'dsh')).toBe(false);
    expect((await getAgent('dsh'))?.engine).toBe('dsh');
    expect(readFileSync(file, 'utf-8')).toBe(original);
    expect(readFileSync(shadow, 'utf-8')).toBe('{}');

    await patchAgent('dsh', { description: 'My own setup' });
    expect((await listAgents()).find((a) => a.slug === 'dsh')?.description).toBe('My own setup');
  });

  it('keeps a stock DSH entry visible when it has conversation history', async () => {
    const db = await configure(true);
    const { listAgents } = await import('./agentRegistry.js');
    await listAgents();
    db.exec(`INSERT INTO chat_sessions VALUES ('one', '{"soloAgentSlug":"dsh"}')`);
    dshStatus = 'not-installed';
    expect((await listAgents()).find((a) => a.slug === 'dsh')?.engine).toBe('dsh');
  });

  it('已有同名文件夹(用户自己建的 dsh)不覆盖', async () => {
    mkdirSync(join(home, 'agents', 'dsh'), { recursive: true });
    writeFileSync(join(home, 'agents', 'dsh', 'config.toml'), 'name = "My DSH notes"\ndeveloper_instructions = "mine"\n');
    await configure(true);
    const { listAgents } = await import('./agentRegistry.js');
    const mine = (await listAgents()).find((a) => a.slug === 'dsh');
    expect(mine?.engine).toBeUndefined();
    expect(readFileSync(join(home, 'agents', 'dsh', 'config.toml'), 'utf-8')).toContain('My DSH notes');
  });

  it('不是本机形态(云端 worker)不播种', async () => {
    await configure(false);
    const { listAgents } = await import('./agentRegistry.js');
    expect((await listAgents()).some((a) => a.slug === 'dsh')).toBe(false);
    expect(existsSync(join(home, 'agents', '.seeded-dsh-v1'))).toBe(false);
  });
});

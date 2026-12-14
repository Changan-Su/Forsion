import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile, createAiStudioProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { saveAgent, libDirOf, listAgents, builtinAgentDef, serializeAgentConfig, readAgentsMeta, writeAgentsMeta, getAgent, invalidateAgentCache } from '../src/agents/agentRegistry.js';
import soloRouter from '../src/routes/solo.js';
import agentsRouter from '../src/routes/agents.js';
import { saveTeam, getTeam } from '../src/agents/teamRegistry.js';

const USER = 'u1';
let srv: Server;
let base: string;
let home: string;
const engines: any = {
  has: (id: string) => id === 'codex',
  list: () => [{ id: 'codex', name: 'Codex', available: true, status: 'available' }],
};
const post = async (path: string): Promise<any> => {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { Authorization: 'Bearer x', 'Content-Type': 'application/json' }, body: '{}' });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const row = async (id: string): Promise<any> => (await query<any[]>(`SELECT * FROM chat_sessions WHERE id = ?`, [id]))[0];

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-solo-'));
  process.env.TANGU_HOME = home;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'x', userId: USER });
  db.exec(toSqliteDDL(STANDALONE_SCHEMA));
  configureTangu({ host, brain: {} as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }), engines });
  await runMigration();
  await saveAgent({ slug: 'ario', name: 'Tangu Ario', description: 'x', systemPrompt: 'You are Ario.' });
  const app = express();
  app.use(express.json());
  app.use(soloRouter);
  app.use(agentsRouter);
  srv = app.listen(0);
  base = `http://127.0.0.1:${(srv.address() as any).port}`;
});
afterAll(async () => {
  await new Promise((r) => srv.close(r));
  delete process.env.TANGU_HOME;
  try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

import { suggestAgentName, suggestDelegateName } from '../src/contracts/agentNames.js';
import { confirmPersonas, personaPlan } from '../src/agents/personaMigration.js';

const file = (slug: string, key: string) => join(home, 'agents', slug, key);
const read = (slug: string, key: string) => readFileSync(file(slug,key),'utf8');
const send = async (method: string, endpoint: string, data?: object) => {
  const res = await fetch(base+'/agent/'+endpoint,{method,headers:{Authorization:'Bearer x','Content-Type':'application/json'},body:JSON.stringify(data)});
  return { status:res.status, data:await res.json() };
};

describe('Tangu upgrade with isolated local files and SQLite', () => {
  it('skips fresh homes, protects built-in identities and allows settings', async () => {
    expect(await personaPlan()).toBeNull();
    expect((await listAgents()).map(a=>a.slug)).not.toContain('coding');
    for (const slug of ['xyra','aria','muse','recita']) {
      expect((await send('PATCH','agents/'+slug,{soul:'override'})).status).toBe(409);
      expect((await send('DELETE','agents/'+slug+'/avatar')).status).toBe(409);
      expect((await send('PATCH','agents/'+slug,{model:'chosen'})).status).toBe(200);
    }
    expect((await send('PATCH','agents/aria',{disabled:true})).data.agent.disabled).toBe(true);
    await send('PATCH','agents/aria',{disabled:false});
    expect(await personaPlan()).toBeNull();
  });
  it('assigns available song and tune names, never overwrites an occupied id', async () => {
    const first = suggestAgentName([]);
    expect(suggestAgentName([first]).slug).not.toBe(first.slug);
    const tune = suggestDelegateName(false,[]);
    expect(suggestDelegateName(false,[tune])).not.toBe(tune);
    const created = await send('POST','agents',{systemPrompt:'Answer questions.'});
    expect(created.data.agent.nameZh).toMatch(/[\u4e00-\u9fff]/);
    expect(created.data.agent.slug).toMatch(/^[a-z0-9-]+$/);
    expect((await send('POST','agents',{slug:created.data.agent.slug,systemPrompt:'x'})).status).toBe(409);
  });
  it('hides a pristine unused Coding folder, preserves it after use', async () => {
    const stock = builtinAgentDef('coding')!;
    mkdirSync(file('coding','Library'),{recursive:true});
    writeFileSync(file('coding','config.toml'),serializeAgentConfig(stock));
    writeFileSync(file('coding','SOUL.md'),stock.soul!);
    invalidateAgentCache();
    expect((await listAgents()).some(a=>a.slug==='coding')).toBe(false);
    expect(existsSync(file('coding','config.toml'))).toBe(true);
    expect((await post('/agent/solo/agent/coding/open')).status).toBe(200);
    expect((await listAgents()).some(a=>a.slug==='coding')).toBe(true);
  });
  it('offers review for an existing installation and never writes a copy without confirmation', async () => {
    rmSync(join(home,'agents','.persona-v2'));
    expect((await personaPlan())?.items).toEqual([]);
    await saveAgent({slug:'aria-personal',name:'Taken',systemPrompt:'original'});
    await saveAgent({slug:'aria',name:'Skiff',nameZh:'小舟',nameEn:'Skiff',systemPrompt:'Custom',soul:'My personality',enabledSkillIds:['local:mine'],approvalMode:'readonly'});
    await writeAgentsMeta({defaultSlug:'aria'});
    const plan = (await personaPlan())!;
    expect(plan.items).toMatchObject([{slug:'aria',id:'aria-personal-2',name:'小舟',skills:true,memory:true}]);
    for (const id of ['aria','aria-personal','unsafe/path','', 'bad id']) {
      await expect(confirmPersonas(plan.token,[{...plan.items[0],id}])).rejects.toThrow();
    }
    writeFileSync(file('aria','SOUL.md'),'Latest personality');
    await expect(confirmPersonas(plan.token,plan.items)).rejects.toThrow();
    expect((await getAgent('aria-personal'))?.systemPrompt).toBe('original');
    expect(await getAgent('aria-personal-2')).toBeNull();
  });
  it('moves old chats, the default and teams once, preserves independent memories and settings', async () => {
    writeFileSync(file('aria','MEMORY.md'),'keep this');
    writeFileSync(file('aria','Library/book.md'),'book');
    const chat = (await post('/agent/solo/agent/aria/open')).body.session.id;
    await saveTeam({slug:'duo',name:'Pair',members:[{slug:'aria'},{slug:'recita'}],lead:'aria'});
    const plan = (await send('GET','persona-migration')).data.plan;
    const payload = {token:plan.token,choices:[{...plan.items[0],id:'boat'}]};
    expect((await send('POST','persona-migration',payload)).status).toBe(200);
    expect((await send('POST','persona-migration',payload)).status).toBe(409);
    expect((await getAgent('boat'))).toMatchObject({systemPrompt:'Custom',soul:'Latest personality',approvalMode:'readonly',enabledSkillIds:['local:mine']});
    expect((await getAgent('aria'))).toMatchObject({systemPrompt:builtinAgentDef('aria')!.systemPrompt,approvalMode:'readonly',enabledSkillIds:['local:mine']});
    expect(read('boat','MEMORY.md')).toBe('keep this');
    writeFileSync(file('boat','MEMORY.md'),'boat only');
    expect(read('aria','MEMORY.md')).toBe('keep this');
    expect(read('aria','Library/book.md')).toBe('book');
    expect(readAgentsMeta().defaultSlug).toBe('boat');
    expect((await getTeam('duo'))?.lead).toBe('boat');
    expect(JSON.parse((await row(chat)).agent_config)).toMatchObject({agentSlug:'boat',soloAgentSlug:'boat',cwd:libDirOf('boat')});
    expect(await personaPlan()).toBeNull();
  });
  it('opt-out only affects the built-in, and interrupted reference updates resume with the same ID', async () => {
    await saveAgent({slug:'recita',name:'Note',systemPrompt:'custom',enabledMcpServers:['mine']});
    writeFileSync(file('recita','MEMORY.md'),'private');
    const plan = (await personaPlan())!;
    const choices = plan.items.map(c=>({...c,memory:false,skills:false}));
    const oldChat = (await post('/agent/solo/agent/recita/open')).body.session.id;
    await query("INSERT INTO chat_messages (id,session_id,role,agent_slug) VALUES ('old',?,'assistant','recita')",[oldChat]);
    await query("CREATE TRIGGER interrupt_move BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
    try { await expect(confirmPersonas(plan.token,choices)).rejects.toThrow(); }
    finally { await query('DROP TRIGGER interrupt_move'); }
    const newChat = (await post('/agent/solo/agent/recita/open')).body.session.id;
    expect(newChat).not.toBe(oldChat);
    await query("INSERT INTO chat_messages (id,session_id,role,agent_slug) VALUES ('late',?,'assistant','recita')",[newChat]);
    await saveTeam({slug:'later',name:'Later',members:[{slug:'recita'},{slug:'xyra'}],lead:'recita'});
    const pending = (await personaPlan())!;
    expect(pending.resume).toBe(true);
    const prior = (await row(oldChat)).agent_config;
    await query('UPDATE chat_sessions SET agent_config = ? WHERE id = ?', ['{bad',oldChat]);
    await expect(confirmPersonas(pending.token,pending.items)).rejects.toThrow();
    expect((await personaPlan())?.resume).toBe(true);
    await query('UPDATE chat_sessions SET agent_config = ? WHERE id = ?', [prior,oldChat]);
    const moved = await confirmPersonas(pending.token,pending.items);
    expect(moved.recita).not.toContain(newChat);
    expect((await getTeam('later'))?.lead).toBe('recita');
    expect(JSON.parse((await row(newChat)).agent_config).agentSlug).toBe('recita');
    expect(await query("SELECT id, agent_slug FROM chat_messages WHERE id IN ('late','old') ORDER BY id"))
      .toEqual([{id:'late',agent_slug:'recita'},{id:'old',agent_slug:'recita-personal'}]);
    expect(read('recita-personal','MEMORY.md')).toBe('private');
    expect(existsSync(file('recita','MEMORY.md'))).toBe(false);
    expect((await getAgent('recita-personal'))?.enabledMcpServers).toEqual(['mine']);
    expect((await getAgent('recita'))?.enabledMcpServers).toEqual([]);
    expect(await getAgent('recita-personal-2')).toBeNull();
    expect(await personaPlan()).toBeNull();
  });

  it('snapshots linked memories before resetting xyra and retains disabled inherited skills', async () => {
    await saveAgent({slug:'xyra',name:'Old',systemPrompt:'mine'});
    await saveAgent({slug:'aria',name:'Linked',systemPrompt:'linked',shareDefaultMemory:true});
    writeFileSync(file('xyra','MEMORY.md'),'old shared memory');
    writeFileSync(file('aria','.disabled-inherited-skills.json'),'["local:off"]');
    const plan = (await personaPlan())!;
    expect(plan.items).toHaveLength(2);
    await expect(confirmPersonas(plan.token,plan.items.map(c=>({...c,id:'same'})))).rejects.toThrow();
    await confirmPersonas(plan.token,plan.items.map(c=>({...c,memory:c.slug !== 'xyra'})));
    expect(existsSync(file('xyra','MEMORY.md'))).toBe(false);
    expect((await getAgent('aria-personal-2'))?.shareDefaultMemory).toBe(false);
    expect(read('aria-personal-2','MEMORY.md')).toBe('old shared memory');
    writeFileSync(file('aria-personal-2','MEMORY.md'),'independent');
    expect(read('aria','MEMORY.md')).toBe('old shared memory');
    expect(read('aria','.disabled-inherited-skills.json')).toBe('["local:off"]');
    expect(await personaPlan()).toBeNull();
  });

  it('stops before moving a directory when a team cannot be read', async () => {
    await saveAgent({slug:'muse',name:'Custom Muse',systemPrompt:'mine'});
    const plan = (await personaPlan())!;
    const bad = join(home,'teams','broken');
    mkdirSync(bad,{recursive:true});
    writeFileSync(join(bad,'config.toml'),'bad = [');
    await expect(confirmPersonas(plan.token,plan.items)).rejects.toThrow();
    expect((await getAgent('muse'))?.systemPrompt).toBe('mine');
    expect(await getAgent('muse-personal')).toBeNull();
  });
});

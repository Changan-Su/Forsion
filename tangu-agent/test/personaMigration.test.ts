import { promises as fs } from 'node:fs';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, readdirSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureTangu } from '../src/seams/runtime.js';
import { createTanguProfile, createAiStudioProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { toSqliteDDL } from '../src/core/dialectDDL.js';
import { STANDALONE_SCHEMA } from '../src/db/schemaStandalone.js';
import { runMigration } from '../src/db/migrate.js';
import { query } from '../src/core/db.js';
import { restoreBuiltinDefaultOnce, readAgentAvatar, saveAgentAvatar, deleteAgentAvatar, saveAgent, libDirOf, listAgents, builtinAgentDef, serializeAgentConfig, readAgentsMeta, writeAgentsMeta, getAgent, invalidateAgentCache } from '../src/agents/agentRegistry.js';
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
import { builtinAgentAvatar, isLegacyBuiltinAvatar } from '../src/agents/builtinAvatars.js';
const legacyPhoto = (slug: string) => readFileSync(new URL(`../src/agents/legacyPortraits/${slug}.jpg`, import.meta.url));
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
    const child = 'coding-standin-wechat';
    await saveAgent({slug:child,name:'Copy',systemPrompt:'child',standInOf:'coding',standInChannel:'wechat'});
    expect((await listAgents()).some(a=>a.slug==='coding')).toBe(true);
    rmSync(file(child,''),{recursive:true});
    invalidateAgentCache();
    expect((await listAgents()).some(a=>a.slug==='coding')).toBe(false);
    expect((await post('/agent/solo/agent/coding/open')).status).toBe(200);
    expect((await listAgents()).some(a=>a.slug==='coding')).toBe(true);
  });
  it('offers review for an existing installation and never writes a copy without confirmation', async () => {
    rmSync(join(home,'agents','.persona-v2'));
    expect(await personaPlan()).toBeNull();
    expect((await send('GET','persona-migration')).data).toEqual({plan:null});
    expect(existsSync(join(home,'agents','.persona-v2'))).toBe(false);
    const avatar = file('aria','Library/builtin-avatar.webp');
    expect(existsSync(avatar)).toBe(false);
    expect((await readAgentAvatar('aria'))?.mimeType).toBe('image/webp');
    const stock = 'data:image/webp;base64,' + (await readAgentAvatar('aria'))!.data.toString('base64');
    writeFileSync(avatar,'changed portrait only');
    const preview = (await send('GET','persona-migration')).data.plan;
    expect(preview.portraits.aria.current).toBe('data:image/webp;base64,' + Buffer.from('changed portrait only').toString('base64'));
    expect(preview.portraits.aria.builtin).toBe(stock);
    expect(preview.token).toBe((await personaPlan())!.token);
    expect(await personaPlan()).not.toHaveProperty('portraits');
    writeFileSync(file('aria','.avatar-removed'),'');
    const removed = (await send('GET','persona-migration')).data.plan.portraits.aria;
    expect(removed).not.toHaveProperty('current');
    expect(removed.noPortrait).toBe(true);
    rmSync(file('aria','.avatar-removed'));
    expect((await personaPlan())?.items.map(i=>i.changed)).toEqual([['avatar']]);
    rmSync(avatar);
    const soul = read('aria','SOUL.md');
    writeFileSync(file('aria','SOUL.md'),'changed personality only');
    expect((await personaPlan())?.items.map(i=>i.changed)).toEqual([['soul']]);
    const same = (await send('GET','persona-migration')).data.plan.portraits.aria;
    expect(same).toMatchObject({current:stock,builtin:stock});
    const config = read('aria','config.toml');
    const jpeg = file('aria','Library/avatar.jpg');
    const legacy = legacyPhoto('aria');
    try {
      writeFileSync(file('aria','config.toml'),config.replace('builtin-avatar.webp','avatar.jpg'));
      writeFileSync(jpeg,legacy);
      invalidateAgentCache();
      const old = (await send('GET','persona-migration')).data.plan.portraits.aria;
      expect(isLegacyBuiltinAvatar('aria',legacy)).toBe(true);
      expect(old.current.startsWith('data:image/jpeg;base64,')).toBe(true);
      expect(old.current).toBe('data:image/jpeg;base64,' + legacy.toString('base64'));
      expect(old.builtin).toBe(stock);
      writeFileSync(jpeg,'old release');
      const upload = (await send('GET','persona-migration')).data.plan.portraits.aria;
      expect(upload.current).toBe('data:image/jpeg;base64,' + Buffer.from('old release').toString('base64'));
    } finally {
      writeFileSync(file('aria','config.toml'),config);
      rmSync(jpeg,{force:true});
      invalidateAgentCache();
    }
    writeFileSync(file('aria','SOUL.md'),soul);
    expect(await personaPlan()).toBeNull();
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
  it('moves old chats and teams once, keeps the default on the refreshed built-in, preserves independent memories and settings', async () => {
    await writeAgentsMeta({defaultSlug:'aria',order:['aria','recita']});
    writeFileSync(file('aria','MEMORY.md'),'keep this');
    writeFileSync(file('aria','Library/book.md'),'book');
    writeFileSync(file('aria','Library/avatar.webp'),'unrelated');
    const chat = (await post('/agent/solo/agent/aria/open')).body.session.id;
    await saveTeam({slug:'duo',name:'Pair',members:[{slug:'aria'},{slug:'recita'}],lead:'aria'});
    const plan = (await send('GET','persona-migration')).data.plan;
    const payload = {token:plan.token,choices:[{...plan.items[0],id:'boat'}]};
    expect((await send('POST','persona-migration',payload)).status).toBe(200);
    expect((await send('POST','persona-migration',payload)).status).toBe(409);
    expect((await getAgent('boat'))).toMatchObject({systemPrompt:'Custom',soul:'Latest personality',approvalMode:'readonly',enabledSkillIds:['local:mine']});
    expect((await getAgent('aria'))).toMatchObject({systemPrompt:builtinAgentDef('aria')!.systemPrompt,approvalMode:'readonly',enabledSkillIds:['local:mine']});
    expect((await readAgentAvatar('boat'))?.mimeType).toBe('image/webp');
    expect(await readAgentAvatar('boat')).toEqual(await readAgentAvatar('aria'));
    expect(read('boat','Library/avatar.webp')).toBe('unrelated');
    expect(read('aria','Library/avatar.webp')).toBe('unrelated');
    expect(read('boat','MEMORY.md')).toBe('keep this');
    writeFileSync(file('boat','MEMORY.md'),'boat only');
    expect(read('aria','MEMORY.md')).toBe('keep this');
    expect(read('aria','Library/book.md')).toBe('book');
    expect(readAgentsMeta()).toMatchObject({defaultSlug:'aria',order:['boat','recita']});
    expect(existsSync(join(home,'agents','.persona-default-v1'))).toBe(true);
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
    const link = fs.link.bind(fs);
    const fault = vi.spyOn(fs,'link').mockImplementation(async (src,dst) => {
      if (String(src).endsWith('-personal.webp')) throw new Error('stop before portrait');
      return link(src,dst);
    });
    try { await expect(confirmPersonas(plan.token,choices)).rejects.toThrow('stop before portrait'); }
    finally { fault.mockRestore(); }
    expect(existsSync(join(home,'agents','.persona-migration.json'))).toBe(false);
    expect(existsSync(join(home,'agents','.persona-update-v4.json'))).toBe(true);
    await query("CREATE TRIGGER interrupt_move BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
    try { await expect(confirmPersonas(plan.token,choices)).rejects.toThrow(); }
    finally { await query('DROP TRIGGER interrupt_move'); }
    expect(await readAgentAvatar('recita-personal')).toEqual(await readAgentAvatar('recita'));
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

  it('retains account-specific consent and history, resumes with the same peer identities and never gives their files to the built-in', async () => {
    const {agentSyncPermission, setAgentSyncPermission} = await import('../src/services/cloudSyncAccount.js');
    const {ensureStandIn,resolveRunIdentity,getAgentForRun} = await import('../src/agents/standIn.js');
    const {channelSettings,saveChannelSettings} = await import('../src/channels/config.js');
    const {listStandIns} = await import('../src/agents/agentRegistry.js');
    const {personaCloudHolds} = await import('../src/agents/personaCloud.js');
    const {registerPlugin} = await import('../src/plugins/registry.js');
    const {getScopeSettings,setScopeSettings} = await import('../src/plugins/settingsStore.js');
    registerPlugin({id:'demo-settings',name:'Demo',description:'',scopes:['agent'],settings:{fields:[
      {type:'toggle',key:'compact',label:'Compact'},{type:'text',key:'private',label:'Private',secret:true},
    ]}});
    await setScopeSettings('demo-settings',{agentSlug:'aria'},{compact:true,private:'personal-only'});
    expect(getScopeSettings('demo-settings',{agentSlug:'aria'}).private).toBe('personal-only');
    const on = 'a'.repeat(64), off = 'b'.repeat(64);
    const baseline = JSON.stringify({files:{'MEMORY.md':{seq:20,base:'old cloud memory',pending:{}}}});
    const shadow = '.cloudsync-'+on+'.json';
    const channel = {kind:'wecom',multiPeer:true,accountId:'work',peerId:'one'};
    const other = {...channel,peerId:'two'};
    const one = await resolveRunIdentity('aria',channel);
    const two = await resolveRunIdentity('aria',other);
    if (one.kind !== 'standin' || two.kind !== 'standin') throw new Error('missing identity');
    await ensureStandIn(one);
    await ensureStandIn(two);
    writeFileSync(file(one.slug,'MEMORY.md'),'peer one only');
    writeFileSync(file(two.slug,'MEMORY.md'),'peer two only');
    setAgentSyncPermission('aria',on,true,true);
    setAgentSyncPermission('aria',off,false);
    writeFileSync(file('aria',shadow),baseline);
    // Having history and stand-ins alone does not require a copy.
    expect(await personaPlan()).toBeNull();
    await saveAgent({slug:'aria',name:'Skiff',systemPrompt:'private instructions',cloudSync:true,
      standInOff:['plugin'],standInLibrary:['doc.md'],standInAgentMd:true});
    for (const kind of ['wecom','demo-channel']) saveChannelSettings(kind,{agentSlug:'aria',enabled:false});
    saveChannelSettings('qq',{agentSlug:'xyra'});
    const prior = read(one.slug,'config.toml');
    writeFileSync(file(one.slug,'config.toml'),'invalid = [');
    const corrupt = (await personaPlan())!;
    expect(corrupt.items[0].blocked).toBe(true);
    await expect(confirmPersonas(corrupt.token,[])).rejects.toThrow();
    expect(read(one.slug,'config.toml')).toBe('invalid = [');
    writeFileSync(file(one.slug,'config.toml'),prior);
    const stale = (await personaPlan())!;
    expect(stale.items).toMatchObject([{slug:'aria',cloud:'history',standIns:2,memory:true,skills:true}]);
    expect(JSON.stringify(stale)).not.toContain(on);
    expect(JSON.stringify(stale)).not.toContain(one.slug);
    writeFileSync(file('aria',shadow),JSON.stringify({files:{}}));
    await expect(confirmPersonas(stale.token,stale.items)).rejects.toThrow('Stale');
    writeFileSync(file('aria',shadow),baseline);
    const plan = (await personaPlan())!;
    const id = 'little-boat';
    const chat = (await post('/agent/solo/agent/aria/open')).body.session.id;
    await query("INSERT INTO chat_messages (id,session_id,role,agent_slug) VALUES ('pre-cloud',?,'assistant','aria')",[chat]);
    await query("CREATE TRIGGER stop_once BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
    try { await expect(confirmPersonas(plan.token,[{...plan.items[0],id}])).rejects.toThrow('Reference migration incomplete'); }
    finally { await query('DROP TRIGGER stop_once'); }
    await expect(resolveRunIdentity(one.slug,channel)).rejects.toThrow(/migration/);
    const pending = (await personaPlan())!;
    expect(pending.resume).toBe(true);
    expect(pending.items[0].id).toBe(id);
    await confirmPersonas(pending.token,pending.items);
    expect(getScopeSettings('demo-settings',{agentSlug:id})).toMatchObject({compact:true,private:'personal-only'});
    expect(getScopeSettings('demo-settings',{agentSlug:'aria'})).toEqual({compact:true});
    expect((await getAgent(id))?.cloudSync).toBe(true);
    expect((await getAgent('aria'))?.cloudSync).toBe(false);
    expect(agentSyncPermission(id,on)).toMatchObject({enabled:true,shared:true});
    expect(agentSyncPermission(id,off).enabled).toBe(false);
    expect(agentSyncPermission('aria',on).enabled).toBe(false);
    expect(agentSyncPermission(id,'c'.repeat(64)).enabled).toBe(false);
    expect(await personaCloudHolds()).toEqual(new Set(['aria',id]));
    const root = join(home,'agents');
    const records = readdirSync(root).filter(f=>f.startsWith('.persona-cloud-'));
    expect(records).toHaveLength(1);
    const record = JSON.parse(readFileSync(join(root,records[0]),'utf8'));
    expect(record).toMatchObject({slug:'aria',id,memory:true,skills:true,status:'pending',accounts:[{scope:on,enabled:true},{scope:off,enabled:false}]});
    expect(readFileSync(join(root,record.backup,'aria-original',shadow),'utf8')).toBe(baseline);
    for (const target of ['aria',id]) expect(existsSync(file(target,shadow))).toBe(false);
    for (const kind of ['wecom','demo-channel']) expect(channelSettings(kind)).toMatchObject({agentSlug:id,enabled:false});
    expect(channelSettings('qq').agentSlug).toBe('xyra');
    expect(await getAgent(id)).toMatchObject({standInOff:['plugin'],standInLibrary:['doc.md'],standInAgentMd:true});
    expect((await getAgent('aria'))?.standInLibrary).toBeUndefined();
    expect((await getAgent('aria'))?.standInAgentMd).toBeUndefined();
    expect((await getAgent('aria'))?.standInOff).toBeUndefined();
    expect(await listStandIns('aria')).toHaveLength(0);
    expect(await listStandIns(id)).toHaveLength(2);
    expect(await resolveRunIdentity(id,channel)).toEqual({...one,bodySlug:id});
    expect(await resolveRunIdentity(one.slug,other)).toEqual({...two,bodySlug:id});
    expect(await getAgentForRun(one.slug)).toMatchObject({standInOf:id,cloudSync:false,shareDefaultMemory:false,systemPrompt:'private instructions'});
    const firstConfig = read(one.slug,'config.toml');
    rmSync(file(one.slug,'config.toml'));
    invalidateAgentCache();
    const orphan = await resolveRunIdentity('aria',channel);
    if (orphan.kind !== 'standin') throw new Error('expected stand-in');
    await expect(ensureStandIn(orphan)).rejects.toThrow();
    expect(existsSync(file(one.slug,'config.toml'))).toBe(false);
    expect(read(one.slug,'MEMORY.md')).toBe('peer one only');
    writeFileSync(file(one.slug,'config.toml'),firstConfig);
    invalidateAgentCache();
    const fresh = await resolveRunIdentity('aria',channel);
    if (fresh.kind !== 'standin') throw new Error('missing fresh stand-in');
    expect(fresh.slug).not.toBe(one.slug);
    await ensureStandIn(fresh);
    expect(existsSync(file(fresh.slug,'MEMORY.md'))).toBe(false);
    expect(read(one.slug,'MEMORY.md')).toBe('peer one only');
    expect(read(two.slug,'MEMORY.md')).toBe('peer two only');
    expect(await personaPlan()).toBeNull();
  });

  it('defers only damaged identities and protects dependent shared memory until the data can be read', async () => {
    await saveAgent({slug:'xyra',name:'Source',systemPrompt:'source'});
    await saveAgent({slug:'recita',name:'Writer',systemPrompt:'private',shareDefaultMemory:true});
    await saveAgent({slug:'aria',name:'Other',systemPrompt:'other'});
    writeFileSync(file('xyra','.sync.json'),JSON.stringify({memory:{localUpdatedAt:50,lastCloudUpdatedAt:25},logs:{}}));
    const broken = file('recita','.cloudsync-'+'d'.repeat(64)+'.json');
    writeFileSync(broken,'{bad');
    const plan = (await personaPlan())!;
    expect(plan.items.filter(c=>c.blocked).map(c=>c.slug)).toEqual(['xyra','recita']);
    await expect(confirmPersonas(plan.token,plan.items)).rejects.toThrow();
    await confirmPersonas(plan.token,plan.items.filter(c=>!c.blocked));
    expect((await getAgent('aria'))?.systemPrompt).toBe(builtinAgentDef('aria')!.systemPrompt);
    expect((await getAgent('xyra'))?.systemPrompt).toBe('source');
    expect((await getAgent('recita'))?.systemPrompt).toBe('private');
    expect(readFileSync(broken,'utf8')).toBe('{bad');
    writeFileSync(broken,JSON.stringify({files:{}}));
    const next = (await personaPlan())!;
    expect(next.items.every(c=>!c.blocked)).toBe(true);
    expect(next.items[0].cloud).toBe('history');
    expect(next.items.map(c=>c.slug)).toEqual(['xyra','recita']);
    await confirmPersonas(next.token,next.items);
    expect((await getAgent(next.items[1].id))?.cloudSync).toBe(false);
    expect(await personaPlan()).toBeNull();
  });

  it('never activates dormant Muse sharing and isolates broken plugin preferences from other profiles', async () => {
    const {agentSyncPermission, setAgentSyncPermission} = await import('../src/services/cloudSyncAccount.js');
    const {registerPlugin} = await import('../src/plugins/registry.js');
    registerPlugin({id:'prefs',name:'Test',description:'',scopes:['agent'],settings:{fields:[{key:'flag',type:'toggle',label:'Flag'}]}});
    const scope = 'f'.repeat(64);
    await saveAgent({slug:'muse',name:'Private Muse',systemPrompt:'mine',cloudSync:true});
    setAgentSyncPermission('muse',scope,true,true);
    await saveAgent({slug:'recita',name:'Private writer',systemPrompt:'mine'});
    mkdirSync(file('recita','plugins'),{recursive:true});
    writeFileSync(file('recita','plugins/prefs.json'),'{broken');
    const plan = (await personaPlan())!;
    expect(plan.items.filter(c=>c.blocked).map(c=>c.slug)).toEqual(['recita']);
    const muse = plan.items.find(c=>c.slug==='muse')!;
    await confirmPersonas(plan.token,[muse]);
    for (const slug of [muse.id,'muse']) {
      expect(agentSyncPermission(slug,scope,'human')).toMatchObject({enabled:false,shared:false});
      expect((await getAgent(slug))?.cloudSync).toBe(false);
    }
    expect(read('recita','plugins/prefs.json')).toBe('{broken');
    writeFileSync(file('recita','plugins/prefs.json'),'{"flag":true}');
    const retry = (await personaPlan())!;
    expect(retry.items.map(c=>c.slug)).toEqual(['recita']);
    await confirmPersonas(retry.token,retry.items);
  });

  it('keeps the original owner, references, memory and plugin files when replacing only the identity', async () => {
    const { resolveRunIdentity,ensureStandIn } = await import('../src/agents/standIn.js');
    const channel = {kind:'wecom',multiPeer:true,accountId:'local',peerId:'keep'};
    const peer = await resolveRunIdentity('aria',channel);
    if (peer.kind !== 'standin') throw new Error('missing peer');
    await ensureStandIn(peer);
    writeFileSync(file(peer.slug,'MEMORY.md'),'peer');
    await saveAgent({slug:'aria',name:'Skiff',nameZh:'小舟',systemPrompt:'personal',soul:'personal soul',model:'mine',enabledSkillIds:['mine'],enabledMcpServers:['local']});
    writeFileSync(file('aria','Library/'+(await getAgent('aria'))!.avatar),'my portrait');
    writeFileSync(file('aria','MEMORY.md'),'stay');
    writeFileSync(file('aria','Library/research.md'),'library');
    mkdirSync(file('aria','plugins'),{recursive:true});
    writeFileSync(file('aria','plugins/private.json'),'{"local":true}');
    await writeAgentsMeta({defaultSlug:'aria'});
    const chat = (await post('/agent/solo/agent/aria/open')).body.session.id;
    const cfg = (await row(chat)).agent_config;
    await saveTeam({slug:'keep',name:'Keep',members:[{slug:'aria'},{slug:'xyra'}],lead:'aria'});
    const plan = (await personaPlan())!;
    expect(plan.supportsInPlace).toBe(true);
    expect(plan.items[0].changed).toEqual(expect.arrayContaining(['name','systemPrompt','soul','avatar']));
    const direct = {slug:'aria',id:'aria',memory:true,skills:true,inPlace:true};
    for (const patch of [{inPlace:undefined},{id:'aria-copy'},{memory:false},{skills:false},{inPlace:'yes'}]) {
      expect((await send('POST','persona-migration',{token:plan.token,choices:[{...direct,...patch}]})).status).toBe(409);
    }
    expect(read('aria','SOUL.md')).toBe('personal soul');
    expect((await send('POST','persona-migration',{token:plan.token,choices:[direct]})).data).toEqual({ok:true,moved:{}});
    const stock = builtinAgentDef('aria')!;
    expect(await getAgent('aria')).toMatchObject({name:stock.name,systemPrompt:stock.systemPrompt,soul:stock.soul,
      model:'mine',enabledSkillIds:['mine'],enabledMcpServers:['local']});
    expect(existsSync(file(plan.items[0].id,'config.toml'))).toBe(false);
    expect(read('aria','MEMORY.md')).toBe('stay');
    expect(read('aria','Library/research.md')).toBe('library');
    expect(read('aria','Library/avatar.webp')).toBe('unrelated');
    expect((await readAgentAvatar('aria'))?.mimeType).toBe('image/webp');
    expect(read('aria','plugins/private.json')).toBe('{"local":true}');
    expect((await resolveRunIdentity('aria',channel)).slug).toBe(peer.slug);
    expect(read(peer.slug,'MEMORY.md')).toBe('peer');
    expect((await row(chat)).agent_config).toEqual(cfg);
    expect((await getTeam('keep'))?.lead).toBe('aria');
    expect(readAgentsMeta().defaultSlug).toBe('aria');
    expect(await personaPlan()).toBeNull();
    await expect(confirmPersonas(plan.token,[direct])).rejects.toThrow();
  });

  it('resumes before config publication without undoing settings or breaking old journal readers', async () => {
    await saveAgent({slug:'recita',name:'Before',systemPrompt:'custom',approvalMode:'full-auto'});
    const plan = (await personaPlan())!;
    const direct = {slug:'recita',id:'recita',memory:true,skills:true,inPlace:true};
    const config = file('recita','config.toml');
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs,'rename').mockImplementation(async (src,dst) => {
      if (String(dst) === config) throw new Error('stop before config');
      return rename(src,dst);
    });
    try { await expect(confirmPersonas(plan.token,[direct])).rejects.toThrow('stop before config'); }
    finally { fault.mockRestore(); }
    expect(existsSync(join(home,'agents','.persona-migration.json'))).toBe(false);
    expect(existsSync(join(home,'agents','.persona-update-v3.json'))).toBe(true);
    const pending = (await personaPlan())!;
    expect(pending.resume).toBe(true);
    await saveAgent({slug:'recita',name:'Before',systemPrompt:'custom',approvalMode:'readonly',model:'after-interruption'});
    await confirmPersonas(pending.token,pending.items);
    expect(await getAgent('recita')).toMatchObject({approvalMode:'readonly',model:'after-interruption',systemPrompt:builtinAgentDef('recita')!.systemPrompt});
    expect(await personaPlan()).toBeNull();
  });

  it.each(['replace','delete','upload'])('keeps a later portrait decision across direct recovery (%s)', async action => {
    await saveAgent({slug:'recita', name:'Before', systemPrompt:'custom', avatar:'avatar.jpg'});
    const old = file('recita','Library/avatar.jpg');
    writeFileSync(old,legacyPhoto('recita'));
    const plan = (await personaPlan())!;
    const direct = {slug:'recita',id:'recita',memory:true,skills:true,inPlace:true};
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs,'rename').mockImplementation(async (src,dst) => {
      if (String(dst) === file('recita','config.toml')) throw new Error('stop before config');
      return rename(src,dst);
    });
    try { await expect(confirmPersonas(plan.token,[direct])).rejects.toThrow('stop before config'); }
    finally { fault.mockRestore(); }
    if (action === 'replace') writeFileSync(old,'later file');
    if (action === 'delete') await deleteAgentAvatar('recita');
    if (action === 'upload') await saveAgentAvatar('recita', Buffer.from('later file').toString('base64'), 'image/png');
    const pending = (await personaPlan())!;
    await confirmPersonas(pending.token,pending.items);
    const current = await readAgentAvatar('recita');
    if (action === 'delete') {
      expect(current).toBeNull();
      expect(existsSync(file('recita','.avatar-removed'))).toBe(true);
    } else {
      expect(current?.mimeType).toBe(action === 'replace' ? 'image/jpeg' : 'image/png');
      expect(current?.data.toString()).toBe('later file');
    }
    expect((await getAgent('recita'))?.systemPrompt).toBe(builtinAgentDef('recita')!.systemPrompt);
    // Restore the stock fixture for the next interrupted batch.
    await deleteAgentAvatar('recita');
    rmSync(file('recita','.avatar-removed'));
    writeFileSync(file('recita','config.toml'),serializeAgentConfig(builtinAgentDef('recita')!));
    invalidateAgentCache();
  });

  it('locks the direct choice across interruption in a mixed batch and preserves shared memory', async () => {
    await saveAgent({slug:'xyra',name:'Root',systemPrompt:'custom'});
    await saveAgent({slug:'recita',name:'Writer',systemPrompt:'private',shareDefaultMemory:true});
    writeFileSync(file('xyra','MEMORY.md'),'shared');
    const plan = (await personaPlan())!;
    const direct = {slug:'recita',id:'recita',memory:true,skills:true,inPlace:true};
    const copy = plan.items.find(c=>c.slug==='xyra')!;
    await expect(confirmPersonas(plan.token,[{...copy,memory:false},direct])).rejects.toThrow();
    const chat = (await post('/agent/solo/agent/xyra/open')).body.session.id;
    await query("INSERT INTO chat_messages (id,session_id,role,agent_slug) VALUES ('mixed',?,'assistant','xyra')",[chat]);
    await query("CREATE TRIGGER interrupt_mixed BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
    try { await expect(confirmPersonas(plan.token,[copy,direct])).rejects.toThrow(); }
    finally { await query('DROP TRIGGER interrupt_mixed'); }
    const pending = (await personaPlan())!;
    expect(pending.resume).toBe(true);
    await expect(confirmPersonas(pending.token,plan.items)).rejects.toThrow();
    writeFileSync(file('recita','Library/after.md'),'kept');
    const moved = await confirmPersonas(pending.token,pending.items);
    expect(moved.recita).toBeUndefined();
    expect(moved.xyra).toContain(chat);
    expect(read('recita','Library/after.md')).toBe('kept');
    expect((await getAgent('recita'))?.shareDefaultMemory).toBe(true);
    expect(read('xyra','MEMORY.md')).toBe('shared');
    expect(await personaPlan()).toBeNull();
  });

  it('keeps the old portrait or absence through review, deferral and copying, and updates the original', async () => {
    // Recita had a virtual JPEG. The other two JPEGs were real files. Muse had no photo.
    const slugs = ['aria','recita','xyra','muse'];
    for (const slug of slugs) {
      const def = { ...builtinAgentDef(slug)!, avatar: slug === 'muse' ? undefined : 'avatar.jpg', systemPrompt:'My instructions' };
      writeFileSync(file(slug,'config.toml'),serializeAgentConfig(def));
      if (slug === 'aria' || slug === 'xyra') writeFileSync(file(slug,'Library/avatar.jpg'),legacyPhoto(slug));
    }
    invalidateAgentCache();
    const plan = (await personaPlan({preview:true}))!;
    expect(plan.items).toHaveLength(4);
    for (const slug of slugs) {
      const preview = plan.portraits![slug];
      expect(preview.builtin).toBe('data:image/webp;base64,' + builtinAgentAvatar(slug)!.data.toString('base64'));
      if (slug === 'muse') {
        expect(preview.noPortrait).toBe(true);
        expect(preview.current).toBeUndefined();
        expect(await readAgentAvatar(slug)).toBeNull();
      } else {
        expect(isLegacyBuiltinAvatar(slug,legacyPhoto(slug))).toBe(true);
        expect((await readAgentAvatar(slug))?.mimeType).toBe('image/jpeg');
        expect(preview.current).toBe('data:image/jpeg;base64,' + legacyPhoto(slug).toString('base64'));
      }
    }
    expect((await personaPlan())?.token).toBe(plan.token);
    expect(existsSync(file('recita','Library/avatar.jpg'))).toBe(false);
    const choices = plan.items.map(c => c.slug === 'xyra' ? {...c,inPlace:true,id:c.slug} : c);
    // Interrupt after linking the virtual JPEG but before consuming the staged file.
    const unlink = fs.unlink.bind(fs);
    const fault = vi.spyOn(fs,'unlink').mockImplementation(async src => {
      if (String(src).endsWith('-personal.jpg')) throw new Error('stop after JPEG link');
      return unlink(src);
    });
    try { await expect(confirmPersonas(plan.token,choices)).rejects.toThrow('stop after JPEG link'); }
    finally { fault.mockRestore(); }
    expect(existsSync(join(home,'agents','.persona-update-v4.json'))).toBe(false);
    expect(existsSync(join(home,'agents','.persona-update-v4-jpeg.json'))).toBe(true);
    const pending = (await personaPlan())!;
    expect(pending.resume).toBe(true);
    await confirmPersonas(pending.token,pending.items);
    for (const {slug,id} of choices) {
      expect((await readAgentAvatar(slug))?.data.equals(builtinAgentAvatar(slug)!.data)).toBe(true);
      if (id === slug) continue;
      expect((await getAgent(id))?.systemPrompt).toBe('My instructions');
      const copy = await readAgentAvatar(id);
      if (slug === 'muse') expect(copy).toBeNull();
      else {
        expect(copy?.mimeType).toBe('image/jpeg');
        expect(copy?.data.equals(legacyPhoto(slug))).toBe(true);
      }
    }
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
    expect(await getAgent(plan.items.find(c=>c.slug==='muse')!.id)).toBeNull();
  });
  it('moves a default left on the personal copy by an older engine back to the built-in once, never overriding later choices', async () => {
    const agents = join(home,'agents');
    const done = join(agents,'.persona-default-v1');
    await saveAgent({slug:'aria-old-copy',name:'Old copy',systemPrompt:'mine'});
    writeFileSync(join(agents,'.persona-v2'),JSON.stringify({version:2,items:[{slug:'aria',id:'aria-old-copy'}]}));
    // Unknown preferences: no change and no marker.
    rmSync(done,{force:true});
    writeFileSync(join(agents,'.meta.json'),'{broken');
    await restoreBuiltinDefaultOnce();
    expect(existsSync(done)).toBe(false);
    // Someone else chosen as default stays.
    await writeAgentsMeta({defaultSlug:'recita',order:['aria-old-copy']});
    await restoreBuiltinDefaultOnce();
    expect(readAgentsMeta()).toMatchObject({defaultSlug:'recita',order:['aria-old-copy']});
    // A built-in the user switched off is not made the default.
    rmSync(done);
    await send('PATCH','agents/aria',{disabled:true});
    await writeAgentsMeta({defaultSlug:'aria-old-copy'});
    await restoreBuiltinDefaultOnce();
    expect(readAgentsMeta().defaultSlug).toBe('aria-old-copy');
    await send('PATCH','agents/aria',{disabled:false});
    // The migrated copy as default returns to the refreshed built-in, also via the preferences request.
    rmSync(done);
    await writeAgentsMeta({defaultSlug:'aria-old-copy'});
    expect((await send('GET','agents-meta')).data).toMatchObject({defaultSlug:'aria',order:['aria-old-copy']});
    // Only once: picking the copy again later is respected.
    await writeAgentsMeta({defaultSlug:'aria-old-copy'});
    await restoreBuiltinDefaultOnce();
    expect(readAgentsMeta().defaultSlug).toBe('aria-old-copy');
  });
});

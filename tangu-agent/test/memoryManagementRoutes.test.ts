/** Synthetic HTTP/tool integration: no real account, network or personal memory. */
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Server } from 'node:http';
import express from 'express';
vi.mock('../src/services/agentFileSync.js', () => ({ scheduleAgentFilesSync: vi.fn() }));
vi.mock('../src/services/memorySyncService.js', () => ({ syncNow: vi.fn(), getSyncStatus: vi.fn() }));
import { configureTangu, deps } from '../src/seams/runtime.js';
import { createTanguProfile } from '../src/profiles/index.js';
import { createSqliteHost } from '../src/adapters/standalone/sqliteHost.js';
import { createLocalMemoryBrain } from '../src/adapters/standalone/localMemoryBrain.js';
import { saveAgent } from '../src/agents/agentRegistry.js';
import { runWithAgentSlug } from '../src/seams/runContext.js';
import { memoryLogProvider } from '../src/tools/builtin/memoryLog.js';
import agentsRouter from '../src/routes/agents.js';
import memoryRouter from '../src/routes/memory.js';
import { scheduleAgentFilesSync } from '../src/services/agentFileSync.js';
import { DEFAULT_AGENT_SLUG } from '../src/core/tanguHome.js';
let home: string;
let server: Server;
let base: string;
let database: { close(): void };
const previousHome = process.env.TANGU_HOME;
const api = async (path: string, method = 'GET', body?: any) => {
  const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'tangu-memory-http-')); process.env.TANGU_HOME = home;
  const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'fixture', userId: 'fixture-user' }); database = db;
  configureTangu({ host, brain: { memory: createLocalMemoryBrain({ deviceId: 'fixture' }) } as any, billing: {} as any, profile: createTanguProfile({ sandboxMode: 'none' }) });
  await saveAgent({ slug: 'first', name: 'First', systemPrompt: 'fixture' });
  await saveAgent({ slug: 'second', name: 'Second', systemPrompt: 'fixture' });
  await saveAgent({ slug: 'shared', name: 'Shared', systemPrompt: 'fixture', shareDefaultMemory: true });
  const app = express(); app.use(express.json()); app.use(agentsRouter); app.use(memoryRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  database?.close();
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.TANGU_HOME; else process.env.TANGU_HOME = previousHome;
});

describe('versioned Agent memory management', () => {
  it('requires authentication and refuses an unknown or traversing scope', async () => {
    expect((await fetch(base + '/agent/agents/first/memory')).status).toBe(401);
    expect((await api('/agent/memory', 'POST', { slug: '../outside', text: 'fixture' })).status).toBe(400);
    expect((await api('/agent/memory', 'POST', { slug: 'not-created', text: 'fixture' })).status).toBe(404);
  });

  it('requires a version for full replacement and prevents stale UI overwrite', async () => {
    const before = await api('/agent/agents/first/memory');
    expect((await api('/agent/agents/first/memory', 'PUT', { content: 'no version' })).status).toBe(428);
    const saved = await api('/agent/agents/first/memory', 'PUT', { content: 'first durable fact', expectedVersion: before.body.version });
    expect(saved.status).toBe(200);
    const stale = await api('/agent/agents/first/memory', 'PUT', { content: 'stale overwrite', expectedVersion: before.body.version });
    expect(stale.status).toBe(409);
    expect((await api('/agent/agents/first/memory')).body.content).toBe('first durable fact');
    expect((await api('/agent/agents/second/memory')).body.content).toBe('');
  });

  it('only permits the existing explicit shared-default exception', async () => {
    expect((await api('/agent/memory', 'POST', { slug: 'shared', text: 'explicit shared fact' })).status).toBe(200);
    expect((await api('/agent/memory')).body.content).toBe('explicit shared fact');
    expect((await api('/agent/agents/second/memory')).body.content).toBe('');
  });

  it('opening the memory view schedules one background sync for the display Agent; listing logs adds none', async () => {
    const sync = vi.mocked(scheduleAgentFilesSync); sync.mockClear();
    expect((await api('/agent/agents/shared/memory')).status).toBe(200);
    expect(sync.mock.calls).toEqual([['fixture-user', 'shared']]); // 归属(显示)agent,不是它共用的默认记忆桶;不带 slug 是空操作
    sync.mockClear();
    expect((await api('/agent/agents/shared/logs')).status).toBe(200);
    expect((await api('/agent/agents/not-created/memory')).status).toBe(404);
    expect(sync).not.toHaveBeenCalled(); // /logs 不再排:界面总是同时拉 /memory,两头都排就是背靠背两遍一样的同步
  });

  it('returns retained revisions and refuses restore to silently undo forgetting', async () => {
    const before = (await api('/agent/agents/first/memory')).body;
    const forgotten = await api('/agent/agents/first/memory/entries', 'POST', { action: 'forget', id: before.entries[0].id, expectedVersion: before.version });
    expect(forgotten.status).toBe(200);
    const history = await api('/agent/agents/first/memory/revisions');
    expect(history.body.revisions.some((r: any) => r.version === before.version)).toBe(true);
    const restored = await api('/agent/agents/first/memory/restore', 'POST', { version: before.version, expectedVersion: forgotten.body.version });
    expect(restored.status).toBe(200);
    expect(restored.body.content).toBe('');
  });

  it('validates LOG dates and rejects stale log replacement', async () => {
    const route = '/agent/agents/first/log?date=2026-09-08';
    const before = await api(route);
    expect((await api(route, 'PUT', { content: 'manual log' })).status).toBe(428);
    expect((await api(route, 'PUT', { content: 'manual log', expectedVersion: before.body.version })).status).toBe(200);
    expect((await api(route, 'PUT', { content: 'stale', expectedVersion: before.body.version })).status).toBe(409);
    expect((await api('/agent/agents/first/log?date=2026-02-30', 'PUT', { content: 'invalid', expectedVersion: 'x' })).status).toBe(400);
  });

  it('remember uses only the current Agent, retains source, and requires listed version for forgetting', async () => {
    const tool = memoryLogProvider.tools().find(t => t.name === 'remember')!;
    expect((tool.definition as any).function.parameters.properties.agentSlug).toBeUndefined();
    const ctx = { userId: 'fixture-user', sessionId: 'source-session', runId: 'source-run', appId: 'tangu' };
    const added = JSON.parse(await runWithAgentSlug('second', () => tool.execute({ fact: 'second private fact', agentSlug: 'first' }, ctx)) as string);
    // 回执只回受影响的条目(不再整份 entries 回灌上下文);来源仍落库,从读取面核。
    expect(added).toMatchObject({ ok: true, action: 'add', count: 1, limit: 20_000, entry: { content: 'second private fact' } });
    expect(added.entries).toBeUndefined();
    expect((await api('/agent/agents/second/memory')).body.entries[0]).toMatchObject({ id: added.entry.id, source: { sessionId: 'source-session', runId: 'source-run' } });
    expect((await api('/agent/agents/first/memory')).body.content).toBe('');
    const again = JSON.parse(await runWithAgentSlug('second', () => tool.execute({ fact: 'second private fact' }, ctx)) as string);
    expect(again).toMatchObject({ ok: true, duplicate: true, version: added.version, count: 1 });
    const missingVersion = await runWithAgentSlug('second', () => tool.execute({ action: 'forget', id: added.entry.id }, ctx));
    expect(missingVersion).toContain('expectedVersion is required');
    const forgotten = JSON.parse(await runWithAgentSlug('second', () => tool.execute({ action: 'forget', id: added.entry.id, expectedVersion: added.version }, ctx)) as string);
    expect(forgotten).toMatchObject({ ok: true, action: 'forget', id: added.entry.id, count: 0 });
  });

  it('remember tells a mistyped version apart from a real conflict and keeps both from writing', async () => {
    const tool = memoryLogProvider.tools().find(t => t.name === 'remember')!;
    const ctx = { userId: 'fixture-user', sessionId: 'typo-session', runId: 'typo-run', appId: 'tangu' };
    const run = (args: any) => runWithAgentSlug('first', () => tool.execute(args, ctx)) as Promise<string>;
    const added = JSON.parse(await run({ fact: 'The user is called Captain' }));
    const listed = JSON.parse(await run({ action: 'list' }));
    // 10-13 live 里是同长度、尾巴那组抄串了两位;这里换掉最后一位,同样是长得像、但从没发出过的号
    const typo = listed.version.slice(0, -1) + (listed.version.endsWith('0') ? '1' : '0');
    const misread = await run({ action: 'update', id: added.entry.id, expectedVersion: typo, fact: 'The user is called Master' });
    expect(misread).toMatch(/^Error: expectedVersion .* copied wrong\. Nothing was written\./);
    expect(misread).toContain(`The current version is "${listed.version}"`);
    expect(misread).toContain('currently reads "The user is called Captain"');
    expect((await api('/agent/agents/first/memory')).body.version).toBe(listed.version);
    const typoForget = await run({ action: 'forget', id: 'no-such-entry', expectedVersion: typo });
    expect(typoForget).toContain('There is no entry with id "no-such-entry"');
    // 照回执里的版本重试就写得进去
    const fixed = JSON.parse(await run({ action: 'update', id: added.entry.id, expectedVersion: listed.version, fact: 'The user is called Master' }));
    expect(fixed).toMatchObject({ ok: true, action: 'update', entry: { content: 'The user is called Master' } });
    // 和现在的版本差得远(真冲突,或很久以前读的)照旧:记忆已变,重新 list
    await expect(run({ action: 'update', id: added.entry.id, expectedVersion: '00000000-0000-4000-8000-000000000000', fact: 'The user is called Boss' })).rejects.toThrow('Memory changed since it was read');
    await expect(run({ action: 'update', id: added.entry.id, expectedVersion: listed.version, fact: 'The user is called Boss' })).rejects.toThrow('Memory changed since it was read');
    expect((await api('/agent/agents/first/memory')).body.entries.find((e: any) => e.id === added.entry.id).content).toBe('The user is called Master');
  });

  it('remember rejects paragraph-sized facts, updates in place, and shows current entries when memory is full', async () => {
    const tool = memoryLogProvider.tools().find(t => t.name === 'remember')!;
    const ctx = { userId: 'fixture-user', sessionId: 'shape-session', runId: 'shape-run', appId: 'tangu' };
    const run = (args: any) => runWithAgentSlug('second', () => tool.execute(args, ctx)) as Promise<string>;
    // 09-22 终端用户导出里的典型条目:带日期的部署总结,1,477 字 —— 形状闸把它挡在门外并指向 log_event。
    const long = await run({ fact: '【2026-09-19 Forsion CAD 0.3.0 已部署】'.padEnd(301, '细') });
    expect(long).toMatch(/^Error: fact is 301 characters/); expect(long).toContain('log_event');
    expect((await api('/agent/agents/second/memory')).body.entries).toEqual([]);
    const ok = JSON.parse(await run({ fact: '用户机器是 Windows'.padEnd(300, '。') }));
    expect(ok.ok).toBe(true); expect(ok.entry.content).toHaveLength(300);
    // 新事实取代旧条目:update 原地替换,id 不变、条数不涨(从前的描述让模型改成再加一条「更正」)。
    const updated = JSON.parse(await run({ action: 'update', id: ok.entry.id, expectedVersion: ok.version, fact: '用户机器是 Windows 11' }));
    expect(updated).toMatchObject({ ok: true, action: 'update', entry: { id: ok.entry.id, content: '用户机器是 Windows 11' }, count: 1 });
    // 满了:回显现有条目与版本,让模型一次删旧加新,而不是只丢一句「超预算」。
    const stored = (await api('/agent/agents/second/memory')).body;
    expect((await api('/agent/agents/second/memory', 'PUT', { content: 'x'.repeat(19_990), expectedVersion: stored.version })).status).toBe(200);
    const full = await run({ fact: 'one more durable fact that no longer fits' });
    expect(full).toMatch(/^Error: long-term memory is full \(19990\/20000 characters\)/);
    expect(full).toContain('Current entries:'); expect(full).toContain('expectedVersion');
  });

  it('requires an explicit fact in model calls and makes an incomplete update recoverable without writing', async () => {
    await saveAgent({ slug: 'name-fixture', name: 'Name fixture', systemPrompt: 'fixture' });
    const tool = memoryLogProvider.tools().find(t => t.name === 'remember')!;
    expect((tool.definition as any).function.parameters.required).toEqual(['action', 'fact']);
    // 10-04 记忆分级:只有会话属于一个项目时,定义才多出 scope 并要求每次都选(别的会话 / 云端聊天面拿到的还是上面这份精简定义)
    const scoped = (tool as any).definitionFor({ projectScoped: true, execMode: 'host' }).function;
    expect(scoped.parameters.required).toEqual(['action', 'fact', 'scope']);
    // 10-29 画像写入:本机会话多一档 person(写 human/SOUL.md);连着聊天通道的会话(和云端、子代理、远端)照旧是两档 / 精简定义
    expect(scoped.parameters.properties.scope.enum).toEqual(['agent', 'project', 'person']);
    expect((tool as any).definitionFor({ projectScoped: true, execMode: 'host', channelSession: true }).function.parameters.properties.scope.enum).toEqual(['agent', 'project']);
    expect((tool as any).definitionFor({ execMode: 'sandbox', channelSession: true })).toBe(tool.definition);
    // 11-06 适用范围:本机会话多一个 appliesTo(同 person 那道门);通道 / 云端 / 子代理拿到的精简定义逐字不变
    expect(scoped.parameters.properties.appliesTo.enum).toEqual(['all', 'this-computer', 'this-os']);
    expect((tool.definition as any).function.parameters.properties.appliesTo).toBeUndefined();
    expect((tool as any).definitionFor({ projectScoped: true, execMode: 'host' })).toBe((tool as any).definitionFor({ projectScoped: true, execMode: 'host' })); // 同一份对象:逐轮字节一致
    const ctx = { userId: 'fixture-user', sessionId: 'name-session', runId: 'name-run', appId: 'tangu' };
    const run = (args: any) => runWithAgentSlug('name-fixture', () => tool.execute(args, ctx)) as Promise<string>;
    const added = JSON.parse(await run({ action: 'add', fact: '用户名字叫旧名字' }));
    const args = { action: 'update', id: added.entry.id, expectedVersion: added.version };
    const original = JSON.parse(await run({ action: 'list', fact: null }));
    for (const fact of [undefined, null, '', '  ', 123, { content: 'bad shape' }]) {
      const error = await run({ ...args, fact });
      expect(error).toContain('fact is required for update');
      expect(error).toContain('replacement durable sentence');
      expect(error).toContain('Nothing was written');
    }
    const before = JSON.parse(await run({ action: 'list', fact: null }));
    expect(before.version).toBe(added.version);
    expect(before).toEqual(original);
    const updated = JSON.parse(await run({ ...args, fact: '用户名字叫一十四画生' }));
    expect(updated).toMatchObject({ ok: true, count: added.count, entry: { id: added.entry.id, content: '用户名字叫一十四画生' } });
    expect(updated.version).not.toBe(added.version);
  });

  it('propagates log cancellation while reporting a confirmed remote write truthfully', async () => {
    const tools = memoryLogProvider.tools();
    const logTool = tools.find(t => t.name === 'log_event')!;
    const readTool = tools.find(t => t.name === 'read_log')!;
    const ctx = { userId: 'fixture-user', sessionId: 'fixture-session', appId: 'tangu' };
    const pre = new AbortController(); pre.abort(new Error('pre cancelled'));
    await expect(logTool.execute({ text: 'never written' }, { ...ctx, signal: pre.signal })).rejects.toThrow('pre cancelled');
    await expect(readTool.execute({}, { ...ctx, signal: pre.signal })).rejects.toThrow('pre cancelled');
    const writeAbort = new AbortController();
    const write = vi.spyOn(deps().brain.memory, 'appendLogEntry').mockImplementation(async (_user, _text, opts) => {
      expect(opts?.signal).toBe(writeAbort.signal);
      writeAbort.abort(new Error('cancelled after remote commit'));
      return { date: '2026-09-08', time: '10:00' };
    });
    try {
      expect(await logTool.execute({ text: 'already committed remotely' }, { ...ctx, signal: writeAbort.signal })).toContain('本条不会回滚');
    } finally { write.mockRestore(); }
    const readAbort = new AbortController();
    const read = vi.spyOn(deps().brain.memory, 'getLog').mockImplementation(async (_user, _date, opts) => {
      expect(opts?.signal).toBe(readAbort.signal); readAbort.abort(new Error('read cancelled'));
      return { date: '2026-09-08', content: 'stale response must not be returned', updatedAt: 0 };
    });
    try { await expect(readTool.execute({}, { ...ctx, signal: readAbort.signal })).rejects.toThrow('read cancelled'); }
    finally { read.mockRestore(); }
  });
});

describe('插件模式与 Agent 记忆', () => {
  const face = { plugin: 'forsion-study', host: new Set<string>(), own: new Set<string>() };
  const tool = () => memoryLogProvider.tools().find(t => t.name === 'remember')!;
  it('共用默认记忆的 Agent:插件模式写入拒;按插件清回 409 SHARED_MEMORY', async () => {
    // 和真实 run 一样:记忆域是默认 Agent,显示身份是 shared(agentLoop enterRunContext 的两个 slug)
    const ctx = { userId: 'fixture-user', sessionId: 'plug-shared', runId: 'r', appId: 'tangu', modeFace: face };
    const out = await runWithAgentSlug(DEFAULT_AGENT_SLUG, () => tool().execute({ fact: 'Studies at night.' }, ctx as any), 'shared') as string;
    expect(out).toContain("shares the default agent's memory");
    const r = await api('/agent/agents/shared/memory/forget-source', 'POST', { source: 'p.0123456789ab' });
    expect(r).toMatchObject({ status: 409, body: { code: 'SHARED_MEMORY' } });
  });
  it('普通模式:插件条目 list 带标注、不许改删;插件模式另记同一句;按插件清只清它的', async () => {
    await saveAgent({ slug: 'plugmem', name: 'Plug', systemPrompt: 'fixture' });
    const plain = { userId: 'fixture-user', sessionId: 'plug-plain', runId: 'r1', appId: 'tangu', agentSlug: 'plugmem' };
    const inMode = { ...plain, sessionId: 'plug-mode', runId: 'r2', modeFace: face };
    const run = (args: any, ctx: any) => runWithAgentSlug('plugmem', () => tool().execute(args, ctx)) as Promise<string>;
    await run({ fact: 'Uses vim.' }, plain);
    const added = JSON.parse(await run({ fact: 'Uses vim. <!--tg pin-->' }, inMode));
    expect(added).toMatchObject({ ok: true }); expect(added.duplicate).toBeUndefined();
    // 带设备标签的正文在插件模式里拒
    expect(await run({ fact: '[Windows] Uses vim.' }, inMode)).toContain('cannot be limited to one computer');
    const listed = JSON.parse(await run({ action: 'list' }, plain));
    expect(listed.entries).toHaveLength(2);
    const mine = listed.entries.find((e: any) => /^recorded in a plugin mode/.test(e.pluginNote));
    expect(mine).toBeTruthy();
    expect(mine.content).toBe('Uses vim.');
    expect(listed.note).toContain('pluginNote');
    expect(await run({ action: 'forget', id: mine.id, expectedVersion: listed.version }, plain)).toContain('recorded by a plugin mode');
    expect(await run({ action: 'update', id: mine.id, fact: 'x', expectedVersion: listed.version }, plain)).toContain('recorded by a plugin mode');
    const snap = await api('/agent/agents/plugmem/memory');
    const src = Object.keys(snap.body.pluginSources)[0];
    expect(snap.body.pluginSources[src]).toBe(1);
    // 待整理候选:来自这个插件模式会话的一并丢掉,普通会话的留着
    const { query } = await import('../src/core/db.js');
    const { STANDALONE_SCHEMA } = await import('../src/db/schemaStandalone.js');
    const { toSqliteDDL } = await import('../src/core/dialectDDL.js');
    (database as any).exec(toSqliteDDL(STANDALONE_SCHEMA));
    const { appendCandidates, readCandidates } = await import('../src/services/memoryCandidates.js');
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES (?, 'fixture-user', 'tangu', 't', 'm1', 'user', ?)`, ['plug-mode-s', JSON.stringify({ agentSlug: 'plugmem', mode: 'plugin:forsion-study/tutor' })]);
    await query(`INSERT INTO chat_sessions (id, user_id, app_id, title, model_id, kind, agent_config) VALUES (?, 'fixture-user', 'tangu', 't', 'm1', 'user', ?)`, ['plug-plain-s', JSON.stringify({ agentSlug: 'plugmem' })]);
    appendCandidates('plugmem', 'plug-mode-s', ['From the plugin session']);
    appendCandidates('plugmem', 'plug-plain-s', ['From a plain session']);
    const cleared = await api('/agent/agents/plugmem/memory/forget-source', 'POST', { source: src });
    expect(cleared).toMatchObject({ status: 200, body: { removed: 1, failed: 0, candidates: 1, pluginSources: {} } });
    expect(readCandidates('plugmem').map((c) => c.text)).toEqual(['From a plain session']);
    expect(cleared.body.entries.map((e: any) => e.content)).toEqual(['Uses vim.']);
  });
});

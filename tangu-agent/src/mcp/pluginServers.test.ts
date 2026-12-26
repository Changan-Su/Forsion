/**
 * 插件自带的 MCP server:manifest 消毒、随插件加入 / 移出 manager、和用户 server 撞名时用户的赢。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import express from 'express';
import { createTanguModule } from '../index.js';
import { createTanguProfile } from '../profiles/index.js';
import { createSqliteHost } from '../adapters/standalone/sqliteHost.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpManager, type McpManager } from './manager.js';
import { CatalogClient } from './toolPages.js';
import { saveUserKey } from './oauth.js';
import { attachPluginMcp, bindPluginMcp, sanitizePluginMcpServers } from './pluginServers.js';

const FIXTURE = fileURLToPath(new URL('../../test/fixtures/fake-mcp-server.mjs', import.meta.url));
const FAST = { reconnectCooldownMs: 0, retryBaseMs: 50, retryMaxMs: 200, connectTimeoutMs: 20_000 };
const stdio = (tag: string) => ({ command: process.execPath, args: [FIXTURE], env: { FAKE_MCP_TAG: tag } });

let dir: string;
let prevHome: string | undefined;
const managers: McpManager[] = [];

beforeEach(() => {
  prevHome = process.env.TANGU_HOME;
  dir = mkdtempSync(join(tmpdir(), 'tangu-pmcp-'));
  process.env.TANGU_HOME = dir;
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  bindPluginMcp(null);
  for (const m of managers.splice(0)) await m.dispose();
  if (prevHome === undefined) delete process.env.TANGU_HOME;
  else process.env.TANGU_HOME = prevHome;
  rmSync(dir, { recursive: true, force: true });
});

function manager(servers: Record<string, unknown>, firstRunWaitMs?: number): McpManager {
  const file = join(dir, `mcp-${managers.length}.json`);
  writeFileSync(file, JSON.stringify({ mcpServers: servers }));
  const m = createMcpManager(file, { ...FAST, firstRunWaitMs });
  managers.push(m);
  return m;
}
async function waitFor(fn: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
}
const toolNames = (m: McpManager) => [...m.toolsForRun().keys()].sort();

describe('启动中取工具快照', () => {
  function connections() {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const connect = vi.spyOn(CatalogClient.prototype, 'connect').mockResolvedValue(undefined);
    const list = vi.spyOn(CatalogClient.prototype, 'listTools');
    const hold = () => {
      let release!: (name: string) => void;
      list.mockImplementationOnce(() => new Promise(resolve => {
        release = name => resolve({ tools: [{ name, inputSchema: { type: 'object' } }] });
      }));
      return (name: string) => release(name);
    };
    return { connect, list, hold };
  }

  it.each([false, true])('启动中换凭据只发布新连接的工具，先断开 = %s', async (logout) => {
    const { connect, list } = connections();
    const url = 'https://example.invalid/mcp?key={userKey}';
    saveUserKey(url, 'first');
    let release!: () => void;
    connect.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const close = vi.spyOn(CatalogClient.prototype, 'close').mockResolvedValue(undefined);
    list.mockResolvedValue({ tools: [{ name: 'search', description: 'second', inputSchema: { type: 'object' } }] });
    const m = manager({ notes: { url } }, 1000);
    const starting = m.start();
    if (logout) await m.logout('notes');
    const changed = m.setKey('notes', 'second');
    await vi.advanceTimersByTimeAsync(0);
    const attempts = connect.mock.calls.length;
    release();
    await Promise.all([starting, changed]);
    expect(attempts).toBe(2);
    expect(close).toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);
    expect(m.listStatus()[0].status).toBe('connected');
    expect(JSON.stringify(m.toolsForRun().get('mcp__notes__search')!.definition).includes('second')).toBe(false);
  });

  it('从停用的条目断开也会撤销同地址仍在列工具的连接', async () => {
    const { hold } = connections();
    const release = hold();
    const url = 'https://example.invalid/mcp?key={userKey}';
    saveUserKey(url, 'first');
    const m = manager({ notes: { url }, work: { url, enabled: false } }, 1000);
    const starting = m.start();
    await vi.advanceTimersByTimeAsync(0);
    await m.logout('work');
    release('search');
    await vi.advanceTimersByTimeAsync(1000);
    await starting;
    expect(m.listStatus()[0].status).toBe('needs-login');
    expect(m.toolsForRun().size).toBe(0);
  });

  it('连接中查询工具，读失败保留两项配置和禁用权限，明确保存空表后撤销', async () => {
    const { connect, hold } = connections();
    vi.useRealTimers();
    const fast = hold(), slow = hold();
    const file = join(dir, 'config.json');
    const config = { mcp: { mcpServers: { notes: { ...stdio('a'), tools: { read: 'off' } }, work: stdio('b') } } };
    writeFileSync(file, JSON.stringify(config));
    const mcp = createMcpManager(undefined, { firstRunWaitMs: 1000 });
    managers.push(mcp);
    const { host, db } = createSqliteHost({ dataDir: 'memory', localToken: 'local', userId: 'u1' });
    const mod = createTanguModule({ host, brain: {} as any, billing: {} as any, mcp, profile: createTanguProfile({ sandboxMode: 'none' }) });
    const app = express();
    app.use(mod.dataRouter);
    const tools = () => {
      const req = new IncomingMessage(new Socket());
      req.method = 'GET';
      req.url = '/agent/tools';
      req.headers.authorization = 'Bearer local';
      const res = new ServerResponse(req);
      return new Promise<any>(resolve => {
        res.end = ((body: Buffer) => { const data = JSON.parse(String(body)); resolve(data.mcp ?? data); return res; }) as typeof res.end;
        app(req, res);
      });
    };
    const starting = mcp.start();
    await new Promise(r => setImmediate(r));
    fast('read');
    await new Promise(r => setImmediate(r));
    try {
      const original = await tools();
      expect(original).toMatchObject([{ server: 'notes', status: 'connected', tools: [{ remoteName: 'read' }] }, { server: 'work', status: 'connecting' }]);
      const registered = mcp.listStatus();
      const checkRegistration = async () => {
        // 整份配置读不到时，工具路由还可能因无法确认本机沙箱策略而拒绝响应。
        await tools();
        expect(mcp.listStatus()).toEqual(registered);
        expect([...mcp.toolsForRun(undefined, { includeOff: true }).keys()]).toEqual(['mcp__notes__read']);
        expect(toolNames(mcp)).toEqual([]);
      };
      rmSync(file);
      mkdirSync(file);
      await checkRegistration();
      rmSync(file, { recursive: true });
      for (const raw of ['{', '{"mcp":{"mcpServers":[]}}', '{"mcp":{"mcpServers":{"notes":null}}}',
        JSON.stringify({ mcp: { mcpServers: { notes: { ...stdio('a'), tools: { read: 'invalid' } } } } })]) {
        writeFileSync(file, raw);
        await checkRegistration();
      }
      writeFileSync(file, JSON.stringify(config));
      expect(await tools()).toEqual(original);
      expect(connect).toHaveBeenCalledTimes(2);
      writeFileSync(file, JSON.stringify({ mcp: { mcpServers: {} } }));
      expect(await tools()).toEqual([]);
    } finally {
      slow('search');
      await starting;
      db.close();
    }
    expect(mcp.listStatus()).toEqual([]);
  }, 30000);

  it('首轮之后一次重载多个服务，仍会等每个服务完成连接', async () => {
    const { connect, list } = connections();
    list.mockResolvedValue({ tools: [{ name: 'read', inputSchema: { type: 'object' } }] });
    const m = manager({}, 1000);
    await m.start();
    await m.waitForStartup!(undefined, new AbortController().signal);
    writeFileSync(join(dir, 'mcp-0.json'), JSON.stringify({ mcpServers: { a: stdio('a'), b: stdio('b') } }));
    await m.reloadConfig();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(toolNames(m)).toEqual(['mcp__a__read', 'mcp__b__read']);
  });

  it('重载立即撤掉旧工具，首轮不用等旧连接退出或新服务列完工具', async () => {
    const { hold, connect } = connections();
    const a = hold(), b = hold(), next = hold();
    const m = manager({ a: stdio('a'), b: stdio('b') }, 1000);
    const startup = m.start();
    await vi.advanceTimersByTimeAsync(0);
    a('read');
    await vi.advanceTimersByTimeAsync(0);
    const old = m.toolsForRun().get('mcp__a__read')!;
    writeFileSync(join(dir, 'mcp-0.json'), JSON.stringify({ mcpServers: { a: stdio('next') } }));
    const applied = vi.fn();
    const settings = m.reloadConfig().then(applied);
    const run = m.reloadConfig().then(() => m.waitForStartup!(['a'], new AbortController().signal)).then(applied);
    await vi.advanceTimersByTimeAsync(1000);
    expect(applied).toHaveBeenCalledTimes(2);
    expect(m.toolsForRun().size).toBe(0);
    expect((await m.callTool(old, {})).isError).toBe(true);
    expect(connect).toHaveBeenCalledTimes(3);
    next('open');
    b('late');
    await vi.runAllTimersAsync();
    await Promise.all([settings, run, startup]);
    await vi.advanceTimersByTimeAsync(0);
    expect(toolNames(m)).toEqual(['mcp__a__open']);
  });

  it('旧连接退出后，换过地址的前序服务仍有同名工具的优先权', async () => {
    const { hold } = connections();
    const old = hold(), fast = hold(), next = hold();
    const m = manager({ a: stdio('old'), a__b: stdio('fast') }, 1000);
    const startup = m.start();
    await vi.advanceTimersByTimeAsync(0);
    fast('read');
    writeFileSync(join(dir, 'mcp-0.json'), JSON.stringify({ mcpServers: { a: stdio('next'), a__b: stdio('fast') } }));
    const reload = m.reloadConfig();
    old('stale');
    await vi.advanceTimersByTimeAsync(1000);
    await startup;
    await vi.advanceTimersByTimeAsync(0);
    const early = m.toolsForRun(['a__b']);
    next('b__read');
    await reload;
    await vi.advanceTimersByTimeAsync(0);
    expect(early.size).toBe(0);
    expect(m.toolsForRun().get('mcp__a__b__read')?.serverName).toBe('a');
  });

  it('连接耗时 25 秒时，首轮一秒后取快照，连接完成后下一轮拿到工具', async () => {
    const { connect, list } = connections();
    connect.mockImplementationOnce(() => new Promise<void>(resolve => setTimeout(resolve, 25_000)));
    list.mockResolvedValue({ tools: [{ name: 'read', inputSchema: { type: 'object' } }] });
    const file = join(dir, 'mcp.json');
    writeFileSync(file, JSON.stringify({ mcpServers: { notes: stdio('a') } }));
    const m = createMcpManager(file, { firstRunWaitMs: 1000 });
    managers.push(m);
    const starting = m.start();
    const snapshot = vi.fn(() => m.toolsForRun());
    const first = m.waitForStartup!(undefined, new AbortController().signal).then(snapshot);
    await vi.advanceTimersByTimeAsync(1000);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(list).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(24_000);
    await starting;
    expect((await first).size).toBe(0);
    expect(toolNames(m)).toEqual(['mcp__notes__read']);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('多个慢连接共用首轮的一次等待。快工具先用,迟到的工具只进新快照', async () => {
    const { connect, list, hold } = connections();
    const fast = hold(), slow = hold(), plugin = hold();
    const m = manager({ a: stdio('a'), b: stdio('b') }, 1000);
    const startup = m.start();
    expect(m.serverNameHolder?.('b')).toBe('');
    m.addServers({ id: 'extra', name: 'Extra' }, { c: stdio('c'), a: stdio('blocked') });
    await vi.advanceTimersByTimeAsync(0);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenCalledTimes(3);
    expect(m.listStatus().find(s => s.name === 'a' && s.origin)?.status).toBe('error');
    const signal = new AbortController().signal;
    await m.waitForStartup!([], signal);
    const timers = vi.getTimerCount();
    const snapshot = vi.fn(() => m.toolsForRun());
    const first = m.waitForStartup!(undefined, signal).then(snapshot);
    expect(vi.getTimerCount()).toBe(timers + 1);
    fast('read');
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshot).not.toHaveBeenCalled();
    expect(toolNames(m)).toEqual(['mcp__a__read']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(snapshot).toHaveBeenCalledTimes(1);
    const before = await first;
    await m.waitForStartup!(undefined, signal);
    expect([...before.keys()]).toEqual(['mcp__a__read']);
    plugin('open');
    await vi.advanceTimersByTimeAsync(0);
    expect(toolNames(m)).toEqual(['mcp__a__read', 'mcp__c__open']);
    slow('write');
    await startup;
    expect(toolNames(m)).toEqual(['mcp__a__read', 'mcp__b__write', 'mcp__c__open']);
    expect([...before.keys()]).toEqual(['mcp__a__read']);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it('只等选中的服务,未选中的慢服务不会占满等待时间。配置里关掉的工具立即隐藏', async () => {
    const { hold } = connections();
    const a = hold(), b = hold();
    const m = manager({ a: stdio('a'), b: stdio('b') }, 1000);
    const startup = m.start();
    await vi.advanceTimersByTimeAsync(0);
    const waiting = m.waitForStartup!(['b'], new AbortController().signal);
    b('read');
    await waiting;
    expect(toolNames(m)).toEqual(['mcp__b__read']);
    writeFileSync(join(dir, 'mcp-0.json'), JSON.stringify({ mcpServers: { a: stdio('a'), b: { ...stdio('b'), tools: { read: 'off' } } } }));
    await m.reloadConfig();
    expect(toolNames(m)).toEqual([]);
    a('read');
    await startup;
    expect(toolNames(m)).toEqual(['mcp__a__read']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('中止首轮释放等待,不取消连接或把同名工具分给先响应的服务', async () => {
    const { hold } = connections();
    const a = hold(), b = hold();
    const m = manager({ a: stdio('a'), a__b: stdio('b') }, 1000);
    const startup = m.start();
    await vi.advanceTimersByTimeAsync(0);
    b('read');
    await vi.advanceTimersByTimeAsync(0);
    const ac = new AbortController();
    const timers = vi.getTimerCount();
    const waiting = m.waitForStartup!(undefined, ac.signal);
    ac.abort();
    await waiting;
    expect(vi.getTimerCount()).toBe(timers);
    expect(m.toolsForRun(['a__b']).size).toBe(0);
    a('b__read');
    await startup;
    expect(m.toolsForRun().get('mcp__a__b__read')?.serverName).toBe('a');
    expect(m.toolsForRun(['a__b']).size).toBe(0);
  });

  it('长服务名截断后相同也按配置序认领,不让先连上的服务占名', async () => {
    const { hold } = connections();
    const slow = hold(), fast = hold();
    const prefix = 'n'.repeat(60);
    const a = prefix + 'a', b = prefix + 'b';
    const m = manager({ [b]: stdio('b'), [a]: stdio('a') }, 1000);
    const startup = m.start();
    await vi.advanceTimersByTimeAsync(0);
    fast('read');
    await vi.advanceTimersByTimeAsync(0);
    expect(m.toolsForRun().size).toBe(0);
    slow('write');
    await startup;
    expect([...m.toolsForRun().values()].map(tool => tool.serverName)).toEqual([a]);
  });

  it('连接失败只在后台重试,首轮截止不会发起第二次连接或取消重试', async () => {
    const { connect, list } = connections();
    let fail!: () => void;
    connect.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('unavailable')); }));
    list.mockResolvedValue({ tools: [{ name: 'read', inputSchema: { type: 'object' } }] });
    const m = manager({ notes: stdio('notes') }, 1000);
    const startup = m.start();
    const waiting = m.waitForStartup!(undefined, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    await waiting;
    const snapshot = m.toolsForRun();
    expect(m.listStatus()[0].status).toBe('connecting');
    expect(connect).toHaveBeenCalledTimes(1);
    fail();
    await vi.advanceTimersToNextTimerAsync();
    await startup;
    expect(m.listStatus()[0].status).toBe('error');
    await vi.advanceTimersByTimeAsync(FAST.retryBaseMs);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(1);
    expect(toolNames(m)).toEqual(['mcp__notes__read']);
    expect(snapshot.size).toBe(0);
  });

  it('启动中的 stdio 连接受退出清理保护,关停后迟到的工具不会生效', async () => {
    const { hold } = connections();
    const late = hold();
    const m = manager({ notes: stdio('notes') }, 1000);
    const listeners = process.listenerCount('exit');
    const startup = m.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(process.listenerCount('exit')).toBe(listeners + 1);
    const done = m.dispose();
    await vi.advanceTimersByTimeAsync(0);
    late('read');
    await Promise.all([startup, done]);
    expect(m.toolsForRun().size).toBe(0);
    expect(process.listenerCount('exit')).toBe(listeners);
  });
});

describe('sanitizePluginMcpServers', () => {
  it('只收 stdio;坏项逐条丢弃;${pluginDir} 展开;工作目录是插件目录;关着的不起', () => {
    const out = sanitizePluginMcpServers({
      ok: { command: 'node', args: ['${pluginDir}/server.js', 7], env: { ROOT: '${pluginDir}', 'bad key': 'x' } },
      web: { url: 'https://example.com/mcp', headers: { Authorization: 'x' } },
      sse: { command: 'node', transport: 'sse' },
      'bad name!': { command: 'node' },
      empty: {},
      off: { command: 'node', enabled: false },
    }, 'p', '/plug/dir');
    expect(Object.keys(out)).toEqual(['ok']);
    expect(out.ok).toEqual({ command: 'node', transport: 'stdio', args: ['/plug/dir/server.js'], env: { ROOT: '/plug/dir' }, cwd: '/plug/dir' });
    expect(sanitizePluginMcpServers(['x'], 'p', '/d')).toEqual({});
  });
});

describe('插件 server 随插件进出 manager', () => {
  it('加入后工具进下一个 run 的快照;和用户 server 撞名的不起;移出后消失,再加回来照常认领', async () => {
    const m = manager({ user: stdio('user') });
    await m.start();
    m.addServers({ id: 'p1', name: 'Plugin One' }, { plug: stdio('plug'), user: stdio('squat') });
    expect(await waitFor(() => m.listStatus().find((s) => s.name === 'plug')?.status === 'connected')).toBe(true);
    const plugRow = m.listStatus().find((s) => s.name === 'plug')!;
    expect(plugRow.origin).toEqual({ pluginId: 'p1', pluginName: 'Plugin One' });
    const squat = m.listStatus().filter((s) => s.name === 'user').find((s) => s.origin);
    expect(squat?.status).toBe('error'); // 用户那份照旧在跑,插件那份被拒
    expect(toolNames(m).some((n) => n.startsWith('mcp__plug__'))).toBe(true);
    const echo = m.toolsForRun().get('mcp__user__echo')!;
    expect((await m.callTool(echo, { text: 'hi' })).text).toContain('user:hi'); // 撞名没把调用串到插件那份

    await m.removeServers('p1');
    expect(m.listStatus().some((s) => s.origin)).toBe(false);
    expect(toolNames(m).some((n) => n.startsWith('mcp__plug__'))).toBe(false);
    expect(toolNames(m).some((n) => n.startsWith('mcp__user__'))).toBe(true);

    m.addServers({ id: 'p1', name: 'Plugin One' }, { plug: stdio('plug2') });
    expect(await waitFor(() => toolNames(m).includes('mcp__plug__echo'))).toBe(true);
    expect((await m.callTool(m.toolsForRun().get('mcp__plug__echo')!, { text: 'x' })).text).toContain('plug2:x');
  }, 30_000);

  it('start 之前到的插件 server 排队:用户 server 先占名', async () => {
    const m = manager({ shared: stdio('user') });
    m.addServers({ id: 'p2', name: 'P2' }, { shared: stdio('plugin') });
    await m.start();
    const rows = m.listStatus().filter((s) => s.name === 'shared');
    expect(rows.find((s) => !s.origin)?.status).toBe('connected');
    expect(rows.find((s) => s.origin)?.status).toBe('error');
  }, 30_000);

  it('名字归属:插件停用后同名不让给别的插件;用户配置里关着的也占名;原插件再加回来照认', async () => {
    const m = manager({ off: { ...stdio('u'), enabled: false } });
    await m.start();
    m.addServers({ id: 'pa', name: 'A' }, { shared: stdio('a') });
    expect(await waitFor(() => m.listStatus().find((s) => s.name === 'shared')?.status === 'connected')).toBe(true);
    await m.removeServers('pa');
    m.addServers({ id: 'pb', name: 'B' }, { shared: stdio('b'), off: stdio('b2') });
    expect(m.listStatus().filter((s) => s.origin?.pluginId === 'pb').map((s) => s.status)).toEqual(['error', 'error']);
    await m.removeServers('pb');
    m.addServers({ id: 'pa', name: 'A' }, { shared: stdio('a2') });
    expect(await waitFor(() => toolNames(m).includes('mcp__shared__echo'))).toBe(true);
  }, 30_000);

  it('serverNameHolder(拓展判撞名用):start 前 / 保留名答不上;用户配置(含关着的)答 \'\';插件占过的答插件 id,停用后也照答;消毒后撞前缀的答前缀的主人', async () => {
    const m = manager({ off: { ...stdio('u'), enabled: false }, 'my.srv': stdio('u2') });
    expect(m.serverNameHolder?.('anything')).toBeNull(); // 还没登记完用户配置:拿不准
    await m.start();
    expect(m.serverNameHolder?.('off')).toBe('');
    expect(m.serverNameHolder?.('my.srv')).toBe('');
    expect(m.serverNameHolder?.('my_srv')).toBe(''); // 工具名前缀 mcp__my_srv__ 已被用户那个占了
    expect(m.serverNameHolder?.('free')).toBeUndefined();
    m.addServers({ id: 'pa', name: 'A' }, { shared: stdio('a') });
    expect(m.serverNameHolder?.('shared')).toBe('pa');
    await m.removeServers('pa');
    expect(m.serverNameHolder?.('shared')).toBe('pa'); // 进程级:停用后名字不让
    const { pluginMcpNameHolder } = await import('./pluginServers.js');
    expect(pluginMcpNameHolder('shared')).toBeNull(); // 没绑 manager → 拿不准
    bindPluginMcp(m);
    try { expect(pluginMcpNameHolder('shared')).toBe('pa'); } finally { bindPluginMcp(null); }
  }, 30_000);

  it('dispose 等 removeServers 关完再返回(停用后马上退出不留子进程)', async () => {
    const m = manager({});
    await m.start();
    m.addServers({ id: 'pc', name: 'C' }, { c: stdio('c') });
    expect(await waitFor(() => m.listStatus().find((s) => s.name === 'c')?.status === 'connected')).toBe(true);
    let closed = false;
    void m.removeServers('pc').then(() => { closed = true; });
    await m.dispose();
    expect(closed).toBe(true);
  }, 30_000);

  it('attachPluginMcp:没绑 manager / 没声明 → 不做事;绑了 → 撤销函数移出', async () => {
    expect(attachPluginMcp('p3', 'P3', dir, { a: stdio('a') })).toBeUndefined();
    const m = manager({});
    await m.start();
    bindPluginMcp(m);
    expect(attachPluginMcp('p3', 'P3', dir, undefined)).toBeUndefined();
    const off = attachPluginMcp('p3', 'P3', dir, { a: stdio('a') })!;
    expect(await waitFor(() => m.listStatus().find((s) => s.name === 'a')?.status === 'connected')).toBe(true);
    off();
    expect(await waitFor(() => m.listStatus().length === 0)).toBe(true);
  }, 30_000);
});

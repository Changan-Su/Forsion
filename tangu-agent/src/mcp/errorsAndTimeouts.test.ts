/** 启动失败的真因、长任务续时、参数名别名:真 SDK × 假 server(test/fixtures/fake-mcp-server.mjs),时限全是毫秒级。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpManager, type McpManager, type McpManagerOptions } from './manager.js';
import { presentStderr } from './stdioTransport.js';
import { bridgeTool, restoreParamNames } from './toolBridge.js';

const FIXTURE = fileURLToPath(new URL('../../test/fixtures/fake-mcp-server.mjs', import.meta.url));
const SECRET = 'pg-pass-9f3kQ7';
let dir: string;
let prevHome: string | undefined;
let logs: string[];
const managers: McpManager[] = [];

beforeEach(() => {
  prevHome = process.env.TANGU_HOME;
  dir = mkdtempSync(join(tmpdir(), 'tangu-mcp-err-'));
  process.env.TANGU_HOME = dir;
  logs = [];
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation((...a) => { logs.push(a.join(' ')); });
});
afterEach(async () => {
  for (const m of managers.splice(0)) await m.dispose();
  if (prevHome === undefined) delete process.env.TANGU_HOME;
  else process.env.TANGU_HOME = prevHome;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const cfg = (env: Record<string, string>, extra: object = {}) => ({ command: process.execPath, args: [FIXTURE], env, ...extra });
async function manager(server: object, opts: McpManagerOptions = {}): Promise<McpManager> {
  const file = join(dir, 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { s: server } }));
  const m = createMcpManager(file, { reconnectCooldownMs: 600_000, retryBaseMs: 600_000, retryMaxMs: 600_000, connectTimeoutMs: 20_000, ...opts });
  managers.push(m);
  await m.start();
  return m;
}
/** 正文走文件:直接放进 env 的话,它自己就是要遮的值。 */
function crash(text: string): Record<string, string> {
  const file = join(dir, 'crash.txt');
  writeFileSync(file, text);
  return { FAKE_MCP_CRASH: file };
}
const call = (m: McpManager, name: string, args: object) => m.callTool(m.toolsForRun().get(`mcp__s__${name}`)!, args);

describe('启动失败带上 server 自己打印的错误', () => {
  it('状态、测试连接、日志都有真因;env 里的密钥按值遮掉(变量名不像密钥的也遮)', async () => {
    const env = {
      MY_API_KEY: 'plain-key-Zx81', DATABASE_URL: `postgres://bob:${SECRET}@db.local/x`,
      ...crash(`Error: GITHUB_TOKEN is not set\nkey=plain-key-Zx81 url=postgres://bob:${SECRET}@db.local/x pw=${SECRET}\n`),
    };
    const m = await manager(cfg(env));
    const s = m.listStatus()[0];
    expect(s.status).toBe('error');
    expect(s.serverOutput).toContain('GITHUB_TOKEN is not set');
    const p = await m.probe(cfg(env));
    expect(p.ok).toBe(false);
    expect((p as { error: string }).error).toContain('GITHUB_TOKEN is not set');
    expect(logs.join('\n')).toContain('GITHUB_TOKEN is not set');
    const all = JSON.stringify([s, p, logs]);
    expect(all).not.toContain('plain-key-Zx81');
    expect(all).not.toContain(SECRET);
  });

  it('输出很长:只留末尾,被截断处切成两半的密钥也不漏', async () => {
    const m = await manager(cfg({ TOKEN: 'S3CR'.repeat(500), ...crash(`${'S3CR'.repeat(500)}\n`.repeat(20) + 'fatal: missing dependency\n') }));
    const out = m.listStatus()[0].serverOutput!;
    expect(out).toContain('fatal: missing dependency');
    expect(out.length).toBeLessThanOrEqual(1500);
    expect(out).not.toContain('S3CR');
  });

  it('退出后还有后台进程占着 stderr:照样很快报失败', async () => {
    const t = Date.now();
    const m = await manager(cfg({ ...crash('boom at startup\n'), FAKE_MCP_CRASH_HOLD: '1' }));
    expect(Date.now() - t).toBeLessThan(5000);
    expect(m.listStatus()[0].serverOutput).toContain('boom at startup');
  });
});

describe('工具调用时限', () => {
  const env = { FAKE_MCP_TOOLS: 'slow' };
  it('一直报进度:超过无进度时限也能跑完', async () => {
    const m = await manager(cfg(env), { callTimeoutMs: 400 });
    const r = await call(m, 'slow', { ms: 1200, every: 100 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('done');
  });

  it('不报进度:按原时限失败,通知对方取消,并提醒重试前先确认', async () => {
    const file = join(dir, 'cancelled');
    const m = await manager(cfg({ ...env, FAKE_MCP_CANCEL_FILE: file }), { callTimeoutMs: 300 });
    const r = await call(m, 'slow', { ms: 5000 });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/no result or progress .*0\.3 seconds/);
    expect(r.text).toMatch(/may still be running/);
    await vi.waitFor(() => expect(existsSync(file)).toBe(true), 3000);
  });

  it('报进度但超过总上限:失败并写明是总上限,同样通知对方取消', async () => {
    const file = join(dir, 'cancelled');
    const m = await manager(cfg({ ...env, FAKE_MCP_CANCEL_FILE: file }), { callTimeoutMs: 400, callTotalTimeoutMs: 900 });
    const r = await call(m, 'slow', { ms: 8000, every: 100 });
    expect(r.text).toMatch(/total limit of 0\.9 seconds/);
    await vi.waitFor(() => expect(existsSync(file)).toBe(true), 3000);
  });

  it('用户设过的 timeoutMs 原样当硬时限:报进度也不延长,也不受总上限压低', async () => {
    const m = await manager(cfg(env, { timeoutMs: 500 }));
    const r = await call(m, 'slow', { ms: 5000, every: 100 });
    expect(r.text).toMatch(/timeoutMs .*0\.5 seconds/);
    const m2 = await manager(cfg(env, { timeoutMs: 5000 }), { callTimeoutMs: 100, callTotalTimeoutMs: 200 });
    expect((await call(m2, 'slow', { ms: 600 })).text).toContain('done');
  });
});

it('参数名带 $ / <:工具仍在,名字换成合规别名,发给 server 时还原', async () => {
  const m = await manager(cfg({ FAKE_MCP_TOOLS: 'dollar,echo' }));
  expect([...m.toolsForRun().keys()]).toEqual(['mcp__s__dollar', 'mcp__s__echo']);
  const p = m.toolsForRun().get('mcp__s__dollar')!.definition.function.parameters as any;
  const [vs, nested] = Object.keys(p.properties);
  const [st] = Object.keys(p.properties.nested.properties);
  for (const k of [vs, nested, st]) expect(k).toMatch(/^[a-zA-Z0-9_.-]{1,64}$/);
  expect(p.required).toEqual([vs]);
  const r = await call(m, 'dollar', { [vs]: 'q', nested: { [st]: 't' } });
  expect(r.text).toContain('{"$vectorSearch":"q","nested":{"StartTime<":"t"}}');
});

describe('presentStderr:配置里的值换个写法打印也遮', () => {
  const conf = {
    command: 'x', url: 'https://h/mcp?k=q+7%2Fx-55ee',
    args: ['--header', 'Authorization: Bearer mcpremote-11aa', '-e', 'PG=dock3r-22bb', '--url=https://u:onlypw-33cc@h', '--api-key', 'argkey-77aa', '--token=tok-88bb', 'postgres://u5er:pa%24s-99cc@h/db'],
    env: { PEM: '-----BEGIN KEY-----\nAAAABBBBCCCC\n-----END KEY-----', Q: 'a"b/c d+e' }, headers: { Authorization: 'Bearer hdr-66dd', 'X-Old': `Basic ${Buffer.from('joe:basicpw-44dd').toString('base64')}` },
  };
  it.each(['mcpremote-11aa', 'dock3r-22bb', 'onlypw-33cc', 'basicpw-44dd', 'q+7%2Fx-55ee', 'q+7/x-55ee', 'a%22b%2fc%20d%2be', 'argkey-77aa', 'tok-88bb', 'pa%24s-99cc', 'pa$s-99cc', 'AAAABBBBCCCC', 'a\\"b/c d+e', 'a%22b%2Fc%20d%2Be', 'hdr-66dd', '\u001b[31margkey-\u001b[0m77aa'])('%s', (leak) => {
    const out = presentStderr(Buffer.from(`fatal: got ${leak} end`), false, conf);
    expect(out).toBe('fatal: got <redacted> end');
  });
  it('没写进配置的凭据按形状遮;普通报错原样', () => {
    const out = presentStderr(Buffer.from('redis://a:zzz@h failed, Bearer abcdefghijkl\nError: Cannot find module "left-pad"'), false, { command: 'x' });
    expect(out).toBe('redis://<redacted>@h failed, Bearer <redacted>\nError: Cannot find module "left-pad"');
  });
});

it('参数别名:$ref 指针、required、枚举数据、自由键各归各位,定义逐字节稳定', () => {
  const inputSchema = {
    type: 'object', required: ['$a', 'ok'],
    properties: {
      $a: { type: 'object', properties: { 'b c': { type: 'string', description: 'B' } } }, ok: { $ref: '#/properties/$a/properties/b%20c' },
      properties: { type: 'object', properties: { $a: { type: 'string' } }, default: { $a: 'x' } }, free: { type: 'object', additionalProperties: true },
    },
  };
  const make = () => bridgeTool('s', { name: 't', inputSchema }, new Set())!;
  const t = make();
  expect(JSON.stringify(make())).toBe(JSON.stringify(t));
  const p = t.definition.function.parameters as any;
  const alias = (n: string) => Object.entries(t.paramNames!).find(([, v]) => v === n)![0];
  expect(p.required).toEqual([alias('$a'), 'ok']);
  expect(p.properties.ok.$ref).toBe(`#/properties/${alias('$a')}/properties/${alias('b c')}`);
  expect(p.properties[alias('$a')].properties[alias('b c')].description).toBe('B Server-side name: "b c".');
  expect(p.properties.properties.default).toEqual({ $a: 'x' });
  expect(restoreParamNames({ [alias('$a')]: { [alias('b c')]: 1 }, free: { _a: [{ $a: 2 }] } }, t.paramNames)).toEqual({ $a: { 'b c': 1 }, free: { _a: [{ $a: 2 }] } });
  expect(bridgeTool('s', { name: 'u', inputSchema: { type: 'object', properties: { ok: {} } } }, new Set())).not.toHaveProperty('paramNames');
});

it('缓冲区从密钥中间开始:残留的半截去掉,后面的正文留着', () => {
  const env = { KEY: 'first part of\nmulti line secret' };
  expect(presentStderr(Buffer.from(' of\nmulti line secret then\nfatal: x'), true, { command: 'x', env })).toBe('<redacted> then\nfatal: x');
  expect(presentStderr(Buffer.from('ne secret\nfatal: x'), true, { command: 'x', env })).toBe('fatal: x');
});

it('server 在 initialize 报错里回显密钥:状态和测试连接都遮掉,且截短', async () => {
  const script = `process.stdin.once('data', (d) => { const { id } = JSON.parse(String(d)); console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'cannot reach ' + process.env.DATABASE_URL + 'z'.repeat(5000) } })); })`;
  const conf = { command: process.execPath, args: ['-e', script], env: { DATABASE_URL: `postgres://bob:${SECRET}@db/x` } };
  const m = await manager(conf);
  const s = m.listStatus()[0];
  expect(s.error).toContain('cannot reach <redacted>');
  expect(s.error!.length).toBeLessThanOrEqual(500);
  expect(JSON.stringify([s, await m.probe(conf), logs])).not.toContain(SECRET);
});

it('嵌套深到处理不了的 schema 只丢这一个工具', () => {
  let deep: any = {};
  for (let i = 0; i < 50_000; i++) deep = { items: deep };
  expect(bridgeTool('s', { name: 'deep', inputSchema: { type: 'object', properties: { deep } } }, new Set())).toBeNull();
});

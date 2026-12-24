/** 各家 MCP 配置的位置与字段。临时家目录里按各家自己的格式放文件,走真 scanAll;env 显式传,不读开发机真实的配置。 */
import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { scanAll } from './index'

async function homeWith(files: Record<string, unknown>): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'disc-adapters-'))
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(home, path)), { recursive: true })
    await writeFile(join(home, path), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return home
}
const scan = async (home: string, env: NodeJS.ProcessEnv = {}) =>
  JSON.parse(JSON.stringify((await scanAll(home, env)).mcpServers)) as Array<{ ecosystem: string; name: string; config: unknown }> // 去掉值为 undefined 的键

describe('Kimi Code', () => {
  const mcp = { mcpServers: {
    files: { command: 'npx', args: ['-y', 'files'], env: { A: '1' }, cwd: '/work', enabled: true },
    docs: { url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer x' } },
    old: { transport: 'sse', url: 'https://old.example.com/sse' },
    remoteOnly: { command: 'x', executor: 'sandbox' },
    elsewhere: { command: 'x', environment_id: 'box-1' },
    odd: { transport: 'websocket', url: 'wss://x' },
    proto: { transport: 'constructor', url: 'https://x.example.com' }, // 对象原型上有的名字也算认不出
    broken: 'nope',
  } }
  const want = [
    { ecosystem: 'kimi-code', name: 'files', config: { command: 'npx', args: ['-y', 'files'], cwd: '/work', env: { A: '1' }, transport: 'stdio' } },
    { ecosystem: 'kimi-code', name: 'docs', config: { url: 'https://docs.example.com/mcp', transport: 'http', headers: { Authorization: 'Bearer x' } } },
    { ecosystem: 'kimi-code', name: 'old', config: { url: 'https://old.example.com/sse', transport: 'sse' } },
  ]
  it('~/.kimi-code/mcp.json:命令、远端都读;不在本机跑的和认不出的跳过', async () => {
    expect(await scan(await homeWith({ '.kimi-code/mcp.json': mcp }))).toEqual(want)
  })
  it('设了 KIMI_CODE_HOME 就读那个目录', async () => {
    const home = await homeWith({ '.kimi-code/mcp.json': { mcpServers: { wrong: { command: 'x' } } }, 'elsewhere/mcp.json': mcp })
    expect(await scan(home, { KIMI_CODE_HOME: join(home, 'elsewhere') })).toEqual(want)
  })
})

it('ZCode:~/.zcode/cli/config.json 的 mcp.servers,remote / streamableHttp 都是 http', async () => {
  const home = await homeWith({ '.zcode/cli/config.json': { theme: 'dark', mcp: { servers: {
    a: { type: 'stdio', command: 'a-mcp' },
    b: { type: 'remote', url: 'https://b.example.com' },
    c: { type: 'streamableHttp', url: 'https://c.example.com' },
    d: { command: 'd-mcp', enable: false },
    e: { type: 'stdio' },
  } } } })
  expect(await scan(home)).toEqual([
    { ecosystem: 'zcode', name: 'a', config: { command: 'a-mcp', transport: 'stdio' } },
    { ecosystem: 'zcode', name: 'b', config: { url: 'https://b.example.com', transport: 'http' } },
    { ecosystem: 'zcode', name: 'c', config: { url: 'https://c.example.com', transport: 'http' } },
    { ecosystem: 'zcode', name: 'd', config: { command: 'd-mcp', transport: 'stdio' } },
  ])
})

describe('Antigravity', () => {
  it('config/ 与 antigravity/ 两处都读,同名取 config/ 的;serverUrl 也是地址', async () => {
    const home = await homeWith({
      '.gemini/config/mcp_config.json': { mcpServers: { a: { command: 'first' }, b: { serverUrl: 'https://b.example.com' } } },
      '.gemini/antigravity/mcp_config.json': { mcpServers: { a: { command: 'second' }, c: { command: 'c-mcp' } } },
    })
    expect(await scan(home)).toEqual([
      { ecosystem: 'antigravity', name: 'a', config: { command: 'first', transport: 'stdio' } },
      { ecosystem: 'antigravity', name: 'b', config: { url: 'https://b.example.com', transport: 'http' } },
      { ecosystem: 'antigravity', name: 'c', config: { command: 'c-mcp', transport: 'stdio' } },
    ])
  })
  it('它自己建的零字节文件 = 没有 server', async () => {
    expect(await scan(await homeWith({ '.gemini/antigravity/mcp_config.json': '' }))).toEqual([])
  })
})

it('名字过不了引擎校验的不列:原型键、控制字符、双向排版字符', async () => {
  const home = await homeWith({ '.claude.json': '{"mcpServers":{"__proto__":{"command":"x"},"constructor":{"command":"x"},"a\\u202eb":{"command":"x"},"a\\nb":{"command":"x"},"ok":{"command":"x"}}}' })
  expect((await scan(home)).map((m) => m.name)).toEqual(['ok'])
})

describe('自定义主目录', () => {
  const claude = (command: string) => ({ mcpServers: { [command]: { command } } })
  it('CLAUDE_CONFIG_DIR:只看那个目录,.claude.json 也在里面', async () => {
    const home = await homeWith({ '.claude.json': claude('home'), '.claude/.mcp.json': claude('dot'), 'cc/.claude.json': claude('custom'), 'cc/.mcp.json': claude('custom2') })
    expect((await scan(home, { CLAUDE_CONFIG_DIR: join(home, 'cc') })).map((m) => m.name)).toEqual(['custom', 'custom2'])
    expect((await scan(home, { CLAUDE_CONFIG_DIR: ' ' })).map((m) => m.name)).toEqual(['home', 'dot']) // 空白 = 没设
  })
  it('CODEX_HOME', async () => {
    const home = await homeWith({ '.codex/config.toml': '[mcp_servers.home]\ncommand = "x"\n', 'cx/config.toml': '[mcp_servers.custom]\ncommand = "y"\n' })
    expect((await scan(home, { CODEX_HOME: join(home, 'cx') })).map((m) => m.name)).toEqual(['custom'])
    expect((await scan(home)).map((m) => m.name)).toEqual(['home'])
  })
})

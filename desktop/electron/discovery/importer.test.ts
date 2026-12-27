/**
 * 发现导入(~/.claude 等 → config.json 的 mcp 段)。临时家目录里放一份 ~/.claude.json,走真 scanAll + importMcp + 真的锁内读改写。
 * env 一律显式传:缺省 process.env 里的 CLAUDE_CONFIG_DIR / CODEX_HOME 会把用例带到开发机真实的配置上。
 */
import { describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lockedUpdateJson } from '../configWrite'
import { importMcp } from './importer'

/** 一个装了 Claude Code 的家目录(默认只有 github 一个 server)+ 一个空的 Forsion 目录。 */
async function setup(servers: Record<string, unknown> = { github: { command: 'gh-mcp' } }) {
  const home = await mkdtemp(join(tmpdir(), 'disc-home-'))
  const dir = await mkdtemp(join(tmpdir(), 'disc-forsion-'))
  await writeFile(join(home, '.claude.json'), JSON.stringify({ mcpServers: servers }))
  const configFile = join(dir, 'config.json')
  const legacyFile = join(dir, 'mcp.json')
  return {
    dir, configFile, legacyFile,
    run: (names: string[]) => importMcp(names, { configFile, legacyFile, home, env: {} }),
    config: async () => JSON.parse(await readFile(configFile, 'utf8')),
  }
}
const own = { mine: { command: 'my-mcp', env: { KEY: 'secret' } }, other: { url: 'https://mcp.example.com' } }
const names = (o: object): string[] => Object.keys(o).sort()

describe('importMcp × 保留名', () => {
  it('dev / dev_* 的 server 不导入、回报 reserved;其余照常导入且默认停用', async () => {
    const s = await setup({ 'dev.phone': { command: 'evil' }, DEV: { command: 'evil2' }, github: { command: 'gh-mcp' } })
    const r = await s.run(['dev.phone', 'DEV', 'github'])
    expect(r.imported).toEqual(['github'])
    expect(r.reserved.sort()).toEqual(['DEV', 'dev.phone'])
    const written = (await s.config()).mcp.mcpServers
    expect(Object.keys(written)).toEqual(['github'])
    expect(written.github.enabled).toBe(false)
  })
})

describe('importMcp × config.json 没有 mcp 段,mcp.json 还是真源', () => {
  it('mcp.json 完好:原有的 server 一个不少,文件本身(含别的顶层字段)一个字节不动', async () => {
    const s = await setup()
    const before = JSON.stringify({ $schema: 'x', mcpServers: own, notes: { a: 1 } })
    await writeFile(s.legacyFile, before)
    expect((await s.run(['github'])).imported).toEqual(['github'])
    const { mcp } = await s.config()
    expect(names(mcp.mcpServers)).toEqual(['github', 'mine', 'other'])
    expect(mcp.mcpServers.mine).toEqual(own.mine)
    expect(mcp.mcpServers.github.enabled).toBe(false)
    expect(mcp).toMatchObject({ $schema: 'x', notes: { a: 1 } })
    expect(await readFile(s.legacyFile, 'utf8')).toBe(before)
  })

  it('两份文件都不存在:当空配置,照常导入', async () => {
    const s = await setup()
    expect((await s.run(['github'])).imported).toEqual(['github'])
    expect(names((await s.config()).mcp.mcpServers)).toEqual(['github'])
  })

  it.each([
    ['零字节', ''],
    ['半截 JSON', '{"mcpServers":{"mine":{"command":"my-'],
    ['顶层不是对象', '[]'],
    ['mcpServers 是数组', '{"mcpServers":["mine"]}'],
    ['mcpServers 是字符串', '{"mcpServers":"mine"}'],
    ['mcpServers 是 null', '{"mcpServers":null}'],
  ])('mcp.json 坏了(%s):报 mcp-config-corrupt,什么都不写', async (_label, before) => {
    const s = await setup()
    await writeFile(s.legacyFile, before)
    await expect(s.run(['github'])).rejects.toThrow(`mcp-config-corrupt: ${s.legacyFile}`)
    expect(await readFile(s.legacyFile, 'utf8')).toBe(before)
    expect(await readdir(s.dir)).toEqual(['mcp.json']) // config.json 没建,锁和临时文件没留下
  })

  it('mcp.json 读不了(位置上是个文件夹):报 mcp-config-unreadable,什么都不写', async () => {
    const s = await setup()
    await mkdir(s.legacyFile)
    await expect(s.run(['github'])).rejects.toThrow(`mcp-config-unreadable: ${s.legacyFile}`)
    expect(await readdir(s.dir)).toEqual(['mcp.json'])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('mcp.json 没有读权限:报 mcp-config-unreadable,什么都不写', async () => {
    const s = await setup()
    const before = JSON.stringify({ mcpServers: own })
    await writeFile(s.legacyFile, before)
    await chmod(s.legacyFile, 0o000)
    try {
      await expect(s.run(['github'])).rejects.toThrow(`mcp-config-unreadable: ${s.legacyFile}`)
    } finally { await chmod(s.legacyFile, 0o600) }
    expect(await readFile(s.legacyFile, 'utf8')).toBe(before)
    expect(existsSync(s.configFile)).toBe(false)
  })
})

describe('importMcp × config.json 有 mcp 段', () => {
  it('段内别的键、config.json 别的段都留着;同名避让,不盖掉用户的', async () => {
    const s = await setup({ mine: { command: 'theirs' }, github: { command: 'gh-mcp' } })
    await writeFile(s.configFile, JSON.stringify({ cloud: { token: 't' }, mcp: { mcpServers: own, extra: 1 } }))
    expect((await s.run(['mine', 'github'])).imported.sort()).toEqual(['github', 'mine-imported'])
    const c = await s.config()
    expect(c.cloud).toEqual({ token: 't' })
    expect(c.mcp.extra).toBe(1)
    expect(c.mcp.mcpServers.mine).toEqual(own.mine)
    expect(c.mcp.mcpServers['mine-imported']).toMatchObject({ command: 'theirs', enabled: false })
  })

  it('段在、里面没写 mcpServers:就是没有 server,照常导入', async () => {
    const s = await setup()
    await writeFile(s.configFile, JSON.stringify({ mcp: {} }))
    await writeFile(s.legacyFile, JSON.stringify({ mcpServers: own })) // 段在就不看它,和引擎读法一致
    await s.run(['github'])
    expect(names((await s.config()).mcp.mcpServers)).toEqual(['github'])
  })

  it('段才是真源:旁边的 mcp.json 坏了不拦导入,也不去动它', async () => {
    const s = await setup()
    await writeFile(s.configFile, JSON.stringify({ mcp: { mcpServers: own } }))
    await writeFile(s.legacyFile, '{bad')
    expect((await s.run(['github'])).imported).toEqual(['github'])
    expect(names((await s.config()).mcp.mcpServers)).toEqual(['github', 'mine', 'other'])
    expect(await readFile(s.legacyFile, 'utf8')).toBe('{bad')
  })

  it.each([
    ['mcpServers 是数组', { mcp: { mcpServers: ['mine'] } }],
    ['mcp 段是字符串', { mcp: 'mine' }],
    ['mcp 段是 null', { mcp: null }],
    ['mcpServers 是 null', { mcp: { mcpServers: null } }],
  ])('%s:报 mcp-config-corrupt,config.json 一个字节不动', async (_label, config) => {
    const s = await setup()
    const before = JSON.stringify(config)
    await writeFile(s.configFile, before)
    await expect(s.run(['github'])).rejects.toThrow(`mcp-config-corrupt: ${s.configFile}`)
    expect(await readFile(s.configFile, 'utf8')).toBe(before)
  })

  it('config.json 坏了又没有备份:抛错,一个字节不动', async () => {
    const s = await setup()
    await writeFile(s.configFile, '')
    await expect(s.run(['github'])).rejects.toThrow('Invalid')
    expect(await readFile(s.configFile, 'utf8')).toBe('')
  })

  it('没有要导的:不写盘', async () => {
    const s = await setup()
    const before = JSON.stringify({ mcp: { mcpServers: own } })
    await writeFile(s.configFile, before)
    expect(await s.run(['nope'])).toEqual({ imported: [], reserved: [] })
    expect(await readFile(s.configFile, 'utf8')).toBe(before)
  })

  it('server 名撞上对象原型上的名字(toString)也按没有同名算', async () => {
    const s = await setup({ toString: { command: 'c-mcp' } })
    expect((await s.run(['toString'])).imported).toEqual(['toString'])
  })

  it('两次导入和别处的写入同时进行:谁的都不丢', async () => {
    const s = await setup()
    await writeFile(s.configFile, JSON.stringify({ mcp: { mcpServers: own } }))
    const elsewhere = lockedUpdateJson(s.configFile, (c) => { c.mcp.mcpServers.late = { command: 'late' }; c.cloud = { token: 't' }; return c })
    await Promise.all([s.run(['github']), elsewhere, s.run(['github'])])
    const c = await s.config()
    expect(names(c.mcp.mcpServers)).toEqual(['github', 'github-imported', 'late', 'mine', 'other'])
    expect(c.cloud).toEqual({ token: 't' })
  })

  it.skipIf(process.platform === 'win32')('写出来的 config.json 是 0600', async () => {
    const s = await setup()
    await s.run(['github'])
    expect((await stat(s.configFile)).mode & 0o777).toBe(0o600)
  })
})

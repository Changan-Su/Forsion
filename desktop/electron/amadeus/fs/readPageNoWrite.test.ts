// page:read 是只读通道(悬停预览、模板读取、远程锁定期间的读):碰到旧格式(v1 侧车 / v2 目录)或需要补号的
// v3 笔记,只在内存里迁 / 补,库里一个字节都不写、不删。page:load(真正打开)照旧迁移落盘,
// 但旧块缺失时绝不拿空内容盖掉 note.md(compiler/migrateSafety.test.ts 钉编译器那层,这里钉真盘 + IPC 接线)。
import { describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { IPC } from '@amadeus-shared/ipc'

vi.mock('electron', () => ({ dialog: {} }))

const { VaultManager } = await import('./vaultManager')
const { VaultIndex } = await import('./vaultIndex')
const { registerVaultHandlers } = await import('./vaultHandlers')
const { withTextWriteLock } = await import('./textWriteLock')

type Handler = (event: unknown, ...args: unknown[]) => unknown

async function makeVault(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'amx-readpage-'))
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true })
    await fs.writeFile(path.join(root, rel), text)
  }
  return root
}

async function setup(files: Record<string, string>) {
  const root = await makeVault(files)
  const vault = new VaultManager()
  vault.setRoot(root)
  const index = new VaultIndex(vault)
  await index.build()
  const handlers = new Map<string, Handler>()
  registerVaultHandlers({
    vault, index,
    handle: (channel, fn) => { handlers.set(channel, fn as Handler) },
    rememberPage: async () => {},
    notifyAll: () => {},
  })
  const call = (ch: string, ...a: unknown[]) => handlers.get(ch)!(null, ...a)
  /** 库里所有文件(含隐藏的侧车与子目录)→ 内容。 */
  const snapshot = async (): Promise<Record<string, string>> => {
    const out: Record<string, string> = {}
    const walk = async (dir: string): Promise<void> => {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name)
        if (e.isDirectory()) await walk(abs)
        else out[path.relative(root, abs)] = await fs.readFile(abs, 'utf8')
      }
    }
    await walk(root)
    return out
  }
  return { call, snapshot, vault, root }
}

const text = (page: unknown): string =>
  Object.values((page as { blocks: Record<string, { content: string }> }).blocks).map((b) => b.content).join('\n')

const v1 = {
  'note.md': '# 标题\n\n投影里的正文\n',
  '.note.amadeus.json': JSON.stringify({ id: 'pg_1', blocks: { b_aa: { type: 'markdown' } } }),
  '.note.b_aa.md': '侧车里的正文',
}

describe('IPC.readPage:零写入', () => {
  it('v1 侧车:返回迁好的内容,盘上原样', async () => {
    const t = await setup(v1)
    const before = await t.snapshot()
    const page = await t.call(IPC.readPage, 'note.md')
    expect(text(page)).toBe('侧车里的正文')
    expect(await t.snapshot()).toEqual(before)
  })

  it('v2 目录:盘上原样', async () => {
    const t = await setup({
      'note.md': '投影\n',
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': '目录里的正文',
    })
    const before = await t.snapshot()
    const page = await t.call(IPC.readPage, 'note.md')
    expect(text(page)).toBe('目录里的正文')
    expect(await t.snapshot()).toEqual(before)
  })

  it('需要补号的 v3:盘上原样', async () => {
    const raw = ['---', 'amadeus_page: pg_r', 'amadeus_schema: amadeus.page/3', '---', '', '<!-- a 1 -->', 'A', '', '<!-- a 1 -->', 'B', ''].join('\n')
    const t = await setup({ 'note.md': raw })
    const before = await t.snapshot()
    await t.call(IPC.readPage, 'note.md')
    expect(await t.snapshot()).toEqual(before)
  })
})

describe('IPC.loadPage:旧块缺失不覆盖正文', () => {
  it('v1 块侧车不在了 → note.md 与清单都原样,返回 note.md 的正文', async () => {
    const t = await setup({ 'note.md': v1['note.md'], '.note.amadeus.json': v1['.note.amadeus.json'] })
    const before = await t.snapshot()
    const page = await t.call(IPC.loadPage, 'note.md')
    expect(text(page)).toContain('投影里的正文')
    expect(await t.snapshot()).toEqual(before)
  })

  it('读全了照旧迁移落盘、删旧侧车', async () => {
    const t = await setup(v1)
    await t.call(IPC.loadPage, 'note.md')
    const after = await t.snapshot()
    expect(Object.keys(after)).toEqual(['note.md'])
    expect(after['note.md']).toContain('amadeus_schema: amadeus.page/3')
    expect(after['note.md']).toContain('侧车里的正文')
  })

  it('v2 读全了:真盘上迁移落盘、整个旧目录清掉', async () => {
    const t = await setup({
      'note.md': '![[note.amadeus/b_aa.block.md]]\n',
      'note.amadeus/index.json': JSON.stringify({ ownerId: 'pg_2', blocks: { b_aa: {} } }),
      'note.amadeus/b_aa.block.md': '目录里的正文',
    })
    await t.call(IPC.loadPage, 'note.md')
    const after = await t.snapshot()
    expect(Object.keys(after)).toEqual(['note.md'])
    expect(after['note.md']).toContain('目录里的正文')
    await expect(fs.stat(path.join(t.root, 'note.amadeus'))).rejects.toThrow()
  })

  it('等同篇锁期间切了库 → 这次打开只碰发起时的库,不迁移新库里的同名笔记(Codex 评审 P1)', async () => {
    const t = await setup(v1)
    const otherRoot = await makeVault({ ...v1, '.note.b_aa.md': '另一个库的正文' })
    let release!: () => void
    const held = withTextWriteLock(path.join(t.root, 'note.md'), () => new Promise<void>((r) => { release = r }))
    const pending = t.call(IPC.loadPage, 'note.md')
    await new Promise((r) => setTimeout(r, 20))
    t.vault.setRoot(otherRoot)
    release()
    await held
    const page = await pending
    expect(text(page)).toBe('侧车里的正文')
    expect(await fs.readFile(path.join(otherRoot, '.note.b_aa.md'), 'utf8')).toBe('另一个库的正文')
    expect(await fs.readFile(path.join(otherRoot, 'note.md'), 'utf8')).toBe(v1['note.md'])
  })
})

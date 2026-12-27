// 手机本地库:独立视图和重读传 pagePath = ref = 已解析的路径,只认这一个文件,不被别处的同名文件顶替(与桌面 vaultManager、云桥同一条规矩)。
// 打开、重读、改名时页面已不在:报错,不建空白页(与桌面、云桥的打开和重读一致)。
// fsAdapter 换成内存替身。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AmadeusApi } from '@amadeus-shared/ipc'

const files = new Map<string, string>()
const writeFile = vi.fn(async (abs: string, text: string) => { files.set(abs, text) })
const listed: string[] = [] // 每次带类型读目录的路径,数遍历次数用
const unreadable = new Set<string>()
/** 这条路径本身是文件就是它,是文件夹就是其下全部文件。 */
const under = (abs: string): string[] => [...files.keys()].filter((f) => f === abs || f.startsWith(`${abs}/`))

vi.mock('path-browserify', async () => {
  const p = await import('node:path')
  return { default: p.posix }
})
vi.mock('../../../../mobile/src/amadeus/fsAdapter', () => ({
  fs: {
    writeFile,
    async readFile(abs: string) {
      const text = files.get(abs)
      if (text === undefined) throw new Error('File does not exist')
      return text
    },
    async mkdir() {},
    async webUrl() { return '' },
    async stat(abs: string) {
      if (!files.has(abs)) throw new Error('File does not exist')
      return { isDirectory: () => false, size: files.get(abs)!.length, mtimeMs: 1 }
    },
    async rm(abs: string) { for (const f of under(abs)) files.delete(f) },
    async rename(from: string, to: string) {
      const moved = under(from)
      if (!moved.length) throw new Error('File does not exist')
      for (const f of moved) {
        const text = files.get(f)!
        files.delete(f)
        files.set(to + f.slice(from.length), text)
      }
    },
    async access(abs: string) { if (!under(abs).length) throw new Error('File does not exist') },
    async readdir(abs: string, opts?: { withFileTypes: boolean }) {
      if (opts?.withFileTypes) listed.push(abs)
      if (unreadable.has(abs)) throw new Error('Permission denied')
      const pre = `${abs}/`
      const names = new Set([...files.keys()].filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length).split('/')[0]))
      if (!opts?.withFileTypes) return [...names]
      return [...names].map((name) => ({ name, isFile: () => files.has(pre + name), isDirectory: () => !files.has(pre + name) }))
    },
  },
}))

// 经变量路径动态引:不把手机端源码(path-browserify 无类型声明)拉进桌面的 tsc 程序(同 mobileVaultStat.test.ts)
const MOBILE_VAULT = '../../../../mobile/src/amadeus/vaultManager'
const { VaultManager } = (await import(/* @vite-ignore */ MOBILE_VAULT)) as {
  VaultManager: new (pluginExts?: () => string[]) => {
    setRoot(p: string): void
    resolveAttachment(page: string, ref: string): Promise<string | null>
    listPages(): Promise<string[]>
    listFiles(): Promise<string[]>
    listFolders(): Promise<string[]>
  }
}
const MOBILE_BRIDGE = '../../../../mobile/src/amadeus/mobileAmadeusBridge'
const { createMobileAmadeusBridge } = (await import(/* @vite-ignore */ MOBILE_BRIDGE)) as { createMobileAmadeusBridge(): AmadeusApi }

const abs = (rel: string): string => `/vault/${rel}`
const put = (rel: string): void => { files.set(abs(rel), '') }
const open = (): InstanceType<typeof VaultManager> => { const v = new VaultManager(); v.setRoot('/vault'); return v }

beforeEach(() => {
  files.clear()
  listed.length = 0
  unreadable.clear()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() })
  vi.stubGlobal('window', { dispatchEvent: vi.fn(), addEventListener: vi.fn() })
})
afterEach(() => vi.unstubAllGlobals())

it.each([
  ['A/data.db', 'A/A/data.db'],
  ['A/board.excalidraw.md', 'A/A/board.excalidraw.md'],
  ['data.db', 'A/data.db'],
  ['A/50%25.db', 'A/50%.db'],
])('%s 与 %s 并存时读到自己', async (exact, other) => {
  put(other)
  put(exact)
  expect(await open().resolveAttachment(exact, exact)).toBe(abs(exact))
})

it.each(['data.db', 'A/data.db'])('%s 不在时不落到别处的同名文件', async (p) => {
  put('A/A/data.db')
  expect(await open().resolveAttachment(p, p)).toBe(abs(p))
})

it('越界的路径仍被拒绝', async () => {
  expect(await open().resolveAttachment('../data.db', '../data.db')).toBeNull()
})

it('笔记里的引用照旧:带目录的先找页面旁边,裸文件名全库找', async () => {
  put('A/data.db')
  put('A/A/data.db')
  put('B/only.db')
  expect(await open().resolveAttachment('A/note.md', 'A/data.db')).toBe(abs('A/A/data.db'))
  expect(await open().resolveAttachment('note.md', 'only.db')).toBe(abs('B/only.db'))
})

it.each(['loadPage', 'reconcilePage', 'renamePage'] as const)('%s 读不到已删除的页面时报错，不建空白页也不记成上次打开', async (method) => {
  const bridge = createMobileAmadeusBridge()
  const path = 'Notes/Page.md'
  const { manifest } = await bridge.newPage(path)
  expect((await bridge.loadPage(path)).manifest.id).toBe(manifest.id)
  await bridge.deletePage(path)
  expect(files.size).toBe(0)
  vi.mocked(localStorage.setItem).mockClear()
  writeFile.mockClear()
  const read = method === 'loadPage' ? bridge.loadPage(path)
    : method === 'reconcilePage' ? bridge.reconcilePage(path, manifest, {})
    : bridge.renamePage(path, 'Page', manifest, {})
  await expect(read).rejects.toThrow('Note not found')
  expect(writeFile).not.toHaveBeenCalled()
  expect(localStorage.setItem).not.toHaveBeenCalled()
  expect(files.size).toBe(0)
})

it('页面还在时，换名后返回新路径上的正文', async () => {
  const bridge = createMobileAmadeusBridge()
  const { manifest } = await bridge.newPage('Notes/Page.md')
  const renamed = await bridge.renamePage('Notes/Page.md', 'Next', manifest, {})
  expect(renamed.newPath).toBe('Notes/Next.md')
  expect(renamed.page.manifest.id).toBe(manifest.id)
  expect([...files.keys()]).toEqual([abs('Notes/Next.md')])
})

// ---- 刷新要的三份清单共用一次目录遍历 ----
const refresh = (from: Pick<AmadeusApi, 'listPages' | 'listFolders' | 'listFiles'>) =>
  Promise.all([from.listPages(), from.listFolders(), from.listFiles()])

it('一次刷新里每个目录只读一次，下一次刷新重新读；三份清单各自排序、分类不变', async () => {
  for (const p of ['b.md', 'B/z.md', 'B/a.db', 'A/C/x.deck.md', 'A/C/n.md', 'A/draw.excalidraw.md', '.trash/gone.md', 'node_modules/m.md']) put(p)
  const v = new VaultManager(() => ['.deck.md'])
  v.setRoot('/vault')
  const lists = [
    ['A/C/n.md', 'B/z.md', 'b.md'],
    ['A', 'A/C', 'B'],
    ['A/C/x.deck.md', 'A/draw.excalidraw.md', 'B/a.db'],
  ]
  expect(await refresh(v)).toEqual(lists)
  expect([...listed].sort()).toEqual(['/vault', abs('A'), abs('A/C'), abs('B')])
  put('New/late.md')
  expect((await refresh(v))[0]).toEqual(['A/C/n.md', 'B/z.md', 'New/late.md', 'b.md'])
  expect(listed.filter((d) => d === '/vault')).toHaveLength(2)
})

it('经手机桥刷新同样只走一遍', async () => {
  put('A/n.md')
  const bridge = createMobileAmadeusBridge()
  await bridge.openVault()
  listed.length = 0
  expect(await refresh(bridge)).toEqual([['A/n.md'], ['A'], []])
  expect(listed).toEqual(['/vault', abs('A')])
})

it('读不了的目录自己还在文件夹清单里，里面的内容三份清单都不列', async () => {
  for (const p of ['A/n.md', 'A/f.db', 'A/Sub/n.md', 'B/n.md']) put(p)
  unreadable.add(abs('A'))
  expect(await refresh(open())).toEqual([['B/n.md'], ['A', 'B'], []])
  unreadable.add('/vault')
  expect(await refresh(open())).toEqual([[], [], []])
})

it('共用一次遍历的两个调用方拿到各自的数组', async () => {
  put('A/n.md')
  const v = open()
  const [one, two] = await Promise.all([v.listFolders(), v.listFolders()])
  one.push('changed')
  expect(two).toEqual(['A'])
})

it.each<[string, (b: AmadeusApi) => Promise<unknown>, string[], string[]]>([
  ['renamePageFile', (b) => b.renamePageFile('Work/a.md', 'b'), ['Work/b.md'], ['Work']],
  ['movePage', (b) => b.movePage('Work/a.md', ''), ['a.md'], []],
  ['renameFolder', (b) => b.renameFolder('Work', 'Next'), ['Next/a.md'], ['Next']],
  ['moveFolder', (b) => b.moveFolder('Work', 'Into'), ['Into/Work/a.md'], ['Into', 'Into/Work']],
  ['deletePage', (b) => b.deletePage('Work/a.md'), [], []],
  ['deleteFolder', (b) => b.deleteFolder('Work'), [], []],
  ['trashEntry', (b) => b.trashEntry!('Work'), [], []],
  ['restoreTrash', async (b) => { await b.trashEntry!('Work/a.md'); await b.restoreTrash!('a.md') }, ['Work/a.md'], ['Work']],
])('%s 完成后要的清单不会用上操作之前发起的遍历', async (_name, operate, pages, folders) => {
  put('Work/a.md')
  const bridge = createMobileAmadeusBridge()
  await bridge.openVault()
  const before = refresh(bridge) // 不等它:操作期间这次遍历还没完
  const after = operate(bridge).then(() => { listed.length = 0; return refresh(bridge) })
  await before
  const [p, f] = await after
  expect(p).toEqual(pages)
  expect(f).toEqual(folders)
  expect(listed.filter((d) => d === '/vault')).toHaveLength(1)
})

it('操作前的遍历还没走完时，操作后的清单照样另走一遍', async () => {
  put('Work/a.md')
  const v = open()
  const stale = v.listPages()
  const readBefore = listed.length
  await Promise.resolve() // 操作完成至少要过一轮微任务
  files.delete(abs('Work/a.md'))
  put('Next/a.md')
  expect(await v.listPages()).toEqual(['Next/a.md'])
  expect(listed.length).toBeGreaterThan(readBefore)
  await stale
})

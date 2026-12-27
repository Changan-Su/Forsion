// 手机本地库:独立视图和重读传 pagePath = ref = 已解析的路径,只认这一个文件,不被别处的同名文件顶替(与桌面 vaultManager、云桥同一条规矩)。
// 打开、重读、改名时页面已不在:报错,不建空白页(与桌面、云桥的打开和重读一致)。
// fsAdapter 换成内存替身。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AmadeusApi } from '@amadeus-shared/ipc'

const files = new Map<string, string>()
const writeFile = vi.fn(async (abs: string, text: string) => { files.set(abs, text) })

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
    async rm(abs: string) { files.delete(abs) },
    async rename(from: string, to: string) {
      const text = files.get(from)
      if (text === undefined) throw new Error('File does not exist')
      files.delete(from)
      files.set(to, text)
    },
    async access(abs: string) { if (!files.has(abs)) throw new Error('File does not exist') },
    async readdir(abs: string, opts?: { withFileTypes: boolean }) {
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
  VaultManager: new () => { setRoot(p: string): void; resolveAttachment(page: string, ref: string): Promise<string | null> }
}
const MOBILE_BRIDGE = '../../../../mobile/src/amadeus/mobileAmadeusBridge'
const { createMobileAmadeusBridge } = (await import(/* @vite-ignore */ MOBILE_BRIDGE)) as { createMobileAmadeusBridge(): AmadeusApi }

const abs = (rel: string): string => `/vault/${rel}`
const put = (rel: string): void => { files.set(abs(rel), '') }
const open = (): InstanceType<typeof VaultManager> => { const v = new VaultManager(); v.setRoot('/vault'); return v }

beforeEach(() => {
  files.clear()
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

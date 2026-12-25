// 手机本地库:独立视图和重读传 pagePath = ref = 已解析的路径,只认这一个文件,不被别处的同名文件顶替(与桌面 vaultManager、云桥同一条规矩)。
// fsAdapter 换成内存替身。
import { beforeEach, expect, it, vi } from 'vitest'

const files = new Set<string>()

vi.mock('path-browserify', async () => {
  const p = await import('node:path')
  return { default: p.posix }
})
vi.mock('../../../../mobile/src/amadeus/fsAdapter', () => ({
  fs: {
    async access(abs: string) { if (!files.has(abs)) throw new Error('File does not exist') },
    async readdir(abs: string) {
      const pre = `${abs}/`
      const names = new Set([...files].filter((f) => f.startsWith(pre)).map((f) => f.slice(pre.length).split('/')[0]))
      return [...names].map((name) => ({ name, isFile: () => files.has(pre + name), isDirectory: () => !files.has(pre + name) }))
    },
  },
}))

// 经变量路径动态引:不把手机端源码(path-browserify 无类型声明)拉进桌面的 tsc 程序(同 mobileVaultStat.test.ts)
const MOBILE_VAULT = '../../../../mobile/src/amadeus/vaultManager'
const { VaultManager } = (await import(/* @vite-ignore */ MOBILE_VAULT)) as {
  VaultManager: new () => { setRoot(p: string): void; resolveAttachment(page: string, ref: string): Promise<string | null> }
}

const abs = (rel: string): string => `/vault/${rel}`
const put = (rel: string): void => { files.add(abs(rel)) }
const open = (): InstanceType<typeof VaultManager> => { const v = new VaultManager(); v.setRoot('/vault'); return v }

beforeEach(() => files.clear())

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

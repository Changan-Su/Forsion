// 手机端笔记库回收站的自动清理:只删有删除记录且到期的;账本读不出时什么都不删;清理和用户删除同时进行不丢记录。
// fsAdapter 换成 Node 的 fs(临时目录),VaultManager 是真的。Capacitor 那层吞掉删除错误的行为由最后一条模拟。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as nodeFs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TrashPolicy } from '@amadeus-shared/trashPolicy'

vi.mock('path-browserify', async () => ({ default: (await import('node:path')).posix }))
const rm = vi.hoisted(() => ({ fails: false }))
vi.mock('../../../../mobile/src/amadeus/fsAdapter', async () => {
  const { promises } = await import('node:fs')
  return { fs: { ...promises, rm: async (...args: Parameters<typeof promises.rm>) => { if (!rm.fails) await promises.rm(...args) } } }
})

// 经变量路径动态引:不把手机端源码拉进桌面的 tsc 程序(同 mobileVaultStat.test.ts)
const MOBILE_VAULT = '../../../../mobile/src/amadeus/vaultManager'
interface Vault {
  setRoot(p: string): void
  trashEntry(rel: string): Promise<void>
  listTrash(): Promise<Array<{ name: string; original: string }>>
  purgeExpiredTrash(readPolicy: () => TrashPolicy | null, now?: number): Promise<number>
}
const { VaultManager } = (await import(/* @vite-ignore */ MOBILE_VAULT)) as { VaultManager: new () => Vault }

const DAY = 864e5
const LONG_AGO = 1.1e12
let root: string
let vault: Vault
const meta = (): string => path.join(root, '.trash', '.meta.json')
const names = async (): Promise<string[]> => (await vault.listTrash()).map((e) => e.original).sort()
const trash = async (rel: string, days = 0): Promise<void> => {
  await nodeFs.writeFile(path.join(root, rel), rel)
  await vault.trashEntry(rel)
  const all = JSON.parse(await nodeFs.readFile(meta(), 'utf8'))
  all[rel].deletedAt = Date.now() - days * DAY
  await nodeFs.writeFile(meta(), JSON.stringify(all))
}

beforeEach(async () => {
  root = await nodeFs.mkdtemp(path.join(os.tmpdir(), 'mobile-trash-'))
  vault = new VaultManager()
  vault.setRoot(root)
})
afterEach(async () => { rm.fails = false; await nodeFs.rm(root, { recursive: true, force: true }) })

it('removes expired entries only, keeping files without a record', async () => {
  await trash('old.md', 31)
  await trash('recent.md', 29)
  await nodeFs.writeFile(path.join(root, '.trash', 'other-app.md'), 'x')
  expect(await vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO }))).toBe(1)
  expect(await names()).toEqual(['other-app.md', 'recent.md'])
})

it('removes nothing for never, inside the starting period, or with an unreadable ledger', async () => {
  await trash('old.md', 400)
  expect(await vault.purgeExpiredTrash(() => ({ days: 0, since: LONG_AGO }))).toBe(0)
  expect(await vault.purgeExpiredTrash(() => ({ days: 30, since: Date.now() }))).toBe(0)
  await nodeFs.writeFile(meta(), '{oops')
  expect(await vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO }))).toBe(0)
  expect(await nodeFs.readFile(meta(), 'utf8')).toBe('{oops')
  expect(await names()).toEqual(['old.md'])
})

it('a later file with the name of a missing record is not removed early', async () => {
  await trash('old.md', 400)
  await nodeFs.rm(path.join(root, '.trash', 'old.md'))
  await vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO }))
  await nodeFs.writeFile(path.join(root, '.trash', 'old.md'), 'new')
  expect(await vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO }))).toBe(0)
})

it('deleting a note while cleanup runs keeps its record', async () => {
  await trash('old.md', 400)
  await nodeFs.writeFile(path.join(root, 'now.md'), 'now')
  await Promise.all([vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO })), vault.trashEntry('now.md')])
  expect(Object.keys(JSON.parse(await nodeFs.readFile(meta(), 'utf8')))).toEqual(['now.md'])
})

it('a new deletion does not reuse a name that still has a record', async () => {
  await trash('old.md', 400)
  await nodeFs.rm(path.join(root, '.trash', 'old.md'))
  await nodeFs.writeFile(path.join(root, 'old.md'), 'new')
  await vault.trashEntry('old.md')
  await vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO }))
  expect(await names()).toEqual(['old.md'])
})

it('keeps the record when a delete fails silently', async () => {
  await trash('old.md', 400)
  rm.fails = true
  expect(await vault.purgeExpiredTrash(() => ({ days: 30, since: LONG_AGO }))).toBe(0)
  expect(Object.keys(JSON.parse(await nodeFs.readFile(meta(), 'utf8')))).toEqual(['old.md'])
})

it('a ledger cut off mid-write is read from its backup', async () => {
  await trash('a.md')
  await nodeFs.writeFile(path.join(root, 'b.md'), 'b')
  await vault.trashEntry('b.md')
  await nodeFs.writeFile(meta(), '{"a.md": {"orig')
  expect(await names()).toEqual(['a.md', 'b.md'])
  await nodeFs.writeFile(path.join(root, 'c.md'), 'c')
  await vault.trashEntry('c.md')
  expect(Object.keys(JSON.parse(await nodeFs.readFile(meta(), 'utf8'))).sort()).toEqual(['a.md', 'b.md', 'c.md'])
})

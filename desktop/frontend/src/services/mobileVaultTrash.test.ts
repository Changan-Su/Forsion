// 手机端笔记库回收站的自动清理:只删有删除记录且到期的;账本读不出时什么都不删;清理和用户删除同时进行不丢记录。
// fsAdapter 换成真磁盘(临时目录),VaultManager 是真的。
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as nodeFs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TrashPolicy } from '@amadeus-shared/trashPolicy'

vi.mock('path-browserify', async () => ({ default: (await import('node:path')).posix }))
vi.mock('../../../../mobile/src/amadeus/fsAdapter', async () => ({ fs: (await import('node:fs')).promises }))

// 经变量路径动态引:不把手机端源码拉进桌面的 tsc 程序(同 mobileVaultStat.test.ts)
const MOBILE_VAULT = '../../../../mobile/src/amadeus/vaultManager'
interface Vault {
  setRoot(p: string): void
  trashEntry(rel: string): Promise<void>
  listTrash(): Promise<Array<{ name: string; original: string }>>
  purgeExpiredTrash(policy: TrashPolicy, now?: number): Promise<number>
}
const { VaultManager } = (await import(/* @vite-ignore */ MOBILE_VAULT)) as { VaultManager: new () => Vault }

const DAY = 864e5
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
afterEach(() => nodeFs.rm(root, { recursive: true, force: true }))

it('removes expired entries only, keeping files without a record', async () => {
  await trash('old.md', 31)
  await trash('recent.md', 29)
  await nodeFs.writeFile(path.join(root, '.trash', 'other-app.md'), 'x')
  expect(await vault.purgeExpiredTrash({ days: 30, since: 1 })).toBe(1)
  expect(await names()).toEqual(['other-app.md', 'recent.md'])
})

it('removes nothing for never, inside the starting period, or with an unreadable ledger', async () => {
  await trash('old.md', 400)
  expect(await vault.purgeExpiredTrash({ days: 0, since: 1 })).toBe(0)
  expect(await vault.purgeExpiredTrash({ days: 30, since: Date.now() })).toBe(0)
  await nodeFs.writeFile(meta(), '{oops')
  expect(await vault.purgeExpiredTrash({ days: 30, since: 1 })).toBe(0)
  expect(await nodeFs.readFile(meta(), 'utf8')).toBe('{oops')
  expect(await names()).toEqual(['old.md'])
})

it('a later file with the name of a missing record is not removed early', async () => {
  await trash('old.md', 400)
  await nodeFs.rm(path.join(root, '.trash', 'old.md'))
  await vault.purgeExpiredTrash({ days: 30, since: 1 })
  await nodeFs.writeFile(path.join(root, '.trash', 'old.md'), 'new')
  expect(await vault.purgeExpiredTrash({ days: 30, since: 1 })).toBe(0)
})

it('deleting a note while cleanup runs keeps its record', async () => {
  await trash('old.md', 400)
  await nodeFs.writeFile(path.join(root, 'now.md'), 'now')
  await Promise.all([vault.purgeExpiredTrash({ days: 30, since: 1 }), vault.trashEntry('now.md')])
  expect(Object.keys(JSON.parse(await nodeFs.readFile(meta(), 'utf8')))).toEqual(['now.md'])
})

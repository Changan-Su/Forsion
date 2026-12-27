import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_TRASH_DAYS } from '@amadeus-shared/trashPolicy'
import { VaultManager } from './fs/vaultManager'

const env = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => env.root } }))
vi.mock('../forsionHome', () => ({ isDevMode: () => false, forsionHomeDir: () => env.root, defaultWorkspaceDir: () => env.root }))

const DAY = 864e5
const LONG_AGO = 1.1e12
let root: string
let vault: VaultManager
const metaFile = (): string => path.join(root, '.trash', '.meta.json')
const configFile = (): string => path.join(env.root, 'amadeus-trash.json')
const has = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false)
/** 把一条记录的删除时间改成 n 天前。 */
const age = async (original: string, days: number): Promise<string> => {
  const meta = JSON.parse(await fs.readFile(metaFile(), 'utf8'))
  const name = Object.keys(meta).find((k) => meta[k].original === original)!
  meta[name].deletedAt = Date.now() - days * DAY
  await fs.writeFile(metaFile(), JSON.stringify(meta))
  return name
}
const trash = async (rel: string, days: number): Promise<string> => {
  await vault.writeTextFile(rel, rel)
  await vault.trashEntry(rel)
  return age(rel, days)
}
const names = async (): Promise<string[]> => (await vault.listTrash()).map((e) => e.original).sort()

beforeEach(async () => {
  vi.resetModules()
  env.root = await fs.mkdtemp(path.join(os.tmpdir(), 'trash-janitor-'))
  root = path.join(env.root, 'notes')
  await fs.mkdir(root)
  vault = new VaultManager()
  vault.setRoot(root)
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(env.root, { recursive: true, force: true }) })

const janitor = async (eligible = true) => {
  const { createTrashJanitor } = await import('./trashJanitor')
  const onRemoved = vi.fn()
  const purge = vi.spyOn(vault, 'purgeExpiredTrash')
  const j = createTrashJanitor({ vault, eligible: () => eligible, track: () => {}, onRemoved })
  return { ...j, onRemoved, purge }
}
const setConfig = (value: unknown): Promise<void> => fs.writeFile(configFile(), typeof value === 'string' ? value : JSON.stringify(value))

it('removes expired entries only, keeping recent ones and files the ledger never recorded', async () => {
  await trash('old.md', 31)
  await trash('recent.md', 29)
  await fs.writeFile(path.join(root, '.trash', 'from-obsidian.md'), 'x')
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), root)).toBe(1)
  expect(await names()).toEqual(['from-obsidian.md', 'recent.md'])
})

it('counts entries deleted before cleanup started from the start time', async () => {
  await trash('ancient.md', 400)
  const since = Date.now()
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since }), root, since + 29 * DAY)).toBe(0)
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since }), root, since + 30 * DAY)).toBe(1)
})

it('removes nothing when set to never, when the vault changed, or when the ledger is unreadable', async () => {
  const name = await trash('old.md', 400)
  expect(await vault.purgeExpiredTrash(async () => ({ days: 0, since: LONG_AGO }), root)).toBe(0)
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), path.join(env.root, 'other'))).toBe(0)
  await fs.writeFile(metaFile(), '{oops')
  await expect(vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), root)).rejects.toThrow()
  expect(await has(path.join(root, '.trash', name))).toBe(true)
  expect(await fs.readFile(metaFile(), 'utf8')).toBe('{oops')
})

it('forgets records whose file is gone, so a later file with the same name is not removed early', async () => {
  const name = await trash('old.md', 400)
  await fs.rm(path.join(root, '.trash', name))
  await vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), root)
  await fs.writeFile(path.join(root, '.trash', name), 'new')
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), root)).toBe(0)
  expect(await has(path.join(root, '.trash', name))).toBe(true)
})

it.skipIf(process.platform === 'win32')('does not follow a .trash that is a symbolic link', async () => {
  const name = await trash('old.md', 400)
  const elsewhere = path.join(env.root, 'elsewhere')
  await fs.rename(path.join(root, '.trash'), elsewhere)
  await fs.symlink(elsewhere, path.join(root, '.trash'))
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), root)).toBe(0)
  expect(await has(path.join(elsewhere, name))).toBe(true)
})

it('starts at the default, does not clear a backlog on the first run, and keeps the start time', async () => {
  await trash('ancient.md', 400)
  const j = await janitor()
  expect((await j.policy())?.days).toBe(DEFAULT_TRASH_DAYS)
  expect(await has(configFile())).toBe(false) // 只看设置不开始计时
  await j.sweep()
  expect(j.purge).toHaveBeenCalledTimes(1)
  const first = await j.policy()
  expect(await names()).toEqual(['ancient.md'])
  expect(j.onRemoved).not.toHaveBeenCalled()
  expect((await j.policy())?.since).toBe(first?.since)
})

it('removes expired entries on open and tells the windows', async () => {
  await setConfig({ since: { [root]: LONG_AGO } })
  await trash('old.md', 31)
  const j = await janitor()
  await j.sweep()
  expect(j.onRemoved).toHaveBeenCalledTimes(1)
  expect(await names()).toEqual([])
})

it('a saved choice survives a restart and opening another vault', async () => {
  const j = await janitor()
  await j.setDays(0)
  vault.setRoot(path.join(env.root, 'second'))
  await j.policy()
  expect((await (await janitor()).policy())?.days).toBe(0)
  await expect(j.setDays(1)).rejects.toThrow()
})

it.each([['unreadable settings', '{oops'], ['an unknown choice', { days: 'soon' }]])('skips cleanup with %s', async (_label, config) => {
  await setConfig(typeof config === 'string' ? config : config)
  await trash('old.md', 400)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const j = await janitor()
  const before = await fs.readFile(configFile(), 'utf8')
  await j.sweep()
  expect(j.purge).not.toHaveBeenCalled()
  expect(await names()).toEqual(['old.md'])
  expect(await fs.readFile(configFile(), 'utf8')).toBe(before)
})

it('switching back from never starts the clock again', async () => {
  await setConfig({ days: 0, since: { [root]: LONG_AGO } })
  await trash('old.md', 400)
  const j = await janitor()
  await j.setDays(7)
  await j.sweep()
  expect(await names()).toEqual(['old.md'])
})

it('a switch to never while cleanup waits its turn is honoured', async () => {
  await setConfig({ since: { [root]: LONG_AGO } })
  await trash('old.md', 400)
  const j = await janitor()
  const real = j.purge.getMockImplementation() ?? VaultManager.prototype.purgeExpiredTrash
  j.purge.mockImplementation(async (...args) => { await j.setDays(0); return real.apply(vault, args) })
  await j.sweep()
  expect(await names()).toEqual(['old.md'])
})

it('keeps ledger records it does not recognise and ignores timestamps in seconds', async () => {
  const name = await trash('old.md', 1)
  const ledger = { version: 2, entries: { x: 1 }, [name]: { original: 'old.md', deletedAt: 1700000000 } }
  await fs.writeFile(metaFile(), JSON.stringify(ledger))
  expect(await vault.purgeExpiredTrash(async () => ({ days: 30, since: LONG_AGO }), root)).toBe(0)
  expect(JSON.parse(await fs.readFile(metaFile(), 'utf8'))).toEqual(ledger)
})

it('leaves cloud mirrors alone', async () => {
  const j = await janitor(false)
  expect(await j.policy()).toBeNull()
  expect(await j.setDays(7)).toBeNull()
  await j.sweep()
  expect(j.purge).not.toHaveBeenCalled()
})

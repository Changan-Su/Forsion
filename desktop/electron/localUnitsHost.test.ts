import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { mutateLocalUnitRegistry, writeLocalUnitMarker } from './localUnits'
import { recordOrgMembership } from './orgLock'
import { createLocalUnitsHost } from './localUnitsHost'
import { markOwnerExited, markOwnerRunning } from './ownerRun'
import type { LocalUnitsSnapshot } from '../shared/localUnits'
import type { SwitchOutcome, UnitSwitch } from './unitSwitch'

const mock = vi.hoisted(() => {
  const resized = {}
  const resize = vi.fn(() => resized)
  return {
    handlers: new Map<string, (...args: unknown[]) => unknown>(), resized, resize,
    decode: vi.fn(() => ({ isEmpty: () => false, resize })),
  }
})
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { on: vi.fn(), off: vi.fn(), getPreferredSystemLanguages: () => ['en'] },
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => mock.handlers.set(name, fn) },
  nativeImage: { createFromBuffer: mock.decode },
}))

it('applies only the current marker glyph from the trusted Windows Unit main window', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'local-unit-icon-'))
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const marker = { schema: 1 as const, id: '00000000-0000-4000-8000-000000000001', name: 'Unit', icon: '🚀', channel: 'dev' as const, createdAt: 0 }
  const win = {} as BrowserWindow
  const sender = {}
  const setTaskbarIcon = vi.fn()
  const host = createLocalUnitsHost({
    registryFile: join(dir, 'registry.json'), channel: 'dev', self: { id: marker.id, dir },
    defaultParent: dir, home: dir, guard: { strict: [], cover: [] },
    isMainSender: (event) => event.sender === sender, mainWindow: () => win, setTaskbarIcon,
    showMainWindow: () => {}, spawnInstance: () => false,
    addToDesktop: async () => ({ ok: false, code: 'unpackaged' }), log: () => {},
  })
  try {
    writeLocalUnitMarker(dir, marker)
    const apply = mock.handlers.get('localUnits:setTaskbarIcon')!
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII='
    const oversized = Buffer.from(png.split(',')[1], 'base64')
    oversized.writeUInt32BE(1025, 16)
    oversized.writeUInt32BE(1025, 20)
    expect(apply({ sender: {} }, marker.icon, png)).toBe(false)
    expect(apply({ sender }, marker.icon, 'not a PNG')).toBe(false)
    expect(apply({ sender }, marker.icon, 'data:image/png;base64,' + oversized.toString('base64'))).toBe(false)
    expect(mock.decode).not.toHaveBeenCalled()
    expect(apply({ sender }, marker.icon, png)).toBe(true)
    expect(mock.resize).toHaveBeenCalledWith({ width: 256, height: 256, quality: 'best' })
    expect(setTaskbarIcon).toHaveBeenCalledWith(win, mock.resized)
    mock.resize.mockImplementationOnce(() => {
      writeLocalUnitMarker(dir, { ...marker, icon: '' })
      return mock.resized
    })
    expect(apply({ sender }, marker.icon, png)).toBe(false)
    expect(apply({ sender }, '', png)).toBe(true)
    expect(setTaskbarIcon).toHaveBeenCalledTimes(2)
  } finally {
    host.dispose()
    Object.defineProperty(process, 'platform', { value: platform })
    await rm(dir, { recursive: true, force: true })
  }
})

it('shows a locked organization Unit as locked and opens its lock window instead of switching', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'local-unit-lock-')))
  const unitDir = join(dir, 'unit')
  await mkdir(unitDir)
  await mkdir(join(dir, 'ud'))
  const registryFile = join(dir, 'ud', 'local-units.json')
  const id = '00000000-0000-4000-8000-000000000002'
  const org = { id: 'org-1', accountId: 'acc' }
  const target = { registryFile, unitId: id, org }
  writeLocalUnitMarker(unitDir, { schema: 2, id, name: 'Example Org', icon: '', channel: 'dev', createdAt: 0, org })
  await mutateLocalUnitRegistry(registryFile, () => ({ next: { schema: 1, units: [{ id, path: unitDir, addedAt: 0 }] }, result: null }))
  const sender = {}
  const spawnInstance = vi.fn(() => true)
  const switchTo = vi.fn(async (): Promise<SwitchOutcome> => ({ ok: true }))
  const recheckOrgs = vi.fn(async () => {})
  const host = createLocalUnitsHost({
    registryFile, channel: 'dev', self: null, defaultParent: dir, home: dir, guard: { strict: [], cover: [] },
    isMainSender: (event) => event.sender === sender, mainWindow: () => null, showMainWindow: () => {}, spawnInstance,
    addToDesktop: async () => ({ ok: false, code: 'unpackaged' }), log: () => {}, recheckOrgs,
    unitSwitch: { switchTo } as unknown as UnitSwitch, unread: () => 3, backgroundFailed: () => true,
  })
  const list = () => (mock.handlers.get('localUnits:list')!({ sender }) as LocalUnitsSnapshot).units[0]
  const go = () => mock.handlers.get('localUnits:switchTo')!({ sender }, id, null)
  try {
    expect(list()).toMatchObject({ unread: 3, backgroundFailed: true })
    await recordOrgMembership(target, false, Date.now())
    expect(list()).toMatchObject({ locked: 'removed', state: 'stopped' })
    expect(list()).not.toHaveProperty('unread')
    expect(list()).not.toHaveProperty('backgroundFailed')
    expect(host.orgUnits()).toMatchObject([{ id, locked: 'removed' }])
    expect(await go()).toEqual({ ok: true })
    expect(spawnInstance).toHaveBeenCalledWith({ unitId: id })
    expect(switchTo).not.toHaveBeenCalled()
    // Rejoined: the check on click unlocks it, and the window switches in place again.
    recheckOrgs.mockImplementationOnce(async () => { await recordOrgMembership(target, true, Date.now() + 1, Date.now() + 1) })
    expect(await go()).toEqual({ ok: true })
    expect(switchTo).toHaveBeenCalledTimes(1)
    expect(spawnInstance).toHaveBeenCalledTimes(1)
    // It found out while starting: the lock window already says why.
    switchTo.mockImplementationOnce(async () => { await recordOrgMembership(target, false, Date.now() + 2, Date.now() + 2); return { ok: false, reason: 'refused' } })
    expect(await go()).toEqual({ ok: true })
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

it('says no while the lock is still being checked: nothing switches, nothing opens, nothing is reported', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'local-unit-stay-')))
  const unitDir = join(dir, 'unit')
  await mkdir(unitDir)
  await mkdir(join(dir, 'ud'))
  const registryFile = join(dir, 'ud', 'local-units.json')
  const id = '00000000-0000-4000-8000-000000000003'
  const org = { id: 'org-1', accountId: 'acc' }
  writeLocalUnitMarker(unitDir, { schema: 2, id, name: 'Example Org', icon: '', channel: 'dev', createdAt: 0, org })
  await mutateLocalUnitRegistry(registryFile, () => ({ next: { schema: 1, units: [{ id, path: unitDir, addedAt: 0 }] }, result: null }))
  await recordOrgMembership({ registryFile, unitId: id, org }, false, Date.now())
  const sender = {}
  const spawnInstance = vi.fn(() => true)
  const unitSwitch = { switchTo: vi.fn(async (): Promise<SwitchOutcome> => ({ ok: false, reason: 'cancelled' })), cancel: vi.fn(), waiting: vi.fn(() => false) }
  let checked = (): void => {}
  const host = createLocalUnitsHost({
    registryFile, channel: 'dev', self: null, defaultParent: dir, home: dir, guard: { strict: [], cover: [] },
    isMainSender: (event) => event.sender === sender, mainWindow: () => null, showMainWindow: () => {}, spawnInstance,
    addToDesktop: async () => ({ ok: false, code: 'unpackaged' }), log: () => {}, recheckOrgs: () => new Promise<void>((r) => { checked = r }),
    unitSwitch: unitSwitch as unknown as UnitSwitch,
  })
  const call = (name: string, ...args: unknown[]) => mock.handlers.get(`localUnits:${name}`)!({ sender }, ...args)
  try {
    const asked = call('switchTo', id, null)
    expect(call('switchWaiting')).toBe(true)
    call('cancelSwitch')
    expect(call('switchWaiting')).toBe(false)
    checked()
    expect(await asked).toEqual({ ok: false, code: 'cancelled' })
    expect(unitSwitch.switchTo).not.toHaveBeenCalled()
    expect(spawnInstance).not.toHaveBeenCalled()
    expect(unitSwitch.cancel).toHaveBeenCalledTimes(1)
    // Rejoined, then said no while the other side was getting ready.
    await recordOrgMembership({ registryFile, unitId: id, org }, true, Date.now() + 1, Date.now() + 1)
    expect(await call('switchTo', id, null)).toEqual({ ok: false, code: 'cancelled' })
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

it('takes the personal side as closed only when its record says so', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'local-unit-owner-')))
  const host = createLocalUnitsHost({
    registryFile: join(dir, 'local-units.json'), channel: 'dev', self: null, defaultParent: dir, home: dir, guard: { strict: [], cover: [] },
    isMainSender: () => true, mainWindow: () => null, showMainWindow: () => {}, spawnInstance: () => true,
    addToDesktop: async () => ({ ok: false, code: 'unpackaged' }), log: () => {},
  })
  try {
    expect(host.stopped('default')).toBe(false)
    markOwnerRunning(dir)
    expect(host.stopped('default')).toBe(false)
    markOwnerExited(dir)
    expect(host.stopped('default')).toBe(true)
  } finally {
    host.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})

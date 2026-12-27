import { mkdtempSync, cpSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { addonFolderDigest } from './addonDigest'
import { applyDeepChange, deepHostWindows, deepPages, installedDeepEvidence } from './addonDeepHost'
import { checkInstalledDeep } from './addonDeepTrial'
import { runTrialEntry } from '../frontend/src/sandbox/deepTrial'
import type { PluginContext } from '../frontend/src/amadeus/plugins/types'

it('resolves the installed fixtures, checks both real entries and refuses store and unknown provenance', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'deep-host-')))
  try {
    const folder = (id: string) => join(home, 'plugins', id)
    const load = (id: string) => {
      cpSync(join('scripts', 'fixtures', id), folder(id), { recursive: true })
      return { ...JSON.parse(readFileSync(join(folder(id), 'manifest.json'), 'utf8')), dir: id }
    }
    const addon = load('shorter-intervals')
    const base = load('review-desk')
    base.code = readFileSync(join(folder(base.id), 'main.js'), 'utf8')
    base.entryHash = addon.deep.target.sha256
    addon.addonDigest = await addonFolderDigest(folder(addon.id))
    const sandbox = { checkInstalledDeep: vi.fn((a: Parameters<typeof checkInstalledDeep>[0], dir: string) =>
      checkInstalledDeep(a, dir, async r => {
        const ctx = { registerCommand() {}, registerView() {} } as unknown as PluginContext
        const values = await runTrialEntry(r.code, r.probe, r.target.selector.name, r.inputs, ctx, Date.now() + 10000)
        return values && { declarationHash: r.declarationHash, side: r.side, values }
      })) }
    const check = () => installedDeepEvidence(home, async () => [base, addon], sandbox, addon.id, base.id)
    const result = await check()
    expect(result).toMatchObject({ ok: true, source: 'local', rows: addon.deep.samples, entry: { original: base.code } })
    expect(result.ok && result.entry?.patched).not.toBe(base.code)
    addon.installedFrom = 'store'
    expect((await check()).ok).toBe(false)
    delete addon.installedFrom
    base.inventoryIncomplete = true
    expect((await check()).ok).toBe(false)
    delete base.inventoryIncomplete
    const records = join(home, '.plugin-installs')
    mkdirSync(records)
    const path = join(records, addon.id + '.json')
    writeFileSync(path, '{')
    expect((await check()).ok).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe('{')
    expect(sandbox.checkInstalledDeep).toHaveBeenCalledOnce()
    expect(readFileSync(join(folder(base.id), 'main.js'), 'utf8')).toBe(base.code)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

const surface = (title?: string, id = '1', running: string | null = null) =>
  ({ running, pages: title ? [{ title, id }] : [] })

it('counts every window and forwards only an unchanged list to the main window once', async () => {
  const main = { id: 1, ask: vi.fn(async (q: unknown) => typeof q === 'string' ? surface('Desk') : true) }
  const settings = { id: 2, ask: vi.fn(async (): Promise<unknown> => surface()) }
  const detached = { id: 3, ask: vi.fn(async () => surface('List')) }
  const windows = () => [main, settings, detached]
  const change = { op: 'enable' as const, addonId: 'sample', baseId: 'review', pages: await deepPages(windows(), 'review') }
  expect(change.pages?.flatMap(w => w.pages.map(p => p.title))).toEqual(['Desk', 'List'])
  expect(await applyDeepChange(windows, main, change)).toBe(true)
  settings.ask.mockResolvedValueOnce(null)
  expect(await applyDeepChange(windows, main, change)).toBe(false)
  detached.ask.mockResolvedValueOnce(surface('New'))
  expect(await applyDeepChange(windows, main, change)).toBe(false)
  detached.ask.mockResolvedValueOnce(surface('List', 'reopened'))
  expect(await applyDeepChange(windows, main, change)).toBe(false)
  const changed = vi.fn(windows).mockReturnValueOnce([main, detached])
  expect(await applyDeepChange(changed, main, change)).toBe(false)
  expect(main.ask.mock.calls.filter(([v]) => v === change)).toHaveLength(1)
  expect(settings.ask).toHaveBeenCalledWith('review')
})

it('includes automatic Mini in the trusted host list and checks its running change and pages', async () => {
  const main = { id: 1, isDestroyed: () => false, ask: vi.fn(async (q: unknown) => typeof q === 'string' ? surface() : true) }
  const autoMini = { id: 2, isDestroyed: () => false, ask: vi.fn(async () => surface('Draft', '2', 'sample')) }
  const windows = () => deepHostWindows({ main, mini: [], autoMini, detached: [], floating: [], pip: null })
  expect(windows()).toContain(autoMini)
  const change = { op: 'disable' as const, addonId: 'sample', baseId: 'review', pages: null }
  expect(await applyDeepChange(windows, main, change)).toBe(false)
  const pages = await deepPages(windows(), 'review')
  expect(pages?.[1].pages[0].title).toBe('Draft')
  expect(await applyDeepChange(windows, main, { ...change, pages })).toBe(true)
  autoMini.ask.mockResolvedValueOnce(surface())
  expect(await applyDeepChange(windows, main, change)).toBe(true)
  expect(await applyDeepChange(windows, main, { ...change, op: 'enable' })).toBe(false)
})

it('relays only unsaved stops to the settings window that requested them', async () => {
  const ask = vi.fn(async (request: unknown) => typeof request === 'string' ? surface() : 'local')
  const main = { id: 1, ask }
  const settings = { id: 2, ask: vi.fn(async (request: unknown) => typeof request === 'string' ? surface() : 'local') }
  const windows = () => [main, settings]
  const change = { op: 'disable' as const, addonId: 'sample', baseId: 'review', pages: await deepPages(windows(), 'review') }
  expect(await applyDeepChange(windows, main, change, settings)).toBe(true)
  expect(settings.ask).toHaveBeenCalledWith({ op: 'stop-local', change })
  expect(await applyDeepChange(windows, main, { ...change, op: 'enable' }, settings)).toBe(false)
  expect(settings.ask.mock.calls.filter(([req]) => typeof req !== 'string')).toHaveLength(1)
})

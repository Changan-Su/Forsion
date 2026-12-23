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

it('requires a current review for the installed archive and the exact store parent', async () => {
  const { createHash, randomUUID } = await import('node:crypto')
  const { deepDeclarationJson } = await import('../shared/addonDeep')
  const { storeDeepReceipt } = await import('./marketDeepApproval')
  const { writePluginInstallRecord, invalidateStoreDeep } = await import('./pluginInstallRecord')
  const { default: JSZip } = await import('jszip')
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'store-deep-')))
  try {
    const itemId = randomUUID(), parentId = randomUUID()
    const folder = (id: string) => join(home, 'plugins', id)
    const load = (packageId: string, uuid: string) => {
      const id = 'market-' + uuid
      cpSync(join('scripts', 'fixtures', packageId), folder(id), { recursive: true })
      return { ...JSON.parse(readFileSync(join(folder(id), 'manifest.json'), 'utf8')), id, packageId, dir: id, installedFrom: 'store' }
    }
    const a = load('shorter-intervals', itemId), b = load('review-desk', parentId)
    b.code = readFileSync(join(folder(b.id), 'main.js'), 'utf8')
    b.entryHash = a.deep.target.sha256
    a.addonDigest = await addonFolderDigest(folder(a.id))
    const body = readFileSync(join(folder(a.id), 'manifest.json'))
    const manifest = JSON.parse(body.toString())
    const zip = await new JSZip().file('manifest.json', body).generateAsync({ type: 'nodebuffer' })
    const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
    const proof = { parentId, targetId: b.packageId, targetVersion: b.version, addonVersion: a.version,
      packageSha256: sha(zip), packageDigest: a.addonDigest, deepSha256: sha(deepDeclarationJson(a.deep)), entrySha256: b.entryHash }
    const info = { id: itemId, version: a.version, source: 'zip', addonKind: 'feature', type: 'amadeus-plugin', installSlug: a.id, deepApproval: proof }
    const detail = { ...info, rawApprovedVersion: a.version, latestVersion: a.version }
    const issue = (data: unknown = info) => storeDeepReceipt(itemId, data, zip, manifest, a.version)
    for (const wrong of [{ id: randomUUID() }, { version: '2' }, { installSlug: b.id }, { deepApproval: null },
      ...[{ addonVersion: '2' }, { targetVersion: '2' }, { targetId: 'other' }, { entrySha256: sha('bad') },
        { deepSha256: sha('bad') }, { packageSha256: sha('bad') }, { packageDigest: null }].map(diff => ({ deepApproval: { ...proof, ...diff } }))]) {
      expect(issue({ ...info, ...wrong })).toBeUndefined()
    }
    expect(storeDeepReceipt(itemId, info, Buffer.concat([zip, Buffer.from('x')]), manifest)).toBeUndefined()
    expect(storeDeepReceipt(itemId, info, zip, manifest, '2.0.0')).toBeUndefined()
    const receipt = issue()!
    const save = (deep = receipt) => writePluginInstallRecord(home, { dir: a.id, id: a.packageId, source: 'store', deep })
    const sandbox = { checkInstalledDeep: vi.fn((addon: Parameters<typeof checkInstalledDeep>[0], dir: string) =>
      checkInstalledDeep(addon, dir, async r => {
        const ctx = { registerCommand() {}, registerView() {} } as unknown as PluginContext
        const values = await runTrialEntry(r.code, r.probe, r.target.selector.name, r.inputs, ctx, Date.now() + 10000)
        return values && { declarationHash: r.declarationHash, side: r.side, values }
      })) }
    const lookup = vi.fn(async (_item: string, _version: string): Promise<unknown> => detail)
    const check = () => installedDeepEvidence(home, async () => [b, a], sandbox, a.id, b.id, lookup)
    await writePluginInstallRecord(home, { dir: b.id, id: b.packageId, source: 'store' })
    expect((await check()).ok).toBe(false)
    await save(issue({ ...info, deepApproval: { ...proof, parentId: randomUUID() } }))
    expect((await check()).ok).toBe(false)
    expect(lookup).not.toHaveBeenCalled()
    await save()
    lookup.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...detail, deepApproval: null })
      .mockResolvedValueOnce({ ...detail, deepApproval: { ...proof, packageSha256: sha('replaced') } })
    for (let i = 0; i < 3; i++) expect((await check()).ok).toBe(false)
    expect(sandbox.checkInstalledDeep).not.toHaveBeenCalled()
    const first = await check()
    expect(first).toMatchObject({ ok: true, source: 'store', pair: { addonId: a.id, baseId: b.id, storeInstallation: expect.stringMatching(/^[a-f0-9]{64}$/) } })
    await writePluginInstallRecord(home, { dir: b.id, id: b.packageId, source: 'store' })
    const parentReinstall = await check()
    expect(parentReinstall.ok).toBe(true)
    expect(parentReinstall.ok && parentReinstall.pair.storeInstallation).not.toEqual(first.ok && first.pair.storeInstallation)
    expect(lookup).toHaveBeenCalledWith(itemId, a.version)
    lookup.mockImplementationOnce(async () => { await save(issue()); return detail })
    expect((await check()).ok).toBe(false)
    const fresh = await check()
    expect(fresh.ok).toBe(true)
    expect(fresh.ok && fresh.pair.storeInstallation).not.toEqual(parentReinstall.ok && parentReinstall.pair.storeInstallation)
    writeFileSync(join(folder(a.id), 'unexpected.txt'), 'changed')
    expect((await check()).ok).toBe(false)
    rmSync(join(folder(a.id), 'unexpected.txt'))
    await invalidateStoreDeep(home, a.id)
    expect((await check()).ok).toBe(false)
    expect(readFileSync(join(folder(b.id), 'main.js'), 'utf8')).toBe(b.code)
  } finally { rmSync(home, { recursive: true, force: true }) }
})

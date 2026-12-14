// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { usePageStore } from '../amadeus/store/pageStore'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createHash } from 'node:crypto'
import { LocaleProvider, translate } from '../i18n'
import type { BindingView } from '../sync/v2/types'
import { LocalMigrationCheck, compareSourceDigest, identityPreview, readLocalFile } from './LocalMigrationCheck'
import { readLocalInventory } from './LocalPluginCheck'

const vault = { current: true, exists: true, root: 'vault' }
const note = { path: 'note.md', kind: 'notes' } as const
const image = { path: 'picture.png', kind: 'attachments' } as const
function setup() {
  usePageStore.setState({ vaultRoot: vault.root, vaultSide: 'local' })
  const host = {
    listPages: vi.fn(async () => [note.path]),
    listVaults: vi.fn(async () => [vault]),
    readVaultBytes: vi.fn(async () => new Uint8Array([65])),
    statPath: vi.fn(async () => ({ kind: 'file', size: 1, mtime: 123 })),
    inspectLocalPlugins: vi.fn(async () => []),
  }
  vi.stubGlobal('amadeus', host)
  return host
}
afterEach(() => { vi.unstubAllGlobals(); usePageStore.setState({ vaultRoot: null, vaultSide: 'local' }) })

it('reads a local revision, rejects a switched vault or a changed file', async () => {
  const host = setup()
  expect(await readLocalFile('vault', note)).toEqual({ status: 'note', revision: hash })
  host.listVaults.mockResolvedValueOnce([vault]).mockResolvedValueOnce([])
  await expect(readLocalFile('vault', note)).rejects.toThrow('Vault changed')
  host.statPath.mockResolvedValueOnce({ kind: 'file', size: 1, mtime: 124 })
  await expect(readLocalFile('vault', note)).rejects.toThrow('File changed')
  await expect(readLocalFile('other', note)).rejects.toThrow('Vault changed')
  usePageStore.setState({ vaultSide: 'cloud' })
  await expect(readLocalFile('vault', note)).rejects.toThrow('Vault changed')
  expect(host.readVaultBytes).toHaveBeenCalledTimes(3)
})

it('requires successful image decoding and never treats a byte read as image proof', async () => {
  setup()
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValueOnce(new Error('invalid')).mockResolvedValue({ close }))
  await expect(readLocalFile('vault', image)).rejects.toThrow('invalid')
  expect((await readLocalFile('vault', image)).status).toBe('image')
  expect(close).toHaveBeenCalledOnce()
  expect((await readLocalFile('vault', { ...image, path: 'document.pdf' })).status).toBe('bytes')
})

it('uses local inventory only and preserves unavailable reads', async () => {
  const host = setup()
  const skill = { slug: 'sample', version: '3' }
  const marketInstalled = vi.fn().mockResolvedValueOnce({ skill: [skill], 'amadeus-plugin': [{ slug: 'folder', id: 'example', version: '2' }] }).mockRejectedValue(new Error('unavailable'))
  vi.stubGlobal('tangu', { marketInstalled })
  expect(await readLocalInventory()).toMatchObject({ skills: [skill], plugins: [{ id: 'example', status: 'unknown' }] })
  expect(host.inspectLocalPlugins).toHaveBeenCalledOnce()
  await expect(readLocalInventory()).rejects.toThrow('unavailable')
})

it('does not run Android market recovery during inspection', async () => {
  const marketInstalled = vi.fn()
  vi.stubGlobal('tangu', { mobile: true, marketInstalled })
  vi.stubGlobal('amadeus', { inspectLocalPlugins: async () => [{ id: 'sample', dir: 'folder', version: '2' }] })
  expect((await readLocalInventory()).plugins).toMatchObject([{ id: 'sample', slug: 'folder', version: '2' }])
  expect(marketInstalled).not.toHaveBeenCalled()
})

const binding: BindingView = {
  generation: 2, id: 'primary', root: vault.root, name: 'Notes', role: 'primary', enabled: true, paused: false,
  target: { kind: 'remote', targetId: 'drive', backend: 'folder', label: 'External', dir: 'notes', direction: 'pull', conditionalWrites: false },
  scope: { mode: 'all' }, state: 'active',
  status: { phase: 'idle', lastSyncAt: 123, pendingChanges: 0, failures: 0, held: 0, deletesPending: 0 },
}
const hash = createHash('sha256').update('A').digest('hex')
const local = { state: 'local-only', checkedAt: 123, version: 'v1', hash }
const group = { paths: ['Amadeus/A', 'Other'], previous: ['Old'], reason: 'managed' }

it('compares all digest bytes and never supplies or accepts a self-issued delivery receipt', async () => {
  setup()
  const invoke = vi.fn()
  vi.stubGlobal('tangu', { cloudInvoke: invoke })
  const check = async (value: unknown) => {
    invoke.mockResolvedValueOnce({ ok: true, value })
    return (await readLocalFile(vault.root, note, binding)).record
  }
  expect(await check(local)).toBe('local-only')
  expect(invoke.mock.calls[0]).toEqual(['vaultsync:checkLocalRevision', { bindingId: binding.id, generation: 2, path: note.path }])
  expect(await check({ ...local, hash: hash.slice(0, 16) + '0'.repeat(48) })).toBe('different')
  for (const v of [{ ...local, state: 'matched' }, { ...local, hash: hash.slice(0, 16) }, { ...local, version: '' },
    { ...local, checkedAt: undefined }, { ...local, ok: false }, { state: 'received', uploadedAt: 123 }, null]) {
    expect(await check(v)).toBe('unknown')
  }
  expect(await check({ state: 'out-of-scope' })).toBe('out')
  expect(await check({ state: 'pending' })).toBe('unsettled')
  invoke.mockRejectedValueOnce(new Error('not a Forsion Extend channel'))
  expect(await readLocalFile(vault.root, note, binding)).toMatchObject({ status: 'note', record: 'unknown' })
  invoke.mockClear()
  for (const patch of [{ generation: undefined }, { firstRound: 'pair' as const }, { paused: true }, { enabled: false }]) {
    expect((await readLocalFile(vault.root, note, { ...binding, ...patch })).record).toBe('unknown')
  }
  expect((await readLocalFile(vault.root, note, { ...binding, scope: { mode: 'all', ignore: [note.path] } })).record).toBe('out')
  expect(invoke).not.toHaveBeenCalled()
})

it('invalidates a read if the vault changes while waiting for the local ledger', async () => {
  setup()
  vi.stubGlobal('tangu', { cloudInvoke: async () => {
    usePageStore.setState({ vaultRoot: 'other' })
    return { ok: true, value: local }
  } })
  await expect(readLocalFile(vault.root, note, binding)).rejects.toThrow('Vault changed')
})

it('keeps partial or invalid scans distinct from a complete empty scan', async () => {
  const invoke = vi.fn()
  vi.stubGlobal('tangu', { cloudInvoke: invoke })
  for (const value of [{ complete: false, groups: [] }, { complete: true, groups: [] }, { complete: true, groups: [group] }]) {
    invoke.mockResolvedValueOnce({ ok: true, value })
    expect(await identityPreview()).toEqual(value)
  }
  for (const value of [null, {}, { complete: true, groups: [{ ...group, paths: ['/tmp/a', 'b'] }] },
    { complete: true, groups: [{ ...group, reason: 'repaired' }] }]) {
    invoke.mockResolvedValueOnce({ ok: true, value })
    expect(await identityPreview()).toBeNull()
  }
  invoke.mockRejectedValueOnce(new Error('not a Forsion Extend channel'))
  expect(await identityPreview()).toBeNull()
})

it('shows the local match and read-only legacy preview separately, leaving source delivery unconfirmed', async () => {
  setup()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const invoke = vi.fn(async (name: string) => ({ ok: true, value: name === 'penzor:sync:identityPreview' ? { complete: true, groups: [group] } : local }))
  vi.stubGlobal('tangu', { cloudInvoke: invoke })
  const el = document.createElement('div')
  const root = createRoot(el)
  const render = (b: BindingView) => act(async () => root.render(React.createElement(LocaleProvider, {
    children: React.createElement(LocalMigrationCheck, { binding: b, legacyActive: true }),
  })))
  const click = (key: string) => act(async () => {
    const btn = [...el.querySelectorAll('button')].find(b => b.textContent === translate(key))!
    btn.click()
  })
  try {
    await render(binding)
    expect(invoke).not.toHaveBeenCalled()
    await click('migration.identities')
    expect(el.textContent).toContain(translate('migration.managed'))
    expect(el.textContent).toContain('Amadeus/A')
    expect(el.textContent).toContain('Old')
    await click('migration.notes')
    await click('migration.read')
    await vi.waitFor(() => expect(el.textContent).toContain(translate('migration.local-only')))
    expect(el.textContent).toContain(translate('migration.targetUnknown'))
    expect(el.textContent).toContain(hash)
    const field = el.querySelector<HTMLInputElement>('input[type="text"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, hash)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(el.textContent).toContain(translate('migration.sameBytes'))
    expect(el.textContent).toContain(translate('migration.targetUnknown'))
    expect(invoke.mock.calls).toEqual([['penzor:sync:identityPreview'], ['vaultsync:checkLocalRevision', { bindingId: 'primary', generation: 2, path: note.path }]])
    await render({ ...binding, paused: true })
    expect(el.textContent).not.toContain(translate('migration.local-only'))
  } finally { await act(async () => root.unmount()) }
})

it('only compares complete digests, including when prefixes match', () => {
  expect(compareSourceDigest('', hash)).toBeNull()
  expect(compareSourceDigest(hash.slice(0, 16), hash)).toBe('migration.invalidDigest')
  expect(compareSourceDigest(hash + 'a', hash)).toBe('migration.invalidDigest')
  expect(compareSourceDigest(hash.toUpperCase(), hash)).toBe('migration.sameBytes')
  expect(compareSourceDigest(hash.slice(0, -1) + (hash.endsWith('0') ? '1' : '0'), hash)).toBe('migration.otherBytes')
})

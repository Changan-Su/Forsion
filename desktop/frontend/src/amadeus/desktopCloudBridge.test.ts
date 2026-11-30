import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VaultManager } from '../../../electron/amadeus/fs/vaultManager'
import { afterEach, expect, it, vi } from 'vitest'
import { fromAssetUrl, resetAssetUrlBuilder, toAssetUrl } from '@amadeus-shared/assets'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import type { CloudTransport } from '../../../../web/src/amadeus/cloudTransport'

afterEach(() => {
  resetAssetUrlBuilder()
  vi.unstubAllGlobals()
})

it('verifies the live tree before activation, then displays and parses a relay asset grant', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn() })
  const ctrl = new AbortController()
  const source = { onopen: null, onerror: null, close: vi.fn(), addEventListener: vi.fn() }
  const grant = 'https://files.example.invalid/api/amadeus/vaults/v/asset?ref=Amadeus&at=fixture'
  const relay: CloudTransport = {
    fetch: vi.fn(async () => ({
      status: 200, headers: {}, accountGeneration: 'fixture.1',
      json: { pages: ['a.md', 'Work/hidden.md'], files: [], folders: [], seq: 1 },
    })),
    assetUrl: vi.fn(async () => ({ url: grant, expiresAt: Date.now() + 1000 })),
    events: vi.fn(() => source),
    upload: vi.fn(),
  }
  const getToken = vi.fn(() => { throw new Error('Token method reached') })
  const fetch = vi.fn(() => { throw new Error('Renderer fetch reached') })
  vi.stubGlobal('fetch', fetch)
  try {
    const cb = createCloudAmadeusBridge({
      apiBase: '', getToken, onAuthError: vi.fn(), transport: relay, signal: ctrl.signal,
      accountScope: 'fixture', library: { vaultId: 'v', libraryId: 'v' }, excludePrefixes: ['Amadeus/Work/'],
    })
    await expect(cb.restoreVault()).resolves.toMatchObject({ root: 'cloud://v', pages: ['a.md'] })
    expect(toAssetUrl('img.png', true)).toBe('amadeus-asset://v/img.png')
    expect(window).not.toHaveProperty('amadeusCloudVaults')
    expect(relay.events).toHaveBeenCalledWith('v')
    cb.activate()
    const asset = toAssetUrl('images/one.png', true)
    expect(new URL(asset).searchParams.get('at')).toBe('fixture')
    expect(fromAssetUrl(asset)).toBe('images/one.png')
    expect(fetch).not.toHaveBeenCalled()
    expect(getToken).not.toHaveBeenCalled()
  } finally { ctrl.abort() }
  expect(source.close).toHaveBeenCalledOnce()
})

it('classifies the same plugin suffix in local and online vaults, including newly registered suffixes', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn() })
  const dir = await mkdtemp(join(tmpdir(), 'g4-plugin-ext-'))
  const ctrl = new AbortController()
  try {
    const pages = ['Notes.md', '图.mindmap.md', 'Work.board.md']
    await Promise.all(pages.map((name) => writeFile(join(dir, name), '')))
    const local = new VaultManager()
    local.setRoot(dir)
    let extensions = ['.mindmap.md']
    const bridge = createCloudAmadeusBridge({
      apiBase: '', getToken: () => { throw new Error('Token method reached') }, onAuthError: vi.fn(), signal: ctrl.signal,
      accountScope: 'fixture', library: { vaultId: 'v', libraryId: 'v' },
      pluginExts: () => extensions,
      transport: {
        fetch: vi.fn(async () => ({ status: 200, headers: {}, accountGeneration: 'fixture.1', json: { pages, files: [], folders: [], seq: 1 } })),
        events: vi.fn(() => ({ onopen: null, onerror: null, close: vi.fn(), addEventListener: vi.fn() })),
        assetUrl: vi.fn(),
        upload: vi.fn(),
      },
    })
    local.setPluginFileExtensions(extensions)
    await expect(bridge.listFiles()).resolves.toEqual(['图.mindmap.md'])
    await expect(bridge.listPages()).resolves.toEqual(await local.listPages())
    extensions = [...extensions, '.board.md']
    local.setPluginFileExtensions(extensions)
    expect((await bridge.listFiles()).sort()).toEqual((await local.listFiles()).sort())
    await expect(bridge.listPages()).resolves.toEqual(await local.listPages())
  } finally {
    ctrl.abort()
    await rm(dir, { recursive: true, force: true })
  }
})

it('confirms a cached upload rejection with the active desktop vault after a plan change', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn() })
  const ctrl = new AbortController()
  const MiB = 1024 * 1024
  let maxFileBytes = 5 * MiB
  const fetchTree = vi.fn(async () => ({
    status: 200, headers: {}, accountGeneration: 'fixture.1',
    json: { pages: [], files: [], folders: [], seq: 1, maxFileBytes },
  }))
  try {
    const bridge = createCloudAmadeusBridge({
      apiBase: '', onAuthError: vi.fn(), signal: ctrl.signal,
      accountScope: 'fixture', library: { vaultId: 'v', libraryId: 'v' },
      transport: {
        fetch: fetchTree,
        events: vi.fn(() => ({ onopen: null, onerror: null, close: vi.fn(), addEventListener: vi.fn() })),
        assetUrl: vi.fn(async () => ({ url: '', expiresAt: Date.now() + 1000 })),
        upload: vi.fn(),
      },
    })
    await bridge.restoreVault()
    bridge.activate()
    expect(fetchTree).toHaveBeenCalledTimes(1)

    maxFileBytes = 20 * MiB
    await expect(bridge.attachmentUploadLimit?.('document.pdf', 6 * MiB)).resolves.toBeNull()
    expect(fetchTree).toHaveBeenCalledTimes(2)
    await expect(bridge.attachmentUploadLimit?.('document.pdf', 21 * MiB)).resolves.toBe(20 * MiB)
    expect(fetchTree).toHaveBeenLastCalledWith('GET', '/amadeus/vaults/v/tree', expect.any(Object))
  } finally {
    ctrl.abort()
  }
})

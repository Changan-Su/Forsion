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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setContentStorageScope, contentStorageKey } from '@lcl/engine/contentStorageScope'
import { createCloudAmadeusBridge } from '../../../../web/src/amadeus/cloudBridge'
import { installCloudCollab } from '../../../../web/src/amadeus/cloudCollab'
import { cloudLibraryRoot } from '../amadeus/lib/cloudLibraryRoot'
import { cloudLibraryState } from '../../../../web/src/amadeus/cloudScope'

vi.mock('../../../../web/src/amadeus/cloudEvents', () => ({ startCloudEvents: () => () => {} }))

const jwt = (userId: string) => `header.${btoa(JSON.stringify({ userId }))}.signature`
beforeEach(() => {
  vi.useFakeTimers()
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.stubGlobal('location', { origin: 'https://cloud.test', reload: vi.fn() })
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const token = (init?.headers as Record<string, string>)?.Authorization?.slice(7)
    const account = token === jwt('a') ? 'a' : 'b'
    const url = new URL(input)
    let data: unknown = {}
    if (url.pathname.endsWith('/libraries')) return Response.json({}, { status: 404 })
    if (url.pathname.endsWith('/vaults')) data = { vaults: [{ id: `${account}-vault` }] }
    else if (url.pathname.endsWith('/tree')) data = { pages: [`${account}-private.md`], files: [], folders: [], seq: 1 }
    else if (url.pathname.endsWith('/file')) data = { path: url.searchParams.get('path'), content: `# ${account} private note`, seq: 1, hash: 'hash' }
    else if (url.pathname.endsWith('/asset-token')) data = { token: 'asset-token', ttlSec: 600 }
    else if (url.pathname.endsWith('/link-base')) data = { webOrigin: 'https://cloud.test' }
    return new Response(JSON.stringify(data))
  }))
})
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

describe('cloud bridge account caches', () => {
  it('remembers only a completed source read for the focused editor in the active library', async () => {
    setContentStorageScope('https://cloud.test/api::a')
    const open = () => createCloudAmadeusBridge({ apiBase: 'https://cloud.test/api', getToken: () => jwt('a'), onAuthError: vi.fn() })
    const key = contentStorageKey('amadeus_last_page') + ':a-vault'
    const bridge = open()
    await bridge.restoreVault()
    await bridge.readTextFile('a-private.md', { rememberOpened: () => true })
    expect(localStorage.getItem(key)).toBe('a-private.md')
    await bridge.readTextFile('template.md')
    await bridge.readTextFile('background.md', { rememberOpened: () => false })
    expect(localStorage.getItem(key)).toBe('a-private.md')

    // An abandoned editor can still finish reading after a new bridge takes over.
    await open().restoreVault()
    await bridge.readTextFile('stale.md', { rememberOpened: () => true })
    expect(localStorage.getItem(key)).toBe('a-private.md')
  })

  it('captures tree, last page, and active vault keys before another account becomes active', async () => {
    const open = (account: string) => {
      setContentStorageScope(`https://cloud.test/api::${account}`)
      const cfg = { apiBase: 'https://cloud.test/api', getToken: () => jwt(account), onAuthError: vi.fn() }
      const bridge = createCloudAmadeusBridge(cfg)
      installCloudCollab(cfg)
      return { bridge, collab: window.amadeusCollab!, treeKey: contentStorageKey('amadeus_tree_snap'), vaultKey: contentStorageKey('amadeus.cloudVaultId') }
    }
    const a = open('a')
    await a.bridge.listPages()
    await a.bridge.loadPage('a-private.md')
    a.collab.switchVault('a-vault')
    const b = open('b')
    expect(localStorage.getItem(b.treeKey)).toBeNull()
    expect(localStorage.getItem(b.vaultKey)).toBeNull()
    await b.bridge.restoreVault()
    await b.bridge.loadPage('b-private.md')
    b.collab.switchVault('b-vault')

    // The old bridge's cached-page callback and old collab UI may still run after B starts.
    await a.bridge.loadPage('a-private.md')
    a.collab.switchVault('a-vault')
    expect(localStorage.getItem(b.vaultKey)).toBe('b-vault')
    expect(JSON.parse(localStorage.getItem(b.treeKey)!)).toMatchObject({ v: 'b-vault', tree: { pages: ['b-private.md'] } })
    const returningB = open('b')
    await expect(returningB.bridge.restoreVault()).resolves.toMatchObject({ root: cloudLibraryRoot('b-vault', 'b-vault'), pages: ['b-private.md'], lastPage: 'b-private.md' })
    const returningA = open('a')
    await expect(returningA.bridge.restoreVault()).resolves.toMatchObject({ root: cloudLibraryRoot('a-vault', 'a-vault'), pages: ['a-private.md'], lastPage: 'a-private.md' })
    // 快照路径的后台(选库 → 拉树 → 落快照)还没收尾:等最后一个桥报「已打开」再拆全局桩,不然收尾时 window / fetch 已换回真的
    await vi.waitFor(() => expect(cloudLibraryState()).toMatchObject({ kind: 'open', vaultId: 'a-vault', libraryId: 'a-vault' }))
  })
})

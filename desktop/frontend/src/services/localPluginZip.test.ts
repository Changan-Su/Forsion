import { beforeEach, describe, expect, it, vi } from 'vitest'
import { collectClientCapabilities, getClientSurface, notifyClientSurfaces } from './clientSurfaces'
import { installPluginSandboxSurface } from './pluginSandboxSurface'
import { activateLocalZip } from './localPluginZip'
import { setAddonEngineEnabledForTest, setAddonsEnabledForTest } from '../amadeus/plugins/addons/flag'
import { ADDON_ENGINE_MIN_APP } from '../../../../tangu-agent/src/contracts/pluginSandbox'
import { ADDON_ENGINE_MIN_APP_VERSION } from '../../../shared/amadeus/ipc'

const mocks = vi.hoisted(() => ({
  mode: 'managed', ref: 'home', disabledIds: [] as string[],
  target: { via: 'local', ref: { kind: 'home' } },
  matches: vi.fn(), post: vi.fn(), install: vi.fn(), cancel: vi.fn(), reload: vi.fn(), announce: vi.fn(),
  status: vi.fn(), rescan: vi.fn(), read: vi.fn(), inspect: vi.fn(), spaces: vi.fn(),
}))
vi.mock('./engine/targets', () => ({
  homeVia: () => mocks.target.via, hostDesktopMode: () => mocks.mode, homeTarget: () => mocks.target,
  targetForSession: () => ({ ...mocks.target, ref: { kind: mocks.ref } }),
}))
vi.mock('./agentRunService', () => ({ postClientAction: mocks.post }))
vi.mock('../amadeus/plugins/pluginStore', () => ({ usePluginStore: { getState: () => mocks }, windowPluginStatus: mocks.status }))
vi.mock('../amadeusPlugins', () => ({ reloadInstalledPlugin: mocks.reload, announceExtensionsChanged: mocks.announce }))
vi.mock('../userSpaces', () => ({ loadUserSpaces: mocks.spaces }))
vi.mock('./backendService', () => ({ rescanPlugins: mocks.rescan }))
vi.mock('./engine/pluginRuntime', () => ({ readPluginRuntime: mocks.read }))

const pkg = { ok: true as const, id: 'reader', version: '1.0', digest: 'test-digest', reused: false, enginePlugins: ['sync'], hasAgents: false }
const invoke = () => {
  const req = { runId: 'run', ackId: 'ack' }
  const body = JSON.stringify({ ...req, sessionId: 'session', ns: 'plugin', op: 'install_zip', args: { path: '/reader.zip', confirm: true } })
  return getClientSurface('plugin')!.exec({ ...req, body })
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.ref = 'home'
  mocks.mode = 'managed'
  mocks.disabledIds = []
  mocks.post.mockResolvedValue({ nonce: 'claimed', execMs: 90000 })
  mocks.matches.mockResolvedValue(true)
  mocks.install.mockResolvedValue(pkg)
  mocks.inspect.mockResolvedValue([{ id: 'reader', version: '1.0' }])
  mocks.status.mockReturnValue({ status: 'same' })
  mocks.spaces.mockResolvedValue(undefined)
  mocks.rescan.mockResolvedValue({ ok: true })
  mocks.read.mockResolvedValue({ state: 'active', comparison: 'same', needsRestart: false })
  vi.stubGlobal('window', { amadeus: { inspectLocalPlugins: mocks.inspect }, tangu: {
    pluginSandbox: { matchesZip: mocks.matches, onReport: vi.fn(), installZip: mocks.install, cancelZip: mocks.cancel },
  } })
  installPluginSandboxSurface()
})

describe('install_zip client command', () => {
  it('claims once, drops extra model arguments and verifies the current window and engine owner', async () => {
    expect(collectClientCapabilities()).toContain('plugin.install-zip')
    await invoke()
    expect(mocks.install).toHaveBeenCalledWith('/reader.zip', 'run', expect.any(Number))
    expect(mocks.reload).toHaveBeenCalledWith('reader')
    expect(mocks.rescan).toHaveBeenCalledExactlyOnceWith(mocks.target)
    expect(mocks.read).toHaveBeenCalledWith('sync', 'reader', 'bundle', expect.any(AbortSignal))
    const reply = mocks.post.mock.calls[1][3]
    expect(reply).toMatchObject({ phase: 'result', nonce: 'claimed', ok: true })
    expect(JSON.parse(reply.text)).toMatchObject({ desktop: 'running', engine: [{ id: 'sync', state: 'active' }] })
  })
  it('requires a managed origin and a successful claim, cancels a pending decision at run end', async () => {
    mocks.mode = 'external'
    expect(collectClientCapabilities()).not.toContain('plugin.install-zip')
    await invoke()
    mocks.mode = 'managed'
    mocks.ref = 'unit'
    await invoke()
    expect(mocks.post).not.toHaveBeenCalled()
    mocks.ref = 'home'
    mocks.post.mockResolvedValueOnce(null)
    await invoke()
    expect(mocks.install).not.toHaveBeenCalled()
    mocks.install.mockImplementationOnce(async () => {
      notifyClientSurfaces('runEnd', 'run')
      return { ok: false, code: 'declined' }
    })
    await invoke()
    expect(mocks.cancel).toHaveBeenCalledWith('run')
    expect(mocks.reload).not.toHaveBeenCalled()
    expect(mocks.post).toHaveBeenCalledTimes(2)
  })
  it('does not enable a disabled plugin or rescan the engine for a UI-only install', async () => {
    mocks.disabledIds = ['reader']
    expect(await activateLocalZip(pkg, Date.now() + 15000)).toMatchObject({ desktop: 'disabled' })
    mocks.disabledIds = []
    expect(await activateLocalZip({ ...pkg, enginePlugins: [] }, Date.now() + 15000)).toMatchObject({ desktop: 'running', engine: [] })
    expect(mocks.rescan).not.toHaveBeenCalled()
  })
  it('never reports a replacement after confirmation as the installed copy', async () => {
    mocks.matches.mockResolvedValueOnce(false)
    const unknown = { desktop: 'unknown', engine: [{ state: 'unknown' }] }
    expect(await activateLocalZip(pkg, Date.now() + 15000)).toMatchObject(unknown)
    expect(mocks.reload).not.toHaveBeenCalled()
    mocks.matches.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await activateLocalZip(pkg, Date.now() + 15000)).toMatchObject(unknown)
    expect(mocks.matches).toHaveBeenCalledWith('reader', 'test-digest')
  })
  it('does not infer activation from successful extraction or a rescan', async () => {
    mocks.read.mockResolvedValueOnce({ state: 'active', comparison: 'same', needsRestart: true })
      .mockResolvedValueOnce({ state: 'active', comparison: 'different' }).mockResolvedValueOnce(undefined)
    for (const state of ['needs-restart', 'different', 'unknown']) {
      expect(await activateLocalZip(pkg, Date.now() + 15000)).toMatchObject({ engine: [{ id: 'sync', state }] })
    }
    mocks.inspect.mockResolvedValue([{ id: 'reader', version: '1.0', dir: 'another-copy' }])
    expect(await activateLocalZip(pkg, Date.now() + 15000)).toMatchObject({ desktop: 'different', engine: [{ state: 'unknown' }] })
  })
})

describe('add-on engine capability', () => {
  const caps = async (version: string | null, flags: { addons?: boolean; engine?: boolean } = {}) => {
    vi.stubGlobal('window', { amadeus: { inspectLocalPlugins: mocks.inspect }, tangu: {
      pluginSandbox: { matchesZip: mocks.matches, onReport: vi.fn(), installZip: mocks.install, cancelZip: mocks.cancel },
      ...(version === null ? {} : { appVersion: async () => version }),
    } })
    installPluginSandboxSurface()
    await new Promise((r) => setTimeout(r, 0))
    setAddonsEnabledForTest(flags.addons ?? true)
    setAddonEngineEnabledForTest(flags.engine ?? true)
    const out = collectClientCapabilities().includes('plugin.addon-engine')
    setAddonsEnabledForTest(undefined)
    setAddonEngineEnabledForTest(undefined)
    return out
  }
  it('is declared only while add-on tools and skills are on, this app can install them, and the chat runs on the local managed engine', async () => {
    expect(await caps('2.15.3')).toBe(true)
    expect(await caps('2.15.3', { engine: false })).toBe(false)
    expect(await caps('2.15.3', { addons: false })).toBe(false)
    expect(await caps('2.15.2')).toBe(false)
    expect(await caps(null)).toBe(false)
    mocks.mode = 'external'
    expect(await caps('2.15.3')).toBe(false)
    mocks.mode = 'managed'
    mocks.target = { via: 'remote', ref: { kind: 'home' } }
    expect(await caps('2.15.3')).toBe(false)
    mocks.target = { via: 'local', ref: { kind: 'home' } }
    expect(ADDON_ENGINE_MIN_APP).toBe(ADDON_ENGINE_MIN_APP_VERSION)
  })
})

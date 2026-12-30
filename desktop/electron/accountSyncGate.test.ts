import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_SYNC_OFF, ACCOUNT_SYNC_SEAMS, isAccountSyncPath, withoutAccountSync } from './accountSyncGate'
import type { CloudHost } from './cloudHost'

const event = { sender: {} } as never

function fakeHost() {
  const handlers = new Map<string, (e: never, ...a: unknown[]) => unknown>()
  const backends: string[] = []
  const host = {
    ...Object.fromEntries(ACCOUNT_SYNC_SEAMS.map((k) => [k, () => {}])),
    handle: (c: string, fn: (e: never, ...a: unknown[]) => unknown) => { handlers.set(c, fn) },
    registerRemoteSyncBackend: (name: string) => { backends.push(name) },
    readCreds: () => ({ cloudUrl: 'https://x', token: 't' }),
  } as unknown as CloudHost
  return { host, handlers, backends }
}

describe('不参加账号同步的那份交给 Extend 的接缝', () => {
  it('和诊断通道一起裁掉引擎汇总，保留健康检测和匿名遥测', () => {
    const { host } = fakeHost()
    host.engineDiagnostics = async () => ({ status: 'missing' })
    host.agentHealth = async () => null
    host.telemetry = { subscribe: () => () => {}, sessionId: 'test', packaged: false, channel: () => 'stable', coreVersion: () => null }
    const gated = withoutAccountSync(host)
    expect(gated).not.toHaveProperty('engineDiagnostics')
    expect(host.engineDiagnostics).toBeTypeOf('function')
    expect(gated.agentHealth).toBe(host.agentHealth)
    expect(gated.telemetry).toBe(host.telemetry)
  })

  it('同步用的接缝成员一个都不给,登录那些照给,原来的 host 不改', () => {
    const { host } = fakeHost()
    const gated = withoutAccountSync(host) as unknown as Record<string, unknown>
    for (const k of ACCOUNT_SYNC_SEAMS) {
      expect(k in gated, k).toBe(false)
      expect(k in host, k).toBe(true)
    }
    expect(gated.readCreds).toBe(host.readCreds)
  })

  it('同步、云盘、在线库、诊断的通道不注册;账号与额度的照常', () => {
    const { host, handlers, backends } = fakeHost()
    const gated = withoutAccountSync(host)
    for (const c of ['penzor:sync:get', 'penzor:upload', 'cloudvault:fetch', 'vaultsync:get', 'diagnostics:set', 'auth:status', 'account:quota']) gated.handle(c, () => 1)
    expect([...handlers.keys()]).toEqual(['auth:status', 'account:quota'])
    gated.registerRemoteSyncBackend('penzor', (() => {}) as never)
    gated.registerRemoteSyncBackend('other', (() => {}) as never)
    expect(backends).toEqual(['other'])
  })

  it('cloud:fetch:装内容的路径在宿主这里就回 403,不进 Extend;别的原样转交', async () => {
    const { host, handlers } = fakeHost()
    const inner = vi.fn(async () => ({ status: 200 }))
    withoutAccountSync(host).handle('cloud:fetch', inner)
    const call = (path: unknown) => handlers.get('cloud:fetch')!(event, { path })
    expect(await call('/plugin-data/notes')).toEqual({ status: 403, error: ACCOUNT_SYNC_OFF })
    expect(await handlers.get('cloud:fetch')!(event)).toEqual({ status: 403, error: ACCOUNT_SYNC_OFF })
    expect(inner).not.toHaveBeenCalled()
    expect(await call('/org/me')).toEqual({ status: 200 })
    expect(inner).toHaveBeenCalledTimes(1)
  })

  it('路径换个写法绕不过去', () => {
    for (const p of [
      '/amadeus/vaults', '/AMADEUS/vaults', '//amadeus/vaults', '/./amadeus/vaults', '/org/../amadeus/vaults', '/%61madeus/vaults', '/org/%2e%2e/amadeus/vaults',
      '/%2561madeus/vaults', '/%25252561madeus/vaults', `/%${'25'.repeat(12)}61madeus/vaults`, `/%${'25'.repeat(40)}61madeus/vaults`, '/amadeus?x=1', '/remotesync/content/a', '/plugin-data', '/files', '/files/1/content', '/trash?all=1', '/exports/list',
      '/market/subscriptions', '/market/items/abc/subscription', '/settings/model-preferences', '/brain/agents/manifest', '/brain/memory', '/%zz', 7, undefined,
    ]) expect(isAccountSyncPath(p), String(p)).toBe(true)
    for (const p of [
      '/org/me', '/units/u1/proxy/business/v1/me', '/units/u1/proxy/files/x', '/token-quota/my', '/membership/my', '/market/items/abc', '/market/mine', '/brain/inbox/messages',
      '/storage/ledger', '/feedback', '/filesystem', '/market/items/%E4%B8%AD%E6%96%87', '/market/items/a%20b',
    ]) expect(isAccountSyncPath(p), p).toBe(false)
  })
})

describe('hostRole.accountSyncAllowed', () => {
  afterEach(() => { vi.resetModules() })
  it('角色没定 = 不许;默认那台、普通文件夹 Unit 许;组织的 Unit 不许', async () => {
    vi.resetModules()
    const m = await import('./hostRole')
    expect(m.accountSyncAllowed()).toBe(false)
    m.setHostRole({ pluginSandbox: false, folderUnitId: null, orgUnit: false })
    expect(m.accountSyncAllowed()).toBe(true)
    m.setHostRole({ pluginSandbox: false, folderUnitId: 'u1', orgUnit: false })
    expect(m.accountSyncAllowed()).toBe(true)
    m.setHostRole({ pluginSandbox: false, folderUnitId: 'u1', orgUnit: true })
    expect(m.accountSyncAllowed()).toBe(false)
  })
})

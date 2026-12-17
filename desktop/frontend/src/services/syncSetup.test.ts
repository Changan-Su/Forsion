// @vitest-environment happy-dom
// 同步总开关(syncSetup):笔记库开的时候分不分第二台电脑、三个按钮各做什么、首登卡片该不该弹。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.fn()
vi.mock('./backendService', () => ({ request: (...a: unknown[]) => request(...a) }))
// 大多数用例测的是放开时的开关;封着(Agents 与插件数据先封住,2026-11-27 智库同步统一方案第 0 步)的在「sealed」那组
const seal = vi.hoisted(() => ({ agents: false, plugins: false }))
vi.mock('./syncSeal', () => ({ get AGENT_SYNC_SEALED() { return seal.agents }, get PLUGIN_DATA_SYNC_SEALED() { return seal.plugins } }))
vi.mock('./engine/targets', () => ({ homeTarget: () => ({ key: 'home' }) }))
vi.mock('../amadeus/plugins/pluginStore', () => ({
  usePluginStore: Object.assign(() => null, { getState: () => ({ plugins: [{ id: 'a', syncData: true }, { id: 'b' }], disabledIds: [] }), subscribe: () => () => {} }),
  pluginWanted: () => true,
}))

type Cfg = { backend: string; penzor?: { vault?: string }; intervalMin?: number; syncOnStart?: boolean; direction?: string }
let cfg: Cfg
let plan: Array<{ key: string; kind: string; same?: true }>
let cloudVaults: Array<{ vault: string; files: number; bytes: number; device: string }>
const rs = {
  get: vi.fn(async () => ({ config: cfg, running: false, lastReport: null, progress: null, root: '/v/我的笔记', rootError: null, backends: ['penzor'] })),
  set: vi.fn(async (p: Partial<Cfg>) => { cfg = { ...cfg, ...p }; return cfg }),
  run: vi.fn(async (o?: { dryRun?: boolean }) => ({ ok: true, plan: o?.dryRun ? plan : undefined, errors: [], pushed: 0, pulled: 0, conflicts: 0, skippedLarge: [], finishedAt: 1 })),
  rootStats: vi.fn(async () => ({ files: 23, bytes: 412 * 1024 ** 2, name: '我的笔记' })),
  adoptRemote: vi.fn(async () => ({ ok: true, moved: 3, backupDir: '/v/我的笔记 同步前备份 2026-10-20' })),
  onStatus: vi.fn(() => () => {}),
}

async function fresh() {
  vi.resetModules()
  return import('./syncSetup')
}

beforeEach(() => {
  seal.agents = false; seal.plugins = false
  localStorage.clear()
  cfg = { backend: 'off', intervalMin: 0 }
  plan = []
  cloudVaults = []
  request.mockReset().mockResolvedValue({ enabled: null, agents: 2 })
  for (const f of Object.values(rs)) f.mockClear()
  ;(window as any).remoteSync = rs
  ;(window as any).tangu = {
    authStatus: async () => ({ loggedIn: true, accountId: 'https://c::u1', username: 'lin' }),
    onAuthChanged: () => () => {},
    cloudFetch: async ({ path }: { path: string }) => (path === '/remotesync/vaults' ? { status: 200, json: { vaults: cloudVaults, maxBytes: 2 * 1024 ** 3 } } : { status: 404 }),
    getConfig: async () => ({}),
    setConfig: vi.fn(async () => ({})),
  }
})

describe('notes vault switch', () => {
  it('first computer: turns on penzor/default with the schedule and starts a sync', async () => {
    const s = await fresh()
    await s.refreshSync()
    expect((await s.setSync('notes', true)).ok).toBe(true)
    expect(cfg).toMatchObject({ backend: 'penzor', penzor: { vault: 'default' }, intervalMin: 5, syncOnStart: true, direction: 'both' })
    expect(rs.run).toHaveBeenCalledWith()
    expect(s.getSync()?.notes.pending).toBeNull()
  })

  it('second computer with different files: stays off and asks', async () => {
    cloudVaults = [{ vault: 'default', files: 4812, bytes: 1_060_000_000, device: 'MacBook Pro' }]
    plan = [{ key: 'a.md', kind: 'push' }, { key: 'b.md', kind: 'conflict' }, { key: 'c.md', kind: 'pull' }]
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    expect(cfg.backend).toBe('off')
    expect(rs.run).not.toHaveBeenCalledWith()
    expect(s.getSync()?.notes.pending).toEqual({ cloudFiles: 4812, cloudBytes: 1_060_000_000, cloudDevice: 'MacBook Pro', localOnly: 1, conflicts: 1 })
  })

  it('new computer: same-name files count as different unless the content hash matched', async () => {
    cloudVaults = [{ vault: 'default', files: 3, bytes: 1, device: 'iMac' }]
    plan = [{ key: '欢迎.md', kind: 'join', same: true }, { key: 'a.md', kind: 'join' }]
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    expect(cfg.backend).toBe('off')
    expect(s.getSync()?.notes.pending).toMatchObject({ localOnly: 0, conflicts: 1 })
  })

  it('new computer whose only shared files are identical: just turns on', async () => {
    cloudVaults = [{ vault: 'default', files: 3, bytes: 1, device: 'iMac' }]
    plan = [{ key: '欢迎.md', kind: 'join', same: true }, { key: 'c.md', kind: 'pull' }]
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    expect(cfg.backend).toBe('penzor')
  })

  it('second computer with nothing different: just turns on', async () => {
    cloudVaults = [{ vault: 'default', files: 10, bytes: 1, device: 'iMac' }]
    plan = [{ key: 'c.md', kind: 'pull' }]
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    expect(cfg.backend).toBe('penzor')
    expect(s.getSync()?.notes.pending).toBeNull()
  })

  it('use cloud copy moves this computer\'s differing files first, then syncs', async () => {
    cloudVaults = [{ vault: 'default', files: 4812, bytes: 1, device: 'MacBook Pro' }]
    plan = [{ key: 'a.md', kind: 'push' }]
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    expect((await s.resolveNotes('cloud', 'Before sync backup')).ok).toBe(true)
    expect(rs.adoptRemote).toHaveBeenCalledWith('Before sync backup')
    expect(cfg).toMatchObject({ backend: 'penzor', intervalMin: 5 })
    expect(s.getSync()?.notes.pending).toBeNull()
  })

  it('a failed move leaves sync off and keeps asking', async () => {
    cloudVaults = [{ vault: 'default', files: 1, bytes: 1, device: 'x' }]
    plan = [{ key: 'a.md', kind: 'push' }]
    rs.adoptRemote.mockResolvedValueOnce({ ok: false, moved: 1, error: 'EACCES' } as never)
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    expect((await s.resolveNotes('cloud', 'b')).ok).toBe(false)
    expect(cfg.backend).toBe('off')
    expect(s.getSync()?.notes.pending).not.toBeNull()
  })

  it('skip clears the question and leaves the vault off', async () => {
    cloudVaults = [{ vault: 'default', files: 1, bytes: 1, device: 'x' }]
    plan = [{ key: 'a.md', kind: 'push' }]
    const s = await fresh()
    await s.refreshSync()
    await s.setSync('notes', true)
    await s.resolveNotes('skip', 'b')
    expect(cfg.backend).toBe('off')
    expect(s.getSync()?.notes.pending).toBeNull()
  })

  it('cloud list unreachable: stays off instead of guessing it is the first computer', async () => {
    ;(window as any).tangu.cloudFetch = async () => ({ status: 503 })
    const s = await fresh()
    await s.refreshSync()
    expect((await s.setSync('notes', true)).ok).toBe(false)
    expect(cfg.backend).toBe('off')
    expect(rs.run).not.toHaveBeenCalled()
  })

  it('without Forsion Extend the vault cannot be turned on', async () => {
    rs.get.mockResolvedValueOnce({ config: cfg, running: false, lastReport: null, progress: null, root: '/v', rootError: null, backends: [] } as never)
    const s = await fresh()
    await s.refreshSync()
    rs.get.mockResolvedValueOnce({ config: cfg, running: false, lastReport: null, progress: null, root: '/v', rootError: null, backends: [] } as never)
    expect((await s.setSync('notes', true)).ok).toBe(false)
    expect(cfg.backend).toBe('off')
  })
})

describe('agents and plugins', () => {
  it('agents writes the engine account switch and the old desktop flag', async () => {
    const s = await fresh()
    await s.setSync('agents', true)
    expect(request).toHaveBeenCalledWith({ key: 'home' }, '/agent/sync/default', { method: 'PUT', body: JSON.stringify({ enabled: true }) })
    expect((window as any).tangu.setConfig).toHaveBeenCalledWith(expect.objectContaining({ forsionSyncEnabled: true }))
  })

  it('plugins is one switch for all plugins on this device', async () => {
    const s = await fresh()
    await s.setSync('plugins', false)
    expect(localStorage.getItem('forsion.pluginSync.off')).toBe('1')
    expect(s.getSync()?.plugins).toMatchObject({ on: false, count: 1 })
    await s.setSync('plugins', true)
    expect(localStorage.getItem('forsion.pluginSync.off')).toBeNull()
  })
})

describe('first sign-in card', () => {
  it('choices are applied and remembered per account; an unchecked row is turned off', async () => {
    const s = await fresh()
    await s.applySyncChoices({ notes: true, agents: false, plugins: true })
    expect(cfg.backend).toBe('penzor')
    expect(request).toHaveBeenCalledWith({ key: 'home' }, '/agent/sync/default', { method: 'PUT', body: JSON.stringify({ enabled: false }) })
    expect(localStorage.getItem('forsion.sync.decided.https://c::u1')).toBe('1')
    expect(s.getSync()?.decided).toBe(true)
  })

  it('unchecking notes turns Penzor sync off but leaves a self-configured backend alone', async () => {
    cfg = { backend: 'penzor', penzor: { vault: 'default' }, intervalMin: 5 }
    let s = await fresh()
    await s.applySyncChoices({ notes: false, agents: true, plugins: true })
    expect(cfg.backend).toBe('off')
    cfg = { backend: 'webdav', intervalMin: 5 }
    s = await fresh()
    await s.applySyncChoices({ notes: false, agents: true, plugins: true })
    expect(cfg.backend).toBe('webdav')
  })

  it('stops when the account changes partway and does not mark the new account decided', async () => {
    const s = await fresh()
    await s.refreshSync()
    let n = 0
    ;(window as any).tangu.authStatus = async () => (n++ ? { loggedIn: true, accountId: 'https://c::u2' } : { loggedIn: true, accountId: 'https://c::u1' })
    const out = await s.applySyncChoices({ notes: true, agents: true, plugins: true })
    expect(out.at(-1)).toEqual({ ok: false, error: 'account-changed' })
    expect(cfg.backend).toBe('off')
    expect(localStorage.getItem('forsion.sync.decided.https://c::u2')).toBeNull()
  })

  it('an account switch while the notes step waits on the cloud leaves sync off', async () => {
    const s = await fresh()
    await s.refreshSync()
    const realFetch = (window as any).tangu.cloudFetch
    ;(window as any).tangu.cloudFetch = async (o: { path: string }) => {
      // 只在智库那步(已经配上 penzor、正等云端列表)时换号,前两步的刷新照常
      if (cfg.backend === 'penzor') (window as any).tangu.authStatus = async () => ({ loggedIn: true, accountId: 'https://c::u2' })
      return realFetch(o)
    }
    const out = await s.applySyncChoices({ notes: true, agents: false, plugins: true })
    expect(out.at(-1)).toEqual({ ok: false, error: 'account-changed' })
    expect(cfg.backend).toBe('off')
    expect(rs.run).not.toHaveBeenCalledWith()
  })

  it('shows only for a signed-in, undecided account after onboarding, unless everything is already on', async () => {
    const s = await fresh()
    const { wantsSyncCard } = s
    await s.refreshSync()
    const snap = s.getSync()!
    expect(wantsSyncCard(snap, true)).toBe(true)
    expect(wantsSyncCard(snap, false)).toBe(false)
    expect(wantsSyncCard({ ...snap, decided: true }, true)).toBe(false)
    expect(wantsSyncCard({ ...snap, signedIn: false }, true)).toBe(false)
    expect(wantsSyncCard({ ...snap, notes: { ...snap.notes, on: true }, agents: { ...snap.agents, on: true, count: 2 }, plugins: { ...snap.plugins, on: true, count: 1 } }, true)).toBe(false)
  })
})

describe('sync feedback for agents and plugin data', () => {
  it.each([true, false])('preserves unreadable records without changing engine ok=%s or counters', async (ok) => {
    const unreadable = ['human/Settings/', 'human/.legacy-mirror.json']
    request.mockImplementation(async (_t: unknown, path: string) => path === '/agent/sync/status'
      ? { available: true, running: false, lastAt: 1000, lastResult: { ok, pushed: 3, pulled: 1, conflicts: 2, unreadable, error: ok ? undefined : 'cloud offline', memory: 'skipped', logs: [] } }
      : { enabled: true, agents: 2, sealed: true })
    const s = await fresh()
    await s.refreshSync()
    expect(s.getSync()?.agents.last).toEqual({ at: 1000, ok, pushed: 3, pulled: 1, conflicts: 2, unreadable, ...(ok ? {} : { error: 'cloud offline' }) })
    expect(s.getSync()?.agents.last?.unreadable).not.toBe(unreadable)
    expect(s.getSync()?.sealed?.agents).toBe(true)
  })

  it.each([{ unreadable: undefined }, { unreadable: [] as string[] }])('replaces an old unreadable warning after a clean status ($unreadable)', async ({ unreadable }) => {
    let last = { ok: true, unreadable: ['human/'] as string[] | undefined, memory: 'skipped', logs: [] }
    request.mockImplementation(async (_t: unknown, path: string) => path === '/agent/sync/status'
      ? { available: true, running: false, lastAt: 1000, lastResult: last } : { enabled: true, agents: 2 })
    const s = await fresh()
    await s.refreshSync()
    expect(s.getSync()?.agents.last?.unreadable).toEqual(['human/'])
    last = { ...last, unreadable }
    await s.refreshSync()
    expect(s.getSync()?.agents.last).toEqual({ at: 1000, ok: true, pushed: 0, pulled: 0, conflicts: 0 })
  })

  it('does not carry another account’s unreadable records after signing out or switching accounts', async () => {
    let last: { ok: boolean; unreadable: string[] } | null = { ok: true, unreadable: ['agents/private/'] }
    request.mockImplementation(async (_t: unknown, path: string) => path === '/agent/sync/status'
      ? { available: true, running: false, lastAt: last ? 1000 : null, lastResult: last } : { enabled: true, agents: 2 })
    const s = await fresh()
    await s.refreshSync()
    expect(s.getSync()?.agents.last?.unreadable).toEqual(['agents/private/'])
    ;(window as any).tangu.authStatus = async () => ({ loggedIn: false })
    await s.refreshSync()
    expect(s.getSync()?.agents.last).toBeNull()
    ;(window as any).tangu.authStatus = async () => ({ loggedIn: true, accountId: 'https://c::u2' })
    last = null // The engine scopes lastResult to the active account.
    await s.refreshSync()
    expect(s.getSync()?.agents.last).toBeNull()
  })

  it('carries the last agent sync (with its conflict copies) and how many plugins still have unsent changes', async () => {
    request.mockImplementation(async (_t: unknown, path: string) => path === '/agent/sync/status'
      ? { available: true, running: false, lastAt: 1000, lastResult: { ok: false, pushed: 3, pulled: 1, conflicts: 2, error: 'cloud file hash mismatch', memory: 'skipped', logs: [] } }
      : { enabled: true, agents: 2 })
    localStorage.setItem('forsion.pluginSync.a', JSON.stringify({ v: 4, gen: 2, dirty: 5 }))
    localStorage.setItem('forsion.pluginSync.lastOk', '900')
    const s = await fresh()
    await s.refreshSync()
    expect(s.getSync()?.agents).toEqual({ on: true, count: 2, running: false, last: { at: 1000, ok: false, pushed: 3, pulled: 1, conflicts: 2, error: 'cloud file hash mismatch' } })
    expect(s.getSync()?.plugins).toEqual({ on: true, count: 1, pending: 1, lastAt: 900 })
  })

  it('an engine that never synced yet (or an old one without the status route) shows no last result', async () => {
    request.mockImplementation(async (_t: unknown, path: string) => { if (path === '/agent/sync/status') throw new Error('404'); return { enabled: true, agents: 1 } })
    const s = await fresh()
    await s.refreshSync()
    expect(s.getSync()?.agents).toMatchObject({ on: true, last: null })
  })
})

it('unified storage is notice-only, cached per account, and never blocks starting sync', async () => {
  const fetch = (window as any).tangu.cloudFetch
  const cloud = vi.fn(async (o: { path: string }) => o.path === '/storage/ledger' ? { status: 200, json: {
    schemaVersion: 1, complete: true, usage: { usedBytes: 100 }, quota: { limitBytes: 1 }, asOf: '2026-10-21T00:00:00Z',
  } } : fetch(o))
  ;(window as any).tangu.cloudFetch = cloud
  const s = await fresh(); await s.refreshSync(); await s.refreshSync()
  expect(s.getSync()?.storage).toMatchObject({ usedBytes: 100, limitBytes: 1, complete: true })
  expect(cloud.mock.calls.filter(c => c[0].path === '/storage/ledger')).toHaveLength(1)
  expect((await s.setSync('notes', true)).ok).toBe(true)
  ;(window as any).tangu.authStatus = async () => ({ loggedIn: true, accountId: 'other' })
  await s.refreshSync()
  expect(cloud.mock.calls.filter(c => c[0].path === '/storage/ledger')).toHaveLength(2)
})

it('enforced unified storage is displayed but does not turn off download-capable sync', async () => {
 const fetch=(window as any).tangu.cloudFetch;
 (window as any).tangu.cloudFetch=async(o:{path:string})=>o.path==='/storage/ledger'?{status:200,json:{schemaVersion:1,complete:true,enforcement:true,usage:{usedBytes:200},quota:{limitBytes:100},asOf:'2026-10-21T00:00:00Z'}}:fetch(o);
 const s=await fresh();await s.refreshSync();expect(s.getSync()?.storage?.enforcement).toBe(true);
 expect((await s.setSync('notes',true)).ok).toBe(true);
});


describe('folder rules first',()=>{
 it('an unavailable rules backend still prevents eager legacy uploads',async()=>{
  ;(window as any).tangu.cloudInvoke=vi.fn(async()=>({ok:false,error:'content_http_503'}))
  const s=await fresh();await s.refreshSync();request.mockClear();await s.applySyncChoices({notes:true,agents:true,plugins:true})
  expect(s.getSync()?.contentRules).toBe(true);expect(rs.set).not.toHaveBeenCalled();expect(rs.run).not.toHaveBeenCalled()
  expect(request.mock.calls.some(c=>c[1]==='/agent/sync/default'&&c[2]?.method==='PUT')).toBe(false)
 })

 it('opens folder rules without starting legacy uploads from first-login choices',async()=>{
  ;(window as any).tangu.cloudInvoke=vi.fn(async()=>({ok:true,value:{available:true}}))
  const s=await fresh();await s.refreshSync();request.mockClear();await s.applySyncChoices({notes:true,agents:true,plugins:true})
  expect(s.getSync()?.contentRules).toBe(true);expect(rs.set).not.toHaveBeenCalled();expect(rs.run).not.toHaveBeenCalled()
  expect(request.mock.calls.some(c=>c[1]==='/agent/sync/default'&&c[2]?.method==='PUT')).toBe(false)
  expect(JSON.parse(localStorage.getItem(s.PENZOR_FOCUS)!)).toMatchObject({page:'sync'})
 })
})

// 11-08:引导收尾不再跳蓬洲云「同步」页;智库勾了才开,云端已有东西要定的交给首登卡片
describe('onboarding finish with folder rules', () => {
  const channels = (preview: unknown, fail?: string) => {
    const calls: Array<[string, ...unknown[]]> = []
    ;(window as any).tangu.cloudInvoke = vi.fn(async (ch: string, ...a: unknown[]) => {
      calls.push([ch, ...a])
      // 老 Extend:没有智库同步 v2 的通道(真机上 invoke 抛「not a Forsion Extend channel」→ 旧同步在管)
      if (ch.startsWith('vaultsync:')) throw new Error(`not a Forsion Extend channel: ${ch}`)
      if (ch === 'penzor:sync:get') return { ok: true, value: { available: true } }
      if (fail && ch === fail) return { ok: false, error: 'boom' }
      if (ch === 'penzor:sync:setup') return { ok: true, value: preview }
      return { ok: true, value: null }
    })
    return calls
  }
  const pick = { notes: true, agents: false, plugins: false }

  it('notes left unticked: records the decision, does not switch to Penzor', async () => {
    const calls = channels(null)
    const s = await fresh(); await s.refreshSync()
    await s.applyOnboardingSync({ ...pick, notes: false }, ['plugins'])
    expect(localStorage.getItem(s.PENZOR_FOCUS)).toBeNull()
    expect(calls.some(([ch]) => ch === 'penzor:sync:setup')).toBe(false)
    expect(s.getSync()?.decided).toBe(true)
  })

  it('nothing to decide (first computer): applies the vault-only preview silently', async () => {
    const calls = channels({ token: 't1', upload: 4, download: 0, conflicts: 0, bytes: 10 })
    const s = await fresh(); await s.refreshSync()
    const out = await s.applyOnboardingSync(pick, ['notes'])
    expect(out.every((r) => r.ok)).toBe(true)
    expect(calls.find(([ch]) => ch === 'penzor:sync:setup')?.[1]).toMatchObject({ notes: true, profile: false, agents: false, agentSlugs: [] })
    expect(calls.find(([ch]) => ch === 'penzor:sync:apply')?.[1]).toBe('t1')
    expect(localStorage.getItem(s.PENZOR_FOCUS)).toBeNull()
    expect(s.getSync()?.decided).toBe(true)
  })

  it('cloud already has data: leaves it to the first sign-in card, no jump', async () => {
    const calls = channels({ token: 't2', upload: 0, download: 12, conflicts: 0, bytes: 0 })
    const s = await fresh(); await s.refreshSync()
    const seen: boolean[] = []
    s.subscribeSync(() => seen.push(!!s.getSync()?.applying))
    await s.applyOnboardingSync(pick, ['notes'])
    expect(calls.some(([ch]) => ch === 'penzor:sync:apply')).toBe(false)
    expect(localStorage.getItem(s.PENZOR_FOCUS)).toBeNull()
    expect(seen).toContain(true)
    expect(s.getSync()?.applying).toBe(false)
    expect(s.getSync()?.decided).toBe(false)
    expect(s.wantsSyncCard(s.getSync(), true)).toBe(true)
    expect(s.wantsSyncCard({ ...s.getSync()!, applying: true }, true)).toBe(false)
  })

  it('already set up on this computer: just records the decision', async () => {
    channels(null)
    const s = await fresh(); await s.refreshSync()
    await s.applyOnboardingSync(pick, ['notes'])
    expect(s.getSync()?.decided).toBe(true)
    expect(localStorage.getItem(s.PENZOR_FOCUS)).toBeNull()
  })

  it('a failed preview is not recorded as decided (the card asks again)', async () => {
    channels(null, 'penzor:sync:setup')
    const s = await fresh(); await s.refreshSync()
    const out = await s.applyOnboardingSync(pick, ['notes'])
    expect(out.at(-1)).toMatchObject({ ok: false, error: 'boom' })
    expect(s.getSync()?.decided).toBe(false)
    expect(s.getSync()?.applying).toBe(false)
  })
})

// 2026-11-27 智库同步统一方案第 0 步:Agents 与插件数据先封住。读数照实,开关的动作一个都不做;human/ 那条 POST /agent/sync 照发
describe('sealed agents and plugin data', () => {
  const lsDump = () => Object.fromEntries(Object.keys(localStorage).filter((k) => !k.startsWith('forsion.sync.decided.')).sort().map((k) => [k, localStorage.getItem(k)]))
  const writes = () => request.mock.calls.filter(([, , init]) => (init as RequestInit | undefined)?.method && (init as RequestInit).method !== 'GET').map(([, path, init]) => `${(init as RequestInit).method} ${path}`)
  beforeEach(() => { seal.agents = true; seal.plugins = true })

  it('the snapshot reports what is stored plus sealed', async () => {
    request.mockImplementation(async (_t: unknown, path: string) => (path === '/agent/sync/status' ? { running: false, lastAt: null, lastResult: null } : { enabled: true, agents: 3, sealed: true }))
    localStorage.setItem('forsion.pluginSync.off', '1')
    const s = await fresh(); await s.refreshSync()
    expect(s.getSync()).toMatchObject({ agents: { on: true, count: 3 }, plugins: { on: false }, sealed: { agents: true, plugins: true } })
  })

  it('the engine saying sealed is enough to lock the agents switch', async () => {
    seal.agents = false
    request.mockImplementation(async (_t: unknown, path: string) => (path === '/agent/sync/status' ? null : { enabled: false, agents: 1, sealed: true }))
    const s = await fresh(); await s.refreshSync()
    expect(s.getSync()?.sealed).toEqual({ agents: true, plugins: true })
    expect(s.syncKindSealed('agents')).toBe(true)
  })

  it('setSync on a sealed kind writes nothing (no plugin key, no PUT, no old desktop flag, no page jump) and answers ok', async () => {
    localStorage.setItem('forsion.pluginSync.off', '1')
    const s = await fresh(); await s.refreshSync()
    request.mockClear()
    const before = lsDump()
    for (const [kind, on] of [['plugins', true], ['plugins', false], ['agents', true], ['agents', false]] as const) {
      expect(await s.setSync(kind, on)).toEqual({ ok: true })
    }
    expect(lsDump()).toEqual(before)
    expect(writes()).toEqual([])
    expect((window as any).tangu.setConfig).not.toHaveBeenCalled()
    // 新同步(按条规则)那版原来会跳去蓬洲云:封着也不跳
    ;(window as any).tangu.cloudInvoke = vi.fn(async () => ({ ok: true, value: { available: true } }))
    await s.refreshSync()
    expect(await s.setSync('agents', true)).toEqual({ ok: true })
    expect(localStorage.getItem(s.PENZOR_FOCUS)).toBeNull()
  })

  it('first sign-in card start: only notes moves; plugin key and agent consent stay byte-identical', async () => {
    const s = await fresh(); await s.refreshSync()
    request.mockClear()
    const before = lsDump()
    const out = await s.applySyncChoices({ notes: true, agents: true, plugins: false })
    expect(out).toEqual([{ ok: true }]) // 只有智库那一项
    expect(cfg.backend).toBe('penzor')
    expect(writes()).toEqual([])
    expect((window as any).tangu.setConfig).not.toHaveBeenCalled()
    expect(lsDump()).toEqual(before)
    expect(s.getSync()?.decided).toBe(true)
  })

  it('onboarding finish (folder rules): the setup payload never carries plugins or agents, and the plugin key is untouched', async () => {
    const calls: Array<[string, ...unknown[]]> = []
    ;(window as any).tangu.cloudInvoke = vi.fn(async (ch: string, ...a: unknown[]) => {
      calls.push([ch, ...a])
      if (ch.startsWith('vaultsync:')) throw new Error(`not a Forsion Extend channel: ${ch}`) // 老 Extend
      if (ch === 'penzor:sync:get') return { ok: true, value: { available: true } }
      if (ch === 'penzor:sync:setup') return { ok: true, value: { token: 't', upload: 1, download: 0, conflicts: 0, bytes: 1 } }
      return { ok: true, value: null }
    })
    const s = await fresh(); await s.refreshSync()
    const before = lsDump()
    await s.applyOnboardingSync({ notes: true, agents: false, plugins: true }, ['notes', 'plugins'])
    expect(calls.find(([ch]) => ch === 'penzor:sync:setup')?.[1]).toEqual({ notes: true, profile: false, plugins: false, agents: false, agentSlugs: [] })
    expect(lsDump()).toEqual(before)
    await s.applyOnboardingSync({ notes: false, agents: false, plugins: false }, ['plugins'])
    expect(lsDump()).toEqual(before)
  })

  it('the card asks only about notes', async () => {
    const s = await fresh()
    const snap = { signedIn: true, decided: false, applying: false, notes: { available: true, on: true }, agents: { on: false }, plugins: { on: false }, sealed: { agents: true, plugins: true } } as any
    expect(s.wantsSyncCard(snap, true)).toBe(false)
    expect(s.wantsSyncCard({ ...snap, notes: { available: true, on: false } }, true)).toBe(true)
    expect(s.wantsSyncCard({ ...snap, sealed: undefined }, true)).toBe(true) // 没封时插件 / Agents 关着照样问
  })

  it('sync now still asks the engine to sync (it carries About me and the default calendar)', async () => {
    request.mockImplementation(async (_t: unknown, path: string) => (path === '/agent/sync/status' ? null : { enabled: true, agents: 1, sealed: true }))
    const s = await fresh(); await s.refreshSync()
    request.mockClear(); request.mockResolvedValue({})
    await s.runSyncNow()
    expect(writes()).toEqual(['POST /agent/sync'])
  })
})

// 智库同步第 2 步:问不出是哪套同步(v2 通道在但读失败)时,引导不走旧的开启流程、不记「点过了」(Codex P1-7)
describe('onboarding finish when the sync mode is unknown', () => {
  it('a failing v2 status leaves the decision open and never calls the old setup', async () => {
    const calls: Array<[string, ...unknown[]]> = []
    ;(window as any).tangu.cloudInvoke = vi.fn(async (ch: string, ...a: unknown[]) => {
      calls.push([ch, ...a])
      if (ch.startsWith('vaultsync:')) return { ok: false, error: 'timeout' }
      if (ch === 'penzor:sync:get') return { ok: true, value: { available: true } }
      return { ok: true, value: null }
    })
    const s = await fresh(); await s.refreshSync()
    const out = await s.applyOnboardingSync({ notes: true, agents: false, plugins: false }, ['notes'])
    expect(out.some((r) => !r.ok)).toBe(true)
    expect(calls.some(([ch]) => ch === 'penzor:sync:setup')).toBe(false)
    expect(s.getSync()?.decided).not.toBe(true)
  })
})

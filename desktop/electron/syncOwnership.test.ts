/**
 * 智库同步第 2 步 H 包:认领按库根(契约 §3.7、实现期修订 H-1 第 5 条)。
 * - readConfig 遮罩:有 syncOwnershipV2 只滤掉接手的根(符号链接、尾斜杠、大小写都认成同一个);老的全局认领 / 配置读不了 = 整份遮掉;
 * - ownership.set:human 没变不碰引擎;engine→content 先改引擎位并读回再落盘,content→engine 反过来;中途失败回滚;老引擎读不回就抛;
 * - syncOwnershipV2 落盘:读坏的配置不当成「没认领」,也不被这一写盖掉;别的账号、条目同步注册表原样留着。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, parse, resolve } from 'node:path'

const env = vi.hoisted(() => ({ userData: '', account: 'https://cloud.test/api::alice' as string | null }))
vi.mock('electron', () => ({ app: { getPath: () => env.userData } }))
vi.mock('./forsionHome', () => ({ isDevMode: () => false, forsionHomeDir: () => env.userData }))
vi.mock('./forsionAuth', () => ({ loadTanguCreds: () => ({ cloudUrl: 'https://cloud.test/api', token: '' }) }))
vi.mock('../shared/forsionAccount', () => ({ forsionAccountId: () => env.account }))
vi.mock('./amadeus/fs/vaultHandlers', () => ({ withTextWriteLock: async (_p: string, fn: () => Promise<void>) => fn() }))

import { canonRoot, contentSyncOwnedStrict, contentSyncOwnership, contentSyncOwnershipV2, maskAmadeusConfig, readMaskedAmadeusConfig, readOfflineContentOwns, setOfflineContentOwner, type OwnershipRead } from './contentSyncHost'
import { legacySyncOwnership } from './legacySyncOwnership'
import { bumpSyncOwnershipHumanGeneration, cloudAccountNamespace, foldLegacySyncOwnership, readConfig, readLegacyEntryRoots, readSyncOwnershipDisk, readSyncOwnershipV2, writeConfig, writeSyncOwnershipV2, type SyncOwnershipV2 } from './amadeus/settings'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'forsion-owner-')); env.userData = dir; env.account = 'https://cloud.test/api::alice' })
afterEach(() => { vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }) })

const entry = (vaultRoot: string) => ({ vaultRoot, cloudName: 'V', entries: [{ path: 'a.md', kind: 'page' as const }] })
const vaultA = resolve('/x/VaultA')
const vaultB = resolve('/x/VaultB')

describe('readConfig mask by root', () => {
  it('filters only the taken-over roots; symlinked, trailing-slash and differently-cased spellings are the same root', () => {
    const a = join(dir, 'VaultA'), b = join(dir, 'VaultB'), link = join(dir, 'link-to-A')
    mkdirSync(a); mkdirSync(b); symlinkSync(a, link, process.platform === 'win32' ? 'junction' : 'dir')
    const cfg = { cloudSync: { enabled: true, vaultId: 'v1' }, entrySync: [entry(link + '/'), entry(b)] }
    const own: OwnershipRead = { kind: 'v2', value: { entryRoots: [a], mirror: 'keep', human: 'engine' } }
    const masked = maskAmadeusConfig(cfg, own, false)
    expect(masked.entrySync.map((v) => v.vaultRoot)).toEqual([b])
    expect(masked.cloudSync).toEqual({ enabled: true, vaultId: 'v1' }) // mirror keep = 照用户的开关
    expect(cfg.entrySync).toHaveLength(2) // 原配置不动
    const differentCase = join(dir, 'vaulta')
    if (existsSync(differentCase)) {
      expect(maskAmadeusConfig({ ...cfg, entrySync: [entry(differentCase)] }, own, false).entrySync).toEqual([])
    }
    if (process.platform === 'win32') {
      const alternateDrive = a[0].toLowerCase() + a.slice(1).replace(/\\/g, '/') + '/'
      expect(maskAmadeusConfig({ ...cfg, entrySync: [entry(alternateDrive)] }, own, false).entrySync).toEqual([])
    }
    expect(maskAmadeusConfig(cfg, { kind: 'v2', value: { entryRoots: [], mirror: 'off', human: 'engine' } }, false)).toEqual({ ...cfg, cloudSync: { enabled: false, vaultId: 'v1' } })
  })

  it('unknown ownership or the legacy global claim masks everything; no v2 and no claim leaves the config alone', () => {
    const cfg = { cloudSync: { enabled: true }, entrySync: [entry('/x/VaultA')] }
    expect(maskAmadeusConfig(cfg, { kind: 'unknown' }, false)).toEqual({ cloudSync: { enabled: false }, entrySync: [] })
    expect(maskAmadeusConfig(cfg, { kind: 'v2', value: { entryRoots: [], mirror: 'keep', human: 'engine' } }, true)).toEqual({ cloudSync: { enabled: false }, entrySync: [] })
    expect(maskAmadeusConfig(cfg, { kind: 'none' }, false)).toBe(cfg)
  })

  it('canonRoot keeps a filesystem root and strips trailing separators elsewhere', () => {
    const root = parse(dir).root
    expect(canonRoot(root)).toBe(root)
    expect(canonRoot(join(dir, 'missing') + '//')).toBe(join(dir, 'missing'))
  })
})

describe('syncOwnershipV2 persistence', () => {
  const v2: SyncOwnershipV2 = { entryRoots: ['/x/VaultA'], mirror: 'keep', human: 'engine' }
  it('round-trips next to the entry registry and other accounts without touching them', async () => {
    await writeConfig({ entrySync: [entry('/x/VaultA')] })
    env.account = 'https://cloud.test/api::bob'
    await writeConfig({ entrySync: [entry('/x/VaultB')] })
    env.account = 'https://cloud.test/api::alice'
    await writeSyncOwnershipV2('https://cloud.test/api::alice', v2)
    expect(await readSyncOwnershipV2('https://cloud.test/api::alice')).toEqual(v2)
    expect(await readSyncOwnershipV2('https://cloud.test/api::bob')).toBeNull()
    expect((await readConfig()).entrySync).toEqual([entry('/x/VaultA')])
    await writeConfig({ entrySync: [entry('/x/VaultA'), entry('/x/VaultC')] }) // 普通的配置写不会把认领冲掉
    expect(await readSyncOwnershipV2('https://cloud.test/api::alice')).toEqual(v2)
    expect((await readConfig('https://cloud.test/api::bob')).entrySync).toEqual([entry('/x/VaultB')])
    await writeSyncOwnershipV2('https://cloud.test/api::alice', null)
    expect(await readSyncOwnershipV2('https://cloud.test/api::alice')).toBeNull()
  })

  it('an unreadable config is "unknown", not "no claim", and is never overwritten by an ownership write', async () => {
    const file = join(dir, 'amadeus-config.json')
    writeFileSync(file, '{"cloudAccounts":')
    await expect(readSyncOwnershipV2('https://cloud.test/api::alice')).rejects.toThrow()
    await expect(writeSyncOwnershipV2('https://cloud.test/api::alice', v2)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe('{"cloudAccounts":')
  })
})

describe('ownership seam', () => {
  const A = 'https://cloud.test/api::alice'
  function fixture(opts: { v2?: SyncOwnershipV2 | null; legacy?: boolean; engine?: { human: boolean; agents: boolean } | 'old'; mode?: 'managed' | 'external' } = {}) {
    let stored: SyncOwnershipV2 | null = opts.v2 ?? null
    const engine = opts.engine === 'old' ? null : { ...(opts.engine ?? { human: false, agents: false }) }
    const log: string[] = []
    const host = {
      accountId: () => env.account,
      ensureBackend: vi.fn(async () => { log.push('ensureBackend') }),
      backendStatus: () => (opts.mode === 'external' ? { state: 'stopped', url: null } : { state: 'ready', url: 'http://127.0.0.1:9' }),
      engineToken: () => 't',
      loadConfig: async () => ({ mode: opts.mode ?? 'managed' }),
      dataDir: () => dir,
      stopSync: vi.fn(async () => {}),
      restartSync: vi.fn(async () => { log.push('restart') }),
      readV2: vi.fn(async () => stored),
      foldLegacyOwnership: async () => legacySyncOwnership([vaultA, vaultB], stored),
      writeV2: vi.fn(async (_a: string, next: SyncOwnershipV2 | null) => { log.push(`v2:${next ? next.human : 'null'}`); stored = next }),
      legacyOwned: () => opts.legacy === true,
      log: (m: string) => log.push(m),
    }
    const fetchFixture = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.includes('/content-touched')) { log.push('touched'); return engine ? new Response('{"ok":true}') : new Response('', { status: 404 }) }
      if (!engine) return new Response('', { status: 404 })
      if (init?.method === 'PUT') { const b = JSON.parse(String(init.body)); log.push(`engine:${b.human}`); if (typeof b.human === 'boolean') engine.human = b.human; return new Response('{}') }
      return new Response(JSON.stringify(engine))
    })
    vi.stubGlobal('fetch', fetchFixture)
    return { host, log, fetchFixture, engine, stored: () => stored, seam: contentSyncOwnershipV2(host) }
  }

  it('get without v2: legacy global claim reads as all roots / mirror off / human content; otherwise nothing is taken', async () => {
    expect(await fixture({ legacy: true }).seam.get(A)).toEqual({ entryRoots: [vaultA, vaultB], mirror: 'off', human: 'content' })
    expect(await fixture().seam.get(A)).toEqual({ entryRoots: [], mirror: 'keep', human: 'engine' })
  })

  it('takes over an entry root without touching the engine when human does not change (path A at startup)', async () => {
    const f = fixture({ engine: 'old' })
    await f.seam.set({ entryRoots: [vaultA], mirror: 'keep', human: 'engine' }, A)
    expect(f.fetchFixture).not.toHaveBeenCalled()
    expect(f.host.ensureBackend).not.toHaveBeenCalled()
    expect(f.log).toEqual(['v2:engine', 'restart'])
    expect(f.stored()).toEqual({ entryRoots: [vaultA], mirror: 'keep', human: 'engine' })
  })

  it('engine -> content: revokes the engine first and reads it back, then persists; a failed persist rolls the engine bit back', async () => {
    const f = fixture()
    await f.seam.set({ entryRoots: [], mirror: 'off', human: 'content' }, A)
    expect(f.log.filter((x) => !x.startsWith('ensure'))).toEqual(['engine:true', 'v2:content', 'restart'])
    expect(f.engine).toEqual({ human: true, agents: false })
    const g = fixture()
    g.host.writeV2.mockImplementationOnce(async () => { throw new Error('disk full') })
    await expect(g.seam.set({ entryRoots: [], mirror: 'off', human: 'content' }, A)).rejects.toThrow('disk full')
    expect(g.engine).toEqual({ human: false, agents: false })
    expect(g.stored()).toBeNull()
    expect(g.host.restartSync).not.toHaveBeenCalled()
  })

  it('content -> engine: drops the v2 grant first, then gives human back to the engine; a failed engine write restores v2', async () => {
    const prev: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'off', human: 'content' }
    const f = fixture({ v2: prev, engine: { human: true, agents: true } })
    await f.seam.set({ entryRoots: [vaultA], mirror: 'off', human: 'engine' }, A)
    expect(f.log.filter((x) => !x.startsWith('ensure'))).toEqual(['v2:engine', 'engine:false', 'restart'])
    expect(f.engine).toEqual({ human: false, agents: true }) // agents 那一位不动
    const g = fixture({ v2: prev, engine: { human: true, agents: true } })
    g.fetchFixture.mockImplementationOnce(async () => new Response('', { status: 500 }))
    await expect(g.seam.set({ entryRoots: [vaultA], mirror: 'off', human: 'engine' }, A)).rejects.toThrow()
    expect(g.stored()).toEqual(prev)
  })

  it.each([true, false])('preserves a newly persisted off during set rollback (engine return confirmed: %s)', async confirmed => {
    const prev: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'content' }
    await writeSyncOwnershipV2(A, prev)
    const f = fixture({ engine: confirmed ? { human: true, agents: false } : 'old' })
    if (confirmed) f.fetchFixture.mockImplementationOnce(async () => new Response('', { status: 500 }))
    const patch = vi.fn(async () => false)
    const seam = contentSyncOwnershipV2({
      ...f.host, readV2: readSyncOwnershipV2, writeV2: writeSyncOwnershipV2, patchMirrorRetired: patch,
    })
    let running = true
    f.host.restartSync.mockImplementationOnce(async () => {
      // The restart can re-enter both the account queue and the config queue.
      await seam.patchMirrorRetired!(A, { vaultId: 'v', from: false, to: true }, () => true)
      const value = await seam.get(A)
      running = maskAmadeusConfig({ cloudSync: { enabled: true } }, { kind: 'v2', value }, false).cloudSync.enabled
    })
    await expect(seam.set({ entryRoots: [vaultB], mirror: 'off', human: 'engine' }, A)).rejects.toThrow(
      confirmed ? 'Content sync ownership failed (500)' : 'engine_owner_unverifiable',
    )
    expect(await readSyncOwnershipV2(A)).toEqual({ ...prev, mirror: 'off', human: confirmed ? 'content' : 'engine' })
    expect(f.host.restartSync).toHaveBeenCalledOnce()
    expect(patch).toHaveBeenCalledOnce()
    expect(running).toBe(false)
  })

  it('restores the legacy Human owner when a failed set first persisted off', async () => {
    const f = fixture({ legacy: true, engine: { human: true, agents: false } })
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(join(dir, 'content-sync', cloudAccountNamespace(A) + '.json'), '{"owned":true}')
    await writeSyncOwnershipV2(A, null)
    await writeConfig({ entrySync: [entry(vaultA), entry(vaultB)] }, A)
    const seam = contentSyncOwnershipV2({
      ...f.host, readV2: readSyncOwnershipV2, writeV2: writeSyncOwnershipV2, legacyOwned: contentSyncOwnedStrict, foldLegacyOwnership: foldLegacySyncOwnership,
    })
    const previous = await seam.get(A)
    f.fetchFixture.mockImplementationOnce(async () => new Response('', { status: 500 }))
    await expect(seam.set({ ...previous, human: 'engine' }, A)).rejects.toThrow('Content sync ownership failed (500)')
    expect(f.engine?.human).toBe(true)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...previous, entryRoots: [] })
    expect(await seam.get(A)).toEqual(previous)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...previous, entryRoots: [] })
  })

  it('an engine without the read-back endpoint makes a human change fail instead of guessing', async () => {
    const f = fixture({ engine: 'old' })
    await expect(f.seam.set({ entryRoots: [], mirror: 'off', human: 'content' }, A)).rejects.toThrow('engine_owner_unverifiable')
    expect(f.stored()).toBeNull()
  })

  it('a read-back that disagrees fails the handover', async () => {
    const f = fixture()
    f.fetchFixture.mockImplementation(async (input, init) => init?.method === 'PUT' ? new Response('{}') : new Response(JSON.stringify({ human: false, agents: false })))
    await expect(f.seam.set({ entryRoots: [], mirror: 'off', human: 'content' }, A)).rejects.toThrow('engine_owner_mismatch')
    expect(f.stored()).toBeNull()
  })

  it('external engine mode writes and reads the owner file directly, one bit at a time', async () => {
    const f = fixture({ mode: 'external' })
    await f.seam.set({ entryRoots: [], mirror: 'keep', human: 'content' }, A)
    expect(f.fetchFixture).not.toHaveBeenCalled()
    expect(readOfflineContentOwns(dir, A)).toEqual({ human: true, agents: false })
    setOfflineContentOwner(dir, A, true) // 老 claim:两位一起
    expect(readOfflineContentOwns(dir, A)).toEqual({ human: true, agents: true })
    await f.seam.set({ entryRoots: [], mirror: 'keep', human: 'engine' }, A)
    expect(readOfflineContentOwns(dir, A)).toEqual({ human: false, agents: true })
  })

  it('touched only notifies: no owner write, an old engine (404) is ignored, a stale account is refused', async () => {
    const f = fixture()
    await f.seam.touched(A)
    expect(f.log).toEqual(['touched'])
    expect(f.engine).toEqual({ human: false, agents: false })
    await fixture({ engine: 'old' }).seam.touched(A)
    env.account = 'https://cloud.test/api::bob'
    await expect(f.seam.touched(A)).rejects.toThrow('account_changed')
  })

  it('the legacy claim(bool) path is unchanged for old Extend builds', async () => {
    const restartSync = vi.fn(async () => {}), stopSync = vi.fn(async () => {})
    const legacy = contentSyncOwnership({ accountId: () => env.account, ensureBackend: async () => {}, backendStatus: () => ({ state: 'stopped', url: null as unknown as string }), engineToken: () => 't', loadConfig: async () => ({ mode: 'external' }), dataDir: () => dir, stopSync, restartSync })
    await legacy.claim(true, A)
    expect(readOfflineContentOwns(dir, A)).toEqual({ human: true, agents: true })
    expect(JSON.parse(readFileSync(join(dir, 'agents/.cloudsync-default.json'), 'utf8')).accounts).toMatchObject({}) // 文件照旧写在 agents/ 下
    expect(stopSync).toHaveBeenCalledOnce()
    await legacy.claim(false, A)
    expect(readOfflineContentOwns(dir, A)).toEqual({ human: false, agents: false })
    expect(restartSync).toHaveBeenCalledOnce()
  })

  it('content -> engine: an engine that saved the bit but answered 500 (its mirror step failed) is read back, not rolled back into two writers', async () => {
    const prev: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'off', human: 'content' }
    const f = fixture({ v2: prev, engine: { human: true, agents: true } })
    f.fetchFixture.mockImplementationOnce(async (_input, init) => { f.engine!.human = JSON.parse(String(init!.body)).human; return new Response('', { status: 500 }) })
    await f.seam.set({ ...prev, human: 'engine' }, A)
    expect(f.engine!.human).toBe(false)
    expect(f.stored()?.human).toBe('engine')
  })

  it('content -> engine: when the engine bit cannot be confirmed back, content stays stopped (v2 human stays engine) and the call fails', async () => {
    const prev: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'off', human: 'content' }
    const f = fixture({ v2: prev, engine: { human: true, agents: true } })
    // 引擎每次 PUT 都落了盘却回 500,GET 也读不回:宿主不知道引擎那一位是什么
    f.fetchFixture.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') f.engine!.human = JSON.parse(String(init.body)).human
      return new Response('', { status: 500 })
    })
    await expect(f.seam.set({ ...prev, human: 'engine' }, A)).rejects.toThrow()
    expect(f.stored()?.human).toBe('engine')
    expect(f.stored()?.entryRoots).toEqual([vaultA])
    expect(f.host.restartSync).not.toHaveBeenCalled()
  })

  it('two set() calls in opposite directions run one after the other, so v2 and the engine bit always agree', async () => {
    const prev: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'off', human: 'content' }
    const f = fixture({ v2: prev, engine: { human: true, agents: true } })
    await Promise.all([
      f.seam.set({ ...prev, human: 'engine' }, A),
      f.seam.set({ entryRoots: [vaultA, vaultB], mirror: 'off', human: 'content' }, A),
    ])
    expect(f.stored()?.human === 'content').toBe(f.engine!.human === true)
    expect(f.stored()).toEqual({ entryRoots: [vaultA, vaultB], mirror: 'off', human: 'content' })
  })

  it('the legacy claim(bool) in external mode keeps the pre-step-2 file shape (owner only, never contentOwns)', () => {
    const file = join(dir, 'agents/.cloudsync-default.json')
    setOfflineContentOwner(dir, A, true)
    const on = Object.values(JSON.parse(readFileSync(file, 'utf8')).accounts)[0] as Record<string, unknown>
    expect(on).toMatchObject({ enabled: false, owner: 'content' })
    expect(on).not.toHaveProperty('contentOwns')
    setOfflineContentOwner(dir, A, false)
    const off = Object.values(JSON.parse(readFileSync(file, 'utf8')).accounts)[0] as Record<string, unknown>
    expect(off).not.toHaveProperty('owner')
    expect(off).not.toHaveProperty('contentOwns')
  })

  // ── 第 3 步 H3 定稿第 1 节:mirrorRetired(只停镜像)──
  const RETIRED: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'engine', mirrorRetired: true }
  const lastWrite = (f: ReturnType<typeof fixture>) => f.host.writeV2.mock.calls.at(-1)![1] as SyncOwnershipV2

  it('mirrorRetired: a set without the field keeps the value on disk (a rebuilt object cannot drop the retirement)', async () => {
    const f = fixture({ v2: RETIRED, engine: 'old' })
    await f.seam.set({ entryRoots: [vaultA, vaultB], mirror: 'keep', human: 'engine' }, A)
    expect(lastWrite(f)).toEqual({ ...RETIRED, entryRoots: [vaultA, vaultB] })
    expect(await f.seam.get(A)).toEqual({ ...RETIRED, entryRoots: [vaultA, vaultB] })
    expect(f.host.restartSync).toHaveBeenCalledTimes(1)
  })

  it('mirrorRetired: an explicit true in set cannot retire the mirror', async () => {
    const f = fixture({ v2: { entryRoots: [], mirror: 'keep', human: 'engine' }, engine: 'old' })
    await f.seam.set({ entryRoots: [], mirror: 'keep', human: 'engine', mirrorRetired: true }, A)
    expect(lastWrite(f)).not.toHaveProperty('mirrorRetired')
    expect(await f.seam.get(A)).not.toHaveProperty('mirrorRetired')
    expect(f.host.restartSync).toHaveBeenCalledOnce()
    expect(f.fetchFixture).not.toHaveBeenCalled()
  })

  it('mirrorRetired: get carries it only when true on disk; set ignores even a malformed caller flag', async () => {
    expect(await fixture({ v2: { entryRoots: [], mirror: 'keep', human: 'engine', mirrorRetired: false } }).seam.get(A)).not.toHaveProperty('mirrorRetired')
    expect(await fixture().seam.get(A)).not.toHaveProperty('mirrorRetired')
    expect(await fixture({ legacy: true }).seam.get(A)).not.toHaveProperty('mirrorRetired')
    const f = fixture({ v2: RETIRED })
    await f.seam.set({ ...RETIRED, mirrorRetired: 'yes' as unknown as boolean }, A)
    expect(lastWrite(f)).toEqual(RETIRED)
  })

  it('lets a restart write ownership again after the outer set has committed', async () => {
    const f = fixture({ v2: RETIRED, engine: 'old' })
    f.host.restartSync.mockImplementationOnce(() => f.seam.set({ ...RETIRED, entryRoots: [vaultB] }, A))
    await f.seam.set(RETIRED, A)
    expect(lastWrite(f)).toEqual({ ...RETIRED, entryRoots: [vaultB] })
  })

  it('mirrorRetired survives the rollback when the engine bit cannot be confirmed back (content -> engine)', async () => {
    const prev: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'content', mirrorRetired: true }
    const f = fixture({ v2: prev, engine: { human: true, agents: true } })
    f.fetchFixture.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') f.engine!.human = JSON.parse(String(init.body)).human
      return new Response('', { status: 500 })
    })
    await expect(f.seam.set({ entryRoots: [vaultA], mirror: 'keep', human: 'engine' }, A)).rejects.toThrow()
    expect(f.stored()).toEqual({ ...prev, human: 'engine' })
  })
})

describe('mirrorRetired: mask and persistence (H3 final interface §1)', () => {
  const A = 'https://cloud.test/api::alice'
  const cfg = { cloudSync: { enabled: true, vaultId: 'v1' }, entrySync: [entry(vaultA), entry(vaultB)] }

  it('keep + mirrorRetired only adds cloudSync.mirror:false (enabled untouched); off still lands as enabled:false; unknown / legacy still mask everything', () => {
    const v2 = (over: Partial<SyncOwnershipV2>): OwnershipRead => ({ kind: 'v2', value: { entryRoots: [vaultA], mirror: 'keep', human: 'engine', ...over } })
    expect(maskAmadeusConfig(cfg, v2({}), false)).toEqual({ ...cfg, entrySync: [entry(vaultB)] })
    expect(maskAmadeusConfig(cfg, v2({ mirrorRetired: true }), false)).toEqual({ cloudSync: { enabled: true, vaultId: 'v1', mirror: false }, entrySync: [entry(vaultB)] })
    expect(maskAmadeusConfig(cfg, v2({ mirrorRetired: false }), false)).toEqual({ ...cfg, entrySync: [entry(vaultB)] })
    expect(maskAmadeusConfig(cfg, v2({ mirror: 'off' }), false)).toEqual({ cloudSync: { enabled: false, vaultId: 'v1' }, entrySync: [entry(vaultB)] })
    expect(maskAmadeusConfig(cfg, v2({ mirror: 'off', mirrorRetired: true }), false)).toEqual({ cloudSync: { enabled: false, vaultId: 'v1' }, entrySync: [entry(vaultB)] })
    expect(maskAmadeusConfig(cfg, v2({ mirrorRetired: true }), true)).toEqual({ cloudSync: { enabled: false, vaultId: 'v1' }, entrySync: [] })
    expect(cfg.cloudSync).toEqual({ enabled: true, vaultId: 'v1' }) // 原配置不动
  })

  it('rejects malformed stored mirrorRetired on strict reads and writes', async () => {
    const ns = createHash('sha256').update(A).digest('hex')
    const file = join(dir, 'amadeus-config.json')
    const own = (v: unknown) => writeFileSync(file, JSON.stringify({ cloudAccounts: { [ns]: { syncOwnershipV2: { entryRoots: [vaultA], mirror: 'keep', human: 'engine', mirrorRetired: v } } } }))
    own(true)
    expect(await readSyncOwnershipV2(A)).toEqual({ entryRoots: [vaultA], mirror: 'keep', human: 'engine', mirrorRetired: true })
    own('true')
    await expect(readSyncOwnershipV2(A)).rejects.toThrow('syncOwnershipV2 is malformed')
    own(1)
    await expect(readSyncOwnershipV2(A)).rejects.toThrow('syncOwnershipV2 is malformed')
    await expect(writeSyncOwnershipV2(A, { entryRoots: [], mirror: 'keep', human: 'engine' })).rejects.toThrow('syncOwnershipV2 is malformed')
    expect(JSON.parse(readFileSync(file, 'utf8')).cloudAccounts[ns].syncOwnershipV2.mirrorRetired).toBe(1)
  })

  it('preserves the current disk flag in both a stale claim write and a rollback to no claim', async () => {
    const file = join(dir, 'amadeus-config.json')
    const ns = createHash('sha256').update(A).digest('hex')
    const initial = { entryRoots: [vaultA], mirror: 'keep', human: 'engine', mirrorRetired: true } as const
    writeFileSync(file, JSON.stringify({ cloudAccounts: { [ns]: { syncOwnershipV2: initial } } }))
    await writeSyncOwnershipV2(A, { ...initial, entryRoots: [vaultB], mirrorRetired: false })
    expect(await readSyncOwnershipV2(A)).toEqual({ ...initial, entryRoots: [vaultB] })
    await writeSyncOwnershipV2(A, null)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...initial, entryRoots: [] })
  })
})

describe('contentSyncOwnedStrict: the old global claim, read strictly (Codex 12b round 1, #3)', () => {
  const A = 'https://cloud.test/api::alice'
  const state = (text: string) => { mkdirSync(join(dir, 'content-sync'), { recursive: true }); writeFileSync(join(dir, 'content-sync', createHash('sha256').update(A).digest('hex') + '.json'), text) }
  it('no file = false; a boolean owned is taken as is; no owned key = false (the file Extend writes always has a boolean owned)', () => {
    expect(contentSyncOwnedStrict(A)).toBe(false)
    expect(contentSyncOwnedStrict(null)).toBe(false)
    state(JSON.stringify({ config: { revision: 1 }, owned: true, paused: false, files: {}, folders: {}, jobs: [] }))
    expect(contentSyncOwnedStrict(A)).toBe(true)
    state(JSON.stringify({ config: { revision: 1 }, owned: false, paused: false, files: {}, folders: {}, jobs: [] }))
    expect(contentSyncOwnedStrict(A)).toBe(false)
    state('{}')
    expect(contentSyncOwnedStrict(A)).toBe(false)
  })
  it('throws on an owned that is not a boolean, a top level that is not an object, or text that does not parse; the error carries no file text', () => {
    for (const text of ['{"owned":"true"}', '{"owned":1}', '{"owned":null}', 'null', '[]', '"owned"', '{"owned":tr', '{"/x/V": oops}']) {
      state(text)
      expect(() => contentSyncOwnedStrict(A), text).toThrow()
      try { contentSyncOwnedStrict(A) } catch (e) { expect(String((e as Error).message), text).not.toMatch(/owned|\/x\/V/) }
    }
  })
})

describe('readMaskedAmadeusConfig: every read the mask depends on, with fakes (H3 list item 6, Codex 12b round 1 #4)', () => {
  const cfg = { lastVault: vaultA, cloudAccountId: 'https://cloud.test/api::alice', cloudSync: { enabled: true, vaultId: 'v1' }, entrySync: [entry(vaultA)] }
  const reads = (over: Partial<Parameters<typeof readMaskedAmadeusConfig>[0]> = {}) => ({
    readConfig: async () => structuredClone(cfg), looseReadFailed: () => false, readV2: async () => null, legacyOwned: () => false, ...over,
  })
  const STOPPED_KEEPING_LOCAL = { ...cfg, cloudSync: { enabled: false, vaultId: 'v1' }, entrySync: [] }

  it('nothing failed and nothing claimed: the config goes through', async () => {
    expect(await readMaskedAmadeusConfig(reads())).toEqual(cfg)
  })
  it('a config read that throws gives the stopped config instead of a rejection', async () => {
    await expect(readMaskedAmadeusConfig(reads({ readConfig: async () => { throw new Error('boom') } }))).resolves.toEqual({ cloudSync: { enabled: false }, entrySync: [] })
  })
  it('a loose read marked as failed masks everything even when the strict reads succeed', async () => {
    expect(await readMaskedAmadeusConfig(reads({ looseReadFailed: () => true }))).toEqual(STOPPED_KEEPING_LOCAL)
  })
  it('a v2 read or a legacy-claim read that throws masks everything', async () => {
    expect(await readMaskedAmadeusConfig(reads({ readV2: async () => { throw new Error('x') } }))).toEqual(STOPPED_KEEPING_LOCAL)
    expect(await readMaskedAmadeusConfig(reads({ legacyOwned: () => { throw new Error('x') } }))).toEqual(STOPPED_KEEPING_LOCAL)
  })
})

describe('card 3: human handover generation and handoverHuman (12-09)', () => {
  const A = 'https://cloud.test/api::alice'
  it('the generation is only bumped by the handover; every other write keeps the value on disk, whatever the caller passes', async () => {
    // 直接落一份配置(writeConfig 会带上前面用例留在缓存里的那份)
    const file = join(dir, 'amadeus-config.json'), ns = cloudAccountNamespace(A)
    writeFileSync(file, JSON.stringify({ cloudAccounts: { [ns]: { entrySync: [entry('/x/VaultA')] } } }))
    expect(await bumpSyncOwnershipHumanGeneration(A)).toBe(1)
    expect(await readSyncOwnershipV2(A)).toEqual({ entryRoots: [], mirror: 'keep', human: 'content', humanGeneration: 1 })
    await writeSyncOwnershipV2(A, { entryRoots: ['/x/VaultA'], mirror: 'keep', human: 'content', humanGeneration: 99 })
    expect(await readSyncOwnershipV2(A)).toEqual({ entryRoots: ['/x/VaultA'], mirror: 'keep', human: 'content', humanGeneration: 1 })
    await writeSyncOwnershipV2(A, null) // 回滚到「没认领」也保留
    expect((await readSyncOwnershipV2(A))?.humanGeneration).toBe(1)
    expect(await bumpSyncOwnershipHumanGeneration(A)).toBe(2) // 已经是 content 也照样 +1
    expect(JSON.parse(readFileSync(file, 'utf8')).cloudAccounts[ns].entrySync).toEqual([entry('/x/VaultA')])
    env.account = 'https://cloud.test/api::bob'
    await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('account_changed')
  })
  it('a malformed generation reads as unknown, never as "never handed over"', async () => {
    const file = join(dir, 'amadeus-config.json')
    await writeSyncOwnershipV2(A, { entryRoots: [], mirror: 'keep', human: 'content' })
    const cfg = JSON.parse(readFileSync(file, 'utf8'))
    for (const bad of [0, -1, 1.5, '2']) {
      for (const ns of Object.keys(cfg.cloudAccounts)) cfg.cloudAccounts[ns].syncOwnershipV2.humanGeneration = bad
      writeFileSync(file, JSON.stringify(cfg))
      await expect(readSyncOwnershipV2(A), String(bad)).rejects.toThrow('malformed')
      await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('malformed')
    }
  })

  function handoverFixture(opts: { engine?: 'old' | { human: boolean; agents: boolean }; reply?: unknown; status?: number; readback?: boolean; mode?: 'external' } = {}) {
    let stored: SyncOwnershipV2 | null = null
    const engine = opts.engine === 'old' ? null : { ...(opts.engine ?? { human: false, agents: false }) }
    const calls: string[] = []
    const host = {
      accountId: () => env.account, ensureBackend: vi.fn(async () => {}),
      backendStatus: () => (opts.mode === 'external' ? { state: 'stopped', url: null } : { state: 'ready', url: 'http://127.0.0.1:9' }),
      engineToken: () => 't', loadConfig: async () => ({ mode: opts.mode ?? 'managed' }), dataDir: () => dir,
      stopSync: vi.fn(async () => {}), restartSync: vi.fn(async () => { calls.push('restart') }),
      readV2: vi.fn(async () => stored),
      foldLegacyOwnership: foldLegacySyncOwnership,
      writeV2: vi.fn(async (_a: string, next: SyncOwnershipV2 | null) => { calls.push('writeV2'); stored = next }),
      bumpHumanGeneration: vi.fn(async () => { calls.push('bump'); const g = (stored?.humanGeneration ?? 0) + 1; stored = { ...(stored ?? { entryRoots: [], mirror: 'keep' as const, human: 'engine' as const }), human: 'content', humanGeneration: g }; return g }),
      legacyOwned: () => false, log: () => {},
    }
    const fetchFixture = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input), method = init?.method ?? 'GET'
      calls.push(`${method} ${url.replace('http://127.0.0.1:9', '')}`)
      if (!engine) return new Response('', { status: 404 })
      if (url.endsWith('/human-handover')) {
        const body = JSON.parse(String(init!.body)); calls.push(`wait ${body.waitMs} account ${body.expectedAccount}`)
        engine.human = true
        return new Response(JSON.stringify(opts.reply ?? { ok: true, ...engine, drained: true, uncertain: ['human/WidgetData/w_1/data.db', 'human/WidgetData/w_1/data.db'] }), { status: opts.status ?? 200 })
      }
      return new Response(JSON.stringify(opts.readback === false ? { ...engine, human: false } : engine))
    })
    vi.stubGlobal('fetch', fetchFixture)
    return { host, calls, engine, stored: () => stored, seam: contentSyncOwnershipV2(host) }
  }

  it('keeps the legacy mask through handover and removal of the owned ledger', async () => {
    const cfg = { cloudSync: { enabled: true, vaultId: 'v' }, entrySync: [entry(vaultB), entry(vaultA + '/'), entry(vaultA)] }
    const ledger = join(dir, 'content-sync', cloudAccountNamespace(A) + '.json')
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(ledger, '{"owned":true}')
    await writeSyncOwnershipV2(A, null) // Warm the loose cache before a config restore.
    writeFileSync(join(dir, 'amadeus-config.json'), JSON.stringify({ cloudAccounts: { [cloudAccountNamespace(A)]: cfg } }))
    const seam = contentSyncOwnershipV2({
      ...handoverFixture().host, readV2: readSyncOwnershipV2, bumpHumanGeneration: bumpSyncOwnershipHumanGeneration,
      legacyOwned: contentSyncOwnedStrict, entryRoots: readLegacyEntryRoots,
    })
    const masked = async () => {
      const value = await readSyncOwnershipV2(A)
      return maskAmadeusConfig(cfg, value ? { kind: 'v2', value } : { kind: 'none' }, contentSyncOwnedStrict(A))
    }
    const before = await masked(), claim = await seam.get(A)
    expect(before).toEqual({ cloudSync: { enabled: false, vaultId: 'v' }, entrySync: [] })
    expect(claim).toEqual({ entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off', human: 'content' })
    expect(await readSyncOwnershipV2(A)).toBeNull()
    await seam.handoverHuman!(A)
    expect(await masked()).toEqual(before)
    rmSync(ledger)
    expect(await masked()).toEqual(before)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...claim, humanGeneration: 1 })
  })

  function legacyFixture(stored?: SyncOwnershipV2, owned = true, roots = [vaultA, vaultB]) {
    const cfg = { cloudSync: { enabled: true, vaultId: 'v' }, entrySync: roots.map(entry) }
    const ledger = join(dir, 'content-sync', cloudAccountNamespace(A) + '.json')
    const file = join(dir, 'amadeus-config.json')
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(ledger, JSON.stringify({ owned }))
    writeFileSync(file, JSON.stringify({ cloudAccounts: { [cloudAccountNamespace(A)]: { ...cfg, syncOwnershipV2: stored } } }))
    const host = {
      ...handoverFixture().host, readV2: readSyncOwnershipV2, writeV2: writeSyncOwnershipV2,
      bumpHumanGeneration: bumpSyncOwnershipHumanGeneration, legacyOwned: contentSyncOwnedStrict,
    }
    const masked = async () => {
      const value = await readSyncOwnershipV2(A)
      return maskAmadeusConfig(cfg, value ? { kind: 'v2', value } : { kind: 'none' }, contentSyncOwnedStrict(A))
    }
    return { host, seam: contentSyncOwnershipV2(host), ledger, file, cfg, masked }
  }

  const vaultC = resolve('/x/VaultC')
  const fullMask = { cloudSync: { enabled: false, vaultId: 'v' }, entrySync: [] }
  it.each([
    { mirror: 'keep', entryRoots: [vaultA] },
    { mirror: 'off', entryRoots: [vaultA] },
    { mirror: 'keep', entryRoots: [vaultA, vaultB] },
  ] satisfies Pick<SyncOwnershipV2, 'mirror' | 'entryRoots'>[])('keeps the full mask after moving the ledger with V2 $mirror and $entryRoots', async preV2 => {
    const stored = { ...preV2, human: 'engine' as const }
    const { seam, ledger, masked } = legacyFixture(stored)
    const claim = { entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off', human: 'engine' }
    expect(await masked()).toEqual(fullMask)
    expect.soft(await seam.get(A)).toEqual(claim)
    expect(await readSyncOwnershipV2(A)).toEqual(stored)
    await seam.handoverHuman!(A)
    expect(await masked()).toEqual(fullMask)
    rmSync(ledger)
    expect(await masked()).toEqual(fullMask)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...claim, human: 'content', humanGeneration: 1 })
  })

  it('unions canonical roots, preserves retirement and increments the stored generation', async () => {
    const stored: SyncOwnershipV2 = {
      entryRoots: [vaultC + '/', vaultA], mirror: 'keep', human: 'engine', mirrorRetired: true, humanGeneration: 7,
    }
    const { seam } = legacyFixture(stored, true, [vaultB, vaultA + '/', vaultB])
    const folded = { ...stored, entryRoots: [vaultA, vaultB, vaultC].map(canonRoot).sort(), mirror: 'off' }
    expect(await seam.get(A)).toEqual(folded)
    expect(await bumpSyncOwnershipHumanGeneration(A)).toBe(8)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...folded, human: 'content', humanGeneration: 8 })
  })

  it('get under .owned never writes, even with a prior handover and a retired mirror', async () => {
    const stored: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'content', humanGeneration: 3, mirrorRetired: true }
    const { seam, ledger, file, masked } = legacyFixture(stored)
    const expected = { ...stored, entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off' }
    const before = readFileSync(file, 'utf8')
    const inode = statSync(file).ino
    expect(await seam.get(A)).toEqual(expected)
    expect(statSync(file).ino).toBe(inode)
    expect(await seam.get(A)).toEqual(expected)
    expect(statSync(file).ino).toBe(inode)
    expect(readFileSync(file, 'utf8')).toBe(before)
    writeFileSync(ledger, '{"owned":false}')
    expect(await seam.get(A)).toEqual(stored)
    expect(await masked()).toEqual({ cloudSync: { enabled: true, vaultId: 'v', mirror: false }, entrySync: [entry(vaultB)] })
  })

  it('readSyncOwnershipDisk reports the raw file under .owned, never the fold; cutoverTxId survives writeV2 and bump', async () => {
    const tx = '11111111-2222-4333-8444-555555555555'
    const stored: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'engine', cutoverTxId: tx }
    const { file, seam } = legacyFixture(stored)
    // The fixture really is in the folded regime: the fold says off and widens the roots.
    expect((await foldLegacySyncOwnership(A))?.mirror).toBe('off')
    const disk = await readSyncOwnershipDisk(A)
    expect(disk.v2).toEqual(stored) // raw: mirror keep, roots exactly as stored
    expect(disk.v2?.mirror).toBe('keep')
    expect(disk.legacyEntryRoots).toEqual([vaultA, vaultB])
    expect(disk.cutoverTxId).toBe(tx)
    expect(disk.digest).toMatch(/^[0-9a-f]{64}$/)
    // Unrelated write: same proof, same digest. Reading never writes.
    const before = readFileSync(file, 'utf8')
    await readSyncOwnershipDisk(A)
    expect(readFileSync(file, 'utf8')).toBe(before)
    // (raw edit: the module cache may hold another test's config, so writeConfig here would not be "unrelated")
    writeFileSync(file, JSON.stringify({ ...JSON.parse(before), lastPage: 'p.md', cloudAccounts: { ...JSON.parse(before).cloudAccounts, other: { entrySync: [entry(vaultC)] } } }))
    expect((await readSyncOwnershipDisk(A)).digest).toBe(disk.digest)
    // writeSyncOwnershipV2 keeps the stored cutoverTxId (callers don't carry it); bump keeps it too.
    await writeSyncOwnershipV2(A, { entryRoots: [vaultA, vaultB], mirror: 'keep', human: 'engine' })
    const afterWrite = await readSyncOwnershipDisk(A)
    expect(afterWrite.cutoverTxId).toBe(tx)
    expect(afterWrite.digest).not.toBe(disk.digest)
    await bumpSyncOwnershipHumanGeneration(A)
    expect((await readSyncOwnershipDisk(A)).cutoverTxId).toBe(tx)
    expect(JSON.parse(readFileSync(file, 'utf8')).cloudAccounts[cloudAccountNamespace(A)].syncOwnershipV2.cutoverTxId).toBe(tx)
    expect(await seam.get(A)).toBeTruthy() // the seam read accepts a V2 carrying cutoverTxId
    await writeSyncOwnershipV2(A, null) // a delete keeps a default claim carrying it
    expect((await readSyncOwnershipDisk(A)).cutoverTxId).toBe(tx)
    // No V2 on disk: null, not a default claim.
    expect(await readSyncOwnershipDisk('https://cloud.test/api::bob')).toMatchObject({ v2: null, legacyEntryRoots: [], cutoverTxId: null })
  })

  it('get() never exposes cutoverTxId; set() built from that view writes back with the disk marker intact', async () => {
    const tx = '11111111-2222-4333-8444-555555555555'
    const stored: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'engine', cutoverTxId: tx }
    const { file, seam } = legacyFixture(stored, false, [vaultA])
    const view = await seam.get(A)
    expect(view).not.toHaveProperty('cutoverTxId')
    await seam.set({ ...view, entryRoots: [vaultA, vaultB] }, A)
    const onDisk = JSON.parse(readFileSync(file, 'utf8')).cloudAccounts[cloudAccountNamespace(A)].syncOwnershipV2
    expect(onDisk.entryRoots).toEqual([vaultA, vaultB])
    expect(onDisk.cutoverTxId).toBe(tx)
  })

  it('release does not stick at off or hide a root registered while owned without migration', async () => {
    const stored: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'engine' }
    const { seam, ledger, cfg, masked } = legacyFixture(undefined, false, [vaultA])
    await writeSyncOwnershipV2(A, stored)
    writeFileSync(ledger, '{"owned":true}')
    cfg.entrySync.push(entry(vaultB))
    await writeConfig({ entrySync: cfg.entrySync }, A)
    expect(await seam.get(A)).toEqual({ ...stored, entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off' })
    expect(await masked()).toEqual(fullMask)
    writeFileSync(ledger, '{"owned":false}')
    expect(await seam.get(A)).toEqual(stored)
    expect(await readSyncOwnershipV2(A)).toEqual(stored)
    expect(await masked()).toEqual({ cloudSync: cfg.cloudSync, entrySync: [entry(vaultB)] })
  })

  it.each([true, false])('uses the queued V2 and registry after a concurrent change (V2 initially present: %s)', async present => {
    const { host } = legacyFixture(present ? { entryRoots: [vaultA], mirror: 'keep', human: 'engine' } : undefined, true, [vaultA])
    const latest: SyncOwnershipV2 = { entryRoots: [vaultC], mirror: 'keep', human: 'content' }
    const seam = contentSyncOwnershipV2({
      ...host, readV2: async id => {
        const before = await readSyncOwnershipV2(id)
        await writeSyncOwnershipV2(id, latest)
        await writeConfig({ entrySync: [entry(vaultB)] }, id)
        return before
      },
    })
    expect(await seam.get(A)).toEqual({ ...latest, entryRoots: [vaultB, vaultC].map(canonRoot).sort(), mirror: 'off' })
    expect(await readSyncOwnershipV2(A)).toEqual(latest)
  })

  it.each(['config', 'ledger'])('does not write if the strict %s reread fails in the fold queue', async source => {
    const { host, ledger, file } = legacyFixture({ entryRoots: [vaultA], mirror: 'keep', human: 'content' })
    const before = readFileSync(file, 'utf8')
    const seam = contentSyncOwnershipV2({
      ...host, readV2: async id => {
        const snapshot = await readSyncOwnershipV2(id)
        writeFileSync(source === 'config' ? file : ledger, '{')
        return snapshot
      },
    })
    await expect(seam.get(A)).rejects.toThrow('unparseable')
    expect(readFileSync(file, 'utf8')).toBe(source === 'config' ? '{' : before)
    expect(host.restartSync).not.toHaveBeenCalled()
  })

  it('leaves the V2 mask alone when the legacy ledger is unowned', async () => {
    const stored: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'engine', humanGeneration: 2 }
    const { seam, masked } = legacyFixture(stored, false)
    expect(await seam.get(A)).toEqual(stored)
    await seam.handoverHuman!(A)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...stored, human: 'content', humanGeneration: 3 })
    expect(await masked()).toEqual({ cloudSync: { enabled: true, vaultId: 'v' }, entrySync: [entry(vaultB)] })
  })

  it.each(['get', 'mask'])('keeps the full mask if the ledger moves during the V2 read for %s', async reader => {
    const { ledger, cfg } = legacyFixture({ entryRoots: [vaultA], mirror: 'keep', human: 'content' })
    const reads = {
      legacyOwned: contentSyncOwnedStrict,
      readV2: async () => {
        const snapshot = await readSyncOwnershipV2(A)
        if (!existsSync(ledger)) return snapshot
        await bumpSyncOwnershipHumanGeneration(A)
        rmSync(ledger)
        // A root registered after retirement was never covered by the legacy claim.
        await writeConfig({ entrySync: [...cfg.entrySync, entry(vaultC)] }, A)
        return snapshot
      },
    }
    if (reader === 'get') {
      const seam = contentSyncOwnershipV2({ ...handoverFixture().host, ...reads })
      expect(await seam.get(A)).toMatchObject({ entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off' })
      expect(await readSyncOwnershipV2(A)).toEqual({ entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off', human: 'content', humanGeneration: 1 })
    } else {
      const masked = await readMaskedAmadeusConfig({
        ...reads, looseReadFailed: () => false, readConfig: async () => ({ ...cfg, cloudAccountId: A }),
      })
      expect(masked).toMatchObject(fullMask)
    }
  })

  it('accepts an older takeover seal without restarting the mirror after legacy handover', async () => {
    const { seam, ledger, cfg, masked } = legacyFixture()
    await seam.handoverHuman!(A)
    rmSync(ledger)
    const before = await seam.get(A)
    expect(before).toEqual({ entryRoots: [vaultA, vaultB].map(canonRoot).sort(), mirror: 'off', human: 'content', humanGeneration: 1 })
    cfg.entrySync.push(entry(vaultC))
    await writeConfig({ entrySync: cfg.entrySync }, A)
    await seam.set({ entryRoots: [...before.entryRoots, vaultC], mirror: 'keep', human: before.human }, A)
    expect(await masked()).toEqual(fullMask)
    expect(await readSyncOwnershipV2(A)).toEqual({ ...before, entryRoots: [vaultA, vaultB, vaultC].map(canonRoot).sort() })
  })

  it.each(['ledger', 'entry roots'])('fails closed on unreadable legacy %s even with V2 present', async source => {
    const stored: SyncOwnershipV2 = { entryRoots: [vaultA], mirror: 'keep', human: 'engine' }
    const { seam, ledger, file } = legacyFixture(stored, true, source === 'ledger' ? [vaultA] : ['relative'])
    if (source === 'ledger') writeFileSync(ledger, '{"owned":"true"}')
    const before = readFileSync(file, 'utf8')
    await expect(seam.get(A)).rejects.toThrow('malformed')
    await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('malformed')
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('keeps mirror off when a null write restores defaults alongside protected fields', async () => {
    legacyFixture({ entryRoots: [vaultA], mirror: 'off', human: 'content', mirrorRetired: true, humanGeneration: 4 }, false)
    await writeSyncOwnershipV2(A, null)
    expect(await readSyncOwnershipV2(A)).toEqual({
      entryRoots: [], mirror: 'off', human: 'engine', mirrorRetired: true, humanGeneration: 4,
    })
  })

  it('refuses a broken legacy claim without writing a default generation', async () => {
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(join(dir, 'content-sync', cloudAccountNamespace(A) + '.json'), '{"owned":"true"}')
    await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('malformed')
    expect(await readSyncOwnershipV2(A)).toBeNull()
    expect(existsSync(join(dir, 'amadeus-config.json'))).toBe(false)
  })
  it('refuses a legacy handover while the original registry is quarantined', async () => {
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(join(dir, 'content-sync', cloudAccountNamespace(A) + '.json'), '{"owned":true}')
    writeFileSync(join(dir, 'amadeus-config.json.corrupt-fixture'), '{')
    await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('amadeus-config-unreadable')
    expect(existsSync(join(dir, 'amadeus-config.json'))).toBe(false)
  })
  it('refuses a legacy handover through a dangling config link without replacing it', async () => {
    const file = join(dir, 'amadeus-config.json'), target = join(dir, 'missing.json')
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(join(dir, 'content-sync', cloudAccountNamespace(A) + '.json'), '{"owned":true}')
    symlinkSync(target, file, 'file')
    const link = readlinkSync(file)
    await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('amadeus-config-unreadable')
    await expect(readLegacyEntryRoots(A)).rejects.toThrow('amadeus-config-unreadable')
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readlinkSync(file)).toBe(link)
    expect(existsSync(target)).toBe(false)
    rmSync(file)
    expect(await readLegacyEntryRoots(A)).toEqual([])
    expect(await bumpSyncOwnershipHumanGeneration(A)).toBe(1)
  })
  it.each(['relative', vaultA + '\0bad'])('refuses an invalid legacy root %j before canonicalizing it', async root => {
    mkdirSync(join(dir, 'content-sync'))
    writeFileSync(join(dir, 'content-sync', cloudAccountNamespace(A) + '.json'), '{"owned":true}')
    const file = join(dir, 'amadeus-config.json')
    const before = JSON.stringify({ cloudAccounts: { [cloudAccountNamespace(A)]: { entrySync: [entry(root)] } } })
    writeFileSync(file, before)
    await expect(bumpSyncOwnershipHumanGeneration(A)).rejects.toThrow('amadeus-config-malformed')
    await expect(readLegacyEntryRoots(A)).rejects.toThrow('amadeus-config-malformed')
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('posts the handover (no PUT content-owner, no restart), reads the bit back, then bumps and reads back the generation', async () => {
    const f = handoverFixture()
    expect(await f.seam.handoverHuman!(A)).toEqual({ generation: 1, uncertain: ['human/WidgetData/w_1/data.db'], drained: true })
    expect(f.calls).toEqual(['POST /agent/sync/human-handover', `wait 30000 account ${A}`, 'GET /agent/sync/content-owner?expectedAccount=' + encodeURIComponent(A), 'bump'])
    expect(await f.seam.get(A)).toEqual({ entryRoots: [], mirror: 'keep', human: 'content', humanGeneration: 1 })
    // 已经交接过:照样写、代次 +1
    expect((await f.seam.handoverHuman!(A)).generation).toBe(2)
  })
  it('returns exactly the handover receipt keys consumed by Extend', async () => {
    // Extend src/desktop/host.d.ts handoverHuman treats a missing drained field as host_unsupported.
    const receipt = await handoverFixture().seam.handoverHuman!(A)
    expect(Object.keys(receipt).sort()).toEqual(['drained', 'generation', 'uncertain'])
  })
  it('forwards drained=false with uncertain paths and advances the generation again on retry', async () => {
    const reply = { ok: true, human: true, agents: false, drained: false, uncertain: ['human/WidgetData/w_1/data.db'] }
    const f = handoverFixture({ reply })
    expect(await f.seam.handoverHuman!(A)).toEqual({ generation: 1, uncertain: reply.uncertain, drained: false })
    expect(f.stored()).toMatchObject({ human: 'content', humanGeneration: 1 })
    reply.drained = true
    expect(await f.seam.handoverHuman!(A)).toEqual({ generation: 2, uncertain: reply.uncertain, drained: true })
  })
  it.each([{}, { drained: 'false' }])('rejects a missing or non-boolean drain result before the bump (%j)', async fields => {
    const f = handoverFixture({ reply: { ok: true, human: true, agents: false, uncertain: [], ...fields } })
    await expect(f.seam.handoverHuman!(A)).rejects.toThrow('engine_owner_unverifiable')
    expect(f.host.bumpHumanGeneration).not.toHaveBeenCalled()
  })
  it('an old engine, a failed or garbled reply, or a bit that does not read back throws before any generation is written', async () => {
    for (const [name, o] of [['old engine', { engine: 'old' as const }], ['500', { status: 500 }], ['no uncertain', { reply: { ok: true, human: true, agents: false, drained: true } }],
      ['bad path', { reply: { ok: true, human: true, agents: false, drained: true, uncertain: ['agents/x/MEMORY.md'] } }], ['readback', { readback: false }]] as const) {
      const f = handoverFixture(o)
      await expect(f.seam.handoverHuman!(A), name).rejects.toThrow()
      expect(f.calls, name).not.toContain('bump')
      expect(f.stored(), name).toBeNull()
    }
  })
  it('external engine mode writes the Human library marker before the owner bit, with nothing uncertain', async () => {
    const f = handoverFixture({ mode: 'external' })
    expect(await f.seam.handoverHuman!(A)).toEqual({ generation: 1, uncertain: [], drained: true })
    expect(JSON.parse(readFileSync(join(dir, 'human', '.human-library.json'), 'utf8'))).toMatchObject({ version: 1 })
    expect(readOfflineContentOwns(dir, A)).toEqual({ human: true, agents: false })
  })
  it('a running engine is not restarted for the handover (that would drop its in-flight requests); a stopped one is started', async () => {
    const f = handoverFixture()
    await f.seam.handoverHuman!(A)
    expect(f.host.ensureBackend).not.toHaveBeenCalled()
    const g = handoverFixture({ mode: 'external' })
    await g.seam.handoverHuman!(A)
    expect(g.host.ensureBackend).toHaveBeenCalledTimes(1)
  })
  it('after a handover a stale snapshot cannot hand human back; one carrying the current generation still moves roots', async () => {
    writeFileSync(join(dir, 'amadeus-config.json'), '{}')
    const host = { ...handoverFixture().host, readV2: (a: string) => readSyncOwnershipV2(a), writeV2: (a: string, n: SyncOwnershipV2 | null) => writeSyncOwnershipV2(a, n), bumpHumanGeneration: (a: string) => bumpSyncOwnershipHumanGeneration(a) }
    const seam = contentSyncOwnershipV2(host)
    const stale = await seam.get(A) // 交接之前拿的快照:human 还是 engine
    await seam.handoverHuman!(A)
    await expect(seam.set({ ...stale, entryRoots: [vaultA] }, A)).rejects.toThrow('ownership_stale')
    expect(await seam.get(A)).toEqual({ entryRoots: [], mirror: 'keep', human: 'content', humanGeneration: 1 })
    await seam.set({ ...stale, entryRoots: [vaultA], human: 'content' }, A) // human 没变:照常
    expect((await seam.get(A)).entryRoots).toEqual([vaultA])
  })
  it('an Extend below the recorded minimum cannot move human either way; roots still move (§7 D7)', async () => {
    writeFileSync(join(dir, 'amadeus-config.json'), '{}')
    let locked = false
    const host = { ...handoverFixture().host, humanLocked: () => locked, readV2: (a: string) => readSyncOwnershipV2(a), writeV2: (a: string, n: SyncOwnershipV2 | null) => writeSyncOwnershipV2(a, n), bumpHumanGeneration: (a: string) => bumpSyncOwnershipHumanGeneration(a) }
    const seam = contentSyncOwnershipV2(host)
    await seam.handoverHuman!(A)
    const cur = await seam.get(A)
    locked = true
    await expect(seam.set({ ...cur, human: 'engine' }, A)).rejects.toThrow('extend_too_old') // even with the current generation
    expect((await seam.get(A)).human).toBe('content')
    await seam.set({ ...cur, entryRoots: [vaultA] }, A)
    expect((await seam.get(A)).entryRoots).toEqual([vaultA])
  })
  it('a host without the generation writer offers no handoverHuman', () => {
    const f = handoverFixture(); const { bumpHumanGeneration: _, ...old } = f.host
    expect(contentSyncOwnershipV2(old).handoverHuman).toBeUndefined()
  })
  it('set() after a handover keeps the generation get() reports', async () => {
    writeFileSync(join(dir, 'amadeus-config.json'), '{}')
    const host = { ...handoverFixture().host, readV2: (a: string) => readSyncOwnershipV2(a), writeV2: (a: string, n: SyncOwnershipV2 | null) => writeSyncOwnershipV2(a, n), bumpHumanGeneration: (a: string) => bumpSyncOwnershipHumanGeneration(a) }
    const seam = contentSyncOwnershipV2(host)
    await seam.handoverHuman!(A)
    const cur = await seam.get(A)
    await seam.set({ ...cur, entryRoots: [vaultA], humanGeneration: 7 }, A)
    expect(await seam.get(A)).toEqual({ entryRoots: [vaultA], mirror: 'keep', human: 'content', humanGeneration: 1 })
  })
})

/**
 * 「读取原插件另存的数据」主进程那一份(addonDataAccess.ts):存取(读失败 = 不知道、不写回)和主进程的读闸三档,每条带负对照。
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addonReadAllowed, createAddonDataAccess, installedPackageOf, ADDON_DATA_ACCESS_FILE, type AddonReadGateInput } from './addonDataAccess'

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

const made: string[] = []
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }) })
const home = (): string => { const h = mkdtempSync(join(tmpdir(), 'addon-data-')); made.push(h); return h }
const ADDON = 'market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
const ADAPTER = 'market-1a2b3c4d-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
const BASE_STORE = 'market-9e9e9e9e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
function plugin(h: string, folder: string, manifest: Record<string, unknown>): void {
  mkdirSync(join(h, 'plugins', folder), { recursive: true })
  writeFileSync(join(h, 'plugins', folder, 'manifest.json'), JSON.stringify(manifest))
}
/** 原插件:flashcards(手装的,目录名 = 包名)、reading-log(商店装的 market-…)、server-admin(封存);拓展:单原插件 + 适配(两边)。 */
function world(): string {
  const h = home()
  plugin(h, 'flashcards', { id: 'flashcards', version: '2.0.0' })
  plugin(h, BASE_STORE, { id: 'reading-log', version: '1.0.0' })
  plugin(h, 'server-admin', { id: 'server-admin', version: '1.0.0' })
  plugin(h, ADDON, { id: 'review-boost', version: '1.0.0', extends: { id: 'flashcards' } })
  plugin(h, ADAPTER, { id: 'bridge', version: '1.0.0', extends: [{ id: 'flashcards' }, { id: 'reading-log' }] })
  plugin(h, 'admin-peek', { id: 'admin-peek', version: '1.0.0', extends: { id: 'server-admin' } })
  return h
}

describe('存取', () => {
  it('没有文件 = 都没表态;写一项读回来;null 删回没表态;整行 null 删掉这个拓展;每次改广播整份', async () => {
    const h = home()
    const seen: unknown[] = []
    const s = createAddonDataAccess({ home: () => h, broadcast: (r) => seen.push(r) })
    expect(await s.read()).toEqual({ ok: true, choices: {} })
    expect(await s.grant(ADDON, 'flashcards')).toBeUndefined()
    await s.update(ADAPTER, { flashcards: true, 'reading-log': false })
    expect(await s.grant(ADAPTER, 'flashcards')).toBe(true)
    expect(await s.grant(ADAPTER, 'reading-log')).toBe(false) // 两边各存各的
    await s.update(ADAPTER, { flashcards: null })
    expect(await s.grant(ADAPTER, 'flashcards')).toBeUndefined()
    expect(await s.grant(ADAPTER, 'reading-log')).toBe(false)
    await s.update(ADAPTER, null)
    expect(await s.read()).toEqual({ ok: true, choices: {} })
    expect(seen.length).toBe(3)
    expect(JSON.parse(readFileSync(join(h, ADDON_DATA_ACCESS_FILE), 'utf8'))).toEqual({ v: 1, choices: {} })
  })
  it('读不出(坏 JSON / 新版本写的 / 读不了)= 不知道:grant 一律 undefined,写被拒、原文件逐字节不变;负对照:好文件照常写', async () => {
    for (const bad of ['{ not json', JSON.stringify({ v: 2, choices: {} }), 'unreadable']) {
      const h = home()
      const f = join(h, ADDON_DATA_ACCESS_FILE)
      const original = bad === 'unreadable' ? JSON.stringify({ v: 1, choices: { [ADDON]: { flashcards: true } } }) : bad
      writeFileSync(f, original)
      if (bad === 'unreadable') { if (process.platform === 'win32' || process.getuid?.() === 0) continue; chmodSync(f, 0o000) }
      const s = createAddonDataAccess({ home: () => h })
      try {
        expect(await s.read()).toEqual({ ok: false })
        expect(await s.grant(ADDON, 'flashcards')).toBeUndefined()
        await expect(s.update(ADDON, { flashcards: false })).rejects.toThrow(/could not be read/)
      } finally { if (bad === 'unreadable') chmodSync(f, 0o644) }
      expect(readFileSync(f, 'utf8')).toBe(original)
    }
    const h = home()
    writeFileSync(join(h, ADDON_DATA_ACCESS_FILE), JSON.stringify({ v: 1, choices: { [ADDON]: { flashcards: true } } }))
    const s = createAddonDataAccess({ home: () => h })
    await s.update(ADAPTER, { 'reading-log': true })
    expect((await s.read())).toEqual({ ok: true, choices: { [ADDON]: { flashcards: true }, [ADAPTER]: { 'reading-log': true } } })
  })
  it('封存的原插件不收 true(写被拒;文件里手写的 true 读出来是 false);不合格的键 / 值不收', async () => {
    const h = home()
    const s = createAddonDataAccess({ home: () => h })
    await expect(s.update(ADDON, { 'server-admin': true })).rejects.toThrow(/credentials/)
    await s.update(ADDON, { 'server-admin': false })
    await expect(s.update(ADDON, { 'Bad Id': true })).rejects.toThrow(/bad choice/)
    await expect(s.update('../x', { flashcards: true })).rejects.toThrow(/bad add-on id/)
    await expect(s.update('review-boost', { flashcards: true })).rejects.toThrow(/only Store add-ons/) // 手装的不收
    writeFileSync(join(h, ADDON_DATA_ACCESS_FILE), JSON.stringify({ v: 1, choices: { [ADDON]: { 'server-admin': true, flashcards: 'yes', ok: true } } }))
    expect(await s.read()).toEqual({ ok: true, choices: { [ADDON]: { 'server-admin': false, ok: true } } })
  })
})

it('写只动目标那一行:别的行、这一行里看不懂的键、这一版看不懂的顶层字段原样留着', async () => {
  const h = home()
  const other = { [ADAPTER]: { 'Future-Key': 'x', flashcards: true }, ['way-too-long-id-'.padEnd(140, 'x')]: { a: true } }
  writeFileSync(join(h, ADDON_DATA_ACCESS_FILE), JSON.stringify({ v: 1, note: 'kept', choices: { ...other, [ADDON]: { tally: true, extra: 1 } } }))
  await createAddonDataAccess({ home: () => h }).update(ADDON, { flashcards: false })
  expect(JSON.parse(readFileSync(join(h, ADDON_DATA_ACCESS_FILE), 'utf8'))).toEqual({ v: 1, note: 'kept', choices: { ...other, [ADDON]: { tally: true, extra: 1, flashcards: false } } })
})

describe('主进程读闸', () => {
  const gate = (h: string, over: Partial<AddonReadGateInput>) => {
    const s = createAddonDataAccess({ home: () => h })
    return addonReadAllowed({ home: h, addonId: ADDON, baseRuntimeId: 'flashcards', sandbox: null, grant: s.grant, ...over })
  }
  it('原插件的运行身份 → 包名(手装的按目录 / 清单,商店装的读它的清单)', async () => {
    const h = world()
    expect(await installedPackageOf(h, 'flashcards')).toBe('flashcards')
    expect(await installedPackageOf(h, BASE_STORE)).toBe('reading-log')
    expect(await installedPackageOf(h, 'nope')).toBe('nope') // 不是商店装的:运行身份就是包名(不扫目录)
    expect(await installedPackageOf(h, 'market-00000000-0000-4000-8000-000000000000')).toBeNull() // 商店装的读不出清单
  })
  it('商店装的原插件读不出清单(认不出包名,可能就是封存的那几个)→ 不给;负对照:读得出就照常判', async () => {
    const h = world()
    const s = createAddonDataAccess({ home: () => h })
    await s.update(ADAPTER, { 'reading-log': true })
    expect(await gate(h, { addonId: ADAPTER, baseRuntimeId: BASE_STORE })).toEqual({ ok: true })
    writeFileSync(join(h, 'plugins', BASE_STORE, 'manifest.json'), '{ broken')
    expect(await gate(h, { addonId: ADAPTER, baseRuntimeId: BASE_STORE })).toEqual({ ok: false, reason: 'sealed' })
    expect(await gate(h, { addonId: 'dev-addon', baseRuntimeId: BASE_STORE })).toEqual({ ok: false, reason: 'sealed' })
  })
  it('商店来的拓展三档:给 → 读得到;不给 / 没表态 / 读不出 → 不给(not-allowed)', async () => {
    const h = world()
    const s = createAddonDataAccess({ home: () => h })
    expect(await gate(h, {})).toEqual({ ok: false, reason: 'not-allowed' }) // 没表态
    await s.update(ADDON, { flashcards: false })
    expect(await gate(h, {})).toEqual({ ok: false, reason: 'not-allowed' })
    await s.update(ADDON, { flashcards: true })
    expect(await gate(h, {})).toEqual({ ok: true })
    writeFileSync(join(h, ADDON_DATA_ACCESS_FILE), '{ broken')
    expect(await gate(h, {})).toEqual({ ok: false, reason: 'not-allowed' })
  })
  it('适配拓展两边各算各的:一边给一边不给(商店装的原插件按运行身份 market-… 认出包名)', async () => {
    const h = world()
    await createAddonDataAccess({ home: () => h }).update(ADAPTER, { flashcards: true, 'reading-log': false })
    expect(await gate(h, { addonId: ADAPTER, baseRuntimeId: 'flashcards' })).toEqual({ ok: true })
    expect(await gate(h, { addonId: ADAPTER, baseRuntimeId: BASE_STORE })).toEqual({ ok: false, reason: 'not-allowed' })
    await createAddonDataAccess({ home: () => h }).update(ADAPTER, { 'reading-log': true })
    expect(await gate(h, { addonId: ADAPTER, baseRuntimeId: BASE_STORE })).toEqual({ ok: true })
  })
  it('拿别人的「给」读不叠的原插件不行(清单 extends 里没有它);封存的原插件给了也不行;没说代谁读不行', async () => {
    const h = world()
    await createAddonDataAccess({ home: () => h }).update(ADDON, { flashcards: true, 'reading-log': true })
    expect(await gate(h, { baseRuntimeId: BASE_STORE })).toEqual({ ok: false, reason: 'not-extended' })
    expect(await gate(h, { addonId: 'admin-peek', baseRuntimeId: 'server-admin' })).toEqual({ ok: false, reason: 'sealed' })
    expect(await gate(h, { addonId: undefined })).toEqual({ ok: false, reason: 'no-addon' })
    expect(await gate(h, { addonId: 'Not An Id' })).toEqual({ ok: false, reason: 'no-addon' })
  })
  it('不是商店来的拓展(本机做的开发副本 / 手装的):这份选择不管,照以前(渲染层判「本机做的」)', async () => {
    const h = world()
    expect(await gate(h, { addonId: 'review-boost-dev' })).toEqual({ ok: true })
  })
  it('样例 / 适配核对的沙箱实例:只给被测的那个,照启动参数(baseDataBy 按包名;没有看 baseData);负对照:不带 samples 的沙箱按用户那份的规矩', async () => {
    const h = world()
    const pkg = 'review-boost' // 沙箱里拓展的目录名 = 包名
    plugin(h, pkg, { id: pkg, version: '1.0.0', extends: { id: 'flashcards' } })
    expect(await gate(h, { addonId: pkg, sandbox: { pluginId: pkg, samples: { baseData: true } } })).toEqual({ ok: true })
    expect(await gate(h, { addonId: pkg, sandbox: { pluginId: pkg, samples: { baseData: false } } })).toEqual({ ok: false, reason: 'sandbox' })
    expect(await gate(h, { addonId: 'other', sandbox: { pluginId: pkg, samples: { baseData: true } } })).toEqual({ ok: false, reason: 'sandbox' })
    const by = { pluginId: pkg, samples: { baseData: true, baseDataBy: { flashcards: true, 'reading-log': false } } }
    expect(await gate(h, { addonId: pkg, sandbox: by })).toEqual({ ok: true })
    expect(await gate(h, { addonId: pkg, baseRuntimeId: BASE_STORE, sandbox: by })).toEqual({ ok: false, reason: 'sandbox' })
    // 商店来的拓展在开发沙箱(不带 samples)里:没有这份选择 → 不给
    expect(await gate(h, { sandbox: { pluginId: ADDON } })).toEqual({ ok: false, reason: 'not-allowed' })
  })
})

// ⑯(Codex F1 第三轮第 2 条):渲染层 dropRefused 先读主进程这一份、再另发一次写,两次 IPC 之间别处的改动会被盖掉。
// 现在 set 可带 expect(键 = 原插件包名,null = 没设过):主进程在同一次写盘里比对当前值,全部相等才写;不等回 changed + current、不写;
// 读不出回 unreadable。不带 expect 与以前逐字相同。负对照:主进程不看 expect → 不等时照样写(红)。
describe('比较后写(expect,⑯)', () => {
  it('带 expect:全部相等才写;不等 → changed + 此刻的值、文件逐字节不变、不广播', async () => {
    const h = home()
    const seen: unknown[] = []
    const s = createAddonDataAccess({ home: () => h, broadcast: (r) => seen.push(r) })
    await s.update(ADDON, { flashcards: false })
    seen.length = 0
    const f = join(h, ADDON_DATA_ACCESS_FILE)
    const before = readFileSync(f, 'utf8')
    expect(await s.update(ADDON, { flashcards: null }, { flashcards: true })).toEqual({ ok: false, reason: 'changed', current: { flashcards: false } })
    expect(await s.update(ADDON, { flashcards: null }, { flashcards: false, 'reading-log': false })).toEqual({ ok: false, reason: 'changed', current: { flashcards: false, 'reading-log': null } })
    expect(readFileSync(f, 'utf8')).toBe(before)
    expect(seen).toEqual([])
    expect(await s.update(ADDON, { flashcards: null }, { flashcards: false, 'reading-log': null })).toEqual({ ok: true, choices: {} })
    expect(seen).toHaveLength(1)
    // 没设过的(null)对上才写;整行删(patch = null)同样先比
    expect(await s.update(ADAPTER, { flashcards: true }, { flashcards: null })).toMatchObject({ ok: true })
    expect(await s.update(ADAPTER, null, { flashcards: false })).toEqual({ ok: false, reason: 'changed', current: { flashcards: true } })
    expect(await s.grant(ADAPTER, 'flashcards')).toBe(true)
  })
  it('读不出 → unreadable(不抛、不写);不带 expect 照旧抛同一句(关着这条新参数时逐字不变)', async () => {
    const h = home()
    const f = join(h, ADDON_DATA_ACCESS_FILE)
    writeFileSync(f, '{ not json')
    const s = createAddonDataAccess({ home: () => h })
    expect(await s.update(ADDON, { flashcards: true }, { flashcards: null })).toEqual({ ok: false, reason: 'unreadable' })
    await expect(s.update(ADDON, { flashcards: true })).rejects.toThrow('addon data access: the saved choices could not be read; not overwriting them')
    expect(readFileSync(f, 'utf8')).toBe('{ not json')
  })
  it('按读出来的口径比:文件里手写的封存原插件 true 读出来是 false;expect 形状不对就拒', async () => {
    const h = home()
    writeFileSync(join(h, ADDON_DATA_ACCESS_FILE), JSON.stringify({ v: 1, choices: { [ADDON]: { 'server-admin': true } } }))
    const s = createAddonDataAccess({ home: () => h })
    expect(await s.update(ADDON, { 'server-admin': false }, { 'server-admin': true })).toEqual({ ok: false, reason: 'changed', current: { 'server-admin': false } })
    expect(await s.update(ADDON, { 'server-admin': false }, { 'server-admin': false })).toMatchObject({ ok: true })
    await expect(s.update(ADDON, { flashcards: true }, { 'Bad Id': null })).rejects.toThrow(/bad choice/)
    await expect(s.update(ADDON, { flashcards: true }, { flashcards: 'yes' as unknown as boolean })).rejects.toThrow(/bad choice/)
  })
})

it('R2-6 rejects a stale grant cleanup after a same-value write across hosts', async () => {
  const h = home()
  const s = createAddonDataAccess({ home: () => h })
  const first = await s.update(ADDON, { flashcards: true, tally: true })
  if (!first.ok) throw Error('write failed')
  await s.update(ADDON, { flashcards: true })
  const reopened = createAddonDataAccess({ home: () => h })
  const stale = await reopened.hold(ADDON, 'flashcards', first.revision)
  expect(stale.outcome).toBe('newer')
  expect(await reopened.grant(ADDON, 'flashcards')).toBe(true)
  expect((await reopened.hold(ADDON, 'tally', first.revision)).ok).toBe(true)
})

describe('A4 disk invariants', () => {
  const pkg = 'flashcards'
  function fixture() {
    const h = world()
    const reopen = () => createAddonDataAccess({ home: () => h })
    const disk = () => JSON.parse(readFileSync(reopen().file(), 'utf8'))
    const gate = () => addonReadAllowed({ home: h, addonId: ADDON, baseRuntimeId: pkg, sandbox: null, grant: reopen().grant })
    return { reopen, disk, gate }
  }

  it('I1 only explicit confirmation releases a hold across restart, restore and CAS', async () => {
    const { reopen, disk, gate } = fixture()
    const s = reopen()
    const r = await s.update(ADDON, { flashcards: true })
    await s.hold(ADDON, pkg, r.ok ? r.revision : undefined)
    expect(disk().choices[ADDON]?.flashcards).toBeUndefined()
    expect(disk().grantRevisions).toBeUndefined()
    expect(disk().holds[ADDON][pkg]).toBe(true)
    await reopen().update(ADDON, { flashcards: true })
    expect(disk().choices[ADDON][pkg]).toBe(true) // old set still writes, but cannot open the gate
    expect((await gate()).ok).toBe(false)
    expect(await reopen().grant(ADDON, pkg)).toBeUndefined()
    await reopen().update(ADDON, null)
    await reopen().update(ADDON, { flashcards: true }, { flashcards: null })
    await reopen().confirm(ADDON, { flashcards: true, tally: false }, ['tally'])
    expect(await reopen().grant(ADDON, 'tally')).toBe(false)
    expect((await gate()).ok).toBe(false)
    await reopen().confirm(ADDON, { flashcards: true }, [pkg])
    expect((await gate()).ok).toBe(true)
    expect(disk().holds).toBeUndefined()
  })

  it('I3 distinguishes closed, renewed and unknown receipts under the write lock', async () => {
    const { reopen, disk, gate } = fixture()
    const s = reopen()
    const r = await s.update(ADDON, { flashcards: true })
    if (!r.ok) throw Error()
    await s.update(ADDON, { flashcards: false })
    expect((await s.hold(ADDON, pkg, r.revision)).outcome).toBe('closed')
    expect(await s.grant(ADDON, pkg)).toBe(false)
    await s.update(ADDON, { flashcards: null })
    expect((await s.hold(ADDON, pkg, r.revision)).outcome).toBe('closed')
    expect(disk().holds).toBeUndefined()
    await s.update(ADDON, { flashcards: true })
    expect((await s.hold(ADDON, pkg, r.revision)).outcome).toBe('newer')
    expect((await gate()).ok).toBe(true)
    for (const table of [undefined, [], 'bad', { [ADDON]: [] }, { [ADDON]: { [pkg]: 'bad' } }, { [ADDON]: { [pkg]: 1 } }]) {
      const raw = disk()
      writeFileSync(s.file(), JSON.stringify({ ...raw, grantRevisions: table }))
      expect((await reopen().hold(ADDON, pkg, r.revision)).outcome).toBe('held')
      expect((await gate()).ok).toBe(false)
      await s.confirm(ADDON, { flashcards: true }, [pkg])
    }
    expect((await reopen().hold(ADDON, pkg)).outcome).toBe('held')
    expect((await gate()).ok).toBe(false)
  })

  it('I7 malformed metadata never blocks refusal, null, CAS or removal', async () => {
    const { reopen, disk, gate } = fixture()
    const s = reopen()
    for (const bad of [null, [], 'bad', { [ADDON]: [] }, { [ADDON]: { flashcards: 7 } }]) {
      writeFileSync(s.file(), JSON.stringify({ v: 1, choices: { [ADDON]: { flashcards: true, constructor: true }, [ADAPTER]: { tally: true } }, grantRevisions: bad, holds: bad }))
      expect.soft((await gate()).ok).toBe(false)
      await s.update(ADDON, { flashcards: false })
      expect(disk().choices[ADDON][pkg]).toBe(false)
      expect((await s.update(ADDON, { flashcards: null }, { flashcards: null })).ok).toBe(true)
      await s.update(ADDON, null)
      expect(disk().choices[ADDON]).toBeUndefined()
      await s.confirm(ADDON, { flashcards: true }, [pkg])
      expect((await gate()).ok).toBe(true)
      expect(await s.grant(ADAPTER, 'tally')).toBeUndefined()
      expect(await s.grant(ADDON, 'constructor')).toBeUndefined()
    }
  })

  for (const point of ['disk', 'receipt', 'hold', 'confirm']) {
    for (const phase of ['before', 'after']) it(`I2 crash ${point} ${phase}`, async () => {
      const { reopen, disk, gate } = fixture()
      const s = reopen()
      const r = await s.update(ADDON, { flashcards: true })
      if (!r.ok) throw Error()
      if (point === 'confirm') await s.hold(ADDON, pkg, r.revision)
      const previous = disk()
      // Inject failure at the atomic rename, or lose the whole process immediately after it.
      const fs = await import('node:fs/promises')
      const fail = phase === 'before' ? vi.mocked(fs.rename).mockRejectedValueOnce(Error('rename failed')) : null
      try {
        const write = point === 'confirm' ? s.confirm(ADDON, { flashcards: false }, [pkg])
          : point === 'disk' ? s.update(ADDON, { flashcards: false }) : s.hold(ADDON, pkg, r.revision)
        if (fail) await expect(write).rejects.toThrow('rename failed')
        else await write
      } finally { fail?.mockReset() }
      if (phase === 'before') expect(disk()).toEqual(previous)
      else {
        expect(disk().grantRevisions).toBeUndefined()
        expect(!!disk().holds?.[ADDON]?.[pkg]).toBe(point === 'hold' || point === 'receipt')
      }
      expect((await gate()).ok).toBe(phase === 'before' && point !== 'confirm')
      if (disk().holds) {
        await reopen().update(ADDON, { flashcards: true })
        expect((await gate()).ok).toBe(false)
      }
    })
  }
})

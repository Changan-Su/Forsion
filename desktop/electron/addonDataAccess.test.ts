/**
 * 「读取原插件另存的数据」主进程那一份(addonDataAccess.ts):存取(读失败 = 不知道、不写回)和主进程的读闸三档,每条带负对照。
 */
import { rename, writeFile } from 'node:fs/promises'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addonReadAllowed, createAddonDataAccess, installedPackageOf, ADDON_DATA_ACCESS_FILE, type AddonReadGateInput } from './addonDataAccess'
import { UNBOUND_LEGACY_REFUSAL } from '../shared/addonDataAccess'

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
    expect(await s.read()).toMatchObject({ ok: true, choices: {} })
    expect(await s.grant(ADDON, 'flashcards')).toBeUndefined()
    await s.update(ADAPTER, { flashcards: true, 'reading-log': false })
    expect(await s.grant(ADAPTER, 'flashcards')).toBe(true)
    expect(await s.grant(ADAPTER, 'reading-log')).toBe(false) // 两边各存各的
    await s.update(ADAPTER, { flashcards: null })
    expect(await s.grant(ADAPTER, 'flashcards')).toBeUndefined()
    expect(await s.grant(ADAPTER, 'reading-log')).toBe(false)
    await s.update(ADAPTER, null)
    expect(await s.read()).toMatchObject({ ok: true, choices: {} })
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
    expect((await s.read())).toMatchObject({ ok: true, choices: { [ADDON]: { flashcards: true }, [ADAPTER]: { 'reading-log': true } } })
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
    const loaded = await s.read()
    expect(loaded.ok && loaded.choices).toEqual({ [ADDON]: { 'server-admin': false, ok: true } })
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
  it('denies author-closed data even with a grant or sandbox approval, and ignores deep-only restrictions', async () => {
    const h = world()
    await createAddonDataAccess({ home: () => h }).update(ADAPTER, { 'reading-log': true })
    for (const extensible of [false, { data: false }, { deep: false }] as const) {
      plugin(h, BASE_STORE, { id: 'reading-log', extensible })
      const expected = extensible && 'deep' in extensible ? { ok: true } : { ok: false, reason: 'author-closed' }
      for (const sandbox of [null, { pluginId: ADAPTER, samples: { baseData: true } }]) {
        expect(await gate(h, { addonId: ADAPTER, baseRuntimeId: BASE_STORE, sandbox })).toEqual(expected)
      }
    }
  })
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

describe('A4 single-commit grant records', () => {
  const base = 'flashcards'
  const decision = (want: boolean) => ({
    [base]: { want, parentId: 'p', itemId: ADDON.slice(7), snap: null, legacy: { was: null, wasUnknown: true } },
  })
  const legacy = { slug: ADDON, itemId: ADDON.slice(7), at: 3, pkg: { p: base }, want: { p: false }, was: { p: true }, here: { p: true } }
  const open = (h: string) => createAddonDataAccess({ home: () => h })
  const gate = (h: string) => addonReadAllowed({ home: h, addonId: ADDON, baseRuntimeId: base, sandbox: null, grant: open(h).grant })

  it('I1 a closed receiver cannot turn a committed rename into a failed confirmation', async () => {
    const h = world()
    const s = createAddonDataAccess({ home: () => h, broadcast: () => { throw Error('closed') } })
    const saved = await s.confirm('A', ADDON, decision(true))
    expect(await open(h).read()).toEqual(saved)
    expect(await gate(h)).toEqual({ ok: true })
  })

  it('R6 R7 a package called constructor starts at generation zero', async () => {
    const h = world(), s = open(h)
    await s.update(ADDON, { constructor: true })
    await s.fill(ADDON, { constructor: false }, {})
    expect(await s.grant(ADDON, 'constructor')).toBe(false)
    await s.unsubscribed('A', ADDON, {})
    expect(await s.grant(ADDON, 'constructor')).toBeUndefined()
  })

  it('I1 R13 atomically replaces the same account even without a new record', async () => {
    const h = world(), s = open(h)
    const [first, second] = await Promise.all([s.confirm('A', ADDON, decision(false)), s.confirm('A', ADDON, decision(true), false)])
    expect(first.records.A[ADDON][base].gen).toBe(1)
    expect(second.gens[ADDON][base]).toBe(2)
    expect(second.records).toEqual({})
    expect(await gate(h)).toEqual({ ok: true })
    await expect(s.confirm('B', ADDON, { 'server-admin': decision(true)[base] })).rejects.toThrow()
  })

  it('I3 R12 R14 an undelivered refusal outlives B unsubscribing and blocks C until delivery', async () => {
    const h = world(), s = open(h)
    const first = await s.confirm('A', ADDON, decision(false))
    const seen = first.gens[ADDON]
    const cleared = await s.unsubscribed('B', ADDON, seen)
    expect(cleared.gens).toEqual(first.gens)
    expect(cleared.choices).toEqual({})
    expect((await s.fill(ADDON, { [base]: true }, seen)).choices).toEqual({})
    await expect(s.update(ADDON, { [base]: true })).rejects.toThrow('held')
    await expect(s.update(ADDON, null)).rejects.toThrow('held')
    expect(await s.update(ADDON, { [base]: true }, { [base]: null })).toEqual({ ok: false, reason: 'held' })
    expect(await gate(h)).toMatchObject({ ok: false })
    await s.settle('A', ADDON, base, 1, 'done')
    await s.fill(ADDON, { [base]: true }, seen)
    expect(await gate(h)).toEqual({ ok: true })
  })

  it('I3 review masks raw true for every account, fill, old CAS and import cannot replace it', async () => {
    const h = world(), s = open(h)
    await s.confirm('A', ADDON, decision(true))
    const review = await s.settle('A', ADDON, base, 1, { review: 'changed' })
    expect(review.choices[ADDON][base]).toBe(true)
    expect(review.masked[ADDON][base]).toBe(false)
    expect(await s.update(ADDON, { [base]: false }, { [base]: true })).toMatchObject({ reason: 'held' })
    await s.fill(ADDON, { [base]: false }, review.gens[ADDON])
    await s.importLegacy('A', [legacy])
    expect(await s.read()).toEqual(review)
    expect(await gate(h)).toEqual({ ok: false, reason: 'not-allowed' })
  })

  it('I4 R6 R7 stale settle, retire, annotate, fill and DELETE cannot touch a later decision', async () => {
    const s = open(home())
    const old = await s.confirm('A', ADDON, decision(false))
    const fresh = await s.confirm('A', ADDON, decision(true))
    await s.retire('A', ADDON, base, 1)
    await s.settle('A', ADDON, base, 1, { review: 'invalid' })
    await s.annotate('A', ADDON, base, 1, { was: true, parentId: 'old', snap: null })
    await s.unsubscribed('A', ADDON, old.gens[ADDON])
    expect(await s.read()).toEqual({ ...fresh, epochs: { [ADDON]: 1 } })
    await s.settle('A', ADDON, base, 2, 'done')
    await s.fill(ADDON, { [base]: false }, old.gens[ADDON])
    expect(await s.grant(ADDON, base)).toBe(true)
  })

  it('R19 late detail cannot enqueue a replaced or cleared setting', async () => {
    const h = world(), s = open(h)
    await s.confirm('A', ADDON, decision(true), false)
    const next = await s.confirm('A', ADDON, decision(true), false)
    expect(await s.queueSetting('A', ADDON, base, 1, 'p', true)).toEqual(next)
    const cleared = await s.unsubscribed('A', ADDON, null)
    expect(await s.queueSetting('A', ADDON, base, 2, 'p', true)).toEqual(cleared)
  })

  it('DELETE without a baseline revokes a device allow while an older refusal is still waiting', async () => {
    const s = open(home())
    await s.confirm('A', ADDON, decision(false))
    await s.confirm('B', ADDON, decision(true), false)
    expect(await s.grant(ADDON, base)).toBe(true)
    const out = await s.unsubscribed('A', ADDON, null)
    expect(await s.grant(ADDON, base)).toBeUndefined()
    expect(out.records.A?.[ADDON][base]).toMatchObject({ gen: 1, want: false })
  })

  it('keeps legacy account A delivery separate from a newer B device choice', async () => {
    const s = open(home())
    await s.confirm('B', ADDON, decision(true), false)
    const out = await s.importLegacy('A', [{ ...legacy, here: null }])
    expect(out.records.A?.[ADDON][base]).toMatchObject({ gen: -1, want: false })
    expect(await s.grant(ADDON, base)).toBe(true)
  })

  it('restore is atomic across the originals of one add-on', async () => {
    const s = open(home())
    await s.update(ADDON, { aux: true })
    await s.confirm('A', ADDON, decision(false))
    const result = await s.fill(ADDON, { aux: false }, {}, 'A')
    expect(result.choices[ADDON].aux).toBe(true)
  })

  it('R16 missed CAS leaves a newer local answer alone', async () => {
    const s = open(home())
    await s.confirm(null, ADDON, decision(false))
    const imported = await s.importLegacy('A', [legacy])
    expect(imported.choices[ADDON][base]).toBe(false)
    expect(imported.records.A[ADDON][base].gen).toBe(-1)
    await s.confirm('A', ADDON, decision(true), false)
    const duringDetailLookup = await s.importLegacy('A', [legacy])
    expect(duringDetailLookup.records.A?.[ADDON]?.[base]).toBeUndefined() // A already superseded its own v1 note
    expect(await s.grant(ADDON, base)).toBe(true)
    const queued = await s.queueSetting('A', ADDON, base, duringDetailLookup.gens[ADDON][base], 'p', true)
    expect(queued.records.A[ADDON][base]).toMatchObject({ gen: 2, want: true })
  })

  it('R16 import atomically narrows a failed refusal and never widens a legacy allow', async () => {
    const h = world(), s = open(h)
    await s.update(ADDON, { [base]: true, aux: false })
    const raw = readFileSync(s.file(), 'utf8')
    const failing = createAddonDataAccess({ home: () => h, io: { writeFile, rename: async () => { throw Error('rename') } } })
    await expect(failing.importLegacy('A', [legacy])).rejects.toThrow('rename')
    expect(readFileSync(s.file(), 'utf8')).toBe(raw)
    const out = await s.importLegacy('A', [{ ...legacy, pkg: { p: base, q: 'aux' }, want: { p: false, q: true }, here: { p: true, q: false } }])
    expect(out.choices[ADDON]).toEqual({ [base]: false, aux: false })
    expect(out.records.A[ADDON][base]).toMatchObject({ gen: 0, state: 'send', legacy: { here: true, was: true } })
    expect(out.records.A[ADDON].aux.gen).toBe(-1)
    expect(await gate(h)).toMatchObject({ ok: false })
  })

  it('R21 preserves a per-parent unreadable refusal and masks an unbound refusal until each parent is confirmed', async () => {
    const s = open(home())
    await s.update(ADDON, { [base]: true, aux: true })
    const unreadable = await s.importLegacy('A', [{ ...legacy, here: { p: false }, parts: { p: { at: 4, unreadable: true } } }])
    expect(unreadable.records.A[ADDON][base]).toMatchObject({ gen: 0, want: false })
    expect(unreadable.choices[ADDON][base]).toBe(true)
    expect(unreadable.masked[ADDON][base]).toBe(false)
    await s.retire('A', ADDON, base, 0)
    await s.importLegacy('B', [{ ...legacy, pkg: {} }])
    const unbound = await s.fill(ADDON, { other: true }, {})
    expect(unbound.records.B[ADDON][UNBOUND_LEGACY_REFUSAL]).toMatchObject({ gen: 0, want: false, state: 'review' })
    expect(unbound.masked[ADDON].aux).toBe(false)
    expect(unbound.choices[ADDON].other).toBeUndefined()
    expect(unbound.records.A[ADDON][base].state).toBe('review')
    await s.confirm('B', ADDON, decision(true), false)
    expect(await s.grant(ADDON, base)).toBe(true)
    expect(await s.grant(ADDON, 'aux')).toBe(false)
  })

  it('R9 an imported refusal whose local value has changed is never a mask', async () => {
    const h = world(), s = open(h)
    await s.confirm(null, ADDON, decision(true))
    const out = await s.importLegacy('A', [{ ...legacy, here: { p: false } }])
    expect(out.records.A[ADDON][base]).toMatchObject({ gen: -1, legacy: { here: false, was: true } })
    expect(await gate(h)).toEqual({ ok: true })
  })

  it.each([{ epochs: [] }, { epochs: { [ADDON]: -1 } }, { gens: [] }, { gens: { [ADDON]: { [base]: -1 } } }, { records: null }, { records: { A: { [ADDON]: { [base]: {} } } } }])(
    'I5 corrupt sections deny grants but preserve raw legacy revocation CAS %j', async (broken) => {
      const h = world(), s = open(h)
      writeFileSync(s.file(), JSON.stringify({ v: 1, choices: { [ADDON]: { [base]: true } }, ...broken }))
      expect(await gate(h)).toMatchObject({ ok: false })
      await expect(s.confirm('A', ADDON, decision(true))).rejects.toThrow()
      await expect(s.fill(ADDON, { [base]: false }, {})).rejects.toThrow()
      await expect(s.update(ADDON, { [base]: true })).rejects.toThrow()
      expect(await s.update(ADDON, { [base]: false }, { [base]: true })).toEqual({ ok: true, choices: { [ADDON]: { [base]: false } } })
      await s.update(ADDON, { [base]: null })
      expect(JSON.parse(readFileSync(s.file(), 'utf8'))).toEqual({ v: 1, choices: {}, ...broken })
    })

  for (const fault of ['writeFile', 'rename', 'exit'] as const) {
    it.each(['confirm', 'queueSetting', 'annotate', 'settle', 'retire', 'fill', 'unsubscribed', 'importLegacy'] as const)(
      'I1 I2 %s ' + fault + ' preserves bytes, gate and records across restart', async (op) => {
        const h = world(), s = open(h)
        const first = await s.confirm('A', ADDON, decision(op === 'confirm'), op !== 'queueSetting')
        const before = readFileSync(s.file())
        const prior = await gate(h)
        const fail = async () => { throw new Error('injected failure') }
        let broadcasts = 0
        let paused!: () => void
        const stopped = new Promise<void>((resolve) => { paused = resolve })
        const interrupted = async () => { paused(); await new Promise<never>(() => {}) }
        const target = createAddonDataAccess({ home: () => h, broadcast: () => { broadcasts++ }, io: {
          writeFile: fault === 'writeFile' ? fail : writeFile,
          rename: fault === 'exit' ? interrupted : fail,
        } })
        const attempt = {
          confirm: () => target.confirm('A', ADDON, decision(false)),
          queueSetting: () => target.queueSetting('A', ADDON, base, 1, 'p', false),
          annotate: () => target.annotate('A', ADDON, base, 1, { was: true, parentId: 'p', snap: null }),
          settle: () => target.settle('A', ADDON, base, 1, 'done'),
          retire: () => target.retire('A', ADDON, base, 1),
          fill: () => target.fill(ADDON, { other: true }, {}),
          unsubscribed: () => target.unsubscribed('A', ADDON, first.gens[ADDON]),
          importLegacy: () => target.importLegacy('B', [legacy]),
        }[op]()
        if (fault === 'exit') await Promise.race([stopped, attempt.then(() => { throw Error('expected interrupted rename') })])
        else await expect(attempt).rejects.toThrow('injected failure')
        expect(broadcasts).toBe(0)
        expect(readFileSync(s.file())).toEqual(before)
        expect(await open(h).read()).toEqual(first)
        expect(await gate(h)).toEqual(prior)
      })
  }
})

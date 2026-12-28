// @vitest-environment happy-dom
/**
 * C3「读取原插件另存的数据」渲染层这一份:缓存跟主进程走、读不出 = 不知道、addonDataGrant 三档、闸按原插件各算各的。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AmadeusPlugin } from '../types'
import { addonBaseDataAllowed, addonDataGrant, setAddonDataGrantForTest } from './data'
import { addonDataChoice, addonDataChoicesOf, choicesStateOf, loadAddonDataChoices, readGrants, resetAddonDataChoicesForTest, setAddonDataChoices } from './dataAccess'
import { setAddonsEnabledForTest } from './flag'

const ADDON = 'market-0f8f3c1e-2d4b-4c6a-9b1e-7a2f5d3c4b1a'
const p = (id: string, extra: Partial<AmadeusPlugin> = {}) => ({ id, name: id, version: '1.0.0', setup: () => {}, ...extra }) as AmadeusPlugin

function fakeBridge(initial: unknown) {
  let listener: ((r: unknown) => void) | null = null
  let file = initial
  const b = {
    get: vi.fn(async () => file),
    set: vi.fn(async (addonId: string, patch: Record<string, boolean | null> | null) => {
      const r = file as { ok: boolean; choices: Record<string, Record<string, boolean>> }
      if (!r.ok) throw new Error('addon data access: the saved choices could not be read; not overwriting them')
      const row = { ...(r.choices[addonId] ?? {}) }
      for (const [k, v] of Object.entries(patch ?? {})) { if (v === null) delete row[k]; else row[k] = v }
      file = { ok: true, choices: { ...r.choices, [addonId]: row } }
      return file
    }),
    onChanged: (cb: (r: unknown) => void) => { listener = cb; return () => { listener = null } },
    push: (r: unknown) => { file = r; listener?.(r) },
  }
  ;(window as any).tangu = { addonDataAccess: b }
  return b
}

beforeEach(() => { setAddonsEnabledForTest(true) })
afterEach(() => { resetAddonDataChoicesForTest(); setAddonDataGrantForTest(null); setAddonsEnabledForTest(undefined); delete (window as any).tangu })

describe('缓存', () => {
  it('主进程回来的形状不对 / ok:false = 不知道;封存的原插件里的 true 不信', () => {
    expect(choicesStateOf({ ok: false })).toEqual({ status: 'unknown' })
    expect(choicesStateOf(null)).toEqual({ status: 'unknown' })
    expect(choicesStateOf({ ok: true, choices: [] })).toEqual({ status: 'unknown' })
    const s = choicesStateOf({ ok: true, choices: { [ADDON]: { flashcards: true, 'server-admin': true, x: 'yes' } } })
    expect(s.status === 'ok' && { ...s.choices[ADDON] }).toEqual({ flashcards: true, 'server-admin': false })
  })
  it('三档:给 / 不给 / 没表态;还没读到、读不出都是没表态(undefined),整行是 null', async () => {
    expect(addonDataGrant(ADDON, 'flashcards')).toBeUndefined() // 还没读到
    fakeBridge({ ok: true, choices: { [ADDON]: { flashcards: true, 'reading-log': false } } })
    await loadAddonDataChoices()
    expect([addonDataGrant(ADDON, 'flashcards'), addonDataGrant(ADDON, 'reading-log'), addonDataGrant(ADDON, 'tally')]).toEqual([true, false, undefined])
    resetAddonDataChoicesForTest()
    fakeBridge({ ok: false })
    await loadAddonDataChoices()
    expect(addonDataGrant(ADDON, 'flashcards')).toBeUndefined()
    expect(addonDataChoicesOf(ADDON)).toBeNull()
  })
  it('设置窗改了(主进程广播)→ 这里下一次判就跟上,不用重启', async () => {
    const b = fakeBridge({ ok: true, choices: {} })
    await loadAddonDataChoices()
    expect(addonDataChoice(ADDON, 'flashcards')).toBeUndefined()
    b.push({ ok: true, choices: { [ADDON]: { flashcards: true } } })
    expect(addonDataChoice(ADDON, 'flashcards')).toBe(true)
    b.push({ ok: false })
    expect(addonDataChoice(ADDON, 'flashcards')).toBeUndefined()
  })
  it('写经主进程;封存的原插件不写 true;主进程拒写(读不出原来那份)照实报错', async () => {
    const b = fakeBridge({ ok: true, choices: {} })
    await loadAddonDataChoices()
    await setAddonDataChoices(ADDON, { flashcards: true })
    expect(b.set).toHaveBeenCalledWith(ADDON, { flashcards: true })
    expect(addonDataChoice(ADDON, 'flashcards')).toBe(true)
    await expect(setAddonDataChoices(ADDON, { 'server-admin': true })).rejects.toThrow(/credentials/)
    b.push({ ok: false })
    await expect(setAddonDataChoices(ADDON, { flashcards: false })).rejects.toThrow(/could not be read/)
  })
})

describe('闸认它(addonBaseDataAllowed 按原插件各算各的)', () => {
  const plugins = [p('flashcards', { packageId: 'flashcards' }), p('reading-log'), p(ADDON, { packageId: 'bridge', extends: [{ id: 'flashcards' }, { id: 'reading-log' }] } as Partial<AmadeusPlugin>)]
  it('商店来的拓展:只给用户点过「给」的那一边;不给 / 没表态都不给', async () => {
    fakeBridge({ ok: true, choices: { [ADDON]: { flashcards: true, 'reading-log': false } } })
    await loadAddonDataChoices()
    const self = plugins[2]
    expect(addonBaseDataAllowed(self, plugins, 'flashcards')).toBe(true)
    expect(addonBaseDataAllowed(self, plugins, 'reading-log')).toBe(false)
    expect(addonBaseDataAllowed(self, plugins, 'tally')).toBe(false)
  })
  it('负对照:没有这份选择(读不出)时同一个拓展哪边都不给', async () => {
    fakeBridge({ ok: false })
    await loadAddonDataChoices()
    expect(addonBaseDataAllowed(plugins[2], plugins, 'flashcards')).toBe(false)
  })
})

describe('「插件拓展」关着', () => {
  it('一次也不读主进程那份(不发 IPC):状态是不知道,闸不给', async () => {
    setAddonsEnabledForTest(false)
    const b = fakeBridge({ ok: true, choices: { [ADDON]: { flashcards: true } } })
    await loadAddonDataChoices()
    expect(b.get).not.toHaveBeenCalled()
    expect(addonDataChoice(ADDON, 'flashcards')).toBeUndefined()
    expect(addonDataChoicesOf(ADDON)).toBeNull()
  })
})

describe('只是加载这些模块', () => {
  it('不问开关、不读选择(开关关着的窗口里和 main 一样:没有多出的 sendSync / IPC)', async () => {
    const pluginAddonsEnabled = vi.fn(() => true)
    const get = vi.fn(async () => ({ ok: true, choices: {} }))
    ;(window as any).tangu = { pluginAddonsEnabled, addonDataAccess: { get, set: vi.fn(), onChanged: () => () => {} } }
    setAddonsEnabledForTest(undefined)
    vi.resetModules()
    await import('./data')
    await import('./dataAccess')
    await new Promise((r) => setTimeout(r, 0))
    expect(pluginAddonsEnabled).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
  })
})

it('I3 reads the mask in the gate and original choices in the UI after a review broadcast', async () => {
  const choices = { [ADDON]: { flashcards: true } }
  const bridge = fakeBridge({ ok: true, choices, masked: choices })
  await loadAddonDataChoices()
  expect(addonDataChoice(ADDON, 'flashcards')).toBe(true)
  bridge.push({ ok: true, choices, masked: { [ADDON]: { flashcards: false } } })
  expect(addonDataChoice(ADDON, 'flashcards')).toBe(false)
  expect(addonDataChoicesOf(ADDON)).toEqual({ flashcards: true })
})

it('I5 a failed direct read invalidates a cached allow until the next successful read', async () => {
  const choices = { [ADDON]: { flashcards: true } }
  const bridge = fakeBridge({ ok: true, choices, masked: choices, records: {}, gens: {} })
  await loadAddonDataChoices()
  expect(addonDataChoice(ADDON, 'flashcards')).toBe(true)
  bridge.get.mockResolvedValueOnce({ ok: false })
  await expect(readGrants()).rejects.toThrow()
  expect(addonDataChoice(ADDON, 'flashcards')).toBeUndefined()
  await loadAddonDataChoices()
  expect(addonDataChoice(ADDON, 'flashcards')).toBe(true)
})

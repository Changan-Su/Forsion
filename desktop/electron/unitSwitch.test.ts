import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUnitSwitch, type UnitSwitch, type UnitSwitchDeps } from './unitSwitch'
import { UNIT_LOOK_KEYS, collectUnitLook, parseUnitLook, parseUnitWindowPlace, storeUnitLook } from '../shared/unitSwitch'
import { UI_PREF_KEYS } from '../frontend/src/uiPrefsBus'

const ORG = '00000000-0000-4000-8000-000000000001'
const PLACE = { bounds: { x: 40, y: 50, width: 1000, height: 700 }, state: 'normal' as const }
let dir = ''
let made: UnitSwitch[] = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'forsion-switch-')); made = [] })
afterEach(() => { for (const u of made) u.dispose(); rmSync(dir, { recursive: true, force: true }) })

function side(self: string, over: Partial<UnitSwitchDeps> = {}) {
  const d = {
    registryFile: join(dir, 'local-units.json'), self, spawn: vi.fn(() => true), stopped: () => false, place: () => PLACE,
    hide: vi.fn(), show: vi.fn(async () => {}), reappear: vi.fn(), applyLook: vi.fn(), log: vi.fn(), ...over,
  }
  const u = createUnitSwitch(d)
  made.push(u)
  return { u, d }
}
const leftovers = () => readdirSync(dir).filter((f) => f.startsWith('unit-switch'))

describe('原地切换的交接', () => {
  it('开屏只认领发给自己的请求，主窗能取一次外观', () => {
    const me = side('default')
    const org = side(ORG)
    me.u.sendLook(ORG, { forsion_theme: 'dark' })
    expect(me.u.pendingAtLaunch()).toBeNull()
    expect(org.u.pendingAtLaunch()).toMatchObject({ place: null, look: { forsion_theme: 'dark' } })
    expect(leftovers()).toEqual([])
    expect(org.u.takeAtLaunch()?.look).toEqual({ forsion_theme: 'dark' })
    expect(org.u.pendingAtLaunch()).toBeNull()
  })

  it('开屏只认领有效的交接，后来的外观请求不会覆盖位置和回执', async () => {
    const file = join(dir, 'unit-switch.json')
    const org = side(ORG)
    const request = { schema: 1, nonce: 'n', from: 'default', to: ORG, at: Date.now(), place: PLACE, look: null }
    for (const patch of [{ schema: 2 }, { at: 0 }, { from: 'invalid' }, { place: {} }]) {
      writeFileSync(file, JSON.stringify({ ...request, ...patch }))
      expect(org.u.pendingAtLaunch()?.place).toBeFalsy()
      expect(existsSync(file)).toBe(true)
    }
    writeFileSync(file, JSON.stringify(request))
    expect(org.u.pendingAtLaunch()?.place).toEqual(PLACE)
    expect(existsSync(file)).toBe(false)
    const other = side('00000000-0000-4000-8000-000000000002')
    other.u.sendLook(ORG, { forsion_theme: 'light' })
    const arrival = org.u.takeAtLaunch()!
    expect(arrival).toMatchObject({ nonce: 'n', place: PLACE })
    await org.u.arrive(arrival)
    expect(JSON.parse(readFileSync(join(dir, 'unit-switch-reply.json'), 'utf8'))).toMatchObject({ nonce: 'n', shown: true })
    expect(org.u.receive()).toBe(false)
    expect(org.d.applyLook).toHaveBeenCalledExactlyOnceWith({ forsion_theme: 'light' })
  })

  it('启动途中锁定时，拒绝已认领的位置交接', () => {
    const org = side(ORG)
    const file = join(dir, 'unit-switch.json')
    writeFileSync(file, JSON.stringify({ schema: 1, nonce: 'n', from: 'default', to: ORG, at: Date.now(), place: PLACE }))
    expect(org.u.pendingAtLaunch()?.place).toEqual(PLACE)
    side('default').u.sendLook(ORG, null)
    org.u.refuseAtLaunch()
    expect(JSON.parse(readFileSync(join(dir, 'unit-switch-reply.json'), 'utf8'))).toMatchObject({ nonce: 'n', shown: false })
    expect(org.u.takeAtLaunch()?.place).toBeFalsy()
  })

  it('能区分缺失和读不出的交接请求，读取失败不删文件', () => {
    const org = side(ORG)
    const file = join(dir, 'unit-switch.json')
    expect(org.u.pendingAtLaunch()).toBeNull()
    writeFileSync(file, '{')
    expect(org.u.pendingAtLaunch()).toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe('{')
  })

  it('对方在跑:收到请求、换外观、摆到同一个位置,回执之后这边才收起;不另起进程', async () => {
    const order: string[] = []
    const org = side(ORG, { show: vi.fn(async () => { order.push('show') }) })
    const me = side('default', { hide: vi.fn(() => { order.push('hide') }) })
    org.u.listen()
    expect(await me.u.switchTo(ORG, { forsion_theme: 'dark', evil: 'x' })).toEqual({ ok: true })
    expect(order).toEqual(['show', 'hide'])
    expect(org.d.show).toHaveBeenCalledWith(PLACE)
    expect(org.d.applyLook).toHaveBeenCalledWith({ forsion_theme: 'dark' })
    expect(me.d.spawn).not.toHaveBeenCalled()
    expect(leftovers()).toEqual([])
  })

  it('对方没在跑:马上拉起;启动时取走请求,窗口好了才回执', async () => {
    let org: ReturnType<typeof side> | null = null
    const me = side('default', { stopped: () => true, spawn: vi.fn(() => {
      setTimeout(() => { org = side(ORG); const r = org.u.takeAtLaunch(); if (r) void org.u.arrive(r) }, 50)
      return true
    }) })
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
    expect(me.d.spawn).toHaveBeenCalledTimes(1)
    expect(org!.d.show).toHaveBeenCalledWith(PLACE)
  })

  it('两边同时切向对方:总有一边留着;收起和显示不交错', async () => {
    const seen = { default: true, org: true }
    const slow = () => new Promise((r) => setTimeout(r, 60))
    const mk = (self: string, k: 'default' | 'org') => side(self, { hide: vi.fn(async () => { await slow(); seen[k] = false }), show: vi.fn(async () => { await slow(); seen[k] = true }) })
    const me = mk('default', 'default')
    const org = mk(ORG, 'org')
    me.u.listen(); org.u.listen()
    for (const gap of [0, 5, 40, 90, 150, 220]) {
      seen.default = seen.org = true
      const a = me.u.switchTo(ORG, null)
      await new Promise((r) => setTimeout(r, gap))
      const b = org.u.switchTo('default', null)
      await Promise.all([a, b])
      await new Promise((r) => setTimeout(r, 200))
      expect([gap, Number(seen.default) + Number(seen.org)]).toEqual([gap, 1])
    }
  })

  it('对方回执说没显示出来:马上留在原地,不等满一分钟', async () => {
    const org = side(ORG, { show: vi.fn(async () => { throw new Error('the main window did not come up') }) })
    const me = side('default')
    org.u.listen()
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: false, reason: 'refused' })
    expect(me.d.hide).not.toHaveBeenCalled()
  })

  it('拉不起来、拒绝启动 → 留在原地,请求不留下', async () => {
    const no = side('default', { stopped: () => true, spawn: () => false })
    expect(await no.u.switchTo(ORG, null)).toEqual({ ok: false, reason: 'io' })
    const refused = side('default', { stopped: () => true, spawn: (_to, onExit) => { setTimeout(() => onExit(3), 10); return true } })
    expect(await refused.u.switchTo(ORG, null)).toEqual({ ok: false, reason: 'refused' })
    expect(no.d.hide).not.toHaveBeenCalled()
    expect(refused.d.hide).not.toHaveBeenCalled()
    expect(leftovers()).toEqual([])
  })

  it('切走以后对方没了 → 把自己的窗口放回来;自己已经出来了就不再盯', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      let up = true
      const org = side(ORG); org.u.listen()
      const me = side('default', { alive: () => up })
      await me.u.switchTo(ORG, null)
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).not.toHaveBeenCalled()
      up = false
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).toHaveBeenCalledTimes(1)
      up = true
      await me.u.switchTo(ORG, null)
      me.u.stay()
      up = false
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('过期的、给别人的、写坏的请求都不理;给别人的不删', async () => {
    const file = join(dir, 'unit-switch.json')
    const org = side(ORG)
    const req = { schema: 1, nonce: 'n', from: 'default', to: ORG, at: Date.now(), place: PLACE, look: null }
    writeFileSync(file, JSON.stringify({ ...req, at: Date.now() - 10 * 60_000 }))
    expect(org.u.receive()).toBe(false)
    writeFileSync(file, '{')
    expect(org.u.receive()).toBe(false)
    writeFileSync(file, JSON.stringify({ ...req, to: 'default' }))
    expect(org.u.receive()).toBe(false)
    expect(existsSync(file)).toBe(true)
    writeFileSync(file, JSON.stringify(req))
    expect(org.u.receive()).toBe(true)
    await vi.waitFor(() => expect(org.d.show).toHaveBeenCalledTimes(1))
  })

  it('另开窗口只带外观:不摆窗口、不回执', () => {
    const me = side('default'); const org = side(ORG)
    me.u.sendLook(ORG, { tangu_locale: 'en' })
    expect(readFileSync(join(dir, 'unit-switch.json'), 'utf8')).toContain('"place":null')
    expect(org.u.receive()).toBe(false)
    expect(org.d.applyLook).toHaveBeenCalledWith({ tangu_locale: 'en' })
    expect(org.d.show).not.toHaveBeenCalled()
    expect(leftovers()).toEqual([])
  })
})

describe('带过去的东西', () => {
  const store = (init: Record<string, string>) => {
    const m = new Map(Object.entries(init))
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size }, m }
  }
  it('外观:跨窗同步的那批偏好都在白名单里;没设过的也带(对方跟着清掉);别的键不带', () => {
    for (const k of UI_PREF_KEYS) expect(UNIT_LOOK_KEYS as readonly string[]).toContain(k)
    const from = store({ forsion_theme_lang: 'zhi', 'theme.zhi.--gap': '4', 'theme.other.--gap': '9', forsion_auth: 'secret' })
    const look = collectUnitLook(from)
    expect(look).toMatchObject({ forsion_theme_lang: 'zhi', 'theme.zhi.--gap': '4', tangu_locale: null })
    expect(Object.keys(look)).not.toContain('forsion_auth')
    expect(Object.keys(look)).not.toContain('theme.other.--gap')
    const to = store({ tangu_locale: 'en', keep: '1' })
    expect(storeUnitLook(look, to)).toBe(true)
    expect(Object.fromEntries(to.m)).toEqual({ keep: '1', forsion_theme_lang: 'zhi', 'theme.zhi.--gap': '4' })
    expect(storeUnitLook(look, to)).toBe(false)
    expect(parseUnitLook({ forsion_theme: 'x'.repeat(600), tangu_locale: 1, nope: 'a' })).toEqual({})
    expect(parseUnitLook('x')).toBeNull()
  })
  it('窗口位置:缺字段、不是整数、离谱的值都不认', () => {
    expect(parseUnitWindowPlace(PLACE)).toEqual(PLACE)
    for (const bad of [null, {}, { ...PLACE, state: 'x' }, { ...PLACE, bounds: { ...PLACE.bounds, x: 1.5 } }, { ...PLACE, bounds: { ...PLACE.bounds, width: 10 } }, { ...PLACE, bounds: { ...PLACE.bounds, y: 1e9 } }]) {
      expect(parseUnitWindowPlace(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

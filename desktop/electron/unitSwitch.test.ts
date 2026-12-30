import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, screen, type BrowserWindow, type Display, type Rectangle } from 'electron'
import { createUnitSwitch, type UnitSwitch, type UnitSwitchDeps } from './unitSwitch'
import { hideWindows, showAt, windowPlace } from './unitSwitchWindows'
import { UNIT_LOOK_KEYS, collectUnitLook, parseUnitLook, parseUnitWindowPlace, storeUnitLook } from '../shared/unitSwitch'
import { UI_PREF_KEYS } from '../frontend/src/uiPrefsBus'

vi.mock('electron', () => ({
  app: { commandLine: { getSwitchValue: vi.fn(() => 'x11') } },
  BrowserWindow: { getAllWindows: () => [] },
  screen: { getDisplayMatching: vi.fn() },
}))

const ORG = '00000000-0000-4000-8000-000000000001'
const PLACE = { bounds: { x: 40, y: 50, width: 1000, height: 700 }, state: 'normal' as const }
let dir = ''
let made: UnitSwitch[] = []
const realNow = Date.now
/** 钟往前拨多少。 */
let ahead = 0
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'forsion-switch-')); made = []; ahead = 0; vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead) })
afterEach(() => { vi.restoreAllMocks(); for (const u of made) u.dispose(); rmSync(dir, { recursive: true, force: true }) })

function side(self: string, over: Partial<UnitSwitchDeps> = {}) {
  const d = {
    registryFile: join(dir, 'local-units.json'), self, spawn: vi.fn(() => true), stopped: () => false, place: () => PLACE,
    hide: vi.fn(), show: vi.fn(async () => {}), reappear: vi.fn(), applyLook: vi.fn(), log: vi.fn(), ...over,
  }
  const u = createUnitSwitch(d)
  made.push(u)
  return { u, d }
}
/** 这一份退出了:之后的请求它不会再来取。 */
const quit = (u: UnitSwitch) => { u.dispose(); made = made.filter((x) => x !== u) }
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
const leftovers = () => readdirSync(dir).filter((f) => f.startsWith('unit-switch'))

describe('原地切换的交接', () => {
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

  it('对方在重启:它的进程没了也不露面;回来以后盯新的进程', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const gone = new Set<number>()
      const org = side(ORG); org.u.listen()
      const me = side('default', { alive: (pid) => !gone.has(pid) })
      me.u.follow(4242)
      gone.add(4242)
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).not.toHaveBeenCalled() // 窗口没交出去,没有要盯的
      await me.u.switchTo(ORG, null)
      expect(me.u.unwatch(1)).toBe(false) // 盯的不是它
      expect(me.u.unwatch(process.pid)).toBe(true)
      gone.add(process.pid)
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).not.toHaveBeenCalled()
      expect(me.u.away()).toBe(true)
      me.u.follow(4343)
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).not.toHaveBeenCalled()
      gone.add(4343)
      vi.advanceTimersByTime(3000)
      expect(me.d.reappear).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('重启回来:摆回原来的位置,不给谁回执;有人正等着切过来就照那个请求', async () => {
    const org = side(ORG)
    const back = org.u.takeAtLaunch({ place: PLACE, handed: true })!
    await org.u.arrive(back)
    expect(org.d.show).toHaveBeenCalledWith(PLACE)
    expect(org.u.handed()).toBe(true)
    expect(leftovers()).toEqual([])
    const alone = side(ORG)
    await alone.u.arrive(alone.u.takeAtLaunch({ place: PLACE, handed: false })!)
    expect(alone.u.handed()).toBe(false)
    const asked = { ...PLACE, state: 'maximized' as const }
    writeFileSync(join(dir, 'unit-switch.json'), JSON.stringify({ schema: 1, nonce: 'n', from: 'default', to: ORG, at: Date.now(), place: asked, look: null }))
    expect(side(ORG).u.takeAtLaunch({ place: PLACE, handed: false })).toMatchObject({ nonce: 'n', place: asked })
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

describe('等的时候', () => {
  it('对方马上换好就不用说;在跑着却慢、或者是刚拉起来的才算要等', async () => {
    let ready = () => {}
    const org = side(ORG, { show: vi.fn(() => new Promise<void>((r) => { ready = r })) })
    const me = side('default')
    org.u.listen()
    expect(me.u.waiting()).toBe(false)
    const going = me.u.switchTo(ORG, null)
    expect(me.u.waiting()).toBe(false)
    org.u.receive()
    await tick(450)
    expect(me.u.waiting()).toBe(true)
    ready()
    expect(await going).toEqual({ ok: true })
    expect(me.u.waiting()).toBe(false)
    quit(org.u)
    const cold = side('default', { stopped: () => true, spawn: (_to, onExit) => { setTimeout(() => onExit(3), 60); return true } })
    const again = cold.u.switchTo(ORG, null)
    expect(cold.u.waiting()).toBe(true)
    await again
  })

  it('准备的时候又启动了一次:算还有人要切过来,不另外露面;露过了就不算', async () => {
    let ready = () => {}
    const org = side(ORG, { show: vi.fn(() => new Promise<void>((r) => { ready = r })) })
    const me = side('default')
    const going = me.u.switchTo(ORG, null)
    expect(org.u.receive()).toBe(true)
    expect(org.u.receive()).toBe(true)
    await tick(5)
    ready()
    expect(await going).toEqual({ ok: true })
    expect(org.u.receive()).toBe(false)
    expect(org.d.show).toHaveBeenCalledTimes(1)
  })

  it('正在接手:从取走请求起,到露面或报失败为止', async () => {
    let shown = () => {}
    const org = side(ORG, { show: () => new Promise<void>((r) => { shown = r }) })
    const me = side('default')
    expect(org.u.takingOver()).toBe(false)
    const going = me.u.switchTo(ORG, null)
    org.u.receive()
    expect(org.u.takingOver()).toBe(true)
    await tick(20)
    shown()
    expect(await going).toEqual({ ok: true })
    expect(org.u.takingOver()).toBe(false)
    expect(me.u.takingOver()).toBe(false)
  })

  it('拉起来的那份没取请求就正常退出、又没有别的在跑:马上说没切成', async () => {
    const me = side('default', { stopped: () => true, spawn: (_to, onExit) => { setTimeout(() => onExit(0), 20); return true } })
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: false, reason: 'refused' })
    expect(leftovers()).toEqual([])
  })
})

/** before = 这组用例接到改动之前的 unitSwitch.ts(5c556d66)上跑出来的;要重跑就换上那份文件,带 SWITCH_BASE=1。每格:报什么、这边的窗口、对方的窗口。 */
describe('和主干对照', () => {
  interface World { me: ReturnType<typeof side> & { seen: boolean }; org: ReturnType<typeof side>; seen: boolean; crash(): void; leave(): void; start(): void; dud?: boolean; during(at: 'prepare' | 'shown' | 'hide', run: () => void | Promise<unknown>): void }
  const stuck = () => new Promise<void>(() => {})
  const minute = (w: World, at: 'prepare' | 'shown') => w.during(at, () => new Promise<void>((r) => { setTimeout(() => { ahead = 61_000 }, 100); setTimeout(r, 500) }))
  const fail = () => { throw new Error('no') }
  const cases: Array<{ name: string; cold?: boolean; before: string; now: string; set?(w: World): void; then?(w: World): void | Promise<unknown> }> = [
    { name: '对方没开着,起不来', cold: true, before: 'io 在 无', now: 'io 在 无', set: (w) => { w.dud = true } },
    { name: '对方没开着,露面之前崩', cold: true, before: 'refused 在 无', now: 'refused 在 无', set: (w) => w.during('prepare', () => { w.crash(); return stuck() }) },
    { name: '对方开着,露面之前崩', before: 'timeout 在 在', now: 'refused 在 无', set: (w) => w.during('prepare', () => { w.crash(); return stuck() }) },
    { name: '对方没开着,露面以后、回执之前崩', cold: true, before: 'refused 在 无', now: 'refused 在 无', set: (w) => w.during('shown', () => { w.crash(); return stuck() }) },
    { name: '对方开着,露面以后、回执之前崩', before: 'timeout 在 在', now: 'refused 在 无', set: (w) => w.during('shown', () => { w.crash(); return stuck() }) },
    { name: '对方回执以后、这边收起之前崩', before: 'ok 在 无', now: 'ok 在 无', set: (w) => w.during('shown', () => { setTimeout(w.crash, 5) }) },
    { name: '这边收起的当口对方崩', before: 'ok 在 无', now: 'ok 在 无', set: (w) => w.during('hide', w.crash) },
    { name: '收起以后对方崩了或退出', before: 'ok 在 无', now: 'ok 在 无', then: (w) => w.crash() },
    { name: '对方没开着,没显示出来', cold: true, before: 'refused 在 在', now: 'refused 在 在', set: (w) => w.during('prepare', fail) },
    { name: '对方开着,没显示出来', before: 'refused 在 无', now: 'refused 在 在', set: (w) => w.during('prepare', fail) },
    { name: '对方没开着,没显示出来,这边正好退出', cold: true, before: 'refused 无 在', now: 'refused 无 在', set: (w) => w.during('prepare', () => { w.leave(); fail() }) },
    { name: '对方开着,没显示出来,这边正好退出', before: 'refused 无 无', now: 'refused 无 在', set: (w) => w.during('prepare', () => { w.leave(); fail() }) },
    { name: '等满一分钟,对方后来才准备好', before: 'timeout 在 在', now: 'timeout 在 在', set: (w) => minute(w, 'prepare') },
    { name: '对方开始露面以后卡住一分钟', before: 'timeout 在 在', now: 'timeout 在 在', set: (w) => minute(w, 'shown') },
    { name: '拉起对方以后,对方马上重启', cold: true, before: 'ok 在 在', now: 'ok 在 在', then: async (w) => { w.crash(); await tick(1_100); w.start() } },
    { name: '一切正常', before: 'ok 无 在', now: 'ok 无 在' },
    { name: '一切正常,对方没开着', cold: true, before: 'ok 无 在', now: 'ok 无 在' },
  ]
  it.each(cases)('$name', async (c) => {
    let up = !c.cold
    const hooks: Partial<Record<'prepare' | 'shown' | 'hide', () => void | Promise<unknown>>> = {}
    const once = async (at: 'prepare' | 'shown' | 'hide') => { const h = hooks[at]; delete hooks[at]; await h?.() }
    let exited = (_code: number) => {}
    const w = { seen: false, during: (at, run) => { hooks[at] = run } } as World
    const makeOrg = () => side(ORG, { reappear: vi.fn(() => { w.seen = true }), show: vi.fn(async () => { await once('prepare'); w.seen = true; await once('shown') }) })
    // 和 main.ts 启动时一样:有请求按请求露面,露面失败、没有请求都显示主窗
    w.start = () => {
      up = true
      w.org = makeOrg()
      const r = w.org.u.takeAtLaunch()
      if (r) void w.org.u.arrive(r).catch(() => { w.seen = true }); else w.seen = true
      w.org.u.listen()
    }
    w.crash = () => { up = false; w.seen = false; quit(w.org.u); exited(1) }
    w.leave = () => { quit(w.me.u); w.me.seen = false }
    w.me = { seen: true, ...side('default', {
      alive: () => up, stopped: () => !up, hide: vi.fn(async () => { w.me.seen = false; await once('hide') }), reappear: vi.fn(() => { w.me.seen = true }),
      spawn: vi.fn((_to, onExit) => { if (w.dud) return false; setTimeout(() => { if (up) onExit(0); else { exited = onExit; w.start() } }, 20); return true }),
    }) }
    if (!c.cold) { w.org = makeOrg(); w.org.u.listen() }
    c.set?.(w)
    const jump = setTimeout(() => { ahead = Math.max(ahead, 61_000) }, 3_500) // 真的等满一分钟太慢,钟往前拨
    const going = w.me.u.switchTo(ORG, null)
    if (up) w.org.u.receive() // 目录监视偶尔漏一次,这里不靠它
    const r = await going
    clearTimeout(jump)
    await c.then?.(w)
    await tick(1_300)
    expect([r.ok ? 'ok' : r.reason, w.me.seen ? '在' : '无', w.seen ? '在' : '无'].join(' ')).toBe(c[process.env.SWITCH_BASE ? 'before' : 'now'])
  }, 15_000)
})

describe.runIf(process.platform === 'linux')('X11 window placement', () => {
  const initial = { x: 120, y: 81, width: 1071, height: 687 }
  const rounded = { x: 120, y: 80, width: 1072, height: 688 }
  const moved = { x: 166, y: 112, width: 930, height: 630 }
  const display = {
    id: 1, scaleFactor: 1.25,
    bounds: { x: 0, y: 0, width: 1280, height: 800 },
    workArea: { x: 0, y: 24, width: 1280, height: 776 },
  } as Display
  const present = () => {}

  function fixture(bounds: Rectangle, apply: (requested: Rectangle) => Rectangle = requested => ({ ...requested }), fullscreen = false, focused = false) {
    let observed = bounds
    let visible = true
    const events = new EventEmitter()
    const setBounds = vi.fn((requested: Rectangle) => { observed = apply(requested) })
    const setFullScreen = vi.fn((enabled: boolean) => {
      fullscreen = enabled
      events.emit(enabled ? 'enter-full-screen' : 'leave-full-screen')
    })
    const win = Object.assign(events, {
      setBounds, setFullScreen, getBounds: () => observed, getNormalBounds: () => observed,
      isDestroyed: () => false, isVisible: () => visible, isFocused: () => focused, isMinimized: () => false,
      isFullScreen: () => fullscreen, isMaximized: () => false, webContents: { isCrashed: () => false },
      hide: () => { visible = false }, show: () => { visible = true; events.emit('show') },
    }) as unknown as BrowserWindow
    return { win, setBounds, setFullScreen, move: (bounds: Rectangle) => { observed = bounds } }
  }

  it('does not feed the rounded rectangle into the next switch or reapply it to the source', async () => {
    vi.mocked(screen.getDisplayMatching).mockReturnValue(display)
    const source = fixture(initial)
    const target = fixture(moved, () => rounded)
    for (let i = 0; i < 5; i++) {
      await showAt(target.win, windowPlace(source.win), present)
      expect(windowPlace(target.win).bounds).toEqual(initial)
      await showAt(source.win, windowPlace(target.win), present)
    }
    expect(source.setBounds).not.toHaveBeenCalled()
    expect(target.setBounds).toHaveBeenCalledExactlyOnceWith(initial)
  })

  it('uses new placement after a move or resize and drops the saved placement on a display change', async () => {
    vi.mocked(screen.getDisplayMatching).mockReturnValue(display)
    const source = fixture(initial)
    const target = fixture(moved, requested => ({ ...requested, width: requested.width + 1 }))
    await showAt(target.win, windowPlace(source.win), present)
    target.move(moved)
    await showAt(source.win, windowPlace(target.win), present)
    expect(source.setBounds).toHaveBeenCalledExactlyOnceWith(moved)

    target.move({ ...moved, x: moved.x + 40 })
    await showAt(target.win, windowPlace(source.win), present)
    expect(windowPlace(target.win).bounds).toEqual(moved)
    vi.mocked(screen.getDisplayMatching).mockReturnValue({ ...display, id: 2, scaleFactor: 1.5 })
    expect(windowPlace(target.win).bounds).toEqual({ ...moved, width: moved.width + 1 })
  })

  it('does not claim a placement when the window manager keeps the previous rectangle', async () => {
    vi.mocked(screen.getDisplayMatching).mockReturnValue(display)
    const target = fixture(moved, () => moved)
    await showAt(target.win, { state: 'normal', bounds: initial }, present)
    expect(windowPlace(target.win).bounds).toEqual(moved)
    await showAt(target.win, { state: 'normal', bounds: { ...initial, x: 1500 } }, present)
    expect(target.setBounds).toHaveBeenCalledExactlyOnceWith(initial)

    const clamped = { ...initial, height: initial.height + 40 }
    const limited = fixture(moved, () => clamped)
    await showAt(limited.win, { state: 'normal', bounds: initial }, present)
    expect(windowPlace(limited.win).bounds).toEqual(clamped)
  })

  it('places the destination on the source display and respects a disconnected display', async () => {
    const east = {
      ...display, id: 2, scaleFactor: 1.5,
      bounds: { ...display.bounds, x: display.bounds.width },
      workArea: { ...display.workArea, x: display.bounds.width },
    }
    const eastBounds = { ...initial, x: east.bounds.x + 80, width: 900 }
    let connected = true
    vi.mocked(screen.getDisplayMatching).mockImplementation(bounds => connected && bounds.x >= east.bounds.x ? east : display)
    const source = fixture(eastBounds)
    const target = fixture(initial, requested => ({ ...requested, height: requested.height + 1 }))
    await showAt(target.win, windowPlace(source.win), present)
    expect(target.setBounds).toHaveBeenCalledExactlyOnceWith(eastBounds)
    expect(windowPlace(target.win).bounds).toEqual(eastBounds)

    connected = false
    target.move(moved)
    await showAt(target.win, { bounds: eastBounds, state: 'normal' }, present)
    expect(target.setBounds).toHaveBeenCalledTimes(1)
    expect(windowPlace(target.win).bounds).toEqual(moved)
  })

  it('leaves fullscreen before hiding and restores it on direct show', async () => {
    const { win, setFullScreen } = fixture(initial, undefined, true)
    await hideWindows(win)
    expect(win.isVisible()).toBe(false)
    expect(win.isFullScreen()).toBe(false)
    win.show()
    win.show()
    expect(win.isFullScreen()).toBe(true)
    expect(setFullScreen.mock.calls).toEqual([[false], [true]])
  })

  it('uses the incoming normal state when showing a formerly fullscreen window', async () => {
    vi.mocked(screen.getDisplayMatching).mockReturnValue(display)
    const { win, setFullScreen } = fixture(initial, undefined, true)
    await hideWindows(win)
    const present = vi.fn((window: BrowserWindow) => window.show())
    await showAt(win, { bounds: moved, state: 'normal' }, present)
    expect(present).toHaveBeenCalledExactlyOnceWith(win)
    expect(windowPlace(win)).toEqual({ bounds: moved, state: 'normal' })
    expect(setFullScreen).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('does not take a focused window out of fullscreen before hiding it', async () => {
    const { win, setFullScreen } = fixture(initial, undefined, true, true)
    await hideWindows(win)
    expect(win.isVisible()).toBe(false)
    expect(win.isFullScreen()).toBe(true)
    expect(setFullScreen).not.toHaveBeenCalled()
  })

  it('does not change the Wayland fullscreen or placement path', async () => {
    vi.mocked(app.commandLine.getSwitchValue).mockReturnValue('wayland')
    try {
      vi.mocked(screen.getDisplayMatching).mockReturnValue(display)
      const { win, setFullScreen } = fixture(initial, undefined, true)
      await hideWindows(win)
      expect(win.isFullScreen()).toBe(true)
      expect(setFullScreen).not.toHaveBeenCalled()

      const target = fixture(moved, () => rounded)
      await showAt(target.win, { bounds: initial, state: 'normal' }, present)
      expect(windowPlace(target.win).bounds).toEqual(rounded)
    } finally {
      vi.mocked(app.commandLine.getSwitchValue).mockReturnValue('x11')
    }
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

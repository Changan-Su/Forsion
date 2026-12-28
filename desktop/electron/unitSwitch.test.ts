import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUnitSwitch, type UnitSwitch, type UnitSwitchDeps } from './unitSwitch'
import { UNIT_LOOK_KEYS, collectUnitLook, parseUnitLook, parseUnitWindowPlace, storeUnitLook } from '../shared/unitSwitch'
import { UI_PREF_KEYS } from '../frontend/src/uiPrefsBus'

/** 在改名的前一刻插进另一边的动作:一个线程里两份模拟的进程,自己交错不到这么细。 */
const files = vi.hoisted(() => ({ beforeRename: null as null | (() => void) }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, renameSync: (from: string, to: string) => {
    const f = String(from).endsWith('unit-switch.json') ? files.beforeRename : null
    if (f) { files.beforeRename = null; f() }
    fs.renameSync(from, to)
  } }
})
const ORG = '00000000-0000-4000-8000-000000000001'
const PLACE = { bounds: { x: 40, y: 50, width: 1000, height: 700 }, state: 'normal' as const }
let dir = ''
let made: UnitSwitch[] = []
const realNow = Date.now
/** 钟往前拨多少。 */
let ahead = 0
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'forsion-switch-')); made = []; ahead = 0; files.beforeRename = null; vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead) })
afterEach(() => { vi.restoreAllMocks(); for (const u of made) u.dispose(); rmSync(dir, { recursive: true, force: true }) })

function side(self: string, over: Partial<UnitSwitchDeps> = {}) {
  const d = {
    registryFile: join(dir, 'local-units.json'), self, spawn: vi.fn(() => true), stopped: () => false, place: () => PLACE,
    hide: vi.fn(), show: vi.fn(async (_place: unknown, claim: () => boolean) => { claim() }), keptHidden: vi.fn(), reappear: vi.fn(), applyLook: vi.fn(), log: vi.fn(), ...over,
  }
  const u = createUnitSwitch(d)
  made.push(u)
  return { u, d }
}
/** 这一份退出了:之后的请求它不会再来取。 */
const quit = (u: UnitSwitch) => { u.dispose(); made = made.filter((x) => x !== u) }
const leftovers = () => readdirSync(dir).filter((f) => f.startsWith('unit-switch'))

describe('原地切换的交接', () => {
  it('对方在跑:收到请求、换外观、摆到同一个位置,回执之后这边才收起;不另起进程', async () => {
    const order: string[] = []
    const org = side(ORG, { show: vi.fn(async (_p, claim) => { if (claim()) order.push('show') }) })
    const me = side('default', { hide: vi.fn(() => { order.push('hide') }) })
    org.u.listen()
    expect(await me.u.switchTo(ORG, { forsion_theme: 'dark', evil: 'x' })).toEqual({ ok: true })
    expect(order).toEqual(['show', 'hide'])
    expect(org.d.show).toHaveBeenCalledWith(PLACE, expect.any(Function))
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
    expect(org!.d.show).toHaveBeenCalledWith(PLACE, expect.any(Function))
  })

  it('拉起的那份看请求:还在而写它的已经没了才算没人等;反悔、超时、对方还在都不算', async () => {
    let gone = false
    const org = side(ORG, { stopped: () => gone })
    expect(org.u.deserted()).toBe(false) // 没有请求
    const write = (over = {}) => writeFileSync(join(dir, 'unit-switch.json'), JSON.stringify({ schema: 1, nonce: 'n', from: 'default', to: ORG, at: realNow() - 100_000, place: PLACE, look: null, ...over }))
    write()
    expect(org.u.deserted()).toBe(false) // 对方还在
    gone = true
    expect(org.u.deserted()).toBe(true)
    expect(leftovers()).toEqual(['unit-switch.json']) // 只看
    expect(org.u.takeAtLaunch()).toBeNull() // 过期的不接,拿走
    expect(org.u.deserted()).toBe(false)
    for (const over of [{ to: 'default' }, { place: null }, { from: 'x' }]) { write(over); expect(org.u.deserted(), JSON.stringify(over)).toBe(false) }
    rmSync(join(dir, 'unit-switch.json'))
    for (const late of [false, true]) {
      const me = side('default')
      const going = me.u.switchTo(ORG, null)
      if (late) ahead += 61_000; else me.u.cancel()
      expect(await going).toEqual({ ok: false, reason: late ? 'timeout' : 'cancelled' })
      expect(org.u.deserted()).toBe(false) // 反悔以后对方再退出也一样
    }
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

/** 目录监视偶尔漏掉一次写入,那时靠 1.2 秒后多起的那份来取。 */
const soon = (f: () => void) => vi.waitFor(f, 5_000)
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** 真的按「准备 → 接手 → 露面」走的一边;seen = 窗口看得见。 */
function real(self: string, seen: boolean, prepare: () => Promise<unknown>, over: Partial<UnitSwitchDeps> = {}) {
  const w = { seen, shows: 0 }
  const s = side(self, {
    show: vi.fn(async (_p, claim) => { await prepare(); if (!claim()) return; w.shows++; w.seen = true }),
    hide: vi.fn(() => { w.seen = false }), reappear: vi.fn(() => { w.seen = true }),
    // 多起的那份拿不到单实例锁:让在跑的那份再取一次请求,自己以 0 退出
    spawn: vi.fn((to, onExit) => { setTimeout(() => { for (const u of made) u.receive(); onExit(0) }, 10); return true }), ...over,
  })
  return { ...s, w }
}
type Real = ReturnType<typeof real>

describe('反悔', () => {
  it('对方还在准备时反悔:马上留在原地,对方后来准备好了也不露面;什么文件都不留下', async () => {
    let ready = () => {}
    const org = real(ORG, false, () => new Promise<void>((r) => { ready = r }))
    const me = real('default', true, async () => {})
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await soon(() => expect(org.d.show).toHaveBeenCalled())
    expect(me.u.waiting()).toBe(true)
    me.u.cancel()
    expect(await going).toEqual({ ok: false, reason: 'cancelled' })
    ready()
    await soon(() => expect(org.d.keptHidden).toHaveBeenCalledTimes(1))
    expect([me.w.seen, org.w.seen, org.u.handed()]).toEqual([true, false, false])
    expect(me.d.hide).not.toHaveBeenCalled()
    expect(leftovers()).toEqual([])
  })

  it('反悔后马上再点:旧的那次作废,新的那次照常切过去', async () => {
    const ready: Array<() => void> = []
    const org = real(ORG, false, () => new Promise<void>((r) => { ready.push(r) }))
    const me = real('default', true, async () => {})
    org.u.listen()
    const first = me.u.switchTo(ORG, null)
    await soon(() => expect(ready).toHaveLength(1))
    me.u.cancel()
    await first
    const second = me.u.switchTo(ORG, null)
    await tick(50)
    ready[0]()
    await soon(() => expect(ready).toHaveLength(2))
    expect(org.w.shows).toBe(0)
    ready[1]()
    expect(await second).toEqual({ ok: true })
    expect([me.w.seen, org.w.seen, org.w.shows]).toEqual([false, true, 1])
  })

  it('对方还没启动完就反悔:它起来以后取不到请求', async () => {
    const me = real('default', true, async () => {}, { stopped: () => true })
    const going = me.u.switchTo(ORG, null)
    await tick(20)
    expect(me.d.spawn).toHaveBeenCalledTimes(1)
    me.u.cancel()
    expect(await going).toEqual({ ok: false, reason: 'cancelled' })
    const org = real(ORG, false, async () => {})
    expect(org.u.takeAtLaunch()).toBeNull()
    expect(org.u.refuseAtLaunch()).toBe(false)
  })

  it('对方已经在露面才反悔:收不回来,等它露完再收起,不留两个窗口', async () => {
    let shown = () => {}
    const org = side(ORG, { show: vi.fn(async (_p, claim) => { claim(); await new Promise<void>((r) => { shown = r }) }) })
    const me = real('default', true, async () => {})
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await soon(() => expect(org.d.show).toHaveBeenCalled())
    expect(me.u.waiting()).toBe(false)
    me.u.cancel()
    await tick(200)
    expect(me.w.seen).toBe(true)
    shown()
    expect(await going).toEqual({ ok: true })
    expect(me.w.seen).toBe(false)
    expect(org.d.keptHidden).not.toHaveBeenCalled()
  })

  it('反悔撞上对方接手,不管谁先:总有一个窗口看得见,而且只有一个', async () => {
    for (const gap of [0, 10, 30, 60, 80, 100, 120, 160, 240]) {
      const org = real(ORG, false, () => tick(80))
      const me = real('default', true, async () => {})
      org.u.listen()
      const going = me.u.switchTo(ORG, null)
      await tick(gap)
      me.u.cancel()
      const r = await going
      await tick(200)
      expect([gap, me.w.seen, org.w.seen]).toEqual([gap, !r.ok, r.ok])
      quit(org.u); quit(me.u)
    }
  })

  it('自己收起以后,对方切回来又反悔:还盯着对方,对方没了窗口照样放回来', async () => {
    let up = true
    let ready = () => {}
    let slow = false
    const me = real('default', true, () => (slow ? new Promise<void>((r) => { ready = r }) : Promise.resolve()), { alive: () => up })
    const org = real(ORG, false, async () => {})
    me.u.listen(); org.u.listen()
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
    slow = true
    const back = org.u.switchTo('default', null)
    await soon(() => expect(me.d.show).toHaveBeenCalled())
    org.u.cancel()
    await back
    ready()
    await tick(50)
    expect([me.w.seen, org.w.seen, me.u.away()]).toEqual([false, true, true])
    expect(me.d.keptHidden).not.toHaveBeenCalled()
    up = false
    await vi.waitFor(() => expect(me.w.seen).toBe(true), 3000)
  })

  it('说了不去,对方同一刻才准备好:已经接不了手', async () => {
    let ready = () => {}
    const org = real(ORG, false, () => new Promise<void>((r) => { ready = r }))
    const me = real('default', true, async () => {})
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await soon(() => expect(org.d.show).toHaveBeenCalled())
    me.u.cancel(); ready()
    expect(await going).toEqual({ ok: false, reason: 'cancelled' })
    await soon(() => expect(org.d.keptHidden).toHaveBeenCalled())
    expect([me.w.seen, org.w.seen]).toEqual([true, false])
  })

  it('对方回执之后没了:还没收起就留下,收起的当口就放回来', async () => {
    for (const diesWhileHiding of [false, true]) {
      let up = true
      const org = real(ORG, false, async () => {})
      const hide = vi.fn(async () => { me.w.seen = false; up = false })
      const me = real('default', true, async () => {}, { alive: () => up, hide })
      org.u.listen()
      up = diesWhileHiding
      const r = await me.u.switchTo(ORG, null)
      expect(r.ok).toBe(diesWhileHiding)
      await vi.waitFor(() => expect(me.w.seen).toBe(true), 3_000)
      expect(hide).toHaveBeenCalledTimes(diesWhileHiding ? 1 : 0)
      quit(org.u); quit(me.u)
    }
  })

  it('等满一分钟:原窗口留着,对方晚来也不露面', async () => {
    let ready = () => {}
    const org = real(ORG, false, () => new Promise<void>((r) => { ready = r }))
    const me = real('default', true, async () => {})
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await soon(() => expect(org.d.show).toHaveBeenCalled())
    ahead = 61_000
    expect(await going).toEqual({ ok: false, reason: 'timeout' })
    ready()
    await soon(() => expect(org.d.keptHidden).toHaveBeenCalled())
    expect([me.w.seen, org.w.seen]).toEqual([true, false])
  })

  it('超时撞上对方开始露面,不管谁先:报了没切成,对方就不出来;对方出来了,就不报失败', async () => {
    for (const gap of [0, 20, 50, 70, 80, 90, 110, 150, 240]) {
      ahead = 0
      const org = real(ORG, false, () => tick(80))
      const me = real('default', true, async () => {})
      org.u.listen()
      const going = me.u.switchTo(ORG, null)
      await tick(gap)
      ahead = 61_000
      const r = await going
      await tick(200)
      expect([gap, org.w.seen, me.w.seen || org.w.seen]).toEqual([gap, r.ok, true])
      if (!r.ok) expect(me.w.seen).toBe(true)
      quit(org.u); quit(me.u)
    }
  })

  it.each(['露完了', '没露成'])('对方开始露面以后卡住:不报失败,这边一直留着;对方最后%s,这边也还在', async (how) => {
    let go = (_ok: boolean) => {}
    const org = side(ORG, { show: vi.fn(async (_p, claim) => { claim(); await new Promise<void>((ok, no) => { go = (y) => (y ? ok() : no(new Error('no'))) }) }) })
    const me = real('default', true, async () => {})
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await soon(() => expect(org.d.show).toHaveBeenCalled())
    me.u.cancel()
    await tick(100)
    ahead = 9_000
    expect(await going).toEqual({ ok: true })
    go(how === '露完了')
    await tick(100)
    expect(me.w.seen).toBe(true)
    expect(me.d.hide).not.toHaveBeenCalled()
  })

  it('以为对方没开着、其实在跑:多起的那份退出码是 0,窗口照样只交接一次', async () => {
    const org = real(ORG, false, () => tick(60))
    // 新起的进程拿不到单实例锁:把参数交给在跑的那份(它再取一次请求)就退出
    const me = real('default', true, async () => {}, { stopped: () => true, spawn: vi.fn((_to, onExit) => { setTimeout(() => { org.u.receive(); onExit(0) }, 10); return true }) })
    org.u.listen()
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
    expect([me.w.seen, org.w.seen, org.w.shows]).toEqual([false, true, 1])
    expect(me.d.spawn).toHaveBeenCalledTimes(1)
  })
})

describe('拿走请求', () => {
  it('对方读和改名之间,这边反悔又点了一次:旧的那次不露面,新的请求还在', async () => {
    const org = real(ORG, false, async () => {})
    const me = real('default', true, async () => {})
    const old = { schema: 1, nonce: 'a', from: 'default', to: ORG, at: Date.now(), place: PLACE, look: null }
    const next = JSON.stringify({ ...old, nonce: 'b' })
    writeFileSync(join(dir, 'unit-switch.json'), JSON.stringify(old))
    files.beforeRename = () => writeFileSync(join(dir, 'unit-switch.json'), next)
    expect(org.u.receive()).toBe(true)
    await soon(() => expect(org.d.keptHidden).toHaveBeenCalled())
    expect(org.w.shows).toBe(0)
    expect(readFileSync(join(dir, 'unit-switch.json'), 'utf8')).toBe(next)
    expect(org.u.receive()).toBe(true)
    await soon(() => expect(org.w.shows).toBe(1))
    expect(me.w.seen).toBe(true)
  })

  it('对方读和改名之间,这边拿走了:对方不露面', async () => {
    const org = real(ORG, false, async () => {})
    const me = real('default', true, async () => {})
    const going = me.u.switchTo(ORG, null)
    files.beforeRename = () => rmSync(join(dir, 'unit-switch.json'))
    org.u.receive()
    await soon(() => expect(org.d.keptHidden).toHaveBeenCalled())
    expect([org.w.shows, me.w.seen]).toEqual([0, true])
    quit(me.u); me.u.cancel(); ahead = 9_000
    await going
  })

  it('对方拿不走请求(文件被占着):回没显示,不露面;之后同一份请求也不再认', async () => {
    const org = real(ORG, false, async () => {})
    const me = real('default', true, async () => {})
    files.beforeRename = () => { throw new Error('EPERM') }
    const going = me.u.switchTo(ORG, null)
    const request = readFileSync(join(dir, 'unit-switch.json'), 'utf8')
    org.u.receive()
    expect(await going).toEqual({ ok: false, reason: 'refused' })
    writeFileSync(join(dir, 'unit-switch.json'), request)
    expect(org.u.receive()).toBe(false)
    expect([org.w.shows, me.w.seen]).toEqual([0, true])
  })

  it('准备的时候请求过期了:不露面', async () => {
    const org = real(ORG, false, async () => { ahead = 100_000 })
    writeFileSync(join(dir, 'unit-switch.json'), JSON.stringify({ schema: 1, nonce: 'a', from: 'default', to: ORG, at: Date.now(), place: PLACE, look: null }))
    org.u.receive()
    await soon(() => expect(org.d.log).toHaveBeenCalled())
    expect(org.w.shows).toBe(0)
  })
})

/** 同一种故障在主干上和现在的结果:报了什么 / 这边的窗口 / 对方的窗口。拿主干的 unitSwitch.ts 跑这一组时比 before。 */
describe('和主干对照', () => {
  interface World { me: Real; org: Real; crash(): void; cold: boolean; dud?: boolean; during(at: 'prepare' | 'shown' | 'hide', run: () => void | Promise<unknown>): void }
  const stuck = () => new Promise<void>(() => {})
  const cases: Array<{ name: string; cold?: boolean; before: string; now: string; set?(w: World): void; then?(w: World): void | Promise<unknown> }> = [
    { name: '对方没开着,起不来', cold: true, before: 'io 在 无', now: 'io 在 无', set: (w) => { w.dud = true } },
    { name: '对方没开着,露面之前崩', cold: true, before: 'refused 在 无', now: 'refused 在 无', set: (w) => w.during('prepare', () => { w.crash(); return stuck() }) },
    { name: '对方开着,露面之前崩', before: 'timeout 在 无', now: 'ok 无 在', set: (w) => w.during('prepare', () => { w.crash(); return stuck() }) },
    { name: '对方没开着,露面以后、回执之前崩', cold: true, before: 'refused 在 无', now: 'refused 在 无', set: (w) => w.during('shown', () => { w.crash(); return stuck() }) },
    { name: '对方开着,露面以后、回执之前崩', before: 'timeout 在 无', now: 'refused 在 无', set: (w) => w.during('shown', () => { w.crash(); return stuck() }) },
    { name: '对方回执以后、这边收起之前崩', before: 'ok 在 无', now: 'refused 在 无', set: (w) => w.during('shown', () => { setTimeout(w.crash, 5) }) },
    { name: '这边收起的当口对方崩', before: 'ok 在 无', now: 'ok 在 无', set: (w) => w.during('hide', w.crash) },
    { name: '收起以后对方崩了或退出', before: 'ok 在 无', now: 'ok 在 无', then: (w) => w.crash() },
    { name: '对方没显示出来', before: 'refused 在 无', now: 'refused 在 无', set: (w) => w.during('prepare', () => { throw new Error('no') }) },
    { name: '等满一分钟,对方后来才准备好', before: 'timeout 在 在', now: 'timeout 在 无', set: (w) => { w.during('prepare', () => new Promise<void>((r) => { setTimeout(() => { ahead = 61_000 }, 100); setTimeout(r, 500) })) } },
    { name: '对方开始露面以后卡住一分钟', before: 'timeout 在 在', now: 'ok 在 在', set: (w) => { w.during('shown', () => new Promise<void>((r) => { setTimeout(() => { ahead = 61_000 }, 100); setTimeout(r, 500) })) } },
    { name: '一切正常', before: 'ok 无 在', now: 'ok 无 在' },
    { name: '一切正常,对方没开着', cold: true, before: 'ok 无 在', now: 'ok 无 在' },
  ]
  it.each(cases)('$name', async (c) => {
    let up = !c.cold
    const hooks: Partial<Record<'prepare' | 'shown' | 'hide', () => void | Promise<unknown>>> = {}
    const once = async (at: 'prepare' | 'shown' | 'hide') => { const h = hooks[at]; delete hooks[at]; await h?.() }
    let exited = (_code: number) => {}
    const makeOrg = (): Real => {
      const o: Real = real(ORG, false, () => once('prepare'), { show: vi.fn(async (_p, claim) => {
        await once('prepare')
        if (claim?.() === false) return
        o.w.shows++; o.w.seen = true
        await once('shown')
      }) })
      return o
    }
    const start = () => { up = true; w.org = makeOrg(); const r = w.org.u.takeAtLaunch(); if (r) void w.org.u.arrive(r).catch(() => {}); w.org.u.listen() }
    const w: World = {
      cold: !!c.cold, during: (at, run) => { hooks[at] = run }, org: undefined as unknown as Real,
      crash: () => { up = false; w.org.w.seen = false; quit(w.org.u); exited(1) },
      me: real('default', true, async () => {}, {
        alive: () => up, stopped: () => !up, hide: vi.fn(async () => { w.me.w.seen = false; await once('hide') }),
        spawn: vi.fn((_to, onExit) => { if (w.dud) return false; setTimeout(() => { if (up) onExit(0); else { exited = onExit; start() } }, 20); return true }),
      }),
    }
    if (!c.cold) start(); else w.org = makeOrg()
    c.set?.(w)
    // 等得久的那几种:真的等到点太慢,钟往前拨
    const jump = setTimeout(() => { ahead = Math.max(ahead, 61_000) }, 3_500)
    const going = w.me.u.switchTo(ORG, null)
    if (up) w.org.u.receive() // 目录监视偶尔漏一次,这里不靠它
    const r = await going
    clearTimeout(jump)
    await c.then?.(w)
    await tick(1_300)
    expect([r.ok ? 'ok' : r.reason, w.me.w.seen ? '在' : '无', w.org.w.seen ? '在' : '无'].join(' ')).toBe(c.now)
  }, 15_000)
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

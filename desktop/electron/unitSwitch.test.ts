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
  const w = { seen, shows: 0, retracted: 0 }
  const s = side(self, {
    show: vi.fn(async (_p, claim) => { await prepare(); if (!claim()) return; w.shows++; w.seen = true }),
    hide: vi.fn(() => { w.seen = false }), reappear: vi.fn(() => { w.seen = true }),
    seen: () => w.seen, retract: vi.fn(() => { w.retracted++; w.seen = false }),
    // 多起的那份拿不到单实例锁:让在跑的那份再取一次请求,自己以 0 退出
    spawn: vi.fn((to, onExit) => { setTimeout(() => { for (const u of made) u.receive(); onExit(0) }, 10); return true }), ...over,
  })
  return { ...s, w }
}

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

  it('反悔以后对方才来取:当没人要切,自己打开的那次照常显示', async () => {
    const me = real('default', true, async () => {}, { stopped: () => true, spawn: () => true })
    const going = me.u.switchTo(ORG, null)
    const request = readFileSync(join(dir, 'unit-switch.json'), 'utf8')
    me.u.cancel()
    await going
    writeFileSync(join(dir, 'unit-switch.json'), request)
    expect(side(ORG).u.receive()).toBe(false)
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
      expect([r.ok, me.w.seen]).toEqual([diesWhileHiding, true])
      expect(hide).toHaveBeenCalledTimes(diesWhileHiding ? 1 : 0)
      quit(org.u); quit(me.u)
    }
  })

  it('等满一分钟:原窗口留着,对方晚来也不露面', async () => {
    let ready = () => {}
    const org = real(ORG, false, () => new Promise<void>((r) => { ready = r }))
    const me = real('default', true, async () => {})
    org.u.listen()
    const base = Date.now()
    const going = me.u.switchTo(ORG, null)
    await soon(() => expect(org.d.show).toHaveBeenCalled())
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => base + 61_000)
    try { expect(await going).toEqual({ ok: false, reason: 'timeout' }) } finally { clock.mockRestore() }
    ready()
    await soon(() => expect(org.d.keptHidden).toHaveBeenCalled())
    expect([me.w.seen, org.w.seen]).toEqual([true, false])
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

describe('收起之前再问一次', () => {
  /** 对方的窗口在哪一刻坏掉。lost = 它知道窗口救不回来了;不然只是看不见。 */
  const bad: Array<[string, boolean]> = [['刚露完、回执之前', false], ['问到的那一刻', false], ['答完以后、这边收起之前', true]]
  it.each(bad)('对方窗口坏在%s:这边不收,窗口还在', async (when, lost) => {
    const org = real(ORG, false, async () => {}, {
      show: vi.fn(async (_p, claim) => { if (claim()) org.w.seen = when !== '刚露完、回执之前' }),
      seen: () => { if (when === '问到的那一刻') org.w.seen = false; if (lost) org.u.lost(); return org.w.seen },
    })
    const me = real('default', true, async () => {})
    org.u.listen()
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: false, reason: 'refused' })
    expect(me.w.seen).toBe(true)
    expect(me.d.hide).not.toHaveBeenCalled()
    if (!lost) { expect(org.w.retracted).toBe(1); expect(org.d.keptHidden).toHaveBeenCalledTimes(1); expect(org.u.handed()).toBe(false) }
    expect(leftovers().filter((f) => f !== 'unit-switch-lost.json')).toEqual([])
    org.w.seen = false
    const again = real(ORG, false, async () => {}) // 上次留下的记录不影响下一次
    quit(org.u); again.u.listen()
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
    expect([me.w.seen, again.w.seen]).toEqual([false, true])
  })

  it.each([false, true])('收起的当口和收起以后,对方进程还在、窗口救不回来了:放回来(盯着进程 = %s)', async (watchPeer) => {
    for (const whileHiding of [true, false]) {
      const org = real(ORG, false, async () => {})
      const me = real('default', true, async () => {}, { watchPeer: () => watchPeer, hide: vi.fn(async () => { me.w.seen = false; if (whileHiding) { org.w.seen = false; org.u.lost() } }) })
      org.u.listen()
      expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
      if (!whileHiding) { expect(me.w.seen).toBe(false); org.w.seen = false; org.u.lost() }
      await vi.waitFor(() => expect(me.w.seen).toBe(true), 3_000)
      expect(me.d.reappear).toHaveBeenCalledTimes(1)
      expect([me.u.away(), leftovers()]).toEqual([false, []])
      quit(org.u); quit(me.u)
    }
  })

  it('对方只是关窗留在后台:不放回来;不是交过来的窗口没了也不报', async () => {
    const org = real(ORG, false, async () => {})
    const me = real('default', true, async () => {}, { watchPeer: () => false })
    org.u.listen()
    me.u.lost()
    expect(leftovers()).toEqual([])
    await me.u.switchTo(ORG, null)
    org.w.seen = false
    await tick(1_300)
    expect(me.d.reappear).not.toHaveBeenCalled()
  })

  it('对方窗口在露面以后的各个时点坏掉:最后总有一个窗口看得见', async () => {
    for (const gap of [0, 5, 15, 30, 50, 80, 120, 200]) {
      const org = real(ORG, false, async () => {}, { show: vi.fn(async (_p, claim) => { if (!claim()) return; org.w.seen = true; setTimeout(() => { org.w.seen = false; org.u.lost() }, gap) }) })
      const me = real('default', true, async () => {}, { watchPeer: () => false })
      org.u.listen()
      await me.u.switchTo(ORG, null)
      await tick(gap + 20)
      await vi.waitFor(() => expect([gap, me.w.seen]).toEqual([gap, true]), 3_000)
      quit(org.u); quit(me.u)
    }
  }, 30_000)

  it('对方是不会答的旧版本:露面了就收起,同以前', async () => {
    const me = real('default', true, async () => {}, { stopped: () => true, spawn: () => {
      const { nonce } = JSON.parse(readFileSync(join(dir, 'unit-switch.json'), 'utf8'))
      writeFileSync(join(dir, 'unit-switch-reply.json'), JSON.stringify({ schema: 1, nonce, shown: true, pid: process.pid }))
      return true
    } })
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
    expect(me.w.seen).toBe(false)
  })
})

describe('对方卡住', () => {
  const real0 = Date.now
  let ahead = 0
  beforeEach(() => { ahead = 0; vi.spyOn(Date, 'now').mockImplementation(() => real0() + ahead) })
  afterEach(() => { vi.restoreAllMocks() })
  /** 接手以后停在露面中间,等放行。 */
  function stuck() {
    let go = (_e?: Error) => {}
    const org = real(ORG, false, async () => {}, { show: vi.fn(async (_p, claim) => {
      if (!claim()) return
      await new Promise<void>((ok, no) => { go = (e) => (e ? no(e) : ok()) })
      org.w.shows++; org.w.seen = true
    }) })
    return { org, go: (e?: Error) => go(e) }
  }
  const taken = async (me: { u: UnitSwitch }) => { await soon(() => expect(me.u.waiting()).toBe(false)); await tick(120); ahead += 9_000 }

  it('接手以后才卡住:按切成算,不报失败也不收;它露完了这边再收起', async () => {
    const { org, go } = stuck()
    const me = real('default', true, async () => {})
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await taken(me)
    expect(await going).toEqual({ ok: true })
    expect([me.w.seen, org.w.seen]).toEqual([true, false])
    me.u.cancel() // 已经算切成,再点「先不去了」不起作用
    go()
    await soon(() => expect([me.w.seen, org.w.seen]).toEqual([false, true]))
    await soon(() => expect(leftovers()).toEqual([]))
  })

  it.each(['露面失败', '进程没了'])('接手以后卡住,最后%s:这边一直留着,还能再切', async (how) => {
    let up = true
    const { org, go } = stuck()
    const me = real('default', true, async () => {}, { alive: () => up })
    org.u.listen()
    const going = me.u.switchTo(ORG, null)
    await taken(me)
    expect(await going).toEqual({ ok: true })
    if (how === '进程没了') { quit(org.u); up = false } else go(new Error('no'))
    await tick(600)
    expect([me.w.seen, org.w.seen, me.u.away()]).toEqual([true, false, false])
    expect(leftovers()).toEqual([])
    quit(org.u); up = true
    const next = real(ORG, false, async () => {}); next.u.listen()
    expect(await me.u.switchTo(ORG, null)).toEqual({ ok: true })
    expect([me.w.seen, next.w.seen]).toEqual([false, true])
  })

  it('卡住的时候这边又点了一次:两次并成一次,最后只剩对方的窗口', async () => {
    const { org, go } = stuck()
    const me = real('default', true, async () => {})
    org.u.listen()
    const first = me.u.switchTo(ORG, null)
    await taken(me)
    await first
    const second = me.u.switchTo(ORG, null)
    await tick(100)
    go()
    await soon(() => expect(org.d.show).toHaveBeenCalledTimes(2))
    await tick(50)
    go()
    expect(await second).toEqual({ ok: true })
    expect([me.w.seen, org.w.seen]).toEqual([false, true])
    expect(leftovers()).toEqual([])
  })

  it('超时撞上对方接手,不管谁先:要么切成,要么没切成而且对方不出来', async () => {
    for (const gap of [0, 20, 50, 70, 80, 90, 110, 150, 240]) {
      const org = real(ORG, false, () => tick(80))
      const me = real('default', true, async () => {})
      org.u.listen()
      const going = me.u.switchTo(ORG, null)
      await tick(gap)
      ahead += 61_000
      const r = await going
      await vi.waitFor(() => expect([gap, me.w.seen, org.w.seen]).toEqual([gap, !r.ok, r.ok]), 3_000)
      await tick(150)
      expect([gap, me.w.seen, org.w.seen]).toEqual([gap, !r.ok, r.ok])
      quit(org.u); quit(me.u)
    }
  }, 30_000)

  it('凭证不见了、又没有人接手:没切成', async () => {
    const me = real('default', true, async () => {}, { stopped: () => true, spawn: () => true })
    const going = me.u.switchTo(ORG, null)
    for (const f of leftovers()) if (f.endsWith('.go')) rmSync(join(dir, f))
    await tick(120)
    ahead += 9_000
    expect(await going).toEqual({ ok: false, reason: 'refused' })
    expect(me.w.seen).toBe(true)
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

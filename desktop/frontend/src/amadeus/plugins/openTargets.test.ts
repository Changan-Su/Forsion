// 带目标打开 Space:就地打开的交给本窗口;开到别的窗口的留一份待领,只有锁在那个 Space 上的窗口领,只交给发起的插件、只交一次、过期不交。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
let windowSpace = ''
let elsewhere = false
let openOk = true
const opened: Array<{ id: string; place: unknown }> = []
vi.mock('@lcl/engine', () => ({
  get WINDOW_SPACE_ID() { return windowSpace },
  spaceOpensElsewhere: () => elsewhere,
  openObject: async (ref: { id: string }, _how: string, place: unknown) => { opened.push({ id: ref.id, place }); return { ok: openOk } },
}))
vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
const { onOpenTarget, prepareOpenTarget, openSpaceWithTarget, __resetOpenTargets, OPEN_TARGET_KEY, OPEN_TARGET_TTL_MS } = await import('./openTargets')

beforeEach(() => { __resetOpenTargets(); store.clear(); windowSpace = ''; elsewhere = false; openOk = true; opened.length = 0 })

describe('openTargets', () => {
  it('就地打开:打开后交给本窗口同一插件,别的插件收不到;太长的目标不带', () => {
    const got: string[] = [], other: string[] = []
    onOpenTarget('luoshu', (e) => got.push(`${e.space}:${e.target}`))
    onOpenTarget('other', (e) => other.push(e.target))
    prepareOpenTarget('luoshu', 'luoshu', 'post-1', false)!.opened()
    expect(got).toEqual(['luoshu:post-1'])
    expect(other).toEqual([])
    expect(prepareOpenTarget('luoshu', 'luoshu', 'x'.repeat(600), false)).toBeNull()
    expect(store.has(OPEN_TARGET_KEY)).toBe(false)
  })
  it('开到别的窗口:留一份待领;不是那个 Space 的窗口不领,锁在它上面的窗口登记时领走、只领一次', () => {
    expect(prepareOpenTarget('luoshu', 'luoshu', 'post-2', true)).not.toBeNull()
    expect(store.has(OPEN_TARGET_KEY)).toBe(true)
    const here: string[] = []
    windowSpace = 'calendar'
    onOpenTarget('luoshu', (e) => here.push(e.target))
    expect(here).toEqual([])
    __resetOpenTargets()
    windowSpace = 'luoshu'
    const there: string[] = []
    onOpenTarget('luoshu', (e) => there.push(e.target))
    onOpenTarget('luoshu', (e) => there.push('again:' + e.target))
    expect(there).toEqual(['post-2'])
    expect(store.has(OPEN_TARGET_KEY)).toBe(false)
  })
  it('两扇冷窗口各等各的,不互相覆盖;两扇都锁在同一 Space 上时只有先领的那扇交;打开失败收回', () => {
    prepareOpenTarget('luoshu', 'luoshu', 'post-a', true)
    prepareOpenTarget('cal', 'calendar', 'day-b', true)
    const failed = prepareOpenTarget('luoshu', 'luoshu', 'post-c', true)!
    failed.failed()
    windowSpace = 'calendar'
    const cal: string[] = []
    onOpenTarget('cal', (e) => cal.push(e.target))
    expect(cal).toEqual(['day-b'])
    __resetOpenTargets()
    windowSpace = 'luoshu'
    const first: string[] = []
    onOpenTarget('luoshu', (e) => first.push(e.target))
    expect(first).toEqual(['post-a'])
    __resetOpenTargets() // 第二扇也锁在 luoshu 上:已经被领走,不再交
    const second: string[] = []
    onOpenTarget('luoshu', (e) => second.push(e.target))
    expect(second).toEqual([])
    expect(store.has(OPEN_TARGET_KEY)).toBe(false)
  })
  it('过期的不交', () => {
    vi.useFakeTimers()
    try {
      prepareOpenTarget('luoshu', 'luoshu', 'post-3', true)
      vi.advanceTimersByTime(OPEN_TARGET_TTL_MS + 1)
      windowSpace = 'luoshu'
      const got: string[] = []
      onOpenTarget('luoshu', (e) => got.push(e.target))
      expect(got).toEqual([])
    } finally { vi.useRealTimers() }
  })
})

describe('openSpaceWithTarget(插件 openSpace 与宿主入口共用)', () => {
  it('就地打开:按给的来源开,一帧后交给同名插件;不带 target 就不交', async () => {
    const got: string[] = []
    onOpenTarget('forsion-calendar', (e) => got.push(`${e.space}:${e.target}`))
    expect(await openSpaceWithTarget('forsion-calendar', 'calendar', { value: 'day:2026-12-19' }, { kind: 'chat-card' })).toBe(true)
    expect(opened).toEqual([{ id: 'calendar', place: { kind: 'chat-card' } }])
    expect(got).toEqual(['calendar:day:2026-12-19'])
    expect(await openSpaceWithTarget('forsion-calendar', 'calendar', null, { kind: 'chat-card' })).toBe(true)
    expect(got).toHaveLength(1)
  })
  it('打开失败 → false,别处留的待领收回;中途插件停了 → 不交', async () => {
    elsewhere = true
    openOk = false
    expect(await openSpaceWithTarget('forsion-calendar', 'calendar', { value: 't1' }, { kind: 'api' })).toBe(false)
    expect(store.has(OPEN_TARGET_KEY)).toBe(false)
    elsewhere = false
    openOk = true
    const got: string[] = []
    onOpenTarget('forsion-calendar', (e) => got.push(e.target))
    expect(await openSpaceWithTarget('forsion-calendar', 'calendar', { value: 't2' }, { kind: 'api' }, () => false)).toBe(true)
    expect(got).toEqual([])
  })
})

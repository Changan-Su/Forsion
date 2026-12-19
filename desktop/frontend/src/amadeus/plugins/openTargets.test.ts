// 带目标打开 Space:就地打开的交给本窗口;开到别的窗口的留一份待领,只有锁在那个 Space 上的窗口领,只交给发起的插件、只交一次、过期不交。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
let windowSpace = ''
vi.mock('@lcl/engine', () => ({ get WINDOW_SPACE_ID() { return windowSpace } }))
const { onOpenTarget, prepareOpenTarget, __resetOpenTargets, OPEN_TARGET_KEY, OPEN_TARGET_TTL_MS } = await import('./openTargets')

beforeEach(() => { __resetOpenTargets(); store.clear(); windowSpace = '' })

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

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
    prepareOpenTarget('luoshu', 'luoshu', 'post-1', false)!()
    expect(got).toEqual(['luoshu:post-1'])
    expect(other).toEqual([])
    expect(prepareOpenTarget('luoshu', 'luoshu', 'x'.repeat(600), false)).toBeNull()
    expect(store.has(OPEN_TARGET_KEY)).toBe(false)
  })
  it('开到别的窗口:留一份待领;不是那个 Space 的窗口不领,锁在它上面的窗口登记时领走、只领一次', () => {
    expect(prepareOpenTarget('luoshu', 'luoshu', 'post-2', true)).toBeNull()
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

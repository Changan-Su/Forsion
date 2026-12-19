import { afterEach, describe, expect, it, vi } from 'vitest'

// 随用随走第 4 项:Muse 的日历 / 待办来源先交给日历插件(弹卡 / 整页定位),插件没登记或认不了 → 照旧切到日历 Space。
const spaces: string[] = []
vi.mock('@lcl/engine', async (orig) => ({ ...(await orig<typeof import('@lcl/engine')>()), setActiveSpace: (id: string) => { spaces.push(id) } }))

const { openCalendarSource } = await import('./amadeusNav')
const { registerCalendarSourceOpener, hasCalendarSourceOpener } = await import('@amadeus/plugins/calendarSourceOpener')
type Req = import('@amadeus/plugins/types').PluginCalendarSourceRequest

afterEach(() => { spaces.length = 0 })
// 测试环境是 node:锚点只是被原样转交,拿个对象顶替
const link = (): HTMLElement => ({ tagName: 'A' }) as unknown as HTMLElement

describe('openCalendarSource', () => {
  it('falls back to the Calendar Space when no plugin registered an opener', async () => {
    expect(hasCalendarSourceOpener()).toBe(false)
    expect(await openCalendarSource({ kind: 'calendar', label: '牙医', ref: '2026-12-20' }, { anchor: link() })).toBe(false)
    expect(spaces).toEqual(['calendar'])
  })

  it('peeks next to the clicked link; ⌘-click and anchorless calls open the page', async () => {
    const seen: Req[] = []
    const off = registerCalendarSourceOpener('forsion-calendar', (r) => { seen.push(r); return true })
    try {
      const a = link()
      expect(await openCalendarSource({ kind: 'calendar', label: '牙医', ref: ' 2026-12-20 ' }, { anchor: a })).toBe(true)
      await openCalendarSource({ kind: 'calendar', label: '牙医', ref: '2026-12-20' }, { anchor: a, metaKey: true })
      await openCalendarSource({ kind: 'todo', label: '交房租', ref: 'not-a-date' })
      expect(seen).toEqual([
        { kind: 'calendar', label: '牙医', date: '2026-12-20', mode: 'peek', anchor: a },
        { kind: 'calendar', label: '牙医', date: '2026-12-20', mode: 'page' },
        { kind: 'todo', label: '交房租', mode: 'page' },
      ])
      expect(spaces).toEqual([])
    } finally { off() }
  })

  it('a to-do source never passes its ref as a date', async () => {
    const seen: Req[] = []
    const off = registerCalendarSourceOpener('forsion-calendar', (r) => { seen.push(r); return true })
    try {
      await openCalendarSource({ kind: 'todo', label: '交房租', ref: '2026-12-20' }, { anchor: link() })
      expect(seen[0]).not.toHaveProperty('date')
    } finally { off() }
  })

  it('falls back when the plugin declines or throws, and the latest registration wins until it unregisters', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const offA = registerCalendarSourceOpener('a', () => true)
    const offB = registerCalendarSourceOpener('b', () => { throw new Error('boom') })
    try {
      expect(await openCalendarSource({ kind: 'calendar', label: 'x' })).toBe(false)
      expect(spaces).toEqual(['calendar'])
      offA() // 撤的不是当前那一个:不动
      expect(hasCalendarSourceOpener()).toBe(true)
      offB()
      expect(hasCalendarSourceOpener()).toBe(false)
      const offC = registerCalendarSourceOpener('c', async () => false)
      expect(await openCalendarSource({ kind: 'todo', label: 'y' })).toBe(false)
      expect(spaces).toEqual(['calendar', 'calendar'])
      offC()
    } finally { warn.mockRestore() }
  })
})

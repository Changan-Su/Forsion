import { afterEach, describe, expect, it, vi } from 'vitest'

// 随用随走第 4 项:Muse 的日历 / 待办来源先交给日历插件(弹卡 / 整页定位),插件没登记或认不了 → 照旧切到日历 Space。
const spaces: string[] = []
vi.mock('@lcl/engine', async (orig) => ({ ...(await orig<typeof import('@lcl/engine')>()), setActiveSpace: (id: string) => { spaces.push(id) } }))

const { openCalendarSource } = await import('./amadeusNav')
const { registerCalendarSourceOpener, hasCalendarSourceOpener, openCalendarSourceVia } = await import('@amadeus/plugins/calendarSourceOpener')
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

  it('impossible or non-string dates are dropped instead of forwarded', async () => {
    const seen: Req[] = []
    const off = registerCalendarSourceOpener('forsion-calendar', (r) => { seen.push(r); return true })
    try {
      await openCalendarSource({ kind: 'calendar', label: 'x', ref: '2026-02-31' })
      await openCalendarSource({ kind: 'calendar', label: 'x', ref: 20261220 })
      expect(seen.map((r) => r.date)).toEqual([undefined, undefined])
    } finally { off() }
  })

  it('the newest registration is asked first; one that declines, throws or never answers passes the click on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked: string[] = []
    const offs = [
      registerCalendarSourceOpener('calendar', () => { asked.push('calendar'); return true }),
      registerCalendarSourceOpener('hangs', () => { asked.push('hangs'); return new Promise<boolean>(() => {}) }),
      registerCalendarSourceOpener('throws', () => { asked.push('throws'); throw new Error('boom') }),
      registerCalendarSourceOpener('declines', async () => { asked.push('declines'); return false }),
    ]
    try {
      expect(await openCalendarSourceVia({ kind: 'todo', label: 'y', mode: 'page' }, 20)).toBe(true)
      expect(asked).toEqual(['declines', 'throws', 'hangs', 'calendar'])
      offs[0]() // 撤一个只撤它自己
      expect(hasCalendarSourceOpener()).toBe(true)
      expect(await openCalendarSourceVia({ kind: 'todo', label: 'y', mode: 'page' }, 20)).toBe(false)
    } finally { for (const off of offs) off(); warn.mockRestore() }
    expect(hasCalendarSourceOpener()).toBe(false)
  })

  it('an earlier click still waiting on the plugin does not switch Space after a newer click', async () => {
    let answerFirst: (v: boolean) => void = () => {}
    const off = registerCalendarSourceOpener('forsion-calendar', (r) => r.label === 'first' ? new Promise<boolean>((res) => { answerFirst = res }) : true)
    try {
      const first = openCalendarSource({ kind: 'calendar', label: 'first' }, { anchor: link() })
      expect(await openCalendarSource({ kind: 'calendar', label: 'second' }, { anchor: link() })).toBe(true)
      answerFirst(false)
      expect(await first).toBe(false)
      expect(spaces).toEqual([])
    } finally { off() }
  })
})

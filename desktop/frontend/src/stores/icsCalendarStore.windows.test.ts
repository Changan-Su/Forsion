// @vitest-environment happy-dom
/** .ics 订阅表的多窗口与读盘失败:一个窗口 = 一份独立加载的模块,共用同一个 localStorage。
 *  浏览器只把 storage 事件发给别的窗口;这里由 fire() 手动派发,没派发 = 那个窗口还没收到。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Store = typeof import('./icsCalendarStore').useIcsCalendars
const KEY = 'amadeus.calendar.ics'
const CACHE = 'amadeus.calendar.ics.cache'

const listeners: Array<(e: Event) => void> = []
const openWindow = async (): Promise<Store> => {
  vi.resetModules()
  return (await import('./icsCalendarStore')).useIcsCalendars
}
const fire = (key: string | null): void => { window.dispatchEvent(new StorageEvent('storage', { key })) }
const cal = (summary: string, name = ''): string =>
  `BEGIN:VCALENDAR\nVERSION:2.0\n${name ? `X-WR-CALNAME:${name}\n` : ''}BEGIN:VEVENT\nUID:${summary}\nSUMMARY:${summary}\nDTSTART;VALUE=DATE:20261020\nEND:VEVENT\nEND:VCALENDAR\n`
const diskNames = (): string[] => (JSON.parse(localStorage.getItem(KEY)!) as Array<{ name: string }>).map((s) => s.name)
const diskEvents = (id: string): string[] | undefined =>
  (JSON.parse(localStorage.getItem(CACHE)!) as Record<string, Array<{ summary: string }>>)[id]?.map((e) => e.summary)
const names = (w: Store): string[] => w.getState().subs.map((s) => s.name)

beforeEach(() => {
  localStorage.clear()
  const add = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, fn: (e: Event) => void) => {
    if (type === 'storage') listeners.push(fn)
    add(type, fn)
  }) as typeof window.addEventListener)
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const fn of listeners.splice(0)) window.removeEventListener('storage', fn)
  delete (window as { tangu?: unknown }).tangu
})

describe('两个窗口各自增删改,不互相覆盖', () => {
  it('别的窗口刚加的订阅,不会被这个窗口的下一次写入盖掉', async () => {
    const main = await openWindow()
    const cal2 = await openWindow()
    const b = cal2.getState().importText('B', cal('b1'))!
    const a = main.getState().importText('A', cal('a1'))!
    expect(diskNames()).toEqual(['B', 'A'])
    expect(diskEvents(b.id)).toEqual(['b1'])
    expect(diskEvents(a.id)).toEqual(['a1'])
    main.getState().rename(a.id, 'A2')
    main.getState().remove(a.id)
    expect(diskNames()).toEqual(['B'])
    expect(diskEvents(b.id)).toEqual(['b1'])
  })

  it('同一毫秒里两个窗口各加一条,编号也不相同(撞了会被当成同一条合并掉)', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_790_000_000_000)
    const main = await openWindow()
    const other = await openWindow()
    expect(main.getState().importText('A', cal('a1'))!.id).not.toBe(other.getState().importText('B', cal('b1'))!.id)
    expect(diskNames()).toEqual(['A', 'B'])
  })

  it('改名、删除只动自己那一条:别的窗口的改名和新增都留着', async () => {
    const seed = await openWindow()
    const x = seed.getState().importText('X', cal('x1'))!
    const y = seed.getState().importText('Y', cal('y1'))!
    const main = await openWindow()
    const other = await openWindow()
    other.getState().rename(x.id, 'X2')
    other.getState().importText('Z', cal('z1'))
    main.getState().remove(y.id)
    expect(diskNames()).toEqual(['X2', 'Z'])
    expect(names(main)).toEqual(['X2', 'Z'])
    expect(diskEvents(y.id)).toBeUndefined()
  })

  it('收到 storage 事件就跟上别的窗口的增、改、删;存储被清空也跟上', async () => {
    const main = await openWindow()
    const other = await openWindow()
    const b = other.getState().importText('B', cal('b1'))!
    expect(names(main)).toEqual([])
    fire(CACHE); fire(KEY)
    expect(names(main)).toEqual(['B'])
    expect(main.getState().events[b.id].map((e) => e.summary)).toEqual(['b1'])
    other.getState().rename(b.id, 'B2'); fire(KEY)
    expect(names(main)).toEqual(['B2'])
    other.getState().remove(b.id); fire(KEY); fire(CACHE)
    expect(names(main)).toEqual([])
    expect(main.getState().events).toEqual({})
    other.getState().importText('C', cal('c1')); fire(KEY)
    localStorage.clear(); fire(null)
    expect(names(main)).toEqual([])
  })

  it('刷新落盘也以盘上那份为底;拉取期间被别的窗口删掉的订阅不写回来', async () => {
    let answer: (r: { ok: boolean; text: string }) => void = () => {}
    ;(window as { tangu?: unknown }).tangu = { fetchIcs: () => new Promise((r) => { answer = r }) }
    const main = await openWindow()
    const other = await openWindow()
    const url = 'https://cal.example.com/a.ics'
    const sub = main.getState().add(url)
    other.getState().importText('B', cal('b1'))
    answer({ ok: true, text: cal('r1', 'Remote') })
    await vi.waitFor(() => expect(main.getState().loading[sub.id]).toBe(false))
    expect(diskNames()).toEqual(['Remote', 'B'])
    expect(diskEvents(sub.id)).toEqual(['r1'])

    const again = main.getState().refresh(sub.id)
    other.getState().remove(sub.id)
    answer({ ok: true, text: cal('r2') })
    await again
    expect(diskNames()).toEqual(['B'])
    expect(diskEvents(sub.id)).toBeUndefined()
    expect(names(main)).toEqual(['B'])
    expect(main.getState().loading[sub.id]).toBe(false)
  })
})

describe('读不出来 / 写不进去', () => {
  it.each([['零字节', ''], ['半截 JSON', '[{"id":"x"'], ['不是数组', '{"a":1}']])('订阅表%s:内存不清空,原文另存之后才覆盖', async (_n, broken) => {
    const main = await openWindow()
    main.getState().importText('A', cal('a1'))
    localStorage.setItem(KEY, broken); fire(KEY)
    expect(names(main)).toEqual(['A'])
    expect(localStorage.getItem(KEY)).toBe(broken) // 光读到坏的不写盘
    main.getState().importText('B', cal('b1'))
    expect(diskNames()).toEqual(['A', 'B'])
    expect(localStorage.getItem(`${KEY}.unreadable`)).toBe(broken)
  })

  it('个别条目坏了:好的照用,坏的丢掉之前先另存原文', async () => {
    const table = JSON.stringify([{ id: 'ok', name: 'A', url: '' }, { id: 'odd', name: 'B' }])
    const cache = JSON.stringify({ ok: [{ uid: 'u', summary: 'a1', start: '2026-10-20', allDay: true }], odd: 'bad', odd2: [null] })
    localStorage.setItem(KEY, table)
    localStorage.setItem(CACHE, cache)
    const main = await openWindow()
    expect(names(main)).toEqual(['A'])
    expect(Object.keys(main.getState().events)).toEqual(['ok'])
    main.getState().importText('C', cal('c1'))
    expect(diskNames()).toEqual(['A', 'C'])
    expect(diskEvents('ok')).toEqual(['a1'])
    expect(localStorage.getItem(`${KEY}.unreadable`)).toBe(table)
    expect(localStorage.getItem(`${CACHE}.unreadable`)).toBe(cache)
  })

  it('没写进去的事件,那本日历在别的窗口被删后不再重放回去', async () => {
    const main = await openWindow()
    const a = main.getState().importText('A', cal('a1'))!
    const other = await openWindow()
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    main.getState().replaceText(a.id, cal('a2'))
    spy.mockRestore()
    other.getState().remove(a.id); fire(KEY); fire(CACHE)
    main.getState().importText('B', cal('b1'))
    expect(diskNames()).toEqual(['B'])
    expect(diskEvents(a.id)).toBeUndefined()
  })

  it('启动时就读不出来、原文又另存不了:不覆盖,只留在内存', async () => {
    localStorage.setItem(KEY, 'broken')
    const main = await openWindow()
    const real = localStorage.setItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((k: string, v: string) => {
      if (k.endsWith('.unreadable')) throw new DOMException('full', 'QuotaExceededError')
      real(k, v)
    })
    main.getState().importText('A', cal('a1'))
    expect(localStorage.getItem(KEY)).toBe('broken')
    expect(names(main)).toEqual(['A'])
  })

  it('取值抛错:不写', async () => {
    const main = await openWindow()
    main.getState().importText('A', cal('a1'))
    const before = localStorage.getItem(KEY)
    const spy = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('denied') })
    main.getState().importText('B', cal('b1'))
    spy.mockRestore()
    expect(localStorage.getItem(KEY)).toBe(before)
    expect(names(main)).toEqual(['A', 'B'])
  })

  it('配额满时加的订阅:本次会话留着,别的窗口的改动进来也不丢,能写了就一并落盘', async () => {
    const main = await openWindow()
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    const a = main.getState().importText('A', cal('a1'))!
    main.getState().rename(a.id, 'A2')
    spy.mockRestore()
    expect(names(main)).toEqual(['A2'])
    const other = await openWindow()
    other.getState().importText('B', cal('b1')); fire(CACHE); fire(KEY)
    expect(names(main)).toEqual(['B', 'A2'])
    main.getState().importText('C', cal('c1'))
    expect(diskNames()).toEqual(['B', 'A2', 'C'])
    expect(diskEvents(a.id)).toEqual(['a1'])
  })
})

describe('replaceText', () => {
  it('只换内容;有订阅地址的、不在的、不像日历的一律不动', async () => {
    const main = await openWindow()
    const a = main.getState().importText('A', cal('a1'))!
    const b = main.getState().importText('B', cal('b1'))!
    const remote = main.getState().add('https://cal.example.com/a.ics')
    const table = localStorage.getItem(KEY)
    expect(main.getState().replaceText(a.id, cal('a2', 'Other name'))).toBe(true)
    expect(localStorage.getItem(KEY)).toBe(table)
    expect(diskEvents(a.id)).toEqual(['a2'])
    expect(main.getState().events[a.id].map((e) => e.summary)).toEqual(['a2'])
    expect(diskEvents(b.id)).toEqual(['b1'])
    expect(main.getState().replaceText(a.id, '<html>login</html>')).toBe(false)
    expect(main.getState().replaceText(remote.id, cal('x'))).toBe(false)
    expect(main.getState().replaceText('nope', cal('x'))).toBe(false)
    expect(diskEvents(a.id)).toEqual(['a2'])
    expect(diskEvents(remote.id)).toBeUndefined()
  })

  it('别的窗口已经删掉的:返回 false,不把事件写回来', async () => {
    const main = await openWindow()
    const a = main.getState().importText('A', cal('a1'))!
    const other = await openWindow()
    other.getState().remove(a.id)
    expect(main.getState().replaceText(a.id, cal('a2'))).toBe(false)
    expect(diskEvents(a.id)).toBeUndefined()
  })
})

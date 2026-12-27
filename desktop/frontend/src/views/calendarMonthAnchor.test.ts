// @vitest-environment happy-dom
/**
 * 月视图的落点与标题。一行算它最后一天所在的月(含 1 号的行 = 这个月的第一行),标题、锚点、翻页都认这一条;
 * 改「一周开始于」后保持当前可见月份(Codex 第一轮 D-1):CalendarView 按周首日给 MonthScroll 换 key 整块重挂,
 * 父组件持有 anchorRef(当前看的月),重挂后回到那个月。日期一律钉死,结果不随运行当天变化。
 */
import React, { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseCalDate } from '@amadeus-shared/db/calDate'
import { useCalendarNav } from '../amadeus/store/calendarNavStore'
import { MonthScroll, TimeScroll, type MonthAnchor } from './CalendarView'
import { coversDay, monthLabel, sameDay, toLocalDate, useWeekStartPref, type WeekStartPref } from './calendar/dateUtils'
import { byStart } from './calendar/eventLayout'

vi.setConfig({ testTimeout: 30_000 }) // 每次挂 81 行,高负载下单条要好几秒

type CalApi = React.ComponentRef<typeof MonthScroll>

let host: HTMLDivElement
let root: Root
// happy-dom 不排版、尺寸全是 0;MonthScroll 把 0 尺寸当「摘下期间」不改行高(fix/calendar-tab-back),这里给容器一个排好版的尺寸
const sizes = { clientHeight: 720, clientWidth: 960 }
const realScrollTo = HTMLElement.prototype.scrollTo
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // happy-dom 的平滑滚动不当场落定,这里让翻页立刻到位并发 scroll
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, o: ScrollToOptions) {
    this.scrollTop = o.top ?? 0
    this.dispatchEvent(new Event('scroll'))
  } as typeof HTMLElement.prototype.scrollTo
  if (!('ResizeObserver' in globalThis)) vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  for (const [k, v] of Object.entries(sizes)) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); useWeekStartPref.getState().setPref('auto')
  HTMLElement.prototype.scrollTo = realScrollTo
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const k of Object.keys(sizes)) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k]
})

async function mount(anchorRef: { current: MonthAnchor | null }, key: string, api?: { current: CalApi | null }): Promise<HTMLSpanElement> {
  const titleRef = createRef<HTMLSpanElement>()
  const title = document.createElement('span')
  ;(titleRef as { current: HTMLSpanElement | null }).current = title
  await act(async () => root.render(React.createElement(MonthScroll, {
    key, anchorRef, titleRef, ref: api, events: [], selectedKey: null, onPick: () => {}, onCreate: () => {},
    canCreate: false, onDismiss: () => false, onDraft: () => {}, colorOf: () => '',
  })))
  return title
}

/** 当前顶行的日期 + 屏上 6 行内有没有今天。 */
function viewport(): { first: string; todayShown: boolean } {
  const scroller = host.querySelector<HTMLElement>('.amx-cal-mscroll')!
  const rows = [...host.querySelectorAll<HTMLElement>('.amx-cal-mweek')]
  const top = Math.round(scroller.scrollTop / parseFloat(rows[0].style.height))
  const todayRow = rows.findIndex((row) => row.querySelector('.amx-cal-mcell.today'))
  return { first: rows[top].querySelector<HTMLElement>('.amx-cal-mcell')!.dataset.date!, todayShown: todayRow >= top && todayRow < top + 6 }
}

it.each<[string, Date, WeekStartPref, MonthAnchor, string]>([
  ['月初周日,周一起始:1 号在行末', new Date(2026, 10, 1), 1, { y: 2026, m: 10 }, '2026-10-26'],
  ['月初周日,周日起始:1 号在行首', new Date(2026, 10, 1), 0, { y: 2026, m: 10 }, '2026-11-01'],
  ['月初周一,周一起始:1 号在行首', new Date(2026, 5, 1), 1, { y: 2026, m: 5 }, '2026-06-01'],
  ['月初周一,周日起始', new Date(2026, 5, 1), 0, { y: 2026, m: 5 }, '2026-05-31'],
  ['月中,周一起始:这个月 1 号在行末', new Date(2026, 10, 15), 1, { y: 2026, m: 10 }, '2026-10-26'],
  ['月末,周一起始:这个月 1 号在行末', new Date(2026, 10, 30), 1, { y: 2026, m: 10 }, '2026-10-26'],
  ['周六 1 号,周日起始:1 号在行末', new Date(2026, 7, 1), 0, { y: 2026, m: 7 }, '2026-07-26'],
  ['周六 1 号,周一起始:1 号在周后半段', new Date(2026, 7, 1), 1, { y: 2026, m: 7 }, '2026-07-27'],
  ['跨年那一周,周一起始', new Date(2027, 0, 1), 1, { y: 2027, m: 0 }, '2026-12-28'],
])('打开月视图停在今天所在月:%s', async (_, today, dow, month, first) => {
  vi.setSystemTime(today)
  useWeekStartPref.getState().setPref(dow)
  const anchorRef: { current: MonthAnchor | null } = { current: null }
  const title = await mount(anchorRef, 'open')
  expect(anchorRef.current).toEqual(month)
  expect(title.textContent).toBe(monthLabel(new Date(month.y, month.m, 1)))
  expect(viewport()).toEqual({ first, todayShown: true })
})

it.each<WeekStartPref>([0, 1])('上下月逐月走,不卡在 1 号落在周后半段的月份:周首日 %s', async (dow) => {
  vi.setSystemTime(new Date(2026, 10, 1))
  useWeekStartPref.getState().setPref(dow)
  const anchorRef: { current: MonthAnchor | null } = { current: null }
  const api: { current: CalApi | null } = { current: null }
  const title = await mount(anchorRef, 'jump', api)
  const months = Array.from({ length: 8 }, (_, i) => new Date(2026, 10 + i, 1))
  for (const month of months.slice(1)) {
    await act(async () => api.current?.next())
    expect(title.textContent).toBe(monthLabel(month))
  }
  for (const month of months.reverse().slice(1)) {
    await act(async () => api.current?.prev())
    expect(title.textContent).toBe(monthLabel(month))
  }
})

it.each<[WeekStartPref, WeekStartPref, MonthAnchor, string]>([
  [1, 0, { y: 2027, m: 3 }, '2027-03-28'], // 周日起始下 1 号在周后半段
  [0, 1, { y: 2027, m: 3 }, '2027-03-29'],
  [1, 0, { y: 2026, m: 7 }, '2026-07-26'], // 周日起始下 1 号在行末
  [0, 1, { y: 2026, m: 7 }, '2026-07-27'], // 周一起始下 1 号在周后半段
])('周首日 %s→%s 重挂后,仍停在重挂前看的那个月(不跳回今天)', async (from, to, target, first) => {
  vi.setSystemTime(new Date(2026, 10, 1))
  const anchorRef: { current: MonthAnchor | null } = { current: null }
  useWeekStartPref.getState().setPref(from)
  await mount(anchorRef, `dow${from}`)
  expect(anchorRef.current).toEqual({ y: 2026, m: 10 }) // 首挂 = 今天所在月
  // 用户翻到 target 月(模拟:锚点就是滚动时写入的那一份)
  anchorRef.current = { ...target }
  useWeekStartPref.getState().setPref(to)
  const title = await mount(anchorRef, `dow${to}`) // CalendarView 按周首日换 key → 重挂
  expect(anchorRef.current).toEqual(target)
  expect(title.textContent).toBe(monthLabel(new Date(target.y, target.m, 1)))
  expect(viewport().first).toBe(first)
})

type GridEvent = React.ComponentProps<typeof TimeScroll>['events'][number]

function gridEvent(key: string, raw: string, check?: string): GridEvent {
  const { start, end, allDay } = parseCalDate(raw)!
  return {
    key, raw, check, allDay, start: toLocalDate(start), end: end ? toLocalDate(end) : null,
    title: key, color: '', colId: 'date', row: { rowId: key, name: key, cells: {} },
    db: { path: 'Work', name: 'Work', isNoteView: false, columns: [], rows: [] },
  }
}

async function renderTime(events: GridEvent[], props: Partial<React.ComponentProps<typeof TimeScroll>> = {}) {
  await act(async () => root.render(React.createElement(TimeScroll, {
    n: 7, weekStartDow: 1, titleRef: createRef<HTMLSpanElement>(), events, selectedKey: null,
    onPick: () => {}, onCreate: () => {}, canCreate: false, onDismiss: () => false, onDraft: () => {}, colorOf: () => '',
    ...props,
  })))
}

it('时间视图逐列对照本地日期筛选，保留跨天条的空位、同刻顺序和夏令时切换日', async () => {
  vi.stubEnv('TZ', 'Europe/London')
  vi.setSystemTime(new Date(2026, 6, 1))
  const events = [
    gridEvent('outside', '2026-01-28/2026-01-31'),
    gridEvent('carry', '2026-01-30/2026-02-02'),
    gridEvent('single', '2026-03-29'),
    gridEvent('short', '2026-03-28/2026-03-29'),
    gridEvent('long', '2026-03-28/2026-03-30', 'done'),
    gridEvent('todo', '2026-03-29', 'done'),
    gridEvent('autumn', '2026-10-24/2026-10-26'),
    gridEvent('tail', '2026-11-28/2026-12-02'),
    gridEvent('overnight', '2026-03-29T23:30/2026-03-30T02:00'),
    gridEvent('first', '2026-03-29T09:00'),
    gridEvent('second', '2026-03-29T09:00/2026-03-29T10:00'),
    gridEvent('longer', '2026-03-29T09:00/2026-03-29T11:00'),
    gridEvent('midnight', '2026-10-25T00:15'),
  ]
  await renderTime(events)
  // 窗口外的第一条占了第 0 行，跨进首列的条仍在第 1 行。
  const lane: Record<string, number> = { outside: 0, carry: 1, long: 0, short: 1, single: 2, autumn: 0, tail: 0 }
  const all = host.querySelectorAll<HTMLElement>('.amx-cal-allday2')
  const timed = host.querySelectorAll<HTMLElement>('.amx-cal-daycol2')
  expect(all).toHaveLength(301)
  expect(timed).toHaveLength(301)
  timed.forEach((column, i) => {
    const date = column.dataset.date!
    const day = toLocalDate(date)
    const expected = events.filter((e) => !e.allDay && sameDay(e.start, day)).sort(byStart)
    const rows: string[] = []
    const here = events.filter((e) => e.allDay && !(e.check && !e.end) && coversDay(e.start, e.end, day))
    for (const e of here) rows[lane[e.key]] = e.key
    expect(Array.from(column.querySelectorAll('button'), (b) => b.dataset.key), date).toEqual(expected.map((e) => e.key))
    expect(Array.from(all[i].children, (el) => el.getAttribute('data-key')), date).toEqual(Array.from(rows, (key) => key ?? null))
  })
})

it('时间视图的 301 列不逐列过滤事件，重渲时复用分组', async () => {
  vi.setSystemTime(new Date(2026, 6, 1))
  // 窗口外的事件不参与按钮渲染，读取开始时间的次数只反映日期筛选和分道。
  const reads = { timed: 0, allDay: 0 }
  const events = [gridEvent('timed', '2025-01-01T09:00'), gridEvent('all', '2025-01-01/2025-01-02')].map((e) => ({
    ...e, get start() { reads[e.allDay ? 'allDay' : 'timed']++; return e.start },
  }))
  const filter = vi.spyOn(events, 'filter')
  await renderTime(events)
  expect(host.querySelectorAll('.amx-cal-daycol2')).toHaveLength(301)
  expect({ filters: filter.mock.calls.length, ...reads }).toEqual({ filters: 0, timed: 1, allDay: 1 })
  await renderTime(events)
  expect(filter).not.toHaveBeenCalled()
  expect(reads).toEqual({ timed: 1, allDay: 1 })
})

it('时间视图在系统时区改变或事件数组替换后重新分日', async () => {
  vi.stubEnv('TZ', 'UTC')
  vi.setSystemTime(new Date(2026, 1, 1))
  const events = [gridEvent('move', '2026-03-29T23:30')]
  const date = () => host.querySelector<HTMLElement>('.amx-cal-event')?.parentElement?.dataset.date
  await renderTime(events)
  expect(date()).toBe('2026-03-29')
  vi.stubEnv('TZ', 'Europe/London')
  await renderTime(events)
  expect(date()).toBe('2026-03-30')
  await renderTime([gridEvent('move', '2026-04-01T09:00'), gridEvent('all', '2026-04-02')])
  expect(date()).toBe('2026-04-01')
  expect(host.querySelector<HTMLElement>('.amx-cal-chip-ev')?.parentElement?.dataset.date).toBe('2026-04-02')
})

it('从伦敦切到 UTC 后，301 列按当地今天连续排列，首列和可见区间同步', async () => {
  vi.stubEnv('TZ', 'Europe/London')
  vi.setSystemTime(new Date(2026, 6, 1, 0, 30))
  const events: GridEvent[] = []
  const day = { n: 1, weekStartDow: null }
  await renderTime(events, day)
  expect(useCalendarNav.getState().visibleStart).toBe('2026-07-01')

  vi.stubEnv('TZ', 'UTC')
  await renderTime(events, day)
  const expected = Array.from({ length: 301 }, (_, i) => new Date(Date.UTC(2026, 5, 30 + i - 150)).toISOString().slice(0, 10))
  for (const selector of ['.amx-cal-daycol2', '.amx-cal-allday2']) {
    expect(Array.from(host.querySelectorAll<HTMLElement>(selector), (col) => col.dataset.date)).toEqual(expected)
  }
  expect(useCalendarNav.getState()).toMatchObject({ visibleStart: '2026-06-30', visibleEnd: '2026-06-30' })
  expect(host.querySelector<HTMLElement>('.amx-cal-allday2.lead')?.dataset.date).toBe('2026-06-30')
  await renderTime([gridEvent('autumn', '2026-10-25T10:00')], day)
  expect(host.querySelector('.amx-cal-daycol2[data-date="2026-10-25"] .amx-cal-event')).toBeTruthy()
})

it('时区切换使全天事件从一行变为两行时，左轴高度和拖建落点跟随网格', async () => {
  vi.stubEnv('TZ', 'Europe/London')
  vi.setSystemTime(new Date(2026, 6, 1, 12))
  const events = [gridEvent('first', '2026-03-29'), gridEvent('next', '2026-03-30')]
  const onDraft = vi.fn()
  const props = { canCreate: true, onDraft }
  // happy-dom 不做网格布局。用实际排出的全天行数模拟时间列的顶部位置。
  const rows = () => host.querySelector('.amx-cal-allday2[data-date="2026-03-29"]')!.childElementCount
  const offset = vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(() =>
    parseFloat(host.querySelector<HTMLElement>('.amx-cal-gcorner')!.style.height) + rows() * 24)
  try {
    await renderTime(events, props)
    const gutter = host.querySelector<HTMLElement>('.amx-cal-gallday')!
    expect(gutter.style.height).toBe('24px')
    vi.stubEnv('TZ', 'UTC')
    await renderTime(events, props)
    expect(rows()).toBe(2)
    expect(gutter.style.height).toBe('48px')
    const col = host.querySelector<HTMLElement>('.amx-cal-daycol2[data-date="2026-06-29"]')!
    const scroller = host.querySelector<HTMLElement>('.amx-cal-tscroll')!
    const { hourPx } = useCalendarNav.getState()
    const y = col.offsetTop + 9 * hourPx - scroller.scrollTop + 1
    await act(async () => {
      for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
        col.dispatchEvent(new PointerEvent(type, {
          bubbles: true, pointerType: 'mouse', pointerId: 1, buttons: type === 'pointerup' ? 0 : 1,
          clientX: 10, clientY: type === 'pointerdown' ? y : y + hourPx / 4,
        }))
      }
    })
    expect(onDraft).toHaveBeenCalledWith({ day: '2026-06-29', endDay: '2026-06-29', startMin: 540, endMin: 570 })
  } finally {
    offset.mockRestore()
  }
})

it('读取时区失败时，仍按当次渲染的本地日期分组', async () => {
  vi.stubEnv('TZ', 'UTC')
  vi.setSystemTime(new Date(2026, 1, 1))
  const events = [gridEvent('late', '2026-03-29T23:30')]
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => { throw new Error('Unavailable') })
  try {
    await renderTime(events)
    expect(host.querySelector('.amx-cal-daycol2[data-date="2026-03-29"] .amx-cal-event')).toBeTruthy()
    vi.stubEnv('TZ', 'Europe/London')
    await renderTime(events)
    expect(host.querySelector('.amx-cal-daycol2[data-date="2026-03-30"] .amx-cal-event')).toBeTruthy()
  } finally {
    zone.mockRestore()
  }
})

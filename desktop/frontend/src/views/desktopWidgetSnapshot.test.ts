import { describe, expect, it } from 'vitest'
import { buildTasksSnapshot, createThrottle } from './desktopWidgetSnapshot'

describe('buildTasksSnapshot', () => {
  it('标题带件数,最多 3 行,压空白', () => {
    expect(buildTasksSnapshot({ title: '今日待办', names: ['a', ' b\n c ', '', 'd', 'e'], empty: '清空', widgetId: 'plugin:forsion-calendar/todo' }))
      .toEqual({ title: '今日待办 · 4', lines: ['a', 'b c', 'd'], widgetId: 'plugin:forsion-calendar/todo' })
  })
  it('没有待办写清空那句;不在主页就不带 widgetId', () => {
    expect(buildTasksSnapshot({ title: '今日待办', names: [], empty: '清空' })).toEqual({ title: '今日待办', lines: ['清空'] })
  })
})

describe('createThrottle', () => {
  function fakeClock() {
    let t = 0
    const timers: { at: number; fn: () => void }[] = []
    return {
      clock: { now: () => t, set: (fn: () => void, ms: number) => { const h = { at: t + ms, fn }; timers.push(h); return h }, clear: (h: unknown) => { timers.splice(timers.indexOf(h as never), 1) } },
      advance(ms: number) { t += ms; for (const h of [...timers]) if (h.at <= t) { timers.splice(timers.indexOf(h), 1); h.fn() } },
    }
  }
  it('第一份马上发,窗口里的只补发最后一份,至少隔 30s', () => {
    const c = fakeClock()
    const sent: number[] = []
    const th = createThrottle<number>((v) => sent.push(v), 30_000, c.clock)
    th.push(1); th.push(2); th.push(3)
    expect(sent).toEqual([1])
    c.advance(29_999)
    expect(sent).toEqual([1])
    c.advance(1)
    expect(sent).toEqual([1, 3])
  })
  it('内容没变不发;now() 跳过节流并丢掉排着的', () => {
    const c = fakeClock()
    const sent: number[] = []
    const th = createThrottle<number>((v) => sent.push(v), 30_000, c.clock)
    th.push(1); c.advance(40_000); th.push(1)
    expect(sent).toEqual([1])
    th.push(2); th.push(5)
    th.now(0)
    c.advance(60_000)
    expect(sent).toEqual([1, 2, 0])
  })
})

import { describe, expect, it } from 'vitest'
import { calendarOpenTarget } from './calendarOpenTarget'

describe('calendarOpenTarget(日程卡交给日历插件的打开目标)', () => {
  it('带版本的 JSON:日子 + 表路径 + 行;缺一样就只带日子', () => {
    expect(JSON.parse(calendarOpenTarget('2026-12-20', 'Calendars/工作.db', 'r1'))).toEqual({ v: 1, kind: 'event', day: '2026-12-20', db: 'Calendars/工作.db', row: 'r1' })
    expect(JSON.parse(calendarOpenTarget('2026-12-20', undefined, 'r1'))).toEqual({ v: 1, kind: 'event', day: '2026-12-20' })
    expect(JSON.parse(calendarOpenTarget(null, 'a.db', 'r1'))).toEqual({ v: 1, kind: 'event', db: 'a.db', row: 'r1' })
    expect(JSON.parse(calendarOpenTarget('12/20'))).toEqual({ v: 1, kind: 'event' })
  })
  it('超过打开目标上限(512)就丢掉表和行,日子照带', () => {
    const t = calendarOpenTarget('2026-12-20', `${'x'.repeat(600)}.db`, 'r1')
    expect(t.length).toBeLessThanOrEqual(512)
    expect(JSON.parse(t)).toEqual({ v: 1, kind: 'event', day: '2026-12-20' })
  })
})

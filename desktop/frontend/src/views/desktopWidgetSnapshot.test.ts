import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { buildCatalog, buildTasksItem, buildTasksSnapshot, buildWeekItem, clampCount, createThrottle, faceToItem, pinnedWidgetKey, planSystemWidgets, sha256Hex, TASKS_KEY, WEEK_KEY } from './desktopWidgetSnapshot'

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

describe('v2 数据脸', () => {
  it('今日待办产出 list 版式,最多 8 行,空了写清空那句', () => {
    expect(buildTasksItem({ title: '今日待办', names: ['a', ' b\n c ', ''], empty: '清空' }))
      .toEqual({ layout: 'list', layoutVersion: 1, title: '今日待办 · 2', rows: [{ title: 'a' }, { title: 'b c' }], count: 2, empty: '清空' })
    expect(buildTasksItem({ title: 'T', names: Array(12).fill('x'), empty: 'e' }).rows!.length).toBe(8)
    expect(buildTasksItem({ title: 'T', names: [], empty: 'e' }).rows).toEqual([])
  })
  it('本周日程:今天起到周末,按开始时间排,全天写全天', () => {
    const now = new Date(2026, 11, 16, 9)
    const at = (d: number, h: number) => new Date(2026, 11, d, h)
    const got = buildWeekItem({
      title: '本周', now, weekEnd: new Date(2026, 11, 21).getTime(), empty: '空', untitled: '无标题', allDay: '全天',
      fmtTime: (d) => `${d.getHours()}:00`, fmtDay: (d) => `D${d.getDate()}`,
      events: [
        { title: '昨天', start: at(15, 10), end: at(15, 11).getTime(), allDay: false },
        { title: '下周', start: at(22, 10), end: at(22, 11).getTime(), allDay: false },
        { title: '周五', start: at(18, 14), end: at(18, 15).getTime(), allDay: false },
        { title: '', start: at(16, 0), end: at(17, 0).getTime(), allDay: true },
      ],
    })
    expect(got.rows).toEqual([{ title: '无标题', time: 'D16', meta: '全天' }, { title: '周五', time: 'D18', meta: '14:00' }])
  })
  it('faceToItem:private 只留标题和条数;item 的缩略图不带;不改传进来的对象', () => {
    const list = { layout: 'list' as const, list: { rows: [{ id: '1', title: '秘密 1' }, { id: '2', title: '秘密 2' }] } }
    expect(faceToItem(list, { title: '私密组件', private: true, deleted: 'x' })).toEqual({ layoutVersion: 1, title: '私密组件', layout: 'list', private: true, count: 2 })
    const face = Object.freeze({ layout: 'item' as const, title: '帖子', text: '正文', thumb: { data: 'data:image/png;base64,AAAA' }, url: 'forsion://note/a' })
    const got = faceToItem(face, { title: '示例组件', deleted: 'x' })
    expect(got).toEqual({ layoutVersion: 1, title: '示例组件', layout: 'item', head: '帖子', text: '正文', url: 'forsion://note/a' })
    expect(JSON.stringify(got)).not.toContain('data:image')
    expect(faceToItem({ layout: 'unsupported' }, { title: 'U', deleted: 'x' }).layout).toBe('unsupported')
    expect(faceToItem({ layout: 'deleted' }, { title: 'D', deleted: '已删除' })).toMatchObject({ layout: 'list', rows: [], empty: '已删除' })
  })
  it('planSystemWidgets:放着的各取最大档,总带内置两张;placed 为空(读不到时主进程给上一次的)也至少发今日待办', () => {
    expect([...planSystemWidgets([{ key: 'pw:demo/a~e30', family: 's' }, { key: 'pw:demo/a~e30', family: 'l' }, { key: TASKS_KEY, family: 's' }])])
      .toEqual([['pw:demo/a~e30', 'l'], [TASKS_KEY, 's'], [WEEK_KEY, 'm']])
    expect([...planSystemWidgets([])]).toEqual([[TASKS_KEY, 'm'], [WEEK_KEY, 'm']])
  })
  it('buildCatalog:内置 / 各插件 / 固定的,空组不发,同键只出一次', () => {
    const got = buildCatalog({ lang: 'zh', builtin: { name: '内置', entries: [{ key: TASKS_KEY, name: '今日待办' }] },
      plugins: [{ id: 'demo', name: '示例插件', entries: [{ key: 'pw:demo/a~e30', name: 'A' }] }, { id: 'x', name: 'X', entries: [] }],
      pinned: { name: '固定的', entries: [{ key: 'pw:demo/a~e30', name: 'A' }, { key: 'pw:demo/b~eyJpZCI6MX0', name: 'B' }] } })
    expect(got.groups.map((g) => [g.id, g.entries.map((e) => e.key)])).toEqual([
      ['builtin', [TASKS_KEY]], ['plugin:demo', ['pw:demo/a~e30']], ['pinned', ['pw:demo/b~eyJpZCI6MX0']],
    ])
  })
})

describe('系统桌面:实例键只带摘要、进度夹范围(#1518 评审)', () => {
  it('sha256Hex 与 node 的一致(含多块、中文、空串)', () => {
    for (const x of ['', 'abc', '字'.repeat(100), 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(1000)]) {
      expect(sha256Hex(x)).toBe(createHash('sha256').update(x, 'utf8').digest('hex'))
    }
  })
  it('#6 固定实例的键 = pwh:<插件>/<组件>~32 位摘要,参数原文不在里面;不同参数不同键', () => {
    const ref = 'pw:demo/posts~eyJ0YWciOiLnp4Hlr4YifQ'
    const k = pinnedWidgetKey('demo', 'posts', ref)
    expect(k).toMatch(/^pwh:demo\/posts~[0-9a-f]{32}$/)
    expect(k).not.toContain('eyJ0')
    expect(pinnedWidgetKey('demo', 'posts', ref + 'x')).not.toBe(k)
  })
  it('#11 进度值夹到 [0, 1e9],非有限值记 0', () => {
    expect(clampCount(1e300)).toBe(1e9)
    expect(clampCount(-3)).toBe(0)
    expect(clampCount(Number.NaN)).toBe(0)
    expect(faceToItem({ layout: 'progress', done: 1e300, total: Infinity } as never, { title: 'P', deleted: 'x' })).toMatchObject({ done: 1e9, total: 0 })
  })
})


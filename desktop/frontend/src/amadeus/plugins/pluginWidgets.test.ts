import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidatePluginWidget, normalizeWidgetList, providePluginWidget, resetPluginWidgetsForTest, revokePluginWidgets, tierList } from './pluginWidgets'

describe('plugin widget rows', () => {
  afterEach(() => resetPluginWidgetsForTest())

  it('normalizes rows: needs a title, keeps known fields, caps at 50', () => {
    const l = normalizeWidgetList({ rows: [
      { id: 'a', title: '读书会', time: '10:00', meta: '还有 1 小时', tone: 'accent', now: true },
      { title: '续费域名', done: false, tone: 'loud', extra: 1 },
      { time: '11:00' },
      'x',
      { id: 7, title: 8, group: '明天' },
    ], footer: '今天 1 / 2 完成', empty: '没有' })
    expect(l.rows).toEqual([
      { id: 'a', title: '读书会', time: '10:00', meta: '还有 1 小时', tone: 'accent', now: true },
      { id: '1', title: '续费域名', done: false },
      { id: '7', title: '8', group: '明天' },
    ])
    expect(l.footer).toBe('今天 1 / 2 完成')
    expect(normalizeWidgetList(Array.from({ length: 80 }, (_, i) => ({ title: `t${i}` }))).rows).toHaveLength(50)
    expect(() => normalizeWidgetList({ items: [] })).toThrow()
  })

  it('a dispose from an older provide does not remove the newer one', () => {
    const a = vi.fn(() => []), b = vi.fn(() => [])
    const offA = providePluginWidget('p', 'w', a)
    providePluginWidget('p', 'w', b)
    offA()
    invalidatePluginWidget('p', 'w') // nothing watching: only drops the cache, never throws
    revokePluginWidgets('p')
    expect(a).not.toHaveBeenCalled()
    expect(b).not.toHaveBeenCalled()
  })

  it('host truncation by tier for plugins that did not declare sizes', () => {
    const rows = Array.from({ length: 15 }, (_, i) => ({ id: String(i), title: `t${i}`, ...(i > 2 ? { group: '明天' } : {}) }))
    const list = { rows, footer: '底栏' }
    const s = tierList(list, 's', false)
    expect([s.rows.length, s.more, s.hero, s.footer, s.groups]).toEqual([1, 14, true, undefined, false])
    const m = tierList(list, 'm', false)
    expect([m.rows.length, m.more, m.footer, m.groups]).toEqual([4, 11, undefined, false])
    const l = tierList(list, 'l', false)
    expect([l.rows.length, l.more, l.footer, l.groups]).toEqual([12, 3, '底栏', true])
    // 写了 sizes 的插件:原样画,不截
    const d = tierList(list, 's', true)
    expect([d.rows.length, d.more, d.hero, d.footer]).toEqual([15, 0, true, '底栏'])
  })
})

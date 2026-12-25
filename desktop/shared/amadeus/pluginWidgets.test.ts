import { describe, expect, it } from 'vitest'
import { pluginWidgetDirs, sanitizePluginWidget, widgetDefaultTier, widgetTiers } from './ipc'

describe('plugin home widgets (manifest)', () => {
  it('keeps relative folders inside the plugin, at most 8, no repeats', () => {
    expect(pluginWidgetDirs(['widgets/today', 'widgets/today/', 'widgets\\todo', '../x', '/abs', 'C:/x', 'a/./b', '.hidden', 'widgets/.x', 3])).toEqual(['widgets/today', 'widgets/todo'])
    expect(pluginWidgetDirs(Array.from({ length: 20 }, (_, i) => `w/${i}`))).toHaveLength(8)
    expect(pluginWidgetDirs('widgets/today')).toEqual([])
  })

  it('accepts a list widget with a title and drops the rest', () => {
    expect(sanitizePluginWidget({ id: 'today', title: ' 今天 ', titleEn: 'Today', layout: 'list', icon: 'date', space: 'calendar' }))
      .toEqual({ id: 'today', title: '今天', titleEn: 'Today', summary: undefined, summaryEn: undefined, layout: 'list', icon: 'date', space: 'calendar' })
    expect(sanitizePluginWidget({ id: 'today', title: '今天' })).toBeNull() // 没写 layout:这一版只认列表型
    expect(sanitizePluginWidget({ id: 'today', title: '今天', layout: 'html' })).toBeNull()
    // 12-19 起还认 stat / progress / item(数据脸版式);private 只认 true
    expect(sanitizePluginWidget({ id: 'goal', title: '目标', layout: 'progress', private: true })).toMatchObject({ layout: 'progress', private: true })
    expect(sanitizePluginWidget({ id: 'n', title: 'n', layout: 'stat', private: 1 })).not.toHaveProperty('private')
    expect(sanitizePluginWidget({ id: 'p', title: 'p', layout: 'item' })!.layout).toBe('item')
    expect(sanitizePluginWidget({ id: 'g', title: 'g', layout: 'grid' })).toBeNull()
    expect(sanitizePluginWidget({ id: 'Today', title: 'x', layout: 'list' })).toBeNull()
    expect(sanitizePluginWidget({ id: 'today', title: '  ', layout: 'list' })).toBeNull()
    expect(sanitizePluginWidget({ id: 'today', title: 't', layout: 'list', icon: '<svg>', space: '../x' })).toEqual(expect.not.objectContaining({ icon: expect.anything(), space: expect.anything() }))
    expect(sanitizePluginWidget(['x'])).toBeNull()
  })

  it('reads sizes / defaultSize: unknown values drop, nothing declared means all three and host truncation', () => {
    const base = { id: 'today', title: 't', layout: 'list' }
    const a = sanitizePluginWidget({ ...base, sizes: ['l', 'x', 's', 's'], defaultSize: 'l' })!
    expect(a.sizes).toEqual(['s', 'l']) // 三档的顺序,去重
    expect(a.defaultSize).toBe('l')
    expect(widgetDefaultTier(a)).toBe('l')
    const b = sanitizePluginWidget({ ...base, sizes: ['s'], defaultSize: 'm' })!
    expect(b.defaultSize).toBeUndefined() // 不在 sizes 里的缺省档不收
    expect(widgetDefaultTier(b)).toBe('s')
    const c = sanitizePluginWidget({ ...base, sizes: 'm', defaultSize: 's' })!
    expect(c.sizes).toBeUndefined() // 不是数组 = 没写
    expect(widgetTiers(c)).toEqual(['s', 'm', 'l'])
    expect(widgetDefaultTier(c)).toBe('s')
    const d = sanitizePluginWidget({ ...base, sizes: ['xl'] })!
    expect(d.sizes).toBeUndefined() // 全丢光 = 没写
    expect(widgetDefaultTier(d)).toBe('m')
  })
})

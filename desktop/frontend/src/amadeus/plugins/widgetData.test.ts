// 小组件数据脸(12-19):插件返回的收紧、哪张脸去哪(方案页「哪张脸去哪」表的每一行)、不挂卡取数(系统桌面用)走同一套缓存。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidatePluginWidget, provideWidgetDataFn, resetPluginWidgetsForTest, resetWidgetScope, revokePluginWidgets } from './pluginWidgets'
import { fetchWidgetData, normalizeWidgetData, pickWidgetFace, widgetThumb, widgetUrl, THUMB_MAX_BYTES } from './widgetData'

afterEach(() => { resetPluginWidgetsForTest(); vi.useRealTimers() })

describe('normalizeWidgetData', () => {
  it('四种版式按字段收紧,文字截长,url 只收 forsion://', () => {
    expect(normalizeWidgetData({ layout: 'stat', value: 12, unit: '篇', label: '本周', delta: '+3', tone: 'loud', url: 'https://x.test' }))
      .toEqual({ layout: 'stat', value: '12', unit: '篇', label: '本周', delta: '+3' })
    expect(normalizeWidgetData({ layout: 'progress', done: 6, total: 10, label: '读书', meta: '还差 4 本', url: 'forsion://space/x' }))
      .toEqual({ layout: 'progress', done: 6, total: 10, label: '读书', meta: '还差 4 本', url: 'forsion://space/x' })
    const item = normalizeWidgetData({ layout: 'item', title: 't'.repeat(300), text: 'a\n\n\n\nb', source: 's', time: '2h' })
    expect(item.layout === 'item' && item.title.length).toBe(200)
    expect(item.layout === 'item' && item.text).toBe('a\n\nb')
    const list = normalizeWidgetData({ layout: 'list', rows: [{ title: 'r1', url: 'forsion://note/a.md' }, { title: 'r2', url: 'javascript:alert(1)' }] })
    expect(list.layout === 'list' && list.list.rows.map((r) => r.url)).toEqual(['forsion://note/a.md', undefined])
    expect(normalizeWidgetData([{ title: 'r' }], 'list').layout).toBe('list')
    expect(() => normalizeWidgetData([{ title: 'r' }])).toThrow() // 组件的 data 要写 layout
    expect(() => normalizeWidgetData({ layout: 'stat', layoutVersion: 1.5, value: '1', label: 'x' })).toThrow()
  })
  it('不合格抛错(= 读失败,不当成空);manifest 写的版式对不上也算失败', () => {
    expect(() => normalizeWidgetData(null)).toThrow()
    expect(() => normalizeWidgetData('x')).toThrow()
    expect(() => normalizeWidgetData({ value: '1', label: 'x' })).toThrow()
    expect(() => normalizeWidgetData({ layout: 'stat', label: 'x' })).toThrow()
    expect(() => normalizeWidgetData({ layout: 'progress', done: -1, total: 3, label: 'x' })).toThrow()
    expect(() => normalizeWidgetData({ layout: 'progress', done: '1', total: 3, label: 'x' })).toThrow()
    expect(() => normalizeWidgetData({ layout: 'item' })).toThrow()
    expect(() => normalizeWidgetData({ layout: 'stat', value: '1', label: 'x' }, 'progress')).toThrow()
    expect(() => normalizeWidgetData([{ title: 'r' }], 'stat')).toThrow()
  })
  it('不认识的版式 / 更高的 layoutVersion = unsupported;{ deleted: true } = deleted', () => {
    expect(normalizeWidgetData({ layout: 'grid', cells: [] })).toEqual({ layout: 'unsupported' })
    expect(normalizeWidgetData({ layout: 'toString' })).toEqual({ layout: 'unsupported' })
    expect(normalizeWidgetData({ layout: 'stat', layoutVersion: 2, value: '1', label: 'x' })).toEqual({ layout: 'unsupported' })
    expect(normalizeWidgetData({ layout: 'stat', layoutVersion: 1, value: '1', label: 'x' }).layout).toBe('stat')
    expect(normalizeWidgetData({ deleted: true })).toEqual({ layout: 'deleted' })
  })
  it('缩略图:≤64 KB 的 data:image png/jpeg/webp 或包内相对路径;外链、svg、超限、越界路径都丢', () => {
    const small = `data:image/png;base64,${'A'.repeat(100)}`
    expect(widgetThumb(`data:image/png;base64,${'A'.repeat(87382)}==`)).toBeDefined() // 正好 64 KB(含补位)
    expect(widgetThumb('data:image/png;base64,AAA')).toBeUndefined() // 长度不是 4 的倍数
    expect(widgetThumb(small)).toEqual({ data: small })
    expect(widgetThumb(`data:image/webp;base64,${'A'.repeat(Math.ceil((THUMB_MAX_BYTES + 10) * 4 / 3))}`)).toBeUndefined()
    expect(widgetThumb('data:image/svg+xml;base64,AAAA')).toBeUndefined()
    expect(widgetThumb('https://tracker.test/p.png')).toBeUndefined()
    expect(widgetThumb('//tracker.test/p.png')).toBeUndefined()
    expect(widgetThumb('assets/cover.jpg')).toEqual({ asset: 'assets/cover.jpg' })
    expect(widgetThumb('../secret.png')).toBeUndefined()
    expect(widgetThumb('cover.png')).toBeUndefined() // 只认 assets/ 下(同 ctx.assets.url)
    expect(widgetThumb('assets/../main.js')).toBeUndefined()
    expect(widgetThumb('/etc/a.png')).toBeUndefined()
    expect(widgetUrl('FORSION://space/a')).toBe('FORSION://space/a')
    expect(widgetUrl('forsion://')).toBeUndefined()
  })
})

describe('pickWidgetFace(哪张脸去哪)', () => {
  const both = { hasMount: true, hasData: true }
  const onlyMount = { hasMount: true, hasData: false }
  const onlyData = { hasMount: false, hasData: true }
  const neither = { hasMount: false, hasData: false }
  it('聊天、Agent Desk、卡片区:自绘 > 数据 > 没有', () => {
    for (const surface of ['chat', 'desk', 'cards'] as const) {
      expect(pickWidgetFace({ ...both, surface })).toBe('mount')
      expect(pickWidgetFace({ ...onlyData, surface })).toBe('data')
      expect(pickWidgetFace({ ...neither, surface })).toBe('none')
      // 手机上的聊天同桌面
      expect(pickWidgetFace({ ...both, surface, phone: true })).toBe('mount')
    }
  })
  it('仪表盘 / 主页的 sm:数据 > 自绘', () => {
    for (const surface of ['dashboard', 'home'] as const) {
      expect(pickWidgetFace({ ...both, surface, size: 'sm' })).toBe('data')
      expect(pickWidgetFace({ ...onlyMount, surface, size: 'sm' })).toBe('mount')
      expect(pickWidgetFace({ ...neither, surface, size: 'sm' })).toBe('none')
    }
  })
  it('仪表盘 / 主页的 md / wide / lg / full(插件画的主页按对应档):自绘 > 数据', () => {
    for (const surface of ['dashboard', 'home'] as const) {
      for (const size of ['md', 'wide', 'lg', 'full', 'auto']) {
        expect(pickWidgetFace({ ...both, surface, size })).toBe('mount')
        expect(pickWidgetFace({ ...onlyData, surface, size })).toBe('data')
        expect(pickWidgetFace({ ...neither, surface, size })).toBe('none')
      }
    }
  })
  it('手机 App 的仪表盘 / 主页:数据 > 自绘(不论档)', () => {
    for (const surface of ['dashboard', 'home'] as const) {
      expect(pickWidgetFace({ ...both, surface, size: 'lg', phone: true })).toBe('data')
      expect(pickWidgetFace({ ...onlyMount, surface, size: 'lg', phone: true })).toBe('mount')
    }
  })
  it('系统桌面:只有数据脸,没有就不出现', () => {
    expect(pickWidgetFace({ ...both, surface: 'system' })).toBe('data')
    expect(pickWidgetFace({ ...onlyMount, surface: 'system' })).toBe('none')
  })
})

describe('fetchWidgetData(不挂卡取一份,同一套缓存)', () => {
  const q = { params: { id: 'p1' }, size: 'm' as const, surface: 'system' as const }
  it('参数照传(冻结拷贝)、在飞去重、30 秒内复用;invalidate 后重拿', async () => {
    const seen: unknown[] = []
    const fn = vi.fn((p: { params: Record<string, unknown>; size: string; surface: string }) => { seen.push(p); return { layout: 'stat', value: String(fn.mock.calls.length), label: 'n' } })
    provideWidgetDataFn('p', 'w', fn as never)
    const [a, b] = await Promise.all([fetchWidgetData('p', 'w', q), fetchWidgetData('p', 'w', q)])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(a).toEqual({ layout: 'stat', value: '1', label: 'n' })
    expect(b).toEqual(a)
    expect(seen[0]).toEqual({ params: { id: 'p1' }, size: 'm', surface: 'system' })
    expect(Object.isFrozen((seen[0] as { params: object }).params)).toBe(true)
    await fetchWidgetData('p', 'w', q)
    expect(fn).toHaveBeenCalledTimes(1)
    // 参数不同 = 另一份
    await fetchWidgetData('p', 'w', { ...q, params: { id: 'p2' } })
    expect(fn).toHaveBeenCalledTimes(2)
    invalidatePluginWidget('p', 'w')
    expect((await fetchWidgetData('p', 'w', q))?.layout).toBe('stat')
    expect(fn).toHaveBeenCalledTimes(3)
  })
  it('读失败保留上一份(不当成空);没有上一份 = null;deleted 照实交出', async () => {
    vi.useFakeTimers()
    let mode: 'ok' | 'throw' | 'gone' = 'ok'
    provideWidgetDataFn('p', 'w', (() => { if (mode === 'throw') throw new Error('boom'); return mode === 'gone' ? { deleted: true } : { layout: 'item', title: 'post' } }) as never)
    expect((await fetchWidgetData('p', 'w', q))?.layout).toBe('item')
    mode = 'throw'
    vi.advanceTimersByTime(31_000)
    expect(await fetchWidgetData('p', 'w', q)).toEqual({ layout: 'item', title: 'post' })
    expect(await fetchWidgetData('p', 'w', { ...q, size: 's' })).toBeNull()
    mode = 'gone'
    vi.advanceTimersByTime(31_000)
    expect(await fetchWidgetData('p', 'w', q)).toEqual({ layout: 'deleted' })
  })
  it('没登记 data / 插件撤了 = null', async () => {
    expect(await fetchWidgetData('p', 'w', q)).toBeNull()
    provideWidgetDataFn('p', 'w', (() => ({ layout: 'stat', value: '1', label: 'x' })) as never)
    revokePluginWidgets('p')
    expect(await fetchWidgetData('p', 'w', q)).toBeNull()
  })
  it('换账号 / 智库:A 取到的读不到;A 在飞的那次回来也不落进 B', async () => {
    let who = 'A'
    const gates: Array<() => void> = []
    provideWidgetDataFn('p', 'w', (async () => {
      const mine = who
      if (mine === 'A-slow') await new Promise<void>((r) => gates.push(r))
      return { layout: 'item', title: mine }
    }) as never)
    expect(await fetchWidgetData('p', 'w', q)).toEqual({ layout: 'item', title: 'A' })
    // A 下另一份参数正在取,还没回来就换了号
    who = 'A-slow'
    const late = fetchWidgetData('p', 'w', { ...q, params: { id: 'p2' } })
    await Promise.resolve(); await Promise.resolve()
    expect(gates).toHaveLength(1)
    resetWidgetScope()
    who = 'B'
    // A 那份缓存不能再给(30 秒内也不行):重拿,拿到的是 B 的
    expect(await fetchWidgetData('p', 'w', q)).toEqual({ layout: 'item', title: 'B' })
    // 替 A 问的那次调用什么都不给;A 的晚到结果不落进 B 的缓存
    gates[0]()
    expect(await late).toBeNull()
    expect(await fetchWidgetData('p', 'w', { ...q, params: { id: 'p2' } })).toEqual({ layout: 'item', title: 'B' })
  })
})

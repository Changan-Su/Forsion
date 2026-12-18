// @vitest-environment happy-dom
/**
 * fs-layers(分层结构图)钉:在 vm 里跑 sketchFigures.js,经 mock 的 customElements.define 取出 Layers 类测两个静态纯函数
 * Layers.valid / Layers.colsFor;再在 happy-dom 里真注册一次,测错误占位、setData 稀疏数组、隐藏时宽 0 与连线落点
 * (观感由 desktop/scripts/shoot-fs-layers.cjs 出图核对)。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import rawFigures from './sketchFigures.js?raw'
import { FS_LAYERS_ISSUE_SCRIPT } from './sketchWrapper'

// 与卡片 iframe 一样:先注入唯一一份校验 fsLayersIssue(contracts/intelligentUiLayers.ts),再跑 sketchFigures.js
const figures = `${FS_LAYERS_ISSUE_SCRIPT}\n${rawFigures}`

type LayersClass = { valid(d: unknown): boolean; colsFor(width: number, count: number): number }

function loadLayers(): LayersClass {
  const defined: Record<string, unknown> = {}
  runInNewContext(figures, {
    window: {}, HTMLElement: class {}, HTMLFormElement: class {},
    document: { readyState: 'complete', addEventListener() {} },
    customElements: { get: () => undefined, define: (name: string, cls: unknown) => { defined[name] = cls } },
  })
  expect(defined['fs-layers']).toBeTypeOf('function')
  return defined['fs-layers'] as LayersClass
}
const Layers = loadLayers()

// 方案原型的「四种做法」样本(A.four)。原样本 C 栏有一层是只含 1 个框的 row,按 row 2–5 的口径不合法,这里换成普通层。
const FOUR = () => ({
  title: '四种做法，各自往哪一层动手',
  columns: [
    { label: 'A 源码分支', layers: [{ label: '插件的文件（复制了一份）', items: [{ label: '我的改动 1', tone: 'warn' }, { label: '我的改动 2', tone: 'warn' }, { label: '我的改动 3', tone: 'warn' }], detail: '改动和原代码混在一个文件里' }],
      notes: ['作者出新版 → 文本合并', '一处冲突，整份跑不了', '→ 全部改动一起停'] },
    { label: 'B 拓展包', badge: '建议', layers: [{ row: [{ label: '拓展 1' }, { label: '拓展 2' }, { label: '拓展 3' }] }, { label: '宿主的挂接表', detail: '用的时候合成' }, { label: '原插件', detail: '文件和登记都不动', tone: 'strong' }],
      notes: ['作者出新版 → 逐条看锚点', '对不上的只停那一个', '拓展出错也只停那一个'] },
    { label: 'C 换成组件式内核', layers: [{ label: '拓展 = 组件' }, { label: '新内核', detail: '所有插件重写成「提供 / 注入服务」的组件', tone: 'warn' }],
      notes: ['拓展的体验和 B 一样', '但先要全生态重写一遍', '界面槽照样要作者声明'] },
    { label: 'D 只做零代码的覆盖层', layers: [{ label: '我的调整（一张表）', detail: '改名 · 隐藏 · 换键 · 样式' }, { label: '原插件', detail: '文件和登记都不动', tone: 'strong' }],
      notes: ['永远不会坏', '但做不了「二次开发」：', '加功能、接数据都不行'] },
  ],
})
const col = (layers: unknown[] = [{ label: 'L' }], extra: Record<string, unknown> = {}) => ({ label: 'C', layers, ...extra })
const one = (c: unknown) => ({ columns: [c] as Array<ReturnType<typeof col>> })
const n = <T>(k: number, f: (i: number) => T) => Array.from({ length: k }, (_, i) => f(i))

describe('Layers.valid', () => {
  // Codex 12-18 #8:注入的校验函数自己抛错(编译器塞了外部引用之类)时画占位,不让异常冲掉占位逻辑
  it('is false, not a throw, when the injected rule set is missing or throws', () => {
    const load = (prefix: string) => {
      const defined: Record<string, unknown> = {}
      runInNewContext(`${prefix}\n${rawFigures}`, {
        window: {}, HTMLElement: class {}, HTMLFormElement: class {},
        document: { readyState: 'complete', addEventListener() {} },
        customElements: { get: () => undefined, define: (name: string, cls: unknown) => { defined[name] = cls } },
      })
      return defined['fs-layers'] as LayersClass
    }
    expect(load('').valid(FOUR())).toBe(false)
    expect(load('const fsLayersIssue = () => { throw new ReferenceError("__name is not defined") };').valid(FOUR())).toBe(false)
  })

  it('accepts the four-approaches sample, a single-column architecture and optional fields', () => {
    expect(Layers.valid(FOUR())).toBe(true)
    expect(Layers.valid({ title: 'T', caption: 'C', columns: [col([{ row: [{ label: 'a' }, { label: 'b' }] }, { label: 'core', tone: 'strong' }], { badge: 'Pick', notes: ['x'] })] })).toBe(true)
    expect(Layers.valid(one(col(n(6, (i) => ({ label: `L${i}` })))))).toBe(true)
    expect(Layers.valid({ columns: n(6, () => col()) })).toBe(true)
    expect(Layers.valid(one(col([{ label: 'L', items: n(6, (i) => (i % 2 ? `s${i}` : { label: `o${i}`, tone: 'warn' })) }], { notes: n(4, String) })))).toBe(true)
    // 未知 tone 不判非法,只是渲染时不落 data-tone;badge 超 6 字也不判非法(只在 SKILL 里约束)
    expect(Layers.valid(one(col([{ label: 'L', tone: 'focus' }], { badge: '一个很长很长的标记' })))).toBe(true)
  })

  it('rejects one-over on every limit, each with the rest of the payload valid', () => {
    expect(Layers.valid({ columns: n(7, () => col()) })).toBe(false)
    expect(Layers.valid({ columns: [] })).toBe(false)
    expect(Layers.valid(one(col(n(7, (i) => ({ label: `L${i}` })))))).toBe(false)
    expect(Layers.valid(one(col([])))).toBe(false)
    expect(Layers.valid(one(col([{ row: [{ label: 'a' }] }])))).toBe(false)
    expect(Layers.valid(one(col([{ row: n(5, (i) => ({ label: `b${i}` })) }])))).toBe(true)
    expect(Layers.valid(one(col([{ row: n(6, (i) => ({ label: `b${i}` })) }])))).toBe(false)
    expect(Layers.valid(one(col([{ label: 'L', items: n(7, (i) => `s${i}`) }])))).toBe(false)
    expect(Layers.valid(one(col(undefined, { notes: n(5, String) })))).toBe(false)
  })

  it('caps the whole payload at 4096 characters of JSON.stringify', () => {
    const at = (size: number) => {
      const d = one(col([{ label: 'L', detail: '' }]))
      const base = JSON.stringify(d).length
      ;(d.columns[0].layers[0] as { detail: string }).detail = '层'.repeat(size - base)
      expect(JSON.stringify(d).length).toBe(size)
      return d
    }
    expect(Layers.valid(at(4096))).toBe(true)
    expect(Layers.valid(at(4097))).toBe(false)
  })

  it('keeps the two layer shapes apart and requires non-blank labels', () => {
    // row 层不得带 label / detail / items(否则 items 上限被绕过、框被静默丢掉)
    expect(Layers.valid(one(col([{ row: [{ label: 'a' }, { label: 'b' }], label: 'core' }])))).toBe(false)
    expect(Layers.valid(one(col([{ row: [{ label: 'a' }, { label: 'b' }], detail: 'x' }])))).toBe(false)
    expect(Layers.valid(one(col([{ row: [{ label: 'a' }, { label: 'b' }], items: n(7, String) }])))).toBe(false)
    for (const blank of ['', '   ', '\n\t']) {
      expect(Layers.valid(one({ label: blank, layers: [{ label: 'L' }] }))).toBe(false)
      expect(Layers.valid(one(col([{ label: blank }])))).toBe(false)
      expect(Layers.valid(one(col([{ row: [{ label: 'a' }, { label: blank }] }])))).toBe(false)
      expect(Layers.valid(one(col([{ label: 'L', items: [blank] }])))).toBe(false)
      expect(Layers.valid(one(col([{ label: 'L', items: [{ label: blank }] }])))).toBe(false)
    }
  })

  it('walks arrays by index, so sparse arrays from setData are invalid rather than skipped', () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(Layers.valid(one(col([{ row: [{ label: 'a' }, , { label: 'b' }] }])))).toBe(false)
    // eslint-disable-next-line no-sparse-arrays
    expect(Layers.valid(one(col([{ label: 'a' }, , { label: 'b' }])))).toBe(false)
    // eslint-disable-next-line no-sparse-arrays
    expect(Layers.valid(one(col([{ label: 'L', items: ['a', , 'b'] }])))).toBe(false)
    // eslint-disable-next-line no-sparse-arrays
    expect(Layers.valid({ columns: [col(), , col()] })).toBe(false)
  })

  it('rejects wrong types and layers that are neither a row nor a labelled box', () => {
    expect(Layers.valid(one({ label: 1, layers: [{ label: 'L' }] }))).toBe(false)
    expect(Layers.valid(one(col([{ label: 2 }])))).toBe(false)
    expect(Layers.valid(one(col([{ row: [{ label: 'a' }, { label: null }] }])))).toBe(false)
    expect(Layers.valid(one(col([{ detail: 'no label, no row' }])))).toBe(false)
    expect(Layers.valid(one(col([{ label: 'L', items: [3] }])))).toBe(false)
    expect(Layers.valid(one(col(undefined, { notes: [1] })))).toBe(false)
    expect(Layers.valid(one(col(undefined, { badge: 1 })))).toBe(false)
    expect(Layers.valid({ title: 1, columns: [col()] })).toBe(false)
    expect(Layers.valid({ caption: [], columns: [col()] })).toBe(false)
    for (const bad of [null, undefined, 'x', [], {}, { columns: 'x' }, { columns: [null] }]) expect(Layers.valid(bad)).toBe(false)
  })
})

describe('Layers.colsFor', () => {
  it('fits columns of at least 260px with 12px gaps, splitting evenly by row', () => {
    expect(Layers.colsFor(700, 4)).toBe(2)
    expect(Layers.colsFor(700, 5)).toBe(2)
    expect(Layers.colsFor(700, 1)).toBe(1)
    expect(Layers.colsFor(531, 4)).toBe(1)
    expect(Layers.colsFor(532, 4)).toBe(2)
    expect(Layers.colsFor(1000, 3)).toBe(3)
  })
})

describe('<fs-layers> rendering', () => {
  beforeAll(() => { new Function(figures)() })
  type El = HTMLElement & { setData(d: unknown): void; lastWidth?: number }
  const mount = (data: unknown): El => {
    const el = document.createElement('fs-layers') as El
    document.body.append(el)
    el.setData(data)
    return el
  }

  it('falls back to the dash when emptyLabel is not a non-empty string (no throw on odd values)', () => {
    expect(customElements.get('fs-layers')).toBeTypeOf('function')
    expect(mount({ columns: [], emptyLabel: { toString: null } }).querySelector('[role=alert]')?.textContent).toBe('—')
    expect(mount({ columns: [], emptyLabel: '   ' }).querySelector('[role=alert]')?.textContent).toBe('—')
    expect(mount({ columns: [], emptyLabel: 'Nothing to show' }).querySelector('[role=alert]')?.textContent).toBe('Nothing to show')
  })

  it('setData with sparse arrays shows the placeholder instead of throwing or skipping a layer', () => {
    const el = mount(FOUR())
    expect(el.querySelectorAll('.fs-ly-col')).toHaveLength(4)
    // eslint-disable-next-line no-sparse-arrays
    for (const bad of [one(col([{ row: [{ label: 'a' }, , { label: 'b' }] }])), one(col([{ label: 'a' }, , { label: 'b' }])), one(col([{ label: 'L', items: ['a', , 'b'] }]))]) {
      expect(() => el.setData(bad)).not.toThrow()
      expect(el.querySelector('[role=alert]')).not.toBeNull()
      expect(el.querySelector('.fs-ly-cols')).toBeNull()
    }
    el.setData(FOUR())
    expect(el.querySelector('[role=alert]')).toBeNull()
    expect(el.querySelectorAll('.fs-ly-col')).toHaveLength(4)
  })

  it('a render at zero width (hidden) invalidates the cached width so the next reveal relayouts', () => {
    const el = mount(FOUR())
    el.lastWidth = 375 // 上次可见时按 375 排过
    el.setData(FOUR()) // happy-dom 里 clientWidth = 0,等同隐藏时更新
    expect(el.lastWidth).toBe(0)
    expect((el.querySelector('.fs-ly-cols') as HTMLElement).style.getPropertyValue('--fs-ly-n')).toBe('2')
  })

  it('connectors land on box centres: fan in to a row below, otherwise drop from each box above', () => {
    const lefts = (layers: unknown[]) => [...mount(one(col(layers))).querySelectorAll('.fs-ly-link')].map((l) => [...l.querySelectorAll('i')].map((i) => (i as HTMLElement).style.left))
    const row = (k: number) => ({ row: n(k, (i) => ({ label: `b${i}` })) })
    // 普通框 → 两框 row:两条线落在两个框中心(不是 50% 那道缝)
    expect(lefts([{ label: 'top' }, row(2)])).toEqual([['calc(25% + -1.5px)', 'calc(75% + 1.5px)']])
    // 三框 row → 普通框:三条线从上层每个框中心落下
    expect(lefts([row(3), { label: 'bottom' }])[0]).toHaveLength(3)
    // row → row 个数不同:按下一层
    expect(lefts([row(2), row(3)])[0]).toHaveLength(3)
    expect(lefts([{ label: 'a' }, { label: 'b' }])).toEqual([['calc(50% + 0px)']])
  })
})

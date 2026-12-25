/** 分层结构图的唯一一份规则(layersFigureIssue)与原生 layers 块(validator / 读历史 / 流式草稿 / 文字投影)。
 *  规则与 fs-layers 的逐条等价由 desktop sketchFigures.layers.test.ts 的语料钉住(那边 Layers.valid 调的就是它)。 */
import { describe, expect, it } from 'vitest'
import { LAYERS_LIMITS, layersColumns, layersFigureIssue, layersReadableLines } from './intelligentUiLayers.js'
import { readUIDocument, readUIDraft, validateUIDocument } from './intelligentUi.js'

// 方案原型的「四种做法」样本(A.four),与 desktop sketchFigures.layers.test.ts 同一份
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
const n = <T>(k: number, f: (i: number) => T) => Array.from({ length: k }, (_, i) => f(i))
const col = (layers: unknown[] = [{ label: 'L' }], extra: Record<string, unknown> = {}) => ({ label: 'C', layers, ...extra })
const one = (c: unknown) => ({ columns: [c] })
const L = LAYERS_LIMITS

describe('layersFigureIssue', () => {
  it('accepts the four-approaches sample and every limit exactly', () => {
    expect(layersFigureIssue(FOUR())).toBeNull()
    expect(layersFigureIssue({ columns: n(L.columns.max, () => col()) })).toBeNull()
    expect(layersFigureIssue(one(col(n(L.layers.max, (i) => ({ label: `L${i}` })))))).toBeNull()
    expect(layersFigureIssue(one(col([{ row: n(L.row.max, (i) => ({ label: `b${i}` })) }])))).toBeNull()
    expect(layersFigureIssue(one(col([{ label: 'L', items: n(L.items, String) }], { notes: n(L.notes, String) })))).toBeNull()
    // 未知 tone、超 6 字的 badge、空串说明都不判非法
    expect(layersFigureIssue(one(col([{ label: 'L', tone: 'focus' }], { badge: '一个很长很长的标记', notes: [''] })))).toBeNull()
  })

  it('names the path and the limit for each one-over, so the model can fix it', () => {
    expect(layersFigureIssue({ columns: n(L.columns.max + 1, () => col()) })).toBe('columns: expected 1-6 columns')
    expect(layersFigureIssue({ columns: [] })).toBe('columns: expected 1-6 columns')
    expect(layersFigureIssue(one(col(n(L.layers.max + 1, (i) => ({ label: `L${i}` })))))).toBe('columns[0].layers: expected 1-6 layers')
    expect(layersFigureIssue({ columns: [col(), col([{ label: 'a' }, { row: [{ label: 'x' }] }])] })).toBe('columns[1].layers[1].row: expected 2-5 boxes')
    expect(layersFigureIssue(one(col([{ row: n(L.row.max + 1, (i) => ({ label: `b${i}` })) }])))).toBe('columns[0].layers[0].row: expected 2-5 boxes')
    expect(layersFigureIssue(one(col([{ label: 'L', items: n(L.items + 1, String) }])))).toBe('columns[0].layers[0].items: expected 0-6 items')
    expect(layersFigureIssue(one(col(undefined, { notes: n(L.notes + 1, String) })))).toBe('columns[0].notes: expected 0-4 notes')
    expect(layersFigureIssue(one(col([{ row: [{ label: 'a' }, { label: 'b' }], label: 'x' }])))).toBe('columns[0].layers[0]: a row layer has only row (no label, detail or items)')
    expect(layersFigureIssue(one(col([{ label: '  ' }])))).toBe('columns[0].layers[0].label: expected non-empty text')
    expect(layersFigureIssue(one(col([{ label: 'L', items: ['a', 3] }])))).toMatch(/^columns\[0\]\.layers\[0\]\.items\[1\]: /)
    expect(layersFigureIssue({ title: 1, columns: [col()] })).toBe('title: expected text')
    expect(layersFigureIssue('x')).toBe('figure: expected an object')
  })

  it('caps JSON.stringify(figure).length at the character limit', () => {
    const at = (size: number) => {
      const d = one(col([{ label: 'L', detail: '' }]))
      const base = JSON.stringify(d).length
      ;(d.columns[0].layers[0] as { detail: string }).detail = '层'.repeat(size - base)
      return d
    }
    expect(layersFigureIssue(at(L.maxChars))).toBeNull()
    expect(layersFigureIssue(at(L.maxChars + 1))).toBe(`figure: too large (${L.maxChars + 1} characters, max ${L.maxChars})`)
  })

  it('stays self-contained: its source runs alone, with no module scope', () => {
    // eslint-disable-next-line no-new-func
    const alone = new Function(`return (${layersFigureIssue.toString()})`)() as typeof layersFigureIssue
    expect(alone(FOUR())).toBeNull()
    expect(alone({ columns: [] })).toBe('columns: expected 1-6 columns')
  })
})

const doc = (blocks: unknown[]) => ({ version: 1, id: 'd', title: 'D', inputs: [], resources: [], blocks })
const block = (extra: Record<string, unknown> = {}) => {
  const { title, ...figure } = FOUR()
  return { id: 'ly', kind: 'layers', title, ...figure, ...extra }
}

describe('layers block', () => {
  it('is an unknown block kind unless the client announced intelligent-ui-layers.v1', () => {
    expect(() => validateUIDocument(doc([block()]))).toThrow(/unknown block kind "layers"/)
    expect(() => validateUIDocument(doc([block()]), { data: true, inputs: true })).toThrow(/unknown block kind "layers"/)
    const out = validateUIDocument(doc([block({ caption: '底注' })]), { layers: true })
    expect(out.blocks[0]).toMatchObject({ kind: 'layers', title: '四种做法，各自往哪一层动手', caption: '底注' })
    expect(out.blocks[0].kind === 'layers' && out.blocks[0].columns).toHaveLength(4)
  })

  // Codex 12-18 #1:桌面也报这个能力,但主页小组件同步(homeWidgetSync)不读 layers;存成小组件前就拒,不留一份发布不了的 widget.json
  it('cannot be saved as a widget', () => {
    expect(() => validateUIDocument(doc([block()]), { layers: true, widget: true })).toThrow('blocks[0]: layers figures cannot be saved as widgets')
  })

  it('reports the figure path of an invalid block', () => {
    const bad = block()
    ;(bad.columns[1].layers[0] as { row: unknown[] }).row = [{ label: 'x' }]
    expect(() => validateUIDocument(doc([bad]), { layers: true })).toThrow('blocks[0]: columns[1].layers[0].row: expected 2-5 boxes')
    expect(() => validateUIDocument(doc([block({ title: 'x'.repeat(201) })]), { layers: true })).toThrow(/blocks\[0\]\.title/)
    expect(() => validateUIDocument(doc([block({ caption: 3 })]), { layers: true })).toThrow('blocks[0]: caption: expected text')
  })

  it('keeps the checked fields only and drops a tone other than strong / warn', () => {
    const out = validateUIDocument(doc([block({ extra: 1, columns: [{ label: 'C', junk: 1, layers: [{ label: 'a', tone: 'focus', items: ['s', { label: 'o', tone: 'warn', x: 1 }] }, { row: [{ label: 'p', tone: 'strong' }, { label: 'q', tone: 'blue' }] }] }] })]), { layers: true })
    const b = out.blocks[0]
    expect(b).not.toHaveProperty('extra')
    expect(b.kind === 'layers' && b.columns).toEqual([{ label: 'C', layers: [{ label: 'a', items: ['s', { label: 'o', tone: 'warn' }] }, { row: [{ label: 'p', tone: 'strong' }, { label: 'q' }] }] }])
    expect(layersColumns(FOUR().columns)).toEqual(FOUR().columns)
  })

  it('every history reader and the streaming draft read it; documents without one parse as before', () => {
    const raw = doc([{ id: 't', kind: 'text', markdown: 'x' }, block()])
    expect(readUIDocument(raw).blocks.map(b => b.kind)).toEqual(['text', 'layers'])
    expect(readUIDocument(raw, 'actionIdentity').blocks.map(b => b.kind)).toEqual(['text', 'layers'])
    expect(readUIDraft(JSON.stringify(raw))?.blocks.map(b => b.kind)).toEqual(['text', 'layers'])
    const plain = doc([{ id: 't', kind: 'text', markdown: 'x' }, { id: 'a', kind: 'actions', items: [{ id: 'c', label: 'C', kind: 'copy', text: 'x' }] }])
    expect(JSON.stringify(readUIDocument(plain, 'actionIdentity'))).toBe(JSON.stringify(validateUIDocument(plain, { actions: true, data: true })))
  })

  it('projects to the same read-only text as the HTML card figure', () => {
    expect(layersReadableLines(FOUR().columns).slice(0, 5)).toEqual([
      '• A 源码分支',
      '↳ 插件的文件（复制了一份） — 改动和原代码混在一个文件里 — 我的改动 1 — 我的改动 2 — 我的改动 3',
      '作者出新版 → 文本合并', '一处冲突，整份跑不了', '→ 全部改动一起停',
    ])
    expect(layersReadableLines(FOUR().columns)).toContain('↳ 拓展 1 / 拓展 2 / 拓展 3')
    expect(layersReadableLines(FOUR().columns)).toContain('• B 拓展包（建议）')
  })
})

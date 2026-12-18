import { describe, expect, it } from 'vitest'
import { intelligentUiProvider, intelligentUiSection, intelligentUiV2Section } from './builtin/intelligentUi.js'
import { sketchTurnSignalFor } from './builtin/sketch.js'
import { intelligentUiLayersSection, uiLayersAnnounced } from './builtin/intelligentUiLayers.js'
import { layersFigureIssue } from '../contracts/intelligentUiLayers.js'

// 分层结构图(intelligent-ui-layers.v1)的能力门:执行时报了才收;提示与工具描述只在没有 HTML 卡的端变,缺省逐字不变。
const LAYERS = 'intelligent-ui-layers.v1'
const V1 = ['intelligent-ui.v1'], V2 = [...V1, 'intelligent-ui.v2'], DATA = [...V2, 'intelligent-ui-data.v1', 'intelligent-ui-inputs.v1']
const phone = (caps: string[]) => ({ client: 'mobile/2.14.7', clientCapabilities: caps }) as any
const desk = (caps: string[]) => ({ client: 'desktop/2.14.7', clientCapabilities: caps, execMode: 'host' }) as any
const figure = { version: 1, id: 'arch', title: 'Architecture', inputs: [], resources: [], blocks: [{ id: 'ly', kind: 'layers', title: 'Plugin layers', columns: [
  { label: 'A', layers: [{ label: 'App', tone: 'strong' }, { row: [{ label: 'X' }, { label: 'Y' }, { label: 'Z' }] }], notes: ['one'] },
  { label: 'B', badge: 'Pick', layers: [{ label: 'Host' }] },
] }] }
const call = async (doc: unknown, ctx: any) => intelligentUiProvider.tools()[0].execute({ document: JSON.stringify(doc) }, ctx) as string
const describeOf = (ctx: any): string => { const t = intelligentUiProvider.tools()[0]; return (t.definitionFor?.(ctx) ?? t.definition).function.description }

describe('layers capability gate', () => {
  it('the phone renders a layers block only when it announced the capability', async () => {
    expect(uiLayersAnnounced(phone([...DATA, LAYERS]))).toBe(true)
    expect(await call(figure, phone([...DATA, LAYERS]))).toMatch(/^Intelligent UI rendered: Architecture \(1 blocks\)/)
    expect(await call(figure, phone([...V1, LAYERS]))).toMatch(/^Intelligent UI rendered/)
    expect(await call(figure, phone(DATA))).toMatch(/unknown block kind "layers"/)
    // 报了能力的桌面也收(没教它,万一产出也画得出)
    expect(await call(figure, desk([...DATA, LAYERS]))).toMatch(/^Intelligent UI rendered/)
    const bad = { ...figure, blocks: [{ ...figure.blocks[0], columns: [{ label: 'A', layers: [{ row: [{ label: 'X' }] }] }] }] }
    expect(await call(bad, phone([...DATA, LAYERS]))).toContain('blocks[0]: columns[0].layers[0].row: expected 2-5 boxes')
  })

  it('names layered diagrams in the phone tool description for v1, v2 and v2 with data; desktop descriptions do not move', () => {
    expect(describeOf(phone([...V1, LAYERS]))).toContain('comparisons, layered diagrams or checklists')
    expect(describeOf(phone([...V2, LAYERS]))).toContain('comparisons, layered diagrams, checklists or computed cards')
    expect(describeOf(phone([...DATA, LAYERS]))).toContain('comparisons, layered diagrams, checklists, charts, timelines or computed cards')
    for (const caps of [V1, V2, DATA]) {
      expect(describeOf(phone(caps))).not.toContain('layered')
      expect(describeOf(desk([...caps, LAYERS]))).toBe(describeOf(desk(caps)))
      expect(describeOf(desk([...caps, 'widget.v1', LAYERS]))).toBe(describeOf(desk([...caps, 'widget.v1'])))
    }
  })

  it('sections: the "not available" sentence changes only with layers, and the default is the old text', () => {
    expect(intelligentUiSection({ html: false, appCards: false, layers: false })).toBe(intelligentUiSection({ html: false, appCards: false }))
    expect(intelligentUiSection({ html: true, appCards: true, layers: true })).toBe(intelligentUiSection({ html: true, appCards: true }))
    const native = intelligentUiSection({ html: false, appCards: false, layers: true })
    expect(native).not.toContain('drawn charts, diagrams and simulations are not available')
    expect(native).toContain('Markdown table or list when one would help')
    for (const data of [false, true]) {
      expect(intelligentUiV2Section(false, data, false)).toBe(intelligentUiV2Section(false, data))
      expect(intelligentUiV2Section(true, data, true)).toBe(intelligentUiV2Section(true, data))
      expect(intelligentUiV2Section(false, data, true)).toContain('other than layered structures, animated simulations and games are not available')
    }
    const section = intelligentUiLayersSection()
    expect(section).toContain('- layers: caption?:string,columns:')
    expect(section).toContain('Markdown list')
    expect(section).not.toContain('intelligent_ui_html')
    // 12-18 live 第 1 次:「拓展 1/2/3 并排」被写成框里的 items(还在 detail 里抄一遍)。段里要讲清 row 与 items 各是什么,并带一栏示例
    expect(section).toContain('side by side on one level')
    expect(section).toContain('do not repeat them in detail')
    const example = JSON.parse(section.slice(section.indexOf('{"label":"Shop"')).trim())
    expect(layersFigureIssue({ columns: [example] })).toBeNull()
    expect(example.layers.some((L: { row?: unknown[] }) => Array.isArray(L.row))).toBe(true)
  })

  it('an explicit request on the phone points layered structures at the layers block; loops and arrows stay Markdown', () => {
    for (const [computed, data] of [[false, false], [true, false], [true, true]] as const) {
      const before = sketchTurnSignalFor('画一个架构图', 'auto', true, computed, false, data)!
      const after = sketchTurnSignalFor('画一个架构图', 'auto', true, computed, false, data, true)!
      expect(before.section).toContain('drawn')
      expect(after.kind).toBe('explicit')
      expect(after.section).toContain('the layers block')
      expect(after.section).toContain('do not imitate it with native blocks')
      expect(after.section).toContain('such')
      expect(after.section).not.toContain('intelligent_ui_html')
      expect(before.section).not.toContain('layers block')
      // 有 HTML 卡的端:layers 不改任何字
      expect(sketchTurnSignalFor('画一个架构图', 'auto', true, computed, true, data, true)).toEqual(sketchTurnSignalFor('画一个架构图', 'auto', true, computed, true, data))
    }
  })
})

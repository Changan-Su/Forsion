// @vitest-environment happy-dom
// #1088 原生数据视图:真组件渲染。钉:图表、表格、读数同一份 derived;超支画成负条不藏;算不出来不画零、保留输入;
// 无数据显示空态;来源性质写在图下;滑块有精确输入框,越界的输入原样留着并提示范围,卡片值不变。
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { intelligentDocumentOf } from './intelligentUiStream'
import { IntelligentUi } from './IntelligentUi'
import type { ToolEvent } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const mount = (doc: unknown) => {
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  act(() => root.render(React.createElement(IntelligentUi, {
    event: { id: `call-${Math.random()}`, name: 'intelligent_ui', arguments: JSON.stringify({ document: JSON.stringify(doc) }), done: true, result: 'Intelligent UI rendered: x', isError: false } as unknown as ToolEvent,
    live: false,
  })))
  return { host, unmount: () => { act(() => root.unmount()); host.remove() } }
}
const budget = (income = 8000) => ({
  version: 2, id: 'budget', title: 'Monthly budget',
  inputs: [{ id: 'income', kind: 'number', label: 'Income', initial: income, min: 0, max: 50000, step: 100, control: 'slider', unit: 'CNY' }],
  derived: [{ id: 'rows', expr: "[{label:'Rent', value:3000}, {label:'Food', value:2000}, {label:'Left', value:income - 5000}]" }],
  resources: [],
  blocks: [
    { id: 'in', kind: 'controls', inputIds: ['income'] },
    { id: 'sum', kind: 'stats', items: [{ label: 'Left', value: "format(income - 5000, 'number', 0)" }] },
    { id: 'chart', kind: 'chart', chart: 'bar', data: 'rows', unit: 'CNY', basis: 'computed' },
    { id: 'table', kind: 'table', columns: ['Item', 'Amount'], rows: "each(rows, 'r', [r.label, r.value])" },
  ],
})
const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim()

describe('native data views (#1088)', () => {
  it('keeps native chart and slider data in both stored cards and interrupted drafts', () => {
    const args = JSON.stringify({ document: JSON.stringify(budget()) })
    const ev = { id: 'call', name: 'intelligent_ui', arguments: args, done: true, result: 'Rendered' } as ToolEvent
    for (const complete of [false, true]) {
      const read = intelligentDocumentOf(complete ? ev : { ...ev, arguments: args.slice(0, -3), result: undefined }, false)
      expect(read.complete).toBe(complete)
      expect(read.doc?.inputs[0]).toMatchObject({ control: 'slider', unit: 'CNY' })
      expect(read.doc?.blocks.map(b => b.kind)).toContain('chart')
    }
  })
  it('chart, its data table, the table block and the stats read one dataset', () => {
    const { host, unmount } = mount(budget())
    const bars = [...host.querySelectorAll('.iui-chart-row')].map(r => [text(r.querySelector('.iui-chart-label')), text(r.querySelector('.iui-chart-value'))])
    expect(bars).toEqual([['Rent', '3,000 CNY'], ['Food', '2,000 CNY'], ['Left', '3,000 CNY']])
    const dataRows = [...host.querySelectorAll('.iui-chart-data tbody tr')].map(r => [...r.children].map(text))
    const tableRows = [...host.querySelectorAll('[data-block-id="table"] tbody tr')].map(r => [...r.children].map(text))
    expect(dataRows).toEqual([['Rent', '3,000'], ['Food', '2,000'], ['Left', '3,000']])
    expect(tableRows.map(r => r[0])).toEqual(dataRows.map(r => r[0]))
    expect(text(host.querySelector('.iui-stats dd'))).toBe('3,000')
    expect(text(host.querySelector('.iui-chart-basis'))).toMatch(/按你的输入计算|Computed from your inputs/)
    unmount()
  })
  it('a shortfall is a negative bar, not hidden', () => {
    const { host, unmount } = mount(budget(3000))
    const left = [...host.querySelectorAll('.iui-chart-row')].find(r => text(r.querySelector('.iui-chart-label')) === 'Left')!
    expect(left.querySelector('.iui-chart-bar')!.hasAttribute('data-negative')).toBe(true)
    expect(text(left.querySelector('.iui-chart-value'))).toBe('-2,000 CNY')
    unmount()
  })
  it('figures that cannot be computed are not drawn as zero; an empty dataset shows its empty state', () => {
    const failed = mount({ ...budget(), derived: [{ id: 'rows', expr: "[{label:'A', value: income / 0}]" }] })
    expect(failed.host.querySelector('[data-block-id="chart"] .iui-chart-bar')).toBeNull()
    expect(failed.host.querySelector('[data-block-id="chart"] [role="status"]')).not.toBeNull()
    failed.unmount()
    const empty = mount({ ...budget(), derived: [{ id: 'rows', expr: '[]' }] })
    expect(text(empty.host.querySelector('[data-block-id="chart"] [role="status"]'))).toMatch(/暂无数据|No data yet/)
    empty.unmount()
  })
  it('retrieved figures name their sources; examples say so', () => {
    const doc = { ...budget(), resources: [{ id: 's', kind: 'source', url: 'https://example.com/prices', title: 'Price list' }],
      blocks: [budget().blocks[0], { id: 'c', kind: 'chart', chart: 'line', data: [{ label: 'Jan', value: 1 }, { label: 'Feb', value: 3 }], basis: 'retrieved', sourceIds: ['s'] },
        { id: 'e', kind: 'chart', chart: 'bar', data: [{ label: 'A', value: 1 }], basis: 'example' }] }
    const { host, unmount } = mount(doc)
    expect(host.querySelector('[data-block-id="c"] .iui-chart-basis a')?.getAttribute('href')).toBe('https://example.com/prices')
    expect(host.querySelector('[data-block-id="c"] .iui-chart-line[role="img"]')?.getAttribute('aria-label')).toContain('Jan: 1')
    expect(text(host.querySelector('[data-block-id="e"] .iui-chart-basis'))).toMatch(/示例数值|Illustrative values/)
    unmount()
  })
  it('the slider has an exact field; an out-of-range entry stays as typed and the card keeps its value', () => {
    const { host, unmount } = mount(budget())
    const range = host.querySelector<HTMLInputElement>('.iui-slider input[type="range"]')!
    const field = host.querySelector<HTMLInputElement>('.iui-slider-field input')!
    expect(range.value).toBe('8000')
    expect(text(host.querySelector('.iui-slider-unit'))).toBe('CNY')
    const type = (value: string) => act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      field.dispatchEvent(new FocusEvent('focus')); set.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    type('99999')
    expect(field.value).toBe('99999')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(host.querySelector('.iui-slider-error')).not.toBeNull()
    expect(text(host.querySelector('.iui-stats dd'))).toBe('3,000')
    type('9050')
    expect(field.getAttribute('aria-invalid')).toBeNull()
    expect(field.value).toBe('9100') // 吸到步进格上
    expect(text(host.querySelector('.iui-stats dd'))).toBe('4,100')
    unmount()
  })
  it('a timeline keeps its order', () => {
    const { host, unmount } = mount({ version: 1, id: 't', title: 'Plan', inputs: [], resources: [], blocks: [{ id: 'tl', kind: 'timeline', items: [{ id: 'a', label: 'Start', at: 'Week 1' }, { id: 'b', label: 'Review', at: 'Week 2', detail: 'Recap' }] }] })
    expect([...host.querySelectorAll('.iui-timeline > li')].map(li => text(li))).toEqual(['Week 1Start', 'Week 2ReviewRecap'])
    unmount()
  })
})

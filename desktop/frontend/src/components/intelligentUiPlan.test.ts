// @vitest-environment happy-dom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IntelligentUi } from './IntelligentUi'
import { PlanReady, planListKey, planOf, planText, type PlanList } from './intelligentUiPlan'
import { deriveChecklist, emptyUIState, uiStateKey, writeUIState, type UIUserState } from './intelligentUiState'
import { uiCardSignature, uiCardState } from './intelligentUiSnapshot'
import { validateUIDocument, type UIDocument } from '../../../../tangu-agent/src/contracts/intelligentUi'
import type { ToolEvent } from '../../../../tangu-agent/src/contracts/clientTypes'

const day = (n: number, items = 4) => ({ id: `day${n}`, kind: 'checklist', title: `Day ${n}`, items: Array.from({ length: items }, (_, i) => ({ id: `d${n}${i}`, label: `Read section ${n}.${i} and do the exercises` })) })
const week = (days = 7) => validateUIDocument({ version: 1, id: 'week', title: 'Review week', inputs: [], resources: [], blocks: [{ id: 'lead', kind: 'text', markdown: 'One hour a day.' }, ...Array.from({ length: days }, (_, i) => day(i + 1, i === 5 ? 3 : 4)), { id: 'go', kind: 'actions', items: [{ id: 'more', kind: 'model', label: 'Refine day 1', prompt: 'Refine day 1' }] }] })
const shopping = () => validateUIDocument({ version: 1, id: 'shop', title: 'Shopping', inputs: [], resources: [], blocks: ['a', 'b', 'c'].map(id => ({ id, kind: 'checklist', title: id, items: [{ id: `${id}1`, label: 'Flour', quantity: { value: 500, unit: 'g' } }, { id: `${id}2`, label: 'Eggs', quantity: { value: 6, unit: 'pcs' } }] })) })
const listsOf = (doc: UIDocument, state: UIUserState): PlanList[] => doc.blocks.flatMap(b => b.kind === 'checklist' ? [{ block: b, rows: deriveChecklist(b, {}, state) }] : [])
const ticked = (doc: UIDocument, keys: [string, string][]): UIUserState => {
  const s = emptyUIState()
  for (const [block, item] of keys) s.purchased[JSON.stringify([block, item, null])] = true
  void doc
  return s
}
const render = (doc: UIDocument, state?: UIUserState) => {
  const event = { id: 'call1', name: 'intelligent_ui', done: true, result: 'Intelligent UI rendered.', arguments: JSON.stringify({ document: JSON.stringify(doc) }) } as ToolEvent
  if (state) writeUIState(uiStateKey('s:m', 'call1', doc.id), state)
  return renderToStaticMarkup(createElement(IntelligentUi, { event, live: false, stateScope: 's:m' }))
}

describe('Intelligent UI plan layout (#1097 design C)', () => {
  it('is a plan with three or more one-sentence lists; focus is the first list with an unticked row', () => {
    const doc = week()
    expect(planOf(listsOf(doc, emptyUIState()))).toMatchObject({ done: 0, total: 27, focus: 'day1' })
    const s = ticked(doc, [['day1', 'd10'], ['day1', 'd11'], ['day1', 'd12'], ['day1', 'd13']])
    expect(planOf(listsOf(doc, s))).toMatchObject({ done: 4, total: 27, focus: 'day2' })
    expect(planOf(listsOf(week(2), emptyUIState()))).toBeNull()
  })
  it('leaves quantity lists alone, also with an unmeasured row', () => {
    expect(planOf(listsOf(shopping(), emptyUIState()))).toBeNull()
    const mixed = validateUIDocument({ version: 1, id: 'mixed', title: 'Shopping', inputs: [], resources: [], blocks: ['a', 'b', 'c'].map(id => ({ id, kind: 'checklist', title: id, items: [{ id: `${id}1`, label: 'Flour', quantity: { value: 500, unit: 'g' } }, { id: `${id}2`, label: 'Salt' }] })) })
    expect(planOf(listsOf(mixed, emptyUIState()))).toBeNull()
    const html = render(shopping())
    expect(html).not.toContain('iui-plan-row')
    expect(html.match(/<progress/g)).toHaveLength(3)
  })
  it('has no focus when everything is ticked', () => {
    const doc = week(3)
    const all = ticked(doc, doc.blocks.flatMap(b => b.kind === 'checklist' ? b.items.map(i => [b.id, i.id] as [string, string]) : []))
    expect(planOf(listsOf(doc, all))).toMatchObject({ done: 12, total: 12, focus: null })
    const html = render(doc, all)
    expect(html).toContain('全部完成')
    expect(html).not.toContain('data-plan="focus"')
  })
  it('draws one plan row, the focus list open, the other lists as one row each', () => {
    const html = render(week(), ticked(week(), [['day1', 'd10'], ['day1', 'd11']]))
    expect(html.match(/iui-plan-row/g)).toHaveLength(1)
    expect(html).toContain('已完成 <b>2/27</b> · 7 天')
    // One copy / clear pair for the whole plan, one progress bar.
    expect(html.match(/<progress/g)).toHaveLength(1)
    expect(html.match(/aria-label="复制清单"/g)).toBeNull()
    expect(html.match(/data-plan="focus"/g)).toHaveLength(1)
    expect(html.match(/data-plan="row"/g)).toHaveLength(6)
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(6)
    // Folded rows keep their checkboxes mounted (hidden, inert): 27 boxes either way.
    expect(html.match(/type="checkbox"/g)).toHaveLength(27)
    // Document order: the plan row sits where the first list was, the action still comes last.
    expect(html.indexOf('iui-plan-row')).toBeLessThan(html.indexOf('data-block-id="day1"'))
    expect(html.indexOf('data-block-id="day7"')).toBeLessThan(html.indexOf('data-block-id="go"'))
  })
  it('counts lists, not days, when the lists are not days', () => {
    const phases = validateUIDocument({ ...week(3), id: 'phases', blocks: week(3).blocks.map(b => b.kind === 'checklist' ? { ...b, title: `Phase ${b.id}` } : b) })
    expect(planOf(listsOf(phases, emptyUIState()))?.days).toBe(false)
    expect(render(phases)).toContain('已完成 <b>0/12</b> · 3 组')
    // The screen-reader announcement uses the same unit as the row.
    const plan = planOf(listsOf(phases, emptyUIState()))!
    expect(renderToStaticMarkup(createElement(PlanReady, { plan, lists: 3 }))).toContain('计划已更新：3 组，12 项')
    expect(planOf(listsOf(week(3), emptyUIState()))?.days).toBe(true)
  })
  it('opens a row in place from its stored display state', () => {
    const s = ticked(week(), [])
    s.expanded[planListKey('day3')] = true
    const html = render(week(), s)
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1)
    expect(html).toMatch(/data-block-id="day3"[^>]*data-plan="row"><div class="iui-checklist" data-mode="row" data-open=""/)
  })
  it('keeps which lists are open out of what the model sees', () => {
    const doc = week(), s = ticked(doc, [['day1', 'd10']])
    const before = uiCardSignature(uiCardState(doc, s, 'zh'))
    const opened = { ...s, expanded: { ...s.expanded, [planListKey('day4')]: true, [planListKey('day5')]: true } }
    expect(uiCardSignature(uiCardState(doc, opened, 'zh'))).toBe(before)
    expect(uiCardState(doc, opened, 'zh')).toEqual(uiCardState(doc, s, 'zh'))
  })
  it('copies the whole plan with every list and its ticks', () => {
    const doc = week(3), lists = listsOf(doc, ticked(doc, [['day2', 'd20']]))
    const text = planText(lists, planOf(lists)!)
    expect(text.split('\n\n')).toHaveLength(3)
    expect(text).toContain('Day 2\n☑ Read section 2.0')
  })
})

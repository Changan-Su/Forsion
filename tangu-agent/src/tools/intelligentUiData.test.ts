import { describe, expect, it } from 'vitest'
import { intelligentUiProvider, intelligentUiV2Section, missingQuoteAfter } from './builtin/intelligentUi.js'
import { sketchTurnSignalFor } from './builtin/sketch.js'
import { intelligentUiDataSection, uiDataAnnounced, uiDataReadout } from './builtin/intelligentUiData.js'
import { readUIDocument, readUIDraft, validateUIDocument } from '../shared/intelligentUi.js'
import { compileExpr, documentEnv, evaluate, uiChartRows, uiDocumentIssues } from '../shared/intelligentUiExpr.js'

// #1088 原生图表 / 时间线 / 滑块:能力门、同源数据、来源性质、精确输入的边界。
const caps = ['intelligent-ui.v1', 'intelligent-ui.v2']
const data = { client: 'desktop/2.14.9', clientCapabilities: [...caps, 'intelligent-ui-data.v1'] } as any
const plain = { client: 'desktop/2.14.9', clientCapabilities: caps } as any
const budget = {
  version: 2, id: 'budget', title: 'Monthly budget',
  inputs: [{ id: 'income', kind: 'number', label: 'Income', initial: 8000, min: 0, max: 50000, step: 100, control: 'slider', unit: 'CNY' },
    { id: 'rent', kind: 'number', label: 'Rent', initial: 3000, min: 0, max: 20000, step: 100, control: 'slider', unit: 'CNY' }],
  derived: [{ id: 'rows', expr: "[{label:'Rent', value:rent}, {label:'Food', value:2000}, {label:'Left', value:income - rent - 2000}]" }],
  resources: [],
  blocks: [
    { id: 'in', kind: 'controls', inputIds: ['income', 'rent'] },
    { id: 'sum', kind: 'stats', items: [{ label: 'Left', value: "format(income - rent - 2000, 'number', 0)" }] },
    { id: 'chart', kind: 'chart', chart: 'bar', data: 'rows', unit: 'CNY', basis: 'computed' },
    { id: 'table', kind: 'table', columns: ['Item', 'Amount'], rows: "each(rows, 'r', [r.label, r.value])" },
  ],
}
const call = async (doc: unknown, ctx: any) => intelligentUiProvider.tools()[0].execute({ document: JSON.stringify(doc) }, ctx) as string

describe('native data views (#1088)', () => {
  it('render only for clients that announce intelligent-ui-data.v1', async () => {
    expect(uiDataAnnounced(data)).toBe(true)
    expect(await call(budget, data)).toMatch(/^Intelligent UI rendered: Monthly budget/)
    expect(await call(budget, plain)).toMatch(/unknown block kind "chart"/)
    // v1 客户端:只报 data 不报 v2 也不收图表(图表读 derived)
    expect(await call(budget, { ...data, clientCapabilities: ['intelligent-ui.v1', 'intelligent-ui-data.v1'] })).toMatch(/^Error/)
  })
  it('the tool description moves charts from HTML cards to native only for those clients', () => {
    const describe = (ctx: any) => { const t = intelligentUiProvider.tools()[0]; return (t.definitionFor?.(ctx) ?? t.definition).function.description }
    expect(describe(data)).toContain('charts, timelines or computed cards')
    expect(describe(data)).not.toContain('intelligent_ui_html for charts')
    expect(describe(plain)).toContain('Use intelligent_ui_html for charts')
    expect(describe({ ...data, client: 'mobile/2.14.9' })).not.toContain('intelligent_ui_html')
  })
  it('the section lists the catalogued data components and stays out of plain prose answers', () => {
    const s = intelligentUiDataSection(true)
    for (const k of ['- chart:', '- timeline:', 'control:"slider"', 'basis', 'Never invent figures']) expect(s).toContain(k)
    expect(s).toMatch(/definition, translation, explanation/)
    expect(intelligentUiDataSection(false)).not.toContain('intelligent_ui_html')
  })
  it('without data the validator reads a chart exactly as before (v1 error list, no v2 upgrade)', () => {
    const v1 = { version: 1, id: 'a', title: 'A', inputs: [], resources: [], blocks: [{ id: 'c', kind: 'chart', chart: 'bar', data: [], basis: 'example' }] }
    expect(() => validateUIDocument(v1, { maxVersion: 2 })).toThrow('unknown block kind "chart" — use text, controls, gallery, sources, comparison, checklist, disclosure, actions, app-card')
  })
  it('data clients are not told charts are HTML-only or unavailable', () => {
    expect(intelligentUiV2Section(false, true)).not.toMatch(/Charts/)
    expect(intelligentUiV2Section(true, true)).toContain('Keep intelligent_ui_html for diagrams')
    expect(intelligentUiV2Section(false)).toBe(intelligentUiV2Section(false, false))
    const ask = '帮我画个图表看看这几个月的开销'
    expect(sketchTurnSignalFor(ask, 'auto', true, true, false, true)?.section).toContain('bar and line charts')
    expect(sketchTurnSignalFor(ask, 'auto', true, true, false, false)?.section).toContain('cannot draw charts')
    // Desktop (HTML cards too): the per-turn note no longer sends charts of figures to HTML for data clients (live 12-11).
    const curve = '每月存 2000、年化 3%，画一下 10 年里累计金额怎么涨，我想调每月存多少'
    expect(sketchTurnSignalFor(curve, 'auto', true, true, true, true)?.section).toContain('intelligent_ui for useful native interactions and for bar or line charts')
    expect(sketchTurnSignalFor(curve, 'auto', true, true, true, false)?.section).toContain('intelligent_ui_html for charts, diagrams or simulations')
  })
  it('basis and sources: retrieved figures must name their sources', () => {
    const doc = (chart: Record<string, unknown>, resources: unknown[] = []) => ({ ...budget, resources, blocks: [budget.blocks[0], { id: 'c', kind: 'chart', chart: 'bar', data: [{ label: 'A', value: 1 }], ...chart }] })
    expect(() => validateUIDocument(doc({ basis: 'retrieved' }), { data: true })).toThrow(/sources it came from/)
    expect(() => validateUIDocument(doc({ basis: 'guess' }), { data: true })).toThrow(/basis/)
    expect(validateUIDocument(doc({ basis: 'retrieved', sourceIds: ['s'] }, [{ id: 's', kind: 'source', url: 'https://example.com/x', title: 'X' }]), { data: true }).blocks[1]).toMatchObject({ basis: 'retrieved', sourceIds: ['s'] })
    expect(() => validateUIDocument(doc({ basis: 'example', chart: 'pie' }), { data: true })).toThrow(/"bar" or "line"/)
  })
  it('slider inputs: control, unit and a negative min only with data', () => {
    const t = { ...budget, inputs: [{ ...budget.inputs[0], min: -500, initial: 0 }, budget.inputs[1]] }
    expect(validateUIDocument(t, { data: true }).inputs[0]).toMatchObject({ control: 'slider', unit: 'CNY', min: -500 })
    expect(() => validateUIDocument(t)).toThrow(/min/)
    // 老客户端读同一份不带负数的:控件属性被略过,照旧是步进器
    expect(validateUIDocument({ ...budget, blocks: [budget.blocks[0]] }).inputs[0]).not.toHaveProperty('control')
  })
  it('chart rows: objects or pairs; a missing figure fails instead of drawing zero', () => {
    expect(uiChartRows([{ label: 'A', value: 1 }, ['B', -2]])).toEqual([{ label: 'A', value: 1 }, { label: 'B', value: -2 }])
    expect(() => uiChartRows([{ label: 'A', value: null }])).toThrow(/no number value/)
    expect(() => uiChartRows([{ value: 1 }])).toThrow(/no label/)
    expect(() => uiChartRows('x')).toThrow(/list/)
  })
  it('a chart whose data fails at the initial values is reported to the model', () => {
    const bad = { ...budget, blocks: [budget.blocks[0], { id: 'c', kind: 'chart', chart: 'line', data: "[{label:'A', value: income / 0}]", basis: 'computed' }] }
    expect(uiDocumentIssues(validateUIDocument(bad, { data: true }))[0]).toMatch(/^c\.data: /)
  })
  it('timeline items keep order and need unique ids', () => {
    const tl = (items: unknown[]) => ({ version: 1, id: 't', title: 'Plan', inputs: [], resources: [], blocks: [{ id: 'tl', kind: 'timeline', items }] })
    expect(validateUIDocument(tl([{ id: 'a', label: 'Start', at: 'Week 1' }, { id: 'b', label: 'Review', at: 'Week 2', detail: 'Recap' }]), { maxVersion: 1, data: true }).blocks[0]).toMatchObject({ kind: 'timeline' })
    expect(() => validateUIDocument(tl([{ id: 'a', label: 'x', at: '1' }, { id: 'a', label: 'y', at: '2' }]), { data: true })).toThrow(/duplicate/)
    expect(() => validateUIDocument(tl([{ id: 'a', label: 'x', at: '1' }]), { maxVersion: 1 })).toThrow(/unknown block kind "timeline"/)
  })

  it('renderers still read saved cards the old reader drew (review fix)', () => {
    // A saved card from before #1088: the old reader ignored an unknown control, the data reader rejects it.
    const legacy = { ...budget, version: 1, inputs: budget.inputs.map((i) => ({ ...i, control: 'stepper', unit: undefined })), blocks: budget.blocks.filter((b) => b.kind !== 'chart') }
    expect(() => validateUIDocument(legacy, { data: true })).toThrow(/control/)
    expect(readUIDocument(legacy).inputs?.[0]).toMatchObject({ id: 'income', initial: 8000 })
    expect(readUIDraft(JSON.stringify(legacy))?.title).toBe('Monthly budget')
    expect(readUIDocument(budget).blocks.find((b) => b.kind === 'chart')).toBeTruthy()
    expect(() => readUIDocument({ ...budget, blocks: budget.blocks.map((b) => b.kind === 'chart' ? { ...b, chart: 'pie' } : b) })).toThrow(/chart/)
  })
})

// #1213:模型自己写的式子算错数(多乘 12、range 多一年、漏利息)。引擎给 fv(),并在工具结果里回报初值下的首末行。
const savings = (rows: string) => ({
  version: 2, id: 'save', title: 'Savings',
  inputs: [{ id: 'm', kind: 'number', label: 'Monthly', initial: 2000, min: 0, max: 20000, step: 100, control: 'slider', unit: 'CNY' },
    { id: 'rate', kind: 'number', label: 'Rate %', initial: 3, min: 0, max: 10, step: 0.1, control: 'slider' }],
  derived: [{ id: 'rows', expr: rows }], resources: [],
  blocks: [{ id: 'in', kind: 'controls', inputIds: ['m', 'rate'] },
    { id: 'sum', kind: 'stats', items: [{ label: 'Year 10', value: "{{format(rows[count(rows) - 1].value, 'number', 0)}} CNY" }] },
    { id: 'line', kind: 'chart', chart: 'line', data: 'rows', unit: 'CNY', basis: 'computed' }],
})
describe('computed values the model can check (#1213)', () => {
  const run = (src: string) => evaluate(compileExpr(src, { inputs: new Set(), names: new Set() }), documentEnv({ inputs: [], derived: [] }, {}, new Map(), 'en'))
  it('fv is the balance after level deposits, and plain deposits at rate 0', () => {
    expect(run('fv(0.03 / 12, 120, 2000)') as number).toBeCloseTo(279_482.7, 0)
    expect(run('fv(0, 12, 100)')).toBe(1200)
    expect(run('fv(0.01, 0, 100)')).toBe(0)
    expect(() => run('fv(0.01, -1, 100)')).toThrow(/periods/)
    expect(run('fv(1e-16, 12, 100)') as number).toBeCloseTo(1200, 6)
  })
  it('a data client sees each chart\'s first and last row and the stats at the initial inputs', async () => {
    const right = savings("each(range(1, 10), 'y', {label: y + '', value: fv(rate / 100 / 12, 12 * y, m)})")
    const out = await call(right, data)
    expect(out).toMatch(/^Intelligent UI rendered: Savings \(3 blocks\)\.\nAt the initial inputs the card shows:/)
    expect(out).toContain('- chart line: 10 rows; first "1" = 24,332.77; last "10" = 279,482.84')
    expect(out).toContain('- Year 10: 279,483 CNY')
    // 归档里的三种错:readout 把它们摆到模型眼前
    const extra12 = uiDataReadout(validateUIDocument(savings("each(range(1, 10), 'y', {label: y + '', value: m * 12 * (pow(1 + rate / 100 / 12, 12 * y) - 1) / (rate / 100 / 12)})"), { data: true }))
    expect(extra12[1]).toContain('last "10" = 3,353,79')
    const offByOne = uiDataReadout(validateUIDocument(savings("each(range(0, 10), 'y', {label: y + 1 + '', value: fv(rate / 100 / 12, 12 * (y + 1), m)})"), { data: true }))
    expect(offByOne[1]).toMatch(/^chart line: 11 rows; first "1" = .*; last "11" = /)
    // 初值下被条件藏起来的图不报,也不占名额
    const hidden = validateUIDocument({ ...right, blocks: [...right.blocks.slice(0, 2), ...[1, 2, 3, 4].map((k) => ({ id: `h${k}`, kind: 'chart', chart: 'bar', data: 'rows', basis: 'computed', when: { expr: 'false' } })), right.blocks[2]] }, { data: true })
    expect(uiDataReadout(hidden).filter((l) => l.startsWith('chart'))).toEqual([expect.stringMatching(/^chart line: 10 rows/)])
    const noInterest = uiDataReadout(validateUIDocument(savings("each(range(1, 10), 'y', {label: y + '', value: m * 12 * y})"), { data: true }))
    expect(noInterest[1]).toContain('last "10" = 240,000')
  })
  it('clients without the data capability get the result unchanged', async () => {
    const plainV2 = { ...budget, blocks: budget.blocks.filter((b) => b.kind !== 'chart') }
    expect(await call(plainV2, plain)).toBe('Intelligent UI rendered: Monthly budget (3 blocks).')
    expect(await call(plainV2, data)).toBe('Intelligent UI rendered: Monthly budget (3 blocks).\nAt the initial inputs the card shows:\n- Left: 3,000\nNumbers are formatted in English here. Check them against the user\'s numbers. If one is wrong, call intelligent_ui again with the whole corrected document; otherwise do not repeat them.')
  })
  it('names the expression that lost its closing double quote (live 223238, twice in a row)', async () => {
    const good = JSON.stringify({ ...budget, blocks: budget.blocks.map((b) => b.kind === 'stats' ? { ...b, items: [{ label: 'Left', value: "format(income - rent, 'number', 0) + ' CNY'" }, { label: 'Rent', value: "format(rent, 'number', 0)" }] } : b) })
    const broken = good.replace(`+ ' CNY'"}`, `+ ' CNY'}`)
    expect(broken).not.toBe(good)
    const out = await intelligentUiProvider.tools()[0].execute({ document: broken }, data) as string
    expect(out).toContain(`The expression ending "e - rent, 'number', 0) + ' CNY'" is missing its closing double quote: put " right after that last single quote.`)
    // 别的 JSON 错不乱指:没有可补的单引号就返回 -1
    expect(missingQuoteAfter('{"a":1,,}', 7)).toBe(-1)
    // 真正缺的是逗号时不冒称漏引号(Codex 12-11)
    const comma = '{"state":["ready\', " 123]}'
    expect(missingQuoteAfter(comma, (() => { try { JSON.parse(comma) } catch (e) { return Number(/position (\\d+)/.exec(String(e))?.[1]) } return -1 })())).toBe(-1)
    // 同样的漏引号出现两处,也点名第一处
    const twice = good.replace(`+ ' CNY'"}`, `+ ' CNY'}`).replace(`"format(rent, 'number', 0)"`, `"format(rent, 'number', 0) + ' CNY'`)
    expect(await intelligentUiProvider.tools()[0].execute({ document: twice }, data)).toContain('is missing its closing double quote')
    // 表达式里本来就有的 '…'} 不被当成漏引号(补了也解析不过去)
    const legit = JSON.stringify({ x: "[{label:'a'}]" }).replace('}]"}', '}]"},')
    expect(missingQuoteAfter(legit, legit.length - 1)).toBe(-1)
  })
  it('the data section gives fv and moves units out of the expression', () => {
    const text = intelligentUiDataSection(true)
    expect(text).toContain("fv(r / 12, 12 * y, m)")
    expect(text).toContain(`"value":"{{format(left, 'number', 0)}} 元"`)
    expect(text).not.toContain('pow(1 + r/12')
  })
})

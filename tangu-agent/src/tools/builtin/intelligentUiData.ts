import type { ToolContext } from '../toolTypes.js'
import { UI_CATALOG, UI_DATA_CAPABILITY } from '../../contracts/intelligentUiCatalog.js'
import type { UIDocument } from '../../contracts/intelligentUi.js'
import { documentEnv, formatUINumber, truthy, uiChartRows } from '../../contracts/intelligentUiExpr.js'

/** 原生图表 / 时间线 / 滑块(#1088 IUI-04)。能力名照 runs.ts CLIENT_CAP_RE 只有一个点。只报给画得了它们的客户端:
 *  没报的客户端提示与改造前逐字相同,validator 也照旧拒这几种块。 */
export function uiDataAnnounced(ctx: Pick<ToolContext, 'clientCapabilities'>): boolean {
  return !!ctx.clientCapabilities?.includes(UI_DATA_CAPABILITY)
}

const clipText = (x: string, n: number): string => x.length > n ? `${x.slice(0, n - 1)}…` : x
const shownNumber = (x: number): string => formatUINumber(x, 'number', undefined, 'en')
/** What the card shows at the initial inputs, for the tool result of a data client (#1213): each chart's
 *  row count with its first and last row, and each stats value. The model writes the expressions but never
 *  sees what they compute; with these it can catch a wrong formula (an extra *12, a missing interest term,
 *  one year too many) and call again. Values that fail are left out here: uiDocumentIssues reports them.
 *  At most 4 charts and 8 stats values, so the result stays a few hundred characters. */
export function uiDataReadout(doc: UIDocument): string[] {
  if (doc.version !== 2) return []
  const env = documentEnv(doc, Object.fromEntries(doc.inputs.map(i => [i.id, i.initial])), new Map((doc.state || []).map(s => [s.id, s.initial])), 'en')
  const out: string[] = []
  let charts = 0, stats = 0
  const initial = Object.fromEntries(doc.inputs.map(i => [i.id, i.initial]))
  // Only what the card shows at the initial inputs (same rule as the renderer and uiDocumentIssues).
  const shown = (when: UIDocument['blocks'][number]['when']): boolean => {
    if (!when) return true
    if (!('expr' in when)) return initial[when.input] === when.equals
    const c = env.cell(when.expr)
    return c.ok && truthy(c.value)
  }
  for (const b of doc.blocks) {
    if (!shown(b.when)) continue
    if (b.kind === 'chart' && charts < 4) {
      charts++
      try {
        let rows: { label: string; value: number }[]
        if (typeof b.data === 'string') { const c = env.cell(b.data); if (!c.ok) continue; rows = uiChartRows(c.value) } else rows = b.data
        const row = (r: { label: string; value: number }): string => `${JSON.stringify(clipText(r.label, 40))} = ${shownNumber(r.value)}`
        out.push(`chart ${b.id}: ${rows.length} row${rows.length === 1 ? '' : 's'}${rows.length ? `; first ${row(rows[0])}` : ''}${rows.length > 1 ? `; last ${row(rows[rows.length - 1])}` : ''}`)
      } catch { /* reported by uiDocumentIssues */ }
    }
    if (b.kind === 'stats') for (const item of b.items) {
      if (stats >= 8) break
      stats++
      const text = env.text(item.value)
      if (text !== '—') out.push(`${clipText(item.label, 40)}: ${clipText(text, 60)}`)
    }
  }
  return out
}
/** The readout as it follows "Intelligent UI rendered" in the tool result; empty when there is nothing to show. */
export function uiDataReadoutText(doc: UIDocument): string {
  const lines = uiDataReadout(doc)
  return lines.length ? `\nAt the initial inputs the card shows:\n- ${lines.join('\n- ')}\nNumbers are formatted in English here. Check them against the user's numbers. If one is wrong, call intelligent_ui again with the whole corrected document; otherwise do not repeat them.` : ''
}

/** 段里的组件行从目录读(#1087):contract + 用在哪 + 不用在哪,同一份也是 validator 认的种类与渲染端的测试来源。
 *  只在 computed(v2)开着时推:chart 读 derived。 */
export function intelligentUiDataSection(html: boolean): string {
  const entries = UI_CATALOG.filter(e => e.gate.capability === UI_DATA_CAPABILITY)
  return `## Data views in intelligent_ui
This client also draws native charts and timelines, and number inputs with a slider, inside intelligent_ui
documents. They recompute locally as the user moves an input, with no extra model request.${html ? `
For a bar or line chart of figures, use these instead of intelligent_ui_html; keep HTML cards for
diagrams, custom simulations and games.` : ''}
Use them only when seeing the figures helps the task. A definition, translation, explanation or a
single number stays prose; a static set of figures the user does not tune is usually a Markdown table.
${entries.map(e => `- ${e.kind}: ${e.contract}.
  Use for: ${e.use} Not for: ${e.avoid}`).join('\n')}
Number inputs may add control:"slider" (a slider plus an exact-number field) and unit:string; min may
be negative when the quantity can be.
One dataset: put the rows in one derived value (say rows) and set the chart's data to its name
("data":"rows"), never an inline expression. Add a table whose rows read it (each(rows, 'r', [r.label,
r.value]), never rows written out one by one) and compute stats from the same derived values, so every value drawn can be checked in the
table. Do not repeat those numbers in prose.
basis says where the values come from and is shown under the chart: computed (from the user's inputs),
input (typed by the user), retrieved (from a tool result or page: list them in sourceIds), example
(illustrative, not real data). Never invent figures; leave a missing value out instead of guessing it.
Budget or comparison: number inputs (slider) in controls, derived rows, a stats block (total,
remaining), a bar chart of the rows, then a table of the same rows. A shortfall is shown as a
negative remaining value, never hidden. Write a unit outside the expression, as text with a slot:
"value":"{{format(left, 'number', 0)}} 元", not "format(left, 'number', 0) + ' 元'".
Growth over time (savings, loans): number inputs (slider) for the amounts and rate, one derived list
with one point per year (at most 50 rows), a line chart with data "rows", then a table of the same rows.
range(a, b) includes both a and b, so years 1 to 10 is range(1, 10). fv(ratePerPeriod, periods, deposit)
is the balance after level deposits with interest. Saving m a month at annual rate r (0.03 for 3%):
each(range(1, years), 'y', {label: y + '', value: fv(r / 12, 12 * y, m)})
The tool result lists each chart's first and last row at the initial inputs; check them against the
user's numbers.`
}

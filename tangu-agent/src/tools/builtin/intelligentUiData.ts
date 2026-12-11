import type { ToolContext } from '../toolTypes.js'
import { UI_CATALOG, UI_DATA_CAPABILITY } from '../../contracts/intelligentUiCatalog.js'

/** 原生图表 / 时间线 / 滑块(#1088 IUI-04)。能力名照 runs.ts CLIENT_CAP_RE 只有一个点。只报给画得了它们的客户端:
 *  没报的客户端提示与改造前逐字相同,validator 也照旧拒这几种块。 */
export function uiDataAnnounced(ctx: Pick<ToolContext, 'clientCapabilities'>): boolean {
  return !!ctx.clientCapabilities?.includes(UI_DATA_CAPABILITY)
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
negative remaining value, never hidden.
Growth over time (savings, loans): number inputs (slider) for the amounts and rate, one derived list
with one point per year (at most 50 rows), a line chart with data "rows", then a table of the same rows.
range(a, b) includes both a and b, so years 1 to 10 is range(1, 10), not range(0, 10). Saving m a month at
annual rate r, write the rows as
each(range(1, years), 'y', {label: y + '', value: m * (pow(1 + r/12, 12*y) - 1) / (r/12)}):
no extra *12, and keep the interest. Check the last point against this before you call the tool.`
}

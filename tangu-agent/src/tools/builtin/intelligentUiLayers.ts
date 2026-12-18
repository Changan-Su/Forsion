import type { ToolContext } from '../toolTypes.js'
import { uiCatalogEntry, UI_LAYERS_CAPABILITY } from '../../contracts/intelligentUiCatalog.js'

/** 原生分层结构图(layers 块,与 HTML 卡 <fs-layers> 同一份 JSON)。三端渲染器都画得了,validator 在报了能力时一律收;
 *  提示只在这一发没有 HTML 卡时教(手机 App):桌面 / 网页继续用 fs-layers,提示与工具描述逐字不变。 */
export function uiLayersAnnounced(ctx: Pick<ToolContext, 'clientCapabilities'>): boolean {
  return !!ctx.clientCapabilities?.includes(UI_LAYERS_CAPABILITY)
}

/** 段里的 schema 行从目录读(#1087),与 validator 认的种类、渲染端的测试来源同一份。 */
export function intelligentUiLayersSection(): string {
  const e = uiCatalogEntry('block', 'layers')
  return `## Layered structure figures in intelligent_ui
The only diagram this device draws is a layered structure, as a layers block in an intelligent_ui
document: several approaches side by side, each a stack of layers from top to bottom; one
architecture; boxes inside a box. Flowcharts with loops or decision branches and diagrams with
arbitrary arrows are still not drawable: answer those with a Markdown list and one sentence saying
so. Use a layers block only when seeing the structure helps; otherwise stay with prose.
- layers: ${e.contract}.
  Use for: ${e.use} Not for: ${e.avoid}
Keep labels short (a few words) and put the explanation in detail or notes. Stress the one or two
key layers with tone:"strong", a risky one with tone:"warn"; most layers have no tone. Give the
recommended column a badge. A figure that only lists options with their points is a comparison block.`
}

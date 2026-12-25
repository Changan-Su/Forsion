/**
 * 本端渲染器真能画的界面能力(#1085):startRun 随 client_capabilities 上报,引擎按它决定给模型哪些卡片工具与提示段。
 * 只报这一端实际渲染得了的 —— 报多了,模型会产出这一端画不出的东西。
 *
 * - 原生文档 intelligent-ui.v1 / v2:三端共用同一份 IntelligentUi 组件(手机经 activateTangu 注册同一个渲染件),手机 App 也报。
 *   报了 v1 也意味着本端会随续问带卡片状态 ui_state(#1086 03a),引擎只在报了 v1 时收。
 * - 随包可视化库 intelligent-ui-libs.v1:只给 HTML 卡用;手机 App 不跑模型 HTML(Capacitor 原生桥对子 iframe 可见,
 *   见 SketchCard 的 isCapacitorNative 与引擎 sketch.ts 头注),不报。HTML 卡本身由引擎按 client 标签(desktop|web)放行。
 * - HTML 卡渲染回执 intelligent-ui-receipts.v1(#1089):与随包库同一道边界 —— 只有跑 HTML 卡的端(桌面 / 网页)才回报卡画没画成
 *   (SketchCard → components/sketchReceipts → POST /inquiries/rr_<callId>)。报了它,引擎才登记回执、在收尾前有界地等一下。
 * - 小组件 widget.v1:只在桌面(网页端的引擎在云端、没有 agents/ 文件夹,手机不画卡片区 / 仪表盘 / 主页里的小组件)。
 * - 分层结构图 intelligent-ui-layers.v1:三端原生渲染器都画得了(IntelligentUiLayers),三端都报;引擎只在没有 HTML 卡的那发(手机)教它。
 *   **必须排在整份 client_capabilities 的最后**:老引擎先截前 16 项再校验,桌面本地正好约 16 项,排在中间会挤掉 intelligent-ui-form.v1。
 * - 应用卡目录 ui_cards:手机先不送 —— 数据读取与导航要按卡片分别验收(#1085「不直接全量放开」),
 *   不送目录引擎就不给 list_intelligent_cards、提示里也不教 app-card。
 */
import type { ClientPlatform } from './platform'
import { UI_LAYERS_CAPABILITY } from '../../../../tangu-agent/src/contracts/intelligentUiCatalog'

/** #1088 三端共用 IntelligentUi，均支持原生图表、时间线、滑块、多选和短表单。 */
export const NATIVE_UI_CAPABILITIES = ['intelligent-ui.v1', 'intelligent-ui.v2', 'intelligent-ui-data.v1', 'intelligent-ui-inputs.v1'] as const
/** #1087 三端都支持原生文档与续问状态。形式选择仍按各端实际可用的工具做，手机不开 HTML。 */
export const ANSWER_FORM_CAPABILITY = 'intelligent-ui-form.v1'
export const IUI_LIBS_CAPABILITY = 'intelligent-ui-libs.v1'
export const IUI_RECEIPTS_CAPABILITY = 'intelligent-ui-receipts.v1'
export const WIDGET_CAPABILITY = 'widget.v1'
/** 卡片的 compose / todo.add 动作。网页和手机仅在当前云端确认支持 todo.add 后上报。 */
export const INTELLIGENT_UI_ACTIONS_CAPABILITY = 'intelligent-ui-actions.v1'
/** 见头注:列表最后一项(agentRunService 也把界面能力整段放在最后)。 */
export const IUI_LAYERS_CAPABILITY = UI_LAYERS_CAPABILITY

export function uiRendererCapabilities(platform: ClientPlatform, cloudTodos = false): string[] {
  return [
    ...NATIVE_UI_CAPABILITIES,
    ...(platform !== 'mobile' ? [IUI_LIBS_CAPABILITY, IUI_RECEIPTS_CAPABILITY] : []),
    ...(platform === 'desktop' ? [WIDGET_CAPABILITY] : []),
    ...(platform === 'desktop' || cloudTodos ? [INTELLIGENT_UI_ACTIONS_CAPABILITY] : []),
    ANSWER_FORM_CAPABILITY,
    IUI_LAYERS_CAPABILITY,
  ]
}

/** 应用卡目录(ui_cards)要不要随 run 送;见头注。 */
export function sendsAppCardCatalog(platform: ClientPlatform): boolean {
  return platform !== 'mobile'
}

export type FloatingPanelBuiltin = 'settings' | 'market' | 'achievements' | 'feedback' | 'btw'

export interface FloatingPanelViewTarget {
  type: string
  params?: Record<string, unknown>
}

/** Cross-window payload for the sixth panel surface. Only serializable data crosses IPC. */
export interface FloatingPanelOpenOptions {
  /** Stable identity. Opening the same id focuses and retargets the existing window. */
  id: string
  title: string
  builtin?: FloatingPanelBuiltin
  view?: FloatingPanelViewTarget
  params?: Record<string, unknown>
  /** 会话级面板(旁聊 btw):只在主窗当前会话 = 这条时显示,切走隐藏、切回再现(隐藏不销毁,面板内状态还在)。
   *  主进程在主窗上报当前会话(window:miniSession)时同步显隐;缺省 = 普通面板,不随会话变。 */
  sessionId?: string
  /** 盖在别的应用的普通窗口上(workspace.open 的 `{ float: 'desktop', pin: true }`,2.13.8+)。缺省不置顶 —— 桌面 ≠ 置顶。 */
  pin?: boolean
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
}

const BUILTINS = new Set<FloatingPanelBuiltin>(['settings', 'market', 'achievements', 'feedback', 'btw'])
/** 缺省几何 [宽, 高, 最小宽, 最小高]:反馈与旁聊是窄面板,其余是整页工具。 */
const DEFAULT_SIZE: Partial<Record<FloatingPanelBuiltin, [number, number, number, number]>> = {
  feedback: [660, 546, 440, 460],
  btw: [480, 580, 380, 400],
}
const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' ? value.trim().slice(0, max) || undefined : undefined
const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const size = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(max, Math.max(min, value))) : fallback

export function normalizeFloatingPanelOpenOptions(raw: unknown): FloatingPanelOpenOptions | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  const id = text(value.id, 256)
  const title = text(value.title, 256)
  const builtin = BUILTINS.has(value.builtin as FloatingPanelBuiltin) ? value.builtin as FloatingPanelBuiltin : undefined
  const rawView = object(value.view)
  const viewType = text(rawView?.type, 256)
  const view = viewType ? { type: viewType, params: object(rawView?.params) } : undefined
  if (!id || !title || Number(!!builtin) + Number(!!view) !== 1) return undefined
  const [w, h, minW, minH] = (builtin && DEFAULT_SIZE[builtin]) || [1040, 720, 720, 520]
  const width = size(value.width, w, 480, 1800)
  const height = size(value.height, h, 360, 1200)
  const sessionId = text(value.sessionId, 256)
  return {
    id, title, builtin, view, params: object(value.params), ...(sessionId ? { sessionId } : {}), ...(value.pin === true ? { pin: true } : {}), width, height,
    minWidth: size(value.minWidth, minW, 360, width),
    minHeight: size(value.minHeight, minH, 280, height),
  }
}

/** 卫星窗(设置 / 反馈等浮窗)请主窗代办的动作:每个窗口一份 store,作用在工作台上的事必须由主窗自己做。
 *  带载荷的:space-removed = 已从磁盘删掉的 Space id(主窗撤注册 / ribbon);chat-draft = 预填进主窗聊天输入框的草稿
 *  (覆盖当前草稿);chat-quote = 挂成主窗聊天输入框的引用(不动草稿,旁聊把回答带回主对话用)。skills-changed / agents-changed / extensions-changed 广播给所有窗口;extensions-changed = JSON `{type, ids}`
 *  (市场 / 设置浮窗装卸了插件 · Space · 主题,各窗按 id 自己重载);open-agent = 要打开的 Agent slug;open-link = 插件浮窗里点的 forsion:// 链接,深链只在主窗落地,解析和白名单都在主窗;
 *  open-plugin = JSON `{id, settings?}`,切到插件自己的 Space / 开它的设置页(插件沙箱「在我的 Forsion 打开」,11-28)。
 *  设置 › 记忆(12-05):open-me = 「我」资料页的画像;open-agent-memory = 默认 Agent 的「成长 › 记忆」;open-project-memory = 那个项目路径的详情 › 设置。
 *  addon-rebase = JSON `{op, addonId?, jobId?}`,设置里「让 Tangu 适配」那一行的动作交主窗做(作业在主窗编排;op = open 才把主窗抢到前面)。
 *  open-agent-solo = Agent slug:Agent 资料浮动面板里点「发消息」,主窗开和它的私聊(12-18)。
 *  reveal-in-tree = 库内相对路径:商店浮窗里放好内容拓展后「在文件树里看看」,主窗切到有笔记树的 Space 并定位(C7)。
 *  open-automation-market = JSON `{itemId, version, rev?, ruleId?}`:商店浮窗里「添加到自动化」,主窗自己重读条目、要只读草稿、开构建器(第 3 步)。 */
export type MainAction = 'onboarding' | 'dev-commands' | 'test-notification' | 'reset-layout' | 'achievement-toast' | 'space-removed' | 'chat-draft' | 'chat-quote' | 'skills-changed' | 'agents-changed' | 'extensions-changed' | 'open-agents' | 'open-automation' | 'open-artificial' | 'open-coding' | 'open-image-studio' | 'open-studio-item' | 'open-agent' | 'open-agent-solo' | 'unit-route' | 'open-space' | 'open-link' | 'sessions-changed' | 'open-plugin' | 'open-me' | 'open-muse-super' | 'open-agent-memory' | 'open-project-memory' | 'addon-point-suggestion' | 'addon-rebase' | 'reveal-in-tree' | 'open-automation-rule' | 'open-automation-template' | 'open-automation-market'
// open-automation / open-artificial 只由主进程发给锁在 Tangu 的 Space 窗(createDetachedWindow),渲染层不能请求,所以不进白名单。
const MAIN_ACTIONS = new Set<MainAction>(['onboarding', 'dev-commands', 'test-notification', 'reset-layout', 'achievement-toast', 'space-removed', 'chat-draft', 'chat-quote', 'skills-changed', 'agents-changed', 'extensions-changed', 'open-agents', 'open-studio-item', 'open-agent', 'open-agent-solo', 'unit-route', 'open-space', 'open-link', 'sessions-changed', 'open-plugin', 'open-me', 'open-muse-super', 'open-agent-memory', 'open-project-memory', 'addon-point-suggestion', 'addon-rebase', 'reveal-in-tree', 'open-automation-rule', 'open-automation-template', 'open-automation-market'])
const MAIN_ACTION_PAYLOAD_MAX: Partial<Record<MainAction, number>> = { 'open-studio-item': 160, 'space-removed': 256, 'chat-draft': 20000, 'chat-quote': 20000, 'open-agent': 64, 'open-agent-solo': 64, 'extensions-changed': 20000, 'unit-route': 4096, 'open-space': 64, 'open-link': 4096, 'open-plugin': 200, 'open-project-memory': 4096, 'addon-point-suggestion': 1024, 'addon-rebase': 512, 'reveal-in-tree': 1024, 'open-automation-rule': 200, 'open-automation-template': 20000, 'open-automation-market': 512 }

/** 主进程转发前的闸:动作在白名单里;带载荷的要求非空字符串且不超长,不带载荷的动作丢掉载荷。 */
export function normalizeMainAction(action: unknown, payload: unknown): { action: MainAction; payload?: string } | undefined {
  if (!MAIN_ACTIONS.has(action as MainAction)) return undefined
  const max = MAIN_ACTION_PAYLOAD_MAX[action as MainAction]
  if (!max) return { action: action as MainAction }
  return typeof payload === 'string' && payload && payload.length <= max ? { action: action as MainAction, payload } : undefined
}

/** Only the workbench and the built-in settings panel exchange previews and answers. */
export function pointSuggestionRecipient<T>(sender: T, main: T | undefined, settings: T | undefined): T | undefined {
  if (!main || !settings) return
  return sender === main ? settings : sender === settings ? main : undefined
}

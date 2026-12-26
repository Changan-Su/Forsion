/**
 * 「自动化」Space 的跨栏通道(照 calendarNavStore 先例:左栏列表/主区详情/右栏运行记录共享同一 store)。
 * 数据=四个现成端点聚合(special config / muse status / triggers / automation sessions);
 * 文案不在这里拼(i18n 归组件层),store 只存原始数据 + 选中态 + 构建器态。
 */
import { create } from 'zustand'
import type { Starter } from '../views/automation/experience'
import {
  getAgentSchedules,
  getAutomationActions,
  getAutomationSessions,
  getMuseStatus,
  getMuseTriggers,
  getSpecialConfig,
  getMuseAutomationSuggestions,
  listMuseCards,
  patchMuseAutomationSuggestion,
} from '../services/backendService'
import type {
  AgentScheduleInfo,
  AuthStatusInfo,
  AutomationActionCatalogItem,
  AutomationSessionInfo,
  MuseAutomationSuggestion,
  MuseStatusInfo,
  MuseTriggerInfo,
  PluginTemplateDraft,
  SpecialAgentsSummary,
  TanguDesktopConfig,
} from '../types'
import { connectionKey, homeTarget } from '../services/engine/targets'
import { useApp } from './appStore'
import type { MuseCardInfo } from '../../../../tangu-agent/src/contracts/clientTypes'

/** 左栏选中项:系统自动化(muse/historian)、watch 规则或某条 agent 日程(auto 条目)。 */
export type AutomationSel =
  | { kind: 'muse' }
  | { kind: 'historian' }
  | { kind: 'trigger'; triggerId: string }
  | { kind: 'schedule'; slug: string; rowId: string }

interface AutomationState {
  loaded: boolean
  rulesFailed: boolean
  /** 只读开关与两个节奏值:设备页的 home 是那台电脑的引擎,远程来源只拿到这份摘要(P1-K10b);本机拿到的整份结构上同样满足。 */
  specialCfg: SpecialAgentsSummary | null
  museStatus: MuseStatusInfo | null
  triggers: MuseTriggerInfo[]
  /** agent 自动化的常驻会话(triggerId → sessionId 映射来源;日程条目 triggerKey=`sched:<slug>:<rowId>`)。 */
  autoSessions: AutomationSessionInfo[]
  /** agent 日程(SCHEDULE.db 聚合;「Agent 日程」组数据源)。 */
  schedules: AgentScheduleInfo[]
  /** tool_call 动作目录(构建器工具选择器+参数表单生成;旧引擎无端点 → 空)。 */
  actionsCatalog: AutomationActionCatalogItem[]
  /** Muse 给首页的任务建议(11-22 方案 A;Muse 关着 / 旧引擎 → 空)。 */
  suggestions: MuseAutomationSuggestion[]
  /** Muse 在私聊里提了、还没答的规则卡(引擎 muse_cards kind=rule, pending);首页「Muse 建议」一节最上面。 */
  pendingRules: MuseCardInfo[]
  /** 私聊规则卡的「答过了」信号:首页或私聊任一处答了一张卡 → +1,两边都重读(私聊的卡片堆在 Tangu 界面包里,经这份宿主 store 共享)。 */
  cardsNonce: number
  bumpCards(): void
  sel: AutomationSel | null
  /** suggestion:画布里是某条 Muse 建议的草稿(存一份快照:轮询把它换掉时画布不能跟着变),存成规则后把那条记 used。 */
  builder: null | { editingId?: string; starter?: Starter; suggestion?: MuseAutomationSuggestion; template?: TemplateDraftState }
  /** 构建器挂进来的离开闸:有没保存的修改时问一句,答「否」= 不切走(D28)。文案在组件层,所以由构建器给。 */
  leaveGuard: (() => boolean) | null
  setLeaveGuard(guard: (() => boolean) | null): void
  /** 保存/启停/删除后 bump,右栏 runs 与列表跟着重拉。 */
  refreshNonce: number
  refresh(cfg: TanguDesktopConfig): Promise<MuseTriggerInfo[] | undefined>
  setSel(sel: AutomationSel | null): void
  openBuilder(editingId?: string, starter?: Starter): void
  /** 点首页一条 Muse 建议:打开它的草稿(不建规则、不启用)。 */
  openSuggestion(id: string): void
  /** 插件随包模板里要过目的那种:引擎交回的草稿开成未保存的画布(顶上写来处,保存时带 origin)。 */
  openTemplateDraft(draft: PluginTemplateDraft, meta: { pluginName: string; templateName: string; market?: TemplateDraftState['market'] }): void
  /** 商店草稿把「添加时要填」的参数代入后原地重开(同一份草稿,不弹「有没存的」)。 */
  refillTemplateDraft(draft: PluginTemplateDraft, market: NonNullable<TemplateDraftState['market']>): void
  /** 点 × 选了理由(或直接关掉):本地先收,引擎记 dismissed 并写回 Muse 的 LOG。失败 → 放回来并抛给调用方。 */
  dismissSuggestion(id: string, reason?: string): Promise<void>
  /** 从 Automation Space 以外打开一条规则。构建器在 triggers 里找规则,找不到就是空白草稿,保存会把规则盖掉,所以先拉到再开。 */
  openRule(id: string): Promise<void>
  /** fromSuggestion:保存开始那一刻画布里那条 Muse 建议的 id(慢保存期间用户换了草稿,不能记错那条)。 */
  acceptSaved(trigger: MuseTriggerInfo, fromSuggestion?: string): void
  closeBuilder(): void
  bump(): void
}

/** 私聊规则卡单独读(不拖住整份刷新;有超时),按发起顺序收:比已收下的那次早发的回包丢掉,
 *  免得慢的旧回包把刚答掉的卡又画回来。读失败 ≠ 没有卡:留着上一份。 */
let cardsSeq = 0
let cardsApplied = 0
async function refreshPendingRules(get: () => AutomationState, set: (p: Partial<AutomationState>) => void): Promise<void> {
  const seq = ++cardsSeq
  const nonce = get().cardsNonce
  try {
    const cards = await listMuseCards(homeTarget(), 'pending', { timeoutMs: 8000 })
    if (!Array.isArray(cards) || seq < cardsApplied || get().cardsNonce !== nonce) return
    cardsApplied = seq
    set({ pendingRules: cards.filter((c) => c.kind === 'rule') })
  } catch { /* 留着上一份 */ }
}

/** 构建器里那份模板草稿:引擎交回的原样(upsert 形状 + origin;「换成新版」的还带实例 id 与 expectedRev)+ 顶上那行的名字。 */
export interface TemplateDraftState {
  draft: PluginTemplateDraft
  pluginName: string
  templateName: string
  /** 商店「自动化」条目的草稿(第 3 步):顶上写「来自商店 · 名称」;params = 参数键与显示名,构建器据此挡没填完的保存。 */
  /** missing = 引擎说添加时还没填的参数键(构建器按键给一处输入,所有引用一起代入) */
  market?: { itemId: string; itemName: string; params: Array<{ key: string; name: string }>; missing?: string[]; raw?: PluginTemplateDraft }
  /** 同一模板再开一次也换一张画布(React key)。 */
  nonce: number
}
let templateNonce = 0

/** 本次运行里已经 × 掉 / 存成规则的建议 id(轮询回来的旧快照里滤掉,不闪回)。 */
const settledSuggestions = new Set<string>()

/** 建议的规则 → 画布草稿(没有 id:保存是新建;先暂停,和模板同一约定)。 */
export function suggestionDraft(s: MuseAutomationSuggestion): MuseTriggerInfo {
  return { ...s.rule, id: '', desc: s.rule.desc || s.title, enabled: false, lastFiredAt: null, createdAt: '' } as MuseTriggerInfo
}

/** 连接和登录账号共同决定能否沿用上次读取的规则。仅在内存中比较。 */
export function automationScope(cfg: TanguDesktopConfig, auth: AuthStatusInfo | null): string {
  return JSON.stringify([connectionKey(cfg), auth?.cloudUrl, auth?.accountId ?? auth?.username, auth?.loggedIn])
}

let scope: string | undefined
let readSeq = 0
let appliedSeq = 0

// 轮询和单条打开都能更新列表。换账号、保存或更新的请求已经返回后，丢弃迟到的结果。
function beginRuleRead(owner: string): () => boolean {
  const seq = ++readSeq
  if (owner !== scope) {
    const changed = scope !== undefined
    scope = owner
    if (changed) useAutomation.setState((s) => ({ triggers: [], loaded: false, rulesFailed: false, sel: s.sel?.kind === 'trigger' ? null : s.sel }))
  }
  const revision = useAutomation.getState().refreshNonce
  const app = useApp.getState()
  const initial = automationScope(app.cfg, app.authInfo)
  return () => {
    const { cfg, authInfo } = useApp.getState()
    if (scope !== owner || seq < appliedSeq || useAutomation.getState().refreshNonce !== revision || automationScope(cfg, authInfo) !== initial) return false
    appliedSeq = seq
    return true
  }
}

export const useAutomation = create<AutomationState>((set, get) => ({
  loaded: false,
  rulesFailed: false,
  specialCfg: null,
  museStatus: null,
  triggers: [],
  autoSessions: [],
  schedules: [],
  actionsCatalog: [],
  suggestions: [],
  pendingRules: [],
  cardsNonce: 0,
  sel: null,
  builder: null,
  leaveGuard: null,
  refreshNonce: 0,

  async refresh(cfg) {
    const current = beginRuleRead(automationScope(cfg, useApp.getState().authInfo))
    // 六源并发,单源失败不阻断其余(旧引擎无 automation/schedule 端点 → 该项保持旧值/空)。
    // 端点在但响应形状不对(旧引擎 / 桩)时回落旧值,别把 undefined 存进列表字段 —— 列表 .map 会让整个 Space 崩掉。
    const list = <T,>(v: T[] | undefined, prev: T[]): T[] => (Array.isArray(v) ? v : prev)
    void refreshPendingRules(get, set)
    const [special, status, triggers, autoSessions, schedules, actionsCatalog, suggestions] = await Promise.all([
      getSpecialConfig(homeTarget()).then((r) => r.config).catch(() => get().specialCfg),
      getMuseStatus(homeTarget()).catch(() => get().museStatus),
      getMuseTriggers(homeTarget()).catch(() => undefined),
      getAutomationSessions(homeTarget()).then((v) => list(v, get().autoSessions)).catch(() => get().autoSessions),
      getAgentSchedules(homeTarget()).then((v) => list(v, get().schedules)).catch(() => get().schedules),
      getAutomationActions(homeTarget()).then((v) => list(v, get().actionsCatalog)).catch(() => get().actionsCatalog),
      getMuseAutomationSuggestions(homeTarget()).then((v) => list(v, get().suggestions)).catch(() => get().suggestions),
    ])
    if (!current()) return
    // 本次会话里刚 × 掉 / 存成规则的那条:引擎还没收到或轮询拿的是旧快照时别让它闪回来
    const fresh = suggestions.filter((s) => !settledSuggestions.has(s.id))
    set({ specialCfg: special, museStatus: status, autoSessions, schedules, actionsCatalog, suggestions: fresh,
      ...(Array.isArray(triggers) ? { triggers, loaded: true, rulesFailed: false } : { rulesFailed: true }) })
    // 选中的规则/日程被删了 → 清选中
    const sel = get().sel
    if (sel?.kind === 'trigger' && Array.isArray(triggers) && !triggers.some((t) => t.id === sel.triggerId)) set({ sel: null })
    if (sel?.kind === 'schedule' && !schedules.some((s) => s.slug === sel.slug && s.entries.some((e) => e.id === sel.rowId))) set({ sel: null })
    return Array.isArray(triggers) ? triggers : undefined
  },

  setSel(sel) {
    if (get().builder && get().leaveGuard?.() === false) return
    set({ sel, builder: null })
  },
  openBuilder(editingId, starter) {
    if (get().builder && get().leaveGuard?.() === false) return
    set({ builder: { editingId, starter } })
  },
  openSuggestion(id) {
    const suggestion = get().suggestions.find((s) => s.id === id)
    if (!suggestion) return
    if (get().builder && get().leaveGuard?.() === false) return
    set({ builder: { suggestion } })
  },
  openTemplateDraft(draft, meta) {
    if (get().builder && get().leaveGuard?.() === false) return
    set({ sel: null, builder: { template: { draft, ...meta, nonce: ++templateNonce } } })
  },
  refillTemplateDraft(draft, market) {
    const cur = get().builder?.template
    if (!cur) return
    set({ builder: { template: { ...cur, draft, market, nonce: ++templateNonce } } })
  },
  async dismissSuggestion(id, reason) {
    const row = get().suggestions.find((s) => s.id === id)
    settledSuggestions.add(id)
    set({ suggestions: get().suggestions.filter((s) => s.id !== id) })
    try {
      await patchMuseAutomationSuggestion(homeTarget(), id, 'dismissed', reason)
    } catch (e: any) {
      if (e?.status === 409) return // 已经不在显示了(别处处理过 / 被 Muse 换掉),收着就对
      settledSuggestions.delete(id)
      // 只放回这一条,插回原来的位置附近;期间轮询换来的新一组 / 别的已 × 的不动
      if (row && !get().suggestions.some((s) => s.id === id)) set({ suggestions: [row, ...get().suggestions] })
      throw e
    }
  },
  setLeaveGuard(guard) {
    set({ leaveGuard: guard })
  },
  async openRule(id) {
    if (get().builder && get().leaveGuard?.() === false) return
    const before = get().builder
    const { cfg, authInfo } = useApp.getState()
    const owner = automationScope(cfg, authInfo)
    let triggers = get().triggers
    if (scope !== owner || get().rulesFailed || !triggers.some((t) => t.id === id)) {
      const current = beginRuleRead(owner)
      const rules = await getMuseTriggers(homeTarget()).catch(() => undefined)
      if (!current()) return
      if (!Array.isArray(rules)) { set({ rulesFailed: true }); return }
      triggers = rules
      set({ triggers, loaded: true, rulesFailed: false })
    }
    // 等列表的这段时间用户开了别的画布并动了手:换掉之前再问一次它的离开闸,答「否」就不换
    if (get().builder !== before && get().builder && get().leaveGuard?.() === false) return
    if (triggers.some((t) => t.id === id)) set({ builder: { editingId: id } })
  },
  acceptSaved(trigger, fromSuggestion) {
    // 草稿来自 Muse 建议:存成了规则 → 那条记 used(写回 Muse 的 LOG),首页不再显示。失败不挡保存,下次轮询会再画出来。
    const suggestionId = fromSuggestion
    if (suggestionId) {
      settledSuggestions.add(suggestionId)
      set((s) => ({ suggestions: s.suggestions.filter((x) => x.id !== suggestionId) }))
      void patchMuseAutomationSuggestion(homeTarget(), suggestionId, 'used').catch(() => { settledSuggestions.delete(suggestionId) })
    }
    set((s) => ({ triggers: [...s.triggers.filter((t) => t.id !== trigger.id), trigger],
      sel: { kind: 'trigger', triggerId: trigger.id }, builder: null, refreshNonce: s.refreshNonce + 1 }))
  },
  closeBuilder() {
    set({ builder: null })
  },
  bump() {
    set((s) => ({ refreshNonce: s.refreshNonce + 1 }))
  },
  bumpCards() {
    set((s) => ({ cardsNonce: s.cardsNonce + 1 }))
    void refreshPendingRules(get, set)
  },
}))

/** 规则的常驻会话 id(还没触发过 → null)。 */
export function sessionForTrigger(autoSessions: AutomationSessionInfo[], triggerId: string): string | null {
  return autoSessions.find((s) => s.triggerId === triggerId)?.id || null
}

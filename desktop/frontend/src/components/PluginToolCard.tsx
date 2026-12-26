/**
 * 插件工具结果卡片(ctx.registerToolResultRenderer;认领与 state 在 amadeus/plugins/toolResultCards.ts)。
 * 原生 DOM 挂在宿主里,不进 iframe:主题、字号、ctx.ui 零件插件直接用。
 *
 * 落点(10-19 方案 D):对话里的卡片(inline,缺省)或 Agent Desk 里的一格(desk)。唯一真源是 Desk 条目本身 ——
 * 这次调用在本会话的 Desk 条目里 = 对话里画占位卡,不在 = 画卡片。挪位置 = 加 / 删 Desk 条目,React 卸掉旧位置的
 * 挂载(先跑插件的清理)、在新位置重新 mount,视图状态经 call.state 交还。没有 Desk 的地方(手机、Desk 关着、
 * 画布 / 子会话占着侧边)一律卡片。
 */
import { motionSurface } from '@amadeus/plugins/pluginMotion'
import { requestChatRight } from '../tangu/chatRight'
import React, { Suspense, createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, LayoutGrid, MessageSquare, PanelRight, Puzzle } from 'lucide-react'
import type { ToolEvent } from '../types'
import { useApp, type DeskItem } from '../stores/appStore'
import { deskReduce } from '../stores/deskPlan'
import { deskSideOf } from '../stores/humanDeskPlan'
import { registerMessages, useI18n } from '../i18n'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import type { ToolResultSurface } from '../amadeus/plugins/types'
import { cardStateHandle, parseToolArgs, refreshEngineTools, toolCardOf, toolCardTitle, useTableClaim, type ToolCardClaim } from '../amadeus/plugins/toolResultCards'
// Tangu 聊天界面只经本文件碰工具结果卡片(tangu-boundary 的接缝面只多这一个宿主模块)
export { useToolCardOf, type ToolCardClaim } from '../amadeus/plugins/toolResultCards'
import { quoteInMainChat } from '../views/chat2/btwStore'
import { deskAcceptsFiles } from '../amadeus/plugins/deskCompanion'
import { UI_MODE } from '@lcl/engine'
import { drawsOwnHead, LazyWidgetDataFace, pickWidgetFace, planWidgetCards, useWidgetDeleted } from '../amadeus/plugins/widgetFaces'
import { PlaceActions } from './WidgetHost'
import './PluginToolCard.css'

registerMessages({
  'toolCard.openInDesk': { zh: '在 Desk 打开', en: 'Open in Desk' },
  'toolCard.backToChat': { zh: '收回到对话', en: 'Back to chat' },
  'toolCard.putBack': { zh: '放回对话', en: 'Move back to chat' },
  'toolCard.showingInDesk': { zh: '正在 Desk 中显示', en: 'Showing in Desk' },
  'toolCard.notLoaded': { zh: '这次调用的记录还没加载', en: 'This call isn’t loaded yet' },
  'toolCard.noRenderer': { zh: '插件没在运行，先显示原始结果', en: 'The plugin isn’t running. Showing the raw result.' },
  'toolCard.widget': { zh: '组件', en: 'Widget' },
  'toolCard.deleted': { zh: '已删除', en: 'Deleted' },
  'toolCard.more': { zh: '还有 {n} 张', en: '{n} more' },
})

/** 一条回复的插件卡片按「组件」重新排(小组件进聊天方案 C 第一步):同一参数只留最后一张(前面的退回通用记录),
 *  超过 5 张从第 6 张起收进「还有 N 张」。旧的结果卡片(没有参数)不动。返回的判定函数给 partitionToolSegment 等三处共用,
 *  同一个决定:被退回的调用三处都当没认领(通用记录),收起的调用 claim 带 hidden,第 6 张带 fold = N。 */
export type PlannedCardClaim = ToolCardClaim & { hidden?: true; fold?: number }
export function usePlannedCardOf(cardOf: (ev: ToolEvent) => ToolCardClaim | undefined, events: readonly ToolEvent[] | undefined, expanded: boolean): (ev: ToolEvent) => PlannedCardClaim | undefined {
  return useMemo(() => {
    const list = events ?? []
    const claims = new Map<string, ToolCardClaim | undefined>()
    for (const ev of list) claims.set(ev.id, cardOf(ev))
    const plan = planWidgetCards(list.map((e) => e.id), (id) => claims.get(id)?.widget?.key, expanded)
    return (ev: ToolEvent) => {
      const c = claims.has(ev.id) ? claims.get(ev.id) : cardOf(ev)
      if (!c || plan.drop.has(ev.id)) return undefined
      if (!plan.hidden.has(ev.id)) return c
      const n = plan.fold.get(ev.id)
      return n ? { ...c, hidden: true, fold: n } : { ...c, hidden: true }
    }
  }, [cardOf, events, expanded])
}

/** 「还有 N 张」:点开后这条回复的组件全画出来。 */
export function WidgetFoldButton({ n, onExpand }: { n: number; onExpand: () => void }) {
  const { t } = useI18n()
  return (
    <button type="button" className="sketch-card plugin-tool-card is-stub plugin-tool-fold" data-act="widget-fold" onClick={onExpand}>
      <LayoutGrid size={14} className="plugin-tool-stub-ic" />
      <span className="plugin-tool-stub-copy"><span className="plugin-tool-stub-name">{t('toolCard.more', { n })}</span></span>
      <ChevronDown size={14} className="plugin-tool-stub-ic" />
    </button>
  )
}

/** 这块对话的 Desk 此刻看得见、收得下卡片 → 它所属的会话 id;否则(手机、Desk 关着、画布、窗口窄于 760px 被 CSS 藏掉、
 *  子会话面板顶掉了展开的 Desk)→ null,一律画卡片。ChatView 提供。 */
export const ToolCardDeskVisible = createContext(true)
export const ToolCardDeskContext = createContext<string | null>(null)

/** Match the 760px container query even at fractional Windows display scales. */
export const toolCardDeskFits = (width: number): boolean => width >= 760

/** ChatView 给 ToolCardDeskContext 的值:Desk 真看得见、收得下卡片才给会话 id。宽度阈值对齐 chat2.css 末尾
 *  `@container (width < 760px)`;子会话面板开着时展开的 Desk 不渲染、卡片态又因
 *  mode=open 退场,这时也当没有 Desk(否则对话里只剩一张哪儿都看不到内容的占位卡)。 */
export function toolCardDeskFor(o: { sessionId: string | null; takesFiles: boolean; canvas: boolean; fits: boolean; childOpen: boolean; deskOpen: boolean }): string | null {
  return o.sessionId && o.takesFiles && !o.canvas && o.fits && !(o.childOpen && o.deskOpen) ? o.sessionId : null
}

const QUOTE_CAP = 20_000 // 同 quoteInMainChat

export const deskItemsOf = (sessionId: string): DeskItem[] => useApp.getState().deskBySession[sessionId]?.items ?? []

/** 放进 Desk 并展开成半宽侧板(用户拖过宽度就不动宽度);同一次调用已在 Desk 里时只挪到顶格。
 *  落位听钉住(deskPlan.deskReduce):byAgent = 结果直播到达时自动进(进没钉的那格,两格都钉 → 只亮点);
 *  否则是用户点了卡片上的「放到 Desk」,按引用的规则落位。一格都没钉时两者都 = 原来的顶格。 */
export function showToolCardInDesk(sessionId: string, callId: string, name: string, byAgent = false): void {
  const app = useApp.getState()
  const cur = app.deskBySession[sessionId]
  const item: DeskItem = { key: `tool:${callId}`, path: '', name, at: Date.now(), tool: { callId } }
  const rest = deskItemsOf(sessionId).filter((x) => x.tool?.callId !== callId)
  const placed = deskReduce({ ...(cur ?? {}), items: rest }, byAgent
    ? { type: 'land', item }
    : { type: 'cite', path: '', item, sameView: () => false })
  // Agent 自动放的卡片没上格(两格都钉着,只进了最近放过的、亮点)→ 别替你把侧板展开
  const landed = !byAgent || placed.items.some((x) => x.tool?.callId === callId)
  // Human Desk 展开着:Agent 自动放的不抢右边,只在切换件「Agent」那段亮点(r3 §5;你点「放到 Desk」照样切过去)
  const humanHere = byAgent && deskSideOf(cur?.mode, app.humanDeskBySession[sessionId]?.open) === 'human'
  app.patchDesk(sessionId, { ...placed, ...(landed && !humanHere ? { mode: 'open' as const, ...(cur?.userResized ? {} : { size: 'half' as const }) } : {}) })
  if (!byAgent) requestChatRight(sessionId, 'desk')
  if (humanHere) app.humanDeskAct(sessionId, { type: 'agentNews' })
}

/** 从 Desk 拿掉;Desk 空了就收起侧板。 */
export function returnToolCardToChat(sessionId: string, callId: string): void {
  // 走 deskAct 的「拿掉」:只看一格、说明这些跟着收拾(直接改 items 会留下指向空格的 solo)
  const app = useApp.getState()
  const slot = deskItemsOf(sessionId).findIndex((x) => x.tool?.callId === callId)
  if (slot >= 0) app.deskAct(sessionId, { type: 'remove', slot })
  if (!deskItemsOf(sessionId).length) app.patchDesk(sessionId, { mode: undefined })
}

// 落点 desk 的卡片只在结果**直播到达**那一刻自动进 Desk 一次(重载的历史不进);用户收回之后不再弹回去,SSE 重放也靠它去重。
const autoPlaced = new Set<string>()
/** appStore 收到成功的 tool_result 后调。名单还没拉到(引擎半身比桌面半身晚激活)而本插件确有 desk 渲染器时,重拉一次再判。 */
export async function placeLiveToolCard(sessionId: string, callId: string): Promise<void> {
  if (autoPlaced.has(callId) || UI_MODE === 'mobile' || !deskAcceptsFiles(!!useApp.getState().desktopConfig?.agentDeskEnabled)) return
  const ev = findToolEvent(sessionId, callId)
  if (!ev) return
  let claim = toolCardOf(ev)
  if (!claim && usePluginStore.getState().toolResultRenderers.some((r) => r.item.tool === ev.name && r.item.surface === 'desk')) {
    await refreshEngineTools()
    if (autoPlaced.has(callId)) return
    claim = toolCardOf(ev)
  }
  if (!claim || claim.item.surface !== 'desk') return
  autoPlaced.add(callId)
  showToolCardInDesk(sessionId, callId, toolCardTitle(claim.item), true)
}

/** 仅供单测复位。 */
export const __resetToolCardPlacement = (): void => autoPlaced.clear()

export function findToolEvent(sessionId: string, callId: string): ToolEvent | undefined {
  for (const m of useApp.getState().messagesBySession[sessionId] || []) {
    const ev = m.toolEvents?.find((e) => e.id === callId)
    if (ev) return ev
  }
  return undefined
}

function usePluginName(pluginId: string): string {
  const { locale } = useI18n()
  const p = usePluginStore((s) => s.plugins.find((x) => x.id === pluginId))
  return p ? pluginDisplayName(p, locale) : pluginId
}

/** 把渲染器挂进宿主元素(对话与 Desk 共用)。依赖只挂渲染器本身与这次调用的数据(claim 对象每次渲染都是新的,挂它会循环重挂)。
 *  mount 抛错 → 交给调用方的 fallback(通用记录)。 */
export function CardMount({ event, claim, surface, onQuote, fallback }: {
  event: ToolEvent; claim: ToolCardClaim; surface: ToolResultSurface; onQuote?: (text: string) => void; fallback: React.ReactNode
}) {
  const host = useRef<HTMLDivElement>(null)
  // 记的是「哪一个渲染器挂失败了」:插件重载换了新渲染器,自动回到挂载(只记布尔值的话 fallback 那支没有宿主元素,永远挂不回来)
  const [failedItem, setFailedItem] = useState<unknown>(null)
  const quoteRef = useRef(onQuote)
  quoteRef.current = onQuote
  const { item } = claim
  const failed = failedItem === item
  // 组件只有数据脸(2026-12-19+):聊天 / Desk 里画中档数据脸;两张都没有 = 通用记录。有自绘脸照旧自绘
  const w = claim.widget
  const face = w ? pickWidgetFace({ hasMount: typeof w.item.mount === 'function', hasData: typeof w.item.data === 'function', surface: surface === 'desk' ? 'desk' : 'chat' }) : 'mount'
  useEffect(() => {
    const el = host.current
    if (!el || face !== 'mount') return
    el.textContent = ''
    let cleanup: (() => void) | void
    try {
      motionSurface(el)
      cleanup = item.mount(el, {
        id: event.id, tool: event.name, args: parseToolArgs(event.arguments), result: event.result ?? '', surface,
        state: cardStateHandle(event.id),
        quote: (text: string) => {
          const body = String(text ?? '').trim().slice(0, QUOTE_CAP)
          if (!body) return
          if (quoteRef.current) quoteRef.current(body)
          else quoteInMainChat(body)
        },
      })
    } catch (e) {
      console.error(`[plugin:${claim.pluginId}] 工具结果卡片挂载失败(${event.name})`, e)
      setFailedItem(item)
    }
    return () => {
      try { cleanup?.() } catch (e) { console.warn(`[plugin:${claim.pluginId}] 工具结果卡片清理失败`, e) }
      el.textContent = ''
    }
  }, [item, failed, event.id, event.name, event.arguments, event.result, surface, face]) // eslint-disable-line react-hooks/exhaustive-deps
  if (face === 'none') return <>{fallback}</>
  if (face === 'data' && w) {
    // data 抛错 / 不合格 / 超时且手里没有上一份 = 通用记录(同 mount 抛错)
    return (
      <div className={`plugin-tool-card-body ${surface}`} data-plugin-tool-card-body={surface}>
        <Suspense fallback={null}>
          <LazyWidgetDataFace pluginId={w.pluginId} widgetId={w.item.id} params={w.params} tier="m" surface={surface === 'desk' ? 'desk' : 'chat'} widgetKey={w.key} item={w.item} failedFallback={fallback} />
        </Suspense>
      </div>
    )
  }
  return failed ? <>{fallback}</> : <div ref={host} className={`plugin-tool-card-body ${surface}`} data-plugin-tool-card-body={surface} />
}

/** 对话里的那一张:卡片,或者「正在 Desk 中显示」的占位卡。fallback = 通用工具记录(mount 抛错时画它)。 */
export function PluginToolCard({ event, claim, onQuote, fallback }: {
  event: ToolEvent; claim: ToolCardClaim; onQuote?: (text: string) => void; fallback: React.ReactNode
}) {
  const { t } = useI18n()
  const deskSid = useContext(ToolCardDeskContext)
  const inDesk = useApp((s) => !!deskSid && !!s.deskBySession[deskSid]?.items.some((it) => it.tool?.callId === event.id))
  const pluginName = usePluginName(claim.pluginId)
  const title = toolCardTitle(claim.item)
  const widgetKey = claim.widget?.key
  const deleted = useWidgetDeleted((s) => !!widgetKey && s.keys[widgetKey] === claim.widget?.item)
  const visible = useContext(ToolCardDeskVisible)
  if (deskSid && visible && inDesk) {
    return (
      <div className="sketch-card plugin-tool-card is-stub" data-plugin-tool-stub={event.name}>
        <Puzzle size={14} className="plugin-tool-stub-ic" />
        <span className="plugin-tool-stub-copy">
          <span className="plugin-tool-stub-name">{title}</span>
          <span className="plugin-tool-stub-meta">{pluginName} · {t('toolCard.showingInDesk')}</span>
        </span>
        <button type="button" className="plugin-tool-stub-back" data-act="tool-card-back" onClick={() => returnToolCardToChat(deskSid, event.id)}>
          <MessageSquare size={13} />{t('toolCard.backToChat')}
        </button>
      </div>
    )
  }
  if (claim.widget && drawsOwnHead(claim.widget.pluginId, claim.widget.item.id)) {
    return (
      <div className="sketch-card plugin-tool-card" data-plugin-tool-card={event.name}>
        <CardMount event={event} claim={claim} surface="inline" onQuote={onQuote} fallback={fallback} />
      </div>
    )
  }
  return (
    <div className="sketch-card plugin-tool-card" data-plugin-tool-card={event.name}>
      <div className="sketch-card-head">
        <span className="sketch-card-title">{title}<span className="plugin-tool-card-by"> · {pluginName}</span></span>
        {deskSid && (
          <button type="button" className="t2-iconbtn" data-act="tool-card-desk" title={t('toolCard.openInDesk')} aria-label={t('toolCard.openInDesk')}
            onClick={() => showToolCardInDesk(deskSid, event.id, title)}>
            <PanelRight size={14} />
          </button>
        )}
      </div>
      {/* 去处一行只在桌面端:手机没有卡片区和主页组件(手机降级:只在聊天里画) */}
      {widgetKey && UI_MODE !== 'mobile' && (
        <div className="wgt-meta" data-widget-meta="">
          <LayoutGrid size={12} /><span>{t('toolCard.widget')}</span>
          {deleted && <><span className="wgt-dot">·</span><span data-widget-deleted="">{t('toolCard.deleted')}</span></>}
          <PlaceActions id={widgetKey} disabled={deleted} />
        </div>
      )}
      <CardMount event={event} claim={claim} surface="inline" onQuote={onQuote} fallback={fallback} />
    </div>
  )
}

/** 查询多维表之后的表格卡(读的是 ToolEvent.dbCard,不从结果正文里解析)。 */
export function TableQueryToolCard({ event }: { event: ToolEvent }) {
  const claim = useTableClaim(event.name, event.dbCard)
  return claim ? <PluginToolCard event={event} claim={claim} fallback={null} /> : null
}

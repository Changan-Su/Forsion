/**
 * 商店「自动化」条目的宿主侧(第 3 步,12-19):商店详情的「添加到自动化」、自动化详情的「来源：商店」与换新版、「发布到商店」都经这里。
 * 和插件模板一样只走本机引擎(template-draft / export 只认这台电脑);商店常在独立浮窗,开构建器交给主窗做(requestMainAction),
 * 主窗按条目 id 自己重读商店详情(不信消息里的模板),向引擎要只读草稿,处理完写回执。添加本身什么都不写:规则在构建器保存时才落盘。
 */
import { automationHost } from '../../amadeus/plugins/pluginStore'
import { draftMarketAutomation, getMuseTriggers } from '../../services/backendService'
import { getMarketDetail } from '../../services/marketService'
import { currentLocale } from '../../i18n'
import { useAutomation } from '../../stores/automationStore'
import { windowKind } from '../../windowKind'
import type { MarketCard, MuseTriggerInfo, PluginTemplateDraft } from '../../types'
import { openAutomationPage } from '../tanguPageNav'
import { localEngine, templateErrorCode } from './pluginTemplates'
import './messages'

const loc = (): 'zh' | 'en' => (currentLocale() === 'zh' ? 'zh' : 'en')
/** 双语字段取当前语言(没有就另一种,都没有用 fallback)。 */
export const localText = (x: { zh?: string; en?: string } | null | undefined, fallback = ''): string => x?.[loc()] || x?.en || x?.zh || fallback

/** 这台机器能不能添加商店自动化(手机 / 网页没有本机引擎)。 */
export const marketAutomationAvailable = (): boolean => automationHost()

const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/
const VERSION = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/
/** 条目当前版本(给引擎的 source.version;服务端没给可比较的版本时退到 tag,再没有记 0)。 */
export const marketItemVersion = (d: Pick<MarketCard, 'latestVersion' | 'latestTag'>): string => {
  const v = (d.latestVersion || d.latestTag || '').trim()
  return VERSION.test(v) ? v : '0'
}

/** 本机已有的、来自这个商店条目的规则(同一条目一条)。读失败抛错 —— 调用方别当成「没添加过」。 */
export async function marketRuleFor(itemId: string): Promise<MuseTriggerInfo | null> {
  const list = await getMuseTriggers(await localEngine())
  return list.find((x) => x.origin?.kind === 'market' && x.origin.itemId === itemId) ?? null
}

/** 跨窗请求:只带条目 id(主窗自己重读详情);ruleId = 「换成新版」时那条已有的规则。 */
export interface MarketDraftRequest { itemId: string; ruleId?: string; at: number }
export const MARKET_DRAFT_ACK_KEY = 'automation.marketDraftAck'
const ACK_TIMEOUT_MS = 30_000

export function parseMarketDraftRequest(payload: string): MarketDraftRequest | null {
  try {
    const r = JSON.parse(payload) as Partial<MarketDraftRequest>
    if (typeof r.itemId !== 'string' || !ITEM_ID.test(r.itemId) || typeof r.at !== 'number') return null
    if (r.ruleId !== undefined && (typeof r.ruleId !== 'string' || !/^[A-Za-z0-9_:.-]{1,128}$/.test(r.ruleId))) return null
    return { itemId: r.itemId, at: r.at, ...(r.ruleId ? { ruleId: r.ruleId } : {}) }
  } catch { return null }
}

const WHOLE_SLOT = /^\{\{param\.[^{}]*\}\}$/
/** 构建器认不出占位符的字段:整串是参数位的 agentSlug 先留空(按「没选 Agent」挡保存);间隔会被解析成数字 + 单位,
 *  带参数位的写成 0h(按「触发条件不对」挡保存,不悄悄落成缺省的 1h)。别的字段原样带占位符,构建器扫到就挡。 */
function blankAgentSlots(d: PluginTemplateDraft): PluginTemplateDraft {
  const out = { ...d } as PluginTemplateDraft & Record<string, unknown>
  if (typeof out.interval === 'string' && out.interval.includes('{{param.')) out.interval = '0h'
  if (typeof out.agent_slug === 'string' && WHOLE_SLOT.test(out.agent_slug)) out.agent_slug = ''
  const actions = out.actions as Array<Record<string, unknown>> | null | undefined
  if (Array.isArray(actions)) {
    out.actions = actions.map((a) => (typeof a?.agentSlug === 'string' && WHOLE_SLOT.test(a.agentSlug) ? { ...a, agentSlug: '' } : a)) as unknown as PluginTemplateDraft['actions']
  }
  return out
}

/** 主窗里:重读条目 → 引擎只读草稿 → 开构建器(未保存;顶上「来自商店 · 名称」,保存时带 origin.kind=market)。返回 'opened' 或错误代码。 */
export async function openMarketDraft(req: Pick<MarketDraftRequest, 'itemId' | 'ruleId'>): Promise<string> {
  try {
    const detail = await getMarketDetail(req.itemId)
    const facts = detail.automation
    if (detail.type !== 'automation' || !facts?.template) throw Object.assign(new Error('market draft: not an automation item'), { code: 'invalid-template' })
    const target = await localEngine()
    const existing = req.ruleId ? (await getMuseTriggers(target)).find((x) => x.id === req.ruleId && x.origin?.kind === 'market' && x.origin.itemId === req.itemId) : undefined
    if (req.ruleId && !existing) throw Object.assign(new Error('market draft: rule gone'), { code: 'rule-gone' })
    const prev = existing?.origin?.kind === 'market' ? existing.origin.params : undefined
    const r = await draftMarketAutomation(target, {
      template: facts.template, ...(prev ? { params: prev } : {}),
      source: { kind: 'market', itemId: req.itemId, version: marketItemVersion(detail) }, locale: loc(),
    })
    if (!r?.ok || !r.draft) throw new Error('market draft: bad response')
    const draft = blankAgentSlots(r.draft)
    if (existing) Object.assign(draft, { id: existing.id, ...(existing.rev ? { expectedRev: existing.rev } : {}) })
    const params = (facts.params ?? []).map((p) => ({ key: p.key, name: localText(p.name, p.key) }))
    useAutomation.getState().openTemplateDraft(draft, { pluginName: '', templateName: detail.name, market: { itemId: req.itemId, itemName: detail.name, params } })
    if (useAutomation.getState().builder?.template?.draft !== draft) return 'cancelled' // 构建器里有没存的,用户选了留下
    openAutomationPage()
    return 'opened'
  } catch (e) {
    console.warn(`[automation] market draft ${req.itemId} failed`, e)
    return templateErrorCode(e)
  }
}

/** 商店(常是浮窗)里「添加到自动化」/ 详情里「换成新版」:主窗做,等主窗回执;本窗就是主窗时直接做。 */
export function requestMarketDraft(itemId: string, ruleId?: string): Promise<string> {
  const send = window.tangu?.requestMainAction
  if (windowKind() !== 'main' && send) {
    const req: MarketDraftRequest = { itemId, at: Date.now(), ...(ruleId ? { ruleId } : {}) }
    return new Promise((resolve) => {
      const done = (code: string): void => { window.removeEventListener('storage', onStorage); clearTimeout(timer); resolve(code) }
      const onStorage = (e: StorageEvent): void => {
        if (e.key !== MARKET_DRAFT_ACK_KEY || !e.newValue) return
        try {
          const a = JSON.parse(e.newValue) as { itemId?: unknown; at?: unknown; result?: unknown }
          if (a.itemId === req.itemId && a.at === req.at && typeof a.result === 'string') done(a.result)
        } catch { /* 别的写法,不是这次的回执 */ }
      }
      const timer = setTimeout(() => done('no-response'), ACK_TIMEOUT_MS)
      window.addEventListener('storage', onStorage)
      send('open-automation-market', JSON.stringify(req))
    })
  }
  return openMarketDraft({ itemId, ...(ruleId ? { ruleId } : {}) })
}

/** 主窗收到浮窗的 open-automation-market(Root 的 main action):只要只读草稿,处理完写回执。 */
export function handleMarketMainAction(payload: string | undefined): void {
  const req = payload ? parseMarketDraftRequest(payload) : null
  if (!req) return
  void openMarketDraft(req).then((result) => {
    try { localStorage.setItem(MARKET_DRAFT_ACK_KEY, JSON.stringify({ itemId: req.itemId, at: req.at, result })) } catch { /* 浮窗等不到回执会自己超时 */ }
  })
}

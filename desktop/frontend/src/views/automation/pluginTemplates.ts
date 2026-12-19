/**
 * 插件随包自动化模板的宿主侧(第 2 步,12-19):插件设置页的「自动化」组、自动化详情的「来源」、构建器的草稿都经这里。
 * 引擎接口只认这台电脑的桌面引擎(云端 404、手机 / 远程 403),所以一律走本机引擎(探针给的那份连接),
 * 不走 homeTarget()(设备页里它可能是被投射的那台)。
 * 设置页常在独立浮窗:开构建器 / 开规则详情要交给主窗做(requestMainAction),主窗只调只读的 draft 接口要草稿
 * (不 enable、不 reset;显示名按插件 id 自己解析),处理完写回执,浮窗等回执再收起参数格。
 */
import { automationHost, localEngineTarget, usePluginStore } from '../../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../../amadeus/plugins/display'
import { draftPluginTemplate, listPlugins } from '../../services/backendService'
import { homeTarget, type EngineTarget } from '../../services/engine/targets'
import { currentLocale, translate as t } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useAutomation } from '../../stores/automationStore'
import { windowKind } from '../../windowKind'
import type { MuseTriggerInfo, PluginTemplateInfo } from '../../types'
import { openAutomationPage, openAutomationSelection } from '../tanguPageNav'
import './messages'

/** 这台机器有没有本机引擎(手机 / 网页没有):没有就整组不出现。 */
export const templatesAvailable = (): boolean => automationHost()

/** 本机引擎的目标(等后端就绪,最多 timeoutMs)。等不到 → 抛错(调用方当「读失败」,不当「没有」)。 */
export async function localEngine(timeoutMs = 8000): Promise<EngineTarget> {
  const target = await localEngineTarget(timeoutMs)
  if (!target) throw new Error(t('automation.template.noEngine'))
  return target
}

const loc = (): 'zh' | 'en' => (currentLocale() === 'zh' ? 'zh' : 'en')
const PARAM_REF = /\{\{param\.([^{}]*)\}\}/g

/** 模板名 / 说明(当前语言);说明里的 `{{param.x}}` 换成填过的值(没填过用缺省,都没有就写参数名;不认识的键原样留着)。 */
export function templateName(tpl: Pick<PluginTemplateInfo, 'key' | 'name'>): string {
  return tpl.name?.[loc()] || tpl.name?.en || tpl.name?.zh || tpl.key
}
export function templateDescription(tpl: Pick<PluginTemplateInfo, 'description' | 'params'>, values?: Record<string, string | number>): string {
  const raw = tpl.description?.[loc()] || tpl.description?.en || tpl.description?.zh || ''
  const defaults = Object.fromEntries((tpl.params ?? []).filter((p) => p.default !== undefined).map((p) => [p.key, p.default!]))
  return raw.replace(PARAM_REF, (m, k: string) => {
    const v = values && Object.hasOwn(values, k) ? values[k] : Object.hasOwn(defaults, k) ? defaults[k] : undefined
    if (v !== undefined) return String(v)
    const p = (tpl.params ?? []).find((x) => x.key === k)
    return p ? (p.name?.[loc()] || p.name?.en || p.key) : m
  })
}
/** 必填 = 没有缺省值的参数。 */
export const requiredParams = (tpl: Pick<PluginTemplateInfo, 'params'>) => (tpl.params ?? []).filter((p) => p.default === undefined)

// 引擎插件的显示名:界面插件在 pluginStore 里,引擎插件要问一次引擎(缓存;读不到就用 id)
let enginePluginNames: Map<string, { name: string; nameEn?: string }> | null = null
let enginePluginNamesLoading: Promise<void> | null = null
export function loadEnginePluginNames(): Promise<void> {
  enginePluginNamesLoading ??= Promise.resolve().then(() => listPlugins(homeTarget())).then((list) => {
    enginePluginNames = new Map(list.map((p) => [p.id, { name: p.name, nameEn: p.nameEn }]))
  }).catch(() => { enginePluginNamesLoading = null })
  return enginePluginNamesLoading
}
/** 插件显示名:界面插件 → 引擎插件 → id。 */
export function templatePluginName(id: string): string {
  const ui = usePluginStore.getState().plugins.find((p) => p.id === id)
  if (ui) return pluginDisplayName(ui, loc())
  if (!enginePluginNames) void loadEnginePluginNames()
  const eng = enginePluginNames?.get(id)
  if (eng) return loc() === 'en' && eng.nameEn ? eng.nameEn : eng.name
  return id
}
/** 插件设置页的 tab:有界面插件就是它(fplugin:),否则引擎插件(plugin:)。 */
export const pluginSettingsTab = (id: string): `fplugin:${string}` | `plugin:${string}` =>
  usePluginStore.getState().plugins.some((p) => p.id === id) ? `fplugin:${id}` : `plugin:${id}`

/** 跨窗的草稿请求:只带插件 / 模板 / 参数 / 看到的模板版本。显示名由主窗按插件 id 自己解析,不信消息里的。 */
export interface TemplateDraftRequest {
  plugin: string
  key: string
  params?: Record<string, string | number>
  rev: string
}
/** 主窗处理完一次草稿请求后写的回执(设置浮窗等它再收起参数格):result = 'opened' 或错误代码。 */
export const TEMPLATE_DRAFT_ACK_KEY = 'automation.templateDraftAck'
const ACK_TIMEOUT_MS = 30_000
const PARAM_MAX = 8
const PARAM_VALUE_MAX = 1000

export function parseDraftRequest(payload: string): TemplateDraftRequest | null {
  try {
    const r = JSON.parse(payload) as Partial<TemplateDraftRequest>
    if (typeof r.plugin !== 'string' || !/^[a-z0-9-]+$/.test(r.plugin) || typeof r.key !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(r.key)) return null
    if (typeof r.rev !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.rev)) return null
    let params: Record<string, string | number> | undefined
    if (r.params !== undefined) {
      if (!r.params || typeof r.params !== 'object' || Array.isArray(r.params)) return null
      const entries = Object.entries(r.params)
      if (entries.length > PARAM_MAX || entries.some(([, v]) => !(typeof v === 'number' || (typeof v === 'string' && v.length <= PARAM_VALUE_MAX)))) return null
      params = Object.fromEntries(entries) as Record<string, string | number>
    }
    return { plugin: r.plugin, key: r.key, rev: r.rev, ...(params ? { params } : {}) }
  } catch { return null }
}

/** 引擎错误 → 结构化代码(界面状态只存代码,渲染时再翻;原文进日志)。 */
const KNOWN_CODES = new Set(['key-taken', 'rule-cap', 'needs-review', 'invalid-template', 'invalid-rule', 'bad-params', 'rule-gone', 'not-found',
  'template-changed', 'rule-changed', 'instance-exists', 'vault-mismatch', 'update-blocked',
  'status-unknown', 'observe-incompatible', 'market-vault', 'forbidden', 'bad-request', 'legacy-rule', 'not-exportable', 'engine-unavailable'])
export function templateErrorCode(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code
  if (typeof code === 'string' && KNOWN_CODES.has(code)) return code
  return 'failed'
}
const CODE_TEXT: Record<string, string> = {
  'key-taken': 'automation.template.keyTaken',
  'rule-cap': 'automation.template.capReached',
  'needs-review': 'automation.template.err.review',
  'invalid-template': 'automation.template.err.invalid',
  'invalid-rule': 'automation.template.err.invalid',
  'update-blocked': 'automation.template.err.invalid',
  'bad-params': 'automation.template.err.params',
  'rule-gone': 'automation.template.err.gone',
  'not-found': 'automation.template.err.gone',
  'template-changed': 'automation.template.err.changed',
  'rule-changed': 'automation.template.err.changed',
  'instance-exists': 'automation.template.err.exists',
  'vault-mismatch': 'automation.template.err.vault',
  'plugin-paused': 'automation.template.err.pluginPaused',
  'no-response': 'automation.template.err.noResponse',
  'status-unknown': 'automation.market.err.statusUnknown',
  'observe-incompatible': 'automation.market.err.observe',
  // 换新版时规则绑在另一个库(客户端先核);引擎锁内核出的 vault-mismatch 在构建器里另给同一句
  'market-vault': 'automation.market.err.vaultMismatch',
  'forbidden': 'automation.market.err.forbidden',
  'bad-request': 'automation.market.err.badRequest',
  'legacy-rule': 'automation.market.err.legacy',
  'not-exportable': 'automation.market.err.notExportable',
  'engine-unavailable': 'automation.market.err.engine',
}
/** 代码 → 当前语言的一句话(cancelled 不出字)。 */
export const templateErrorText = (code: string): string => (code === 'cancelled' ? '' : t(CODE_TEXT[code] ?? 'automation.template.err.failed'))

/** 主窗里:向引擎要只读草稿,开构建器(未保存;顶上写来处,保存时带 origin)。什么都不建、不改。返回 'opened' 或错误代码。 */
export async function openTemplateDraft(req: TemplateDraftRequest): Promise<string> {
  try {
    const r = await draftPluginTemplate(await localEngine(), { plugin: req.plugin, key: req.key, params: req.params, rev: req.rev, locale: loc() })
    if (!r?.ok || !r.draft) throw new Error('template draft: bad response')
    useAutomation.getState().openTemplateDraft(r.draft, { pluginName: templatePluginName(req.plugin), templateName: typeof r.draft.desc === 'string' && r.draft.desc ? r.draft.desc : req.key })
    if (useAutomation.getState().builder?.template?.draft !== r.draft) return 'cancelled' // 构建器里有没存的,用户选了留下
    openAutomationPage()
    return 'opened'
  } catch (e) {
    console.warn(`[automation] template draft ${req.plugin}/${req.key} failed`, e)
    return templateErrorCode(e)
  }
}

/** 设置页(可能是浮窗)里打开要过目的模板:主窗做,等主窗回执;本窗就是主窗时直接做,开成了再关掉窗内设置。 */
export function requestTemplateDraft(req: TemplateDraftRequest): Promise<string> {
  const send = window.tangu?.requestMainAction
  if (windowKind() !== 'main' && send) {
    const sentAt = Date.now()
    return new Promise((resolve) => {
      const done = (code: string): void => { window.removeEventListener('storage', onStorage); clearTimeout(timer); resolve(code) }
      const onStorage = (e: StorageEvent): void => {
        if (e.key !== TEMPLATE_DRAFT_ACK_KEY || !e.newValue) return
        try {
          const a = JSON.parse(e.newValue) as { plugin?: unknown; key?: unknown; rev?: unknown; at?: unknown; result?: unknown }
          if (a.plugin === req.plugin && a.key === req.key && a.rev === req.rev && typeof a.at === 'number' && a.at >= sentAt && typeof a.result === 'string') done(a.result)
        } catch { /* 别的写法,不是这次的回执 */ }
      }
      const timer = setTimeout(() => done('no-response'), ACK_TIMEOUT_MS)
      window.addEventListener('storage', onStorage)
      send('open-automation-template', JSON.stringify(req))
    })
  }
  return openTemplateDraft(req).then((code) => {
    if (code === 'opened') useApp.getState().closeSettings()
    return code
  })
}
/** 「在自动化里查看」:开那条规则的详情(只导航)。 */
export function requestOpenRule(id: string): void {
  if (windowKind() !== 'main' && window.tangu?.requestMainAction) { window.tangu.requestMainAction('open-automation-rule', id); return }
  useApp.getState().closeSettings()
  openAutomationSelection({ kind: 'trigger', triggerId: id })
}

/** 主窗收到浮窗的请求(Root 的 main action)。open-automation-rule 只导航;open-automation-template 只要只读草稿,处理完写回执。 */
export function handleTemplateMainAction(action: string, payload: string | undefined): void {
  if (!payload) return
  if (action === 'open-automation-rule') {
    if (payload.length <= 200) openAutomationSelection({ kind: 'trigger', triggerId: payload })
    return
  }
  if (action !== 'open-automation-template') return
  const req = parseDraftRequest(payload)
  if (!req) return
  void openTemplateDraft(req).then((result) => {
    try { localStorage.setItem(TEMPLATE_DRAFT_ACK_KEY, JSON.stringify({ plugin: req.plugin, key: req.key, rev: req.rev, result, at: Date.now() })) } catch { /* 浮窗等不到回执会自己超时 */ }
  })
}

/** 列表行的搜索文本:带来源的规则多一个插件名(列表不加组头、不加图标)。 */
export const ruleSourceSearchText = (tr: Pick<MuseTriggerInfo, 'origin'>): string => tr.origin?.kind === 'plugin-template' && tr.origin.plugin ? ` ${templatePluginName(tr.origin.plugin)}` : ''

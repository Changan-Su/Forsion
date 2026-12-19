/**
 * 插件随包自动化模板的宿主侧(第 2 步,12-19):插件设置页的「自动化」组、自动化详情的「来源」、构建器的草稿都经这里。
 * 引擎接口只认这台电脑的桌面引擎(云端 404、手机 / 远程 403),所以一律走本机引擎(探针给的那份连接),
 * 不走 homeTarget()(设备页里它可能是被投射的那台)。
 * 设置页常在独立浮窗:开构建器 / 开规则详情要交给主窗做(requestMainAction),主窗重新向引擎要一次草稿 ——
 * 要过目的模板 enable / reset 只回草稿、不写盘,再要一次没有副作用。
 */
import { readTangu } from '../../amadeus/plugins/tanguSeam'
import { automationHost, usePluginStore } from '../../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../../amadeus/plugins/display'
import { enablePluginTemplate, listPlugins, resetPluginTemplate } from '../../services/backendService'
import { connectionTarget, homeTarget, type EngineTarget } from '../../services/engine/targets'
import { currentLocale, translate as t } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useAutomation } from '../../stores/automationStore'
import { windowKind } from '../../windowKind'
import type { MuseTriggerInfo, PluginTemplateInfo, PluginTemplateOpResult } from '../../types'
import { openAutomationPage, openAutomationSelection } from '../tanguPageNav'
import './messages'

/** 这台机器有没有本机引擎(手机 / 网页没有):没有就整组不出现。 */
export const templatesAvailable = (): boolean => automationHost()

/** 本机引擎的目标(等后端就绪,最多 timeoutMs)。等不到 → 抛错(调用方当「读失败」,不当「没有」)。 */
export async function localEngine(timeoutMs = 8000): Promise<EngineTarget> {
  const cfg = (await readTangu()?.waitBackend?.(timeoutMs)) ?? null
  if (!cfg) throw new Error(t('automation.template.noEngine'))
  return connectionTarget(cfg)
}

const loc = (): 'zh' | 'en' => (currentLocale() === 'zh' ? 'zh' : 'en')
const PARAM_REF = /\{\{param\.([^{}]*)\}\}/g

/** 模板名 / 说明(当前语言);说明里的 `{{param.x}}` 换成填过的值(没填过用缺省,都没有就原样留着)。 */
export function templateName(tpl: Pick<PluginTemplateInfo, 'key' | 'name'>): string {
  return tpl.name?.[loc()] || tpl.name?.en || tpl.name?.zh || tpl.key
}
export function templateDescription(tpl: Pick<PluginTemplateInfo, 'description' | 'params'>, values?: Record<string, string | number>): string {
  const raw = tpl.description?.[loc()] || tpl.description?.en || tpl.description?.zh || ''
  const defaults = Object.fromEntries((tpl.params ?? []).filter((p) => p.default !== undefined).map((p) => [p.key, p.default!]))
  return raw.replace(PARAM_REF, (m, k: string) => {
    const v = values && Object.hasOwn(values, k) ? values[k] : Object.hasOwn(defaults, k) ? defaults[k] : undefined
    return v === undefined ? m : String(v)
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

/** 「要过目」草稿的请求:主窗按它重新向引擎要草稿(reset = 换成新版那条路)。 */
export interface TemplateDraftRequest {
  plugin: string
  key: string
  params?: Record<string, string | number>
  reset?: boolean
  pluginName: string
  templateName: string
}

function parseDraftRequest(payload: string): TemplateDraftRequest | null {
  try {
    const r = JSON.parse(payload) as Partial<TemplateDraftRequest>
    if (typeof r.plugin !== 'string' || !/^[a-z0-9-]+$/.test(r.plugin) || typeof r.key !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(r.key)) return null
    const params = r.params && typeof r.params === 'object' && !Array.isArray(r.params)
      ? Object.fromEntries(Object.entries(r.params).filter(([, v]) => typeof v === 'string' || typeof v === 'number')) as Record<string, string | number>
      : undefined
    return { plugin: r.plugin, key: r.key, params, reset: r.reset === true, pluginName: String(r.pluginName ?? r.plugin).slice(0, 120), templateName: String(r.templateName ?? r.key).slice(0, 200) }
  } catch { return null }
}

/** 主窗里:向引擎要草稿,开构建器(未保存;顶上写来处,保存时带 origin)。引擎这回直接建好了(模板改成不用过目了)→ 开那条规则。 */
export async function openTemplateDraft(req: TemplateDraftRequest): Promise<PluginTemplateOpResult | null> {
  try {
    const target = await localEngine()
    const r = req.reset ? await resetPluginTemplate(target, req.plugin, req.key)
      : await enablePluginTemplate(target, { plugin: req.plugin, key: req.key, params: req.params, locale: loc() })
    if (!r.ok && r.error === 'needs-review' && r.draft) {
      useAutomation.getState().openTemplateDraft(r.draft, { pluginName: req.pluginName, templateName: req.templateName })
      openAutomationPage()
    } else if (r.ok) {
      useAutomation.getState().bump()
      openAutomationSelection({ kind: 'trigger', triggerId: r.trigger.id })
    } else useApp.getState().toast(r.detail || r.error, true)
    return r
  } catch (e) {
    useApp.getState().toast(String((e as Error)?.message || e), true)
    return null
  }
}

/** 设置页(可能是浮窗)里点「设置…」:主窗做;本窗就是主窗时直接做,并关掉窗内设置。 */
export function requestTemplateDraft(req: TemplateDraftRequest): void {
  if (windowKind() !== 'main' && window.tangu?.requestMainAction) { window.tangu.requestMainAction('open-automation-template', JSON.stringify(req)); return }
  useApp.getState().closeSettings()
  void openTemplateDraft(req)
}
/** 「在自动化里查看」:开那条规则的详情。 */
export function requestOpenRule(id: string): void {
  if (windowKind() !== 'main' && window.tangu?.requestMainAction) { window.tangu.requestMainAction('open-automation-rule', id); return }
  useApp.getState().closeSettings()
  openAutomationSelection({ kind: 'trigger', triggerId: id })
}

/** 主窗收到浮窗的请求(Root 的 main action)。 */
export function handleTemplateMainAction(action: string, payload: string | undefined): void {
  if (!payload) return
  if (action === 'open-automation-rule' && payload.length <= 200) openAutomationSelection({ kind: 'trigger', triggerId: payload })
  if (action === 'open-automation-template') {
    const req = parseDraftRequest(payload)
    if (req) void openTemplateDraft(req)
  }
}

/** 列表行的搜索文本:带来源的规则多一个插件名(列表不加组头、不加图标)。 */
export const ruleSourceSearchText = (tr: Pick<MuseTriggerInfo, 'origin'>): string => tr.origin?.plugin ? ` ${templatePluginName(tr.origin.plugin)}` : ''

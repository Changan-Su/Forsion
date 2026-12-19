/**
 * 插件设置页里的「自动化」组(插件附带自动化第 2 步,12-19;对照图 details.html seq-1…5 / cap、details2.html review-row):
 * 该插件有随包模板才出现;每行 = 名称 + 一行淡字说明 + 行尾开关(默认关)。
 *  - 有参数的 / 要过目的:行尾「设置…」;有参数的原地向下展开参数格 +「打开 / 取消」,打开后行尾是「设置…」+ 开关;
 *    要过目的点「设置…」开成构建器里的草稿(主窗做,只读草稿接口),保存才生效。
 *  - 已打开的行下「在自动化里查看」。开关 = set-enabled(只翻这一条的 enabled,用户语义),不重建、不碰内容。
 *  - 到规则上限(列表回包里的 ruleCount / maxRules):还没建的那几行开关、「打开」都不可用,行下说明;已建的照常开关。
 *  - 读列表失败:整组一行错误 + 重试,不当成「没有模板」。这台机器没有本机引擎(手机 / 网页)整组不出现。
 * 返修(12-19):只调只读列表(`sync=0`,不再并发拉规则列表);每行一把同步锁,刷新完才解锁;
 * 参数格按「插件 + 模板 + 模板版本」认,换插件或模板升版就收起清空;状态里只存错误代码,渲染时再翻。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Workflow } from 'lucide-react'
import { useI18n } from '../i18n'
import { enablePluginTemplate, getPluginTemplates, setPluginTemplateEnabled } from '../services/backendService'
import type { EngineTarget } from '../services/engine/targets'
import { useAutomation } from '../stores/automationStore'
import type { PluginTemplateInfo, PluginTemplateList } from '../types'
import {
  localEngine, requestOpenRule, requestTemplateDraft, requiredParams, templateDescription, templateErrorCode, templateErrorText, templateName,
  templatesAvailable,
} from '../views/automation/pluginTemplates'
import { SettingsPanel, SettingsRow, SettingsSwitch } from './SettingsPrimitives'
import './pluginSettings.css'

/** 参数格的身份:插件 + 模板 + 模板版本。换插件 / 模板升版就不是同一张表了。 */
const formId = (plugin: string, tpl: Pick<PluginTemplateInfo, 'key' | 'rev'>): string => `${plugin}\n${tpl.key}\n${tpl.rev ?? ''}`

type Params = Record<string, string | number>

export function PluginAutomationGroup({ pluginId }: { pluginId: string; pluginName?: string }) {
  const { t, locale } = useI18n()
  const [data, setData] = useState<PluginTemplateList | null>(null)
  const [failed, setFailed] = useState(false)
  // 行锁:ref 是同步的那把(同一拍里连点两下也只进一次),state 只用来渲染
  const busyRef = useRef(new Set<string>())
  const [busyRows, setBusyRows] = useState<ReadonlySet<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const loadGen = useRef(0)
  const pluginRef = useRef(pluginId)
  pluginRef.current = pluginId
  const supported = templatesAvailable() && /^[a-z0-9-]+$/.test(pluginId)

  const load = useCallback(async (): Promise<void> => {
    const gen = ++loadGen.current
    try {
      const list = await getPluginTemplates(await localEngine(), pluginId)
      if (gen !== loadGen.current) return // 更新的一次已经发出:旧结果不认
      setData(list)
      setFailed(false)
    } catch (e) {
      if (gen !== loadGen.current) return
      console.warn(`[automation] plugin "${pluginId}" templates unreadable`, e)
      setFailed(true) // 读失败 ≠ 没有模板:整组留着,一行错误 + 重试
    }
  }, [pluginId])
  useEffect(() => {
    setData(null); setFailed(false); setOpen(null); setValues({}); setNotes({})
    busyRef.current = new Set(); setBusyRows(new Set())
    if (supported) void load()
    return () => { loadGen.current++ }
  }, [supported, load])
  // 模板升版 / 变成已建:展开着的那张表不再是这一版的,收起并清空
  useEffect(() => {
    if (open && data && !data.templates.some((x) => !x.instance && !x.invalid && formId(pluginId, x) === open)) { setOpen(null); setValues({}) }
  }, [data, open, pluginId])

  if (!supported) return null
  if (failed) {
    return (
      <SettingsPanel className="plugin-automation-group" icon={<Workflow size={16} />} title={t('automation.template.group')} description={t('automation.template.groupDesc')}>
        <SettingsRow fit="inline" className="plugin-automation-error" anchor="automation-templates" label={t('automation.template.loadFailed')}
          control={<button type="button" className="btn ghost sm" onClick={() => { setFailed(false); void load() }}>{t('automation.template.retry')}</button>} />
      </SettingsPanel>
    )
  }
  if (!data || !data.templates.length) return null

  const atCap = data.ruleCount >= data.maxRules
  const capRow = atCap ? data.templates.find((x) => !x.instance && !x.invalid)?.key : undefined

  /** 一行一次只做一件事;结果(错误代码)等列表刷新完再落,刷新完才解锁。换了插件 → 这份结果不认。 */
  const runRow = async (key: string, task: (target: EngineTarget) => Promise<string | null>): Promise<string | null> => {
    if (busyRef.current.has(key)) return 'busy'
    const plugin = pluginId
    busyRef.current.add(key)
    setBusyRows(new Set(busyRef.current))
    setNotes(({ [key]: _drop, ...rest }) => rest)
    let code: string | null
    try {
      code = await task(await localEngine())
      useAutomation.getState().bump()
    } catch (e) {
      code = templateErrorCode(e)
      console.warn(`[automation] plugin "${plugin}" template "${key}" failed`, e)
    }
    await load()
    if (pluginRef.current !== plugin) return code
    busyRef.current.delete(key)
    setBusyRows(new Set(busyRef.current))
    if (code && code !== 'cancelled') setNotes((n) => ({ ...n, [key]: code! }))
    return code
  }

  /** 要过目的:主窗开只读草稿;等主窗回执(opened 才算成)。 */
  const openDraft = async (tpl: PluginTemplateInfo, params?: Params): Promise<string | null> => {
    if (!tpl.rev) return 'invalid-template'
    const code = await requestTemplateDraft({ plugin: pluginId, key: tpl.key, rev: tpl.rev, ...(params ? { params } : {}) })
    return code === 'opened' ? null : code
  }

  /** 有实例:set-enabled 只翻这一条;插件停用中打开 → 引擎压住,行下说明。 */
  const flip = (tpl: PluginTemplateInfo, next: boolean) => runRow(tpl.key, async (target) => {
    const r = await setPluginTemplateEnabled(target, { id: tpl.instance!.id, plugin: pluginId, key: tpl.key, enabled: next })
    return next && r.pausedByPlugin ? 'plugin-paused' : null
  })

  /** 没实例:按看到的这一版模板建(params 不给 = 用缺省)。模板改成要过目了 → 改开草稿。 */
  const create = (tpl: PluginTemplateInfo, params?: Params) => runRow(tpl.key, async (target) => {
    const r = await enablePluginTemplate(target, { plugin: pluginId, key: tpl.key, params, locale: locale === 'zh' ? 'zh' : 'en', ...(tpl.rev ? { rev: tpl.rev } : {}) })
    if (r.ok) return r.trigger.pausedByPlugin ? 'plugin-paused' : null
    if (r.error === 'needs-review') return openDraft(tpl, params)
    return r.error || 'failed'
  })

  const paramValues = (tpl: PluginTemplateInfo): Params | null => {
    const out: Params = {}
    for (const p of tpl.params) {
      const raw = (values[p.key] ?? (p.default !== undefined ? String(p.default) : '')).trim()
      if (!raw) { if (p.default === undefined) return null; continue }
      if (p.type === 'number') { const n = Number(raw); if (!Number.isFinite(n)) return null; out[p.key] = n }
      else out[p.key] = raw
    }
    return out
  }

  const setUp = (tpl: PluginTemplateInfo): void => {
    if (tpl.instance) { requestOpenRule(tpl.instance.id); return } // 已建的改参数 = 在自动化里改那条规则
    if (tpl.params.length) {
      const id = formId(pluginId, tpl)
      setOpen(open === id ? null : id)
      setValues({})
      return
    }
    void runRow(tpl.key, () => openDraft(tpl))
  }

  return (
    <SettingsPanel className="plugin-automation-group" icon={<Workflow size={16} />} title={t('automation.template.group')} description={t('automation.template.groupDesc')}>
      {data.templates.map((tpl) => {
        const name = templateName(tpl)
        if (tpl.invalid) {
          return <SettingsRow key={tpl.key} fit="inline" className="plugin-automation-row is-invalid" anchor={`automation-template:${tpl.key}`} label={name}
            description={t('automation.template.invalid', { reason: tpl.invalid })} />
        }
        const inst = tpl.instance
        const on = !!inst?.enabled
        // 开关、「设置…」、展开后的「打开」同一套不可用条件:这一行在忙,或还没建而已到上限
        const rowDisabled = busyRows.has(tpl.key) || (!inst && atCap)
        const hasSetUp = tpl.params.length > 0 || tpl.needsReview
        // 有开关:已建的;或不用过目、也没有必填参数的(直接用缺省建)
        const hasSwitch = !!inst || (!tpl.needsReview && requiredParams(tpl).length === 0)
        const isOpen = !inst && open === formId(pluginId, tpl)
        const noteCode = notes[tpl.key] ?? (inst?.pausedByPlugin ? 'plugin-paused' : undefined)
        const note = noteCode ? templateErrorText(noteCode) : capRow === tpl.key ? t('automation.template.capReached') : ''
        const desc = <>
          <span>{templateDescription(tpl)}</span>
          {on && inst && <button type="button" className="plugin-automation-link" onClick={() => requestOpenRule(inst.id)}>{t('automation.template.viewInAutomations')}</button>}
          {note && <span className="plugin-automation-note" role="status">{note}</span>}
        </>
        const control = (hasSetUp || hasSwitch) ? <div className="plugin-automation-control">
          {hasSetUp && <button type="button" className={`btn ghost sm${isOpen ? ' is-open' : ''}`} aria-expanded={tpl.params.length && !inst ? isOpen : undefined}
            disabled={rowDisabled} data-template-setup={tpl.key} onClick={() => setUp(tpl)}>{t('automation.template.setUp')}</button>}
          {hasSwitch && <SettingsSwitch checked={on} label={name} disabled={rowDisabled} data-template-switch={tpl.key}
            onChange={(next) => void (inst ? flip(tpl, next) : next ? create(tpl) : Promise.resolve())} />}
        </div> : undefined
        const ready = isOpen ? paramValues(tpl) : null
        return (
          <React.Fragment key={tpl.key}>
            <SettingsRow fit="inline" className="plugin-automation-row" anchor={`automation-template:${tpl.key}`} label={name} description={desc} control={control} />
            {isOpen && (
              <div className="plugin-automation-params" data-template-params={tpl.key}>
                {tpl.params.map((p) => {
                  const label = p.name?.[locale === 'zh' ? 'zh' : 'en'] || p.name?.en || p.key
                  return (
                    <label key={p.key} className="plugin-automation-field">
                      <span>{label}</span>
                      <input type={p.type === 'number' ? 'number' : 'text'} aria-label={label} data-template-param={p.key} maxLength={1000}
                        value={values[p.key] ?? (p.default !== undefined ? String(p.default) : '')}
                        onChange={(e) => setValues((v) => ({ ...v, [p.key]: e.target.value }))} />
                    </label>
                  )
                })}
                <div className="plugin-automation-actions">
                  <button type="button" className="btn ghost sm" disabled={busyRows.has(tpl.key)} onClick={() => { setOpen(null); setValues({}) }}>{t('automation.template.cancel')}</button>
                  <button type="button" className="btn primary sm" data-template-turn-on={tpl.key} disabled={!ready || rowDisabled}
                    onClick={() => {
                      if (!ready) return
                      void (tpl.needsReview ? runRow(tpl.key, () => openDraft(tpl, ready)) : create(tpl, ready)).then((code) => {
                        // 主窗确认开成了(或实例建好了)才收起;失败留着表,行下说明
                        if ((code === null || code === 'plugin-paused') && pluginRef.current === pluginId) { setOpen(null); setValues({}) }
                      })
                    }}>{t('automation.template.turnOn')}</button>
                </div>
              </div>
            )}
          </React.Fragment>
        )
      })}
    </SettingsPanel>
  )
}

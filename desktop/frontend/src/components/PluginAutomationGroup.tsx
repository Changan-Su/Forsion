/**
 * 插件设置页里的「自动化」组(插件附带自动化第 2 步,12-19;对照图 details.html seq-1…5 / cap、details2.html review-row):
 * 该插件有随包模板才出现;每行 = 名称 + 一行淡字说明 + 行尾开关(默认关)。
 *  - 有参数的 / 要过目的:行尾「设置…」;有参数的原地向下展开参数格 +「打开 / 取消」,打开后行尾是「设置…」+ 开关;
 *    要过目的点「设置…」开成构建器里的草稿(主窗做),保存才生效。
 *  - 已打开的行下「在自动化里查看」。关 = 现有规则接口关掉(actor:'user');再开 = 开回来,不重建。
 *  - 到 50 条上限:还没建的那几行开关不可用,行下说明;已建的照常开关。无效模板:行置灰 + 原因。
 *  - 读列表失败:整组一行错误 + 重试,不当成「没有模板」。这台机器没有本机引擎(手机 / 网页)整组不出现。
 * 只接界面:引擎的落盘格式和权限判断一样不动(接口见 tangu-agent routes/special.ts「插件随包自动化模板」)。
 */
import React, { useCallback, useEffect, useState } from 'react'
import { Workflow } from 'lucide-react'
import { useI18n } from '../i18n'
import { getMuseTriggers, getPluginTemplates, enablePluginTemplate, saveMuseTrigger } from '../services/backendService'
import type { EngineTarget } from '../services/engine/targets'
import { useAutomation } from '../stores/automationStore'
import type { MuseTriggerInfo, PluginTemplateInfo } from '../types'
import { triggerToUpsert } from '../views/automation/lib'
import {
  localEngine, requestOpenRule, requestTemplateDraft, requiredParams, templateDescription, templateName, templatesAvailable,
} from '../views/automation/pluginTemplates'
import { SettingsPanel, SettingsRow, SettingsSwitch } from './SettingsPrimitives'
import { panelToast } from './PanelNotice'
import './pluginSettings.css'

/** 引擎的规则上限(museTriggers MAX_TRIGGERS):模板不算,只算已经建出来的规则。 */
const MAX_RULES = 50
const isCapError = (msg: string): boolean => /上限|limit/i.test(msg) && /50/.test(msg)

type Loaded = { templates: PluginTemplateInfo[]; triggers: MuseTriggerInfo[] }

export function PluginAutomationGroup({ pluginId, pluginName }: { pluginId: string; pluginName: string }) {
  const { t, locale } = useI18n()
  const [data, setData] = useState<Loaded | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [rowNote, setRowNote] = useState<{ key: string; text: string } | null>(null)
  const supported = templatesAvailable() && /^[a-z0-9-]+$/.test(pluginId)

  const load = useCallback(async (): Promise<void> => {
    try {
      const target = await localEngine()
      const [templates, triggers] = await Promise.all([getPluginTemplates(target, pluginId), getMuseTriggers(target)])
      if (!Array.isArray(triggers)) throw new Error('rules: bad response')
      setData({ templates, triggers })
      setFailed(false)
    } catch (e) {
      console.warn(`[automation] plugin "${pluginId}" templates unreadable`, e)
      setFailed(true) // 读失败 ≠ 没有模板:整组留着,一行错误 + 重试
    }
  }, [pluginId])
  useEffect(() => {
    setData(null); setFailed(false); setOpen(null); setRowNote(null)
    if (supported) void load()
  }, [supported, load])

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

  const atCap = data.triggers.length >= MAX_RULES
  const capRow = atCap ? data.templates.find((x) => !x.instance && !x.invalid)?.key : undefined
  const ruleOf = (id: string): MuseTriggerInfo | undefined => data.triggers.find((r) => r.id === id)

  const run = async (key: string, task: (target: EngineTarget) => Promise<void>): Promise<void> => {
    setBusy(key)
    setRowNote(null)
    try {
      await task(await localEngine())
      useAutomation.getState().bump()
    } catch (e) {
      const msg = String((e as Error)?.message || e)
      if (isCapError(msg)) setRowNote({ key, text: t('automation.template.capReached') })
      else panelToast(msg, true)
    } finally {
      setBusy(null)
      await load()
    }
  }

  /** 有实例:现有规则接口翻开关(actor:'user'),不重建。 */
  const flip = (tpl: PluginTemplateInfo, on: boolean): Promise<void> => run(tpl.key, async (target) => {
    const rule = tpl.instance && ruleOf(tpl.instance.id)
    if (!rule) throw new Error('rule not found')
    await saveMuseTrigger(target, { ...triggerToUpsert(rule), actor: 'user', enabled: on, ...(on ? { observe: false } : {}) })
  })

  /** 没实例:按模板建(params 不给 = 用缺省)。要过目的这回交草稿 → 主窗开构建器。 */
  const enable = (tpl: PluginTemplateInfo, params?: Record<string, string | number>): Promise<void> => run(tpl.key, async (target) => {
    const r = await enablePluginTemplate(target, { plugin: pluginId, key: tpl.key, params, locale: locale === 'zh' ? 'zh' : 'en' })
    if (r.ok) { setOpen(null); return }
    if (r.error === 'needs-review') { setOpen(null); requestTemplateDraft({ plugin: pluginId, key: tpl.key, params, pluginName, templateName: templateName(tpl) }); return }
    if (r.error === 'key-taken') { setRowNote({ key: tpl.key, text: t('automation.template.keyTaken') }); return }
    throw new Error(r.detail || r.error)
  })

  const paramValues = (tpl: PluginTemplateInfo): Record<string, string | number> | null => {
    const out: Record<string, string | number> = {}
    for (const p of tpl.params) {
      const raw = (values[`${tpl.key}.${p.key}`] ?? (p.default !== undefined ? String(p.default) : '')).trim()
      if (!raw) { if (p.default === undefined) return null; continue }
      if (p.type === 'number') { const n = Number(raw); if (!Number.isFinite(n)) return null; out[p.key] = n }
      else out[p.key] = raw
    }
    return out
  }

  const setUp = (tpl: PluginTemplateInfo): void => {
    if (tpl.instance) { requestOpenRule(tpl.instance.id); return } // 已建的改参数 = 在自动化里改那条规则
    if (tpl.params.length) { setOpen(open === tpl.key ? null : tpl.key); return }
    requestTemplateDraft({ plugin: pluginId, key: tpl.key, pluginName, templateName: templateName(tpl) })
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
        const rule = inst ? ruleOf(inst.id) : undefined
        const on = !!inst?.enabled
        const blocked = !inst && atCap
        const rowBusy = busy === tpl.key
        const hasSetUp = tpl.params.length > 0 || tpl.needsReview
        // 有开关:已建的;或不用过目、也没有必填参数的(直接用缺省建)
        const hasSwitch = !!inst || (!tpl.needsReview && requiredParams(tpl).length === 0)
        const note = rowNote?.key === tpl.key ? rowNote.text : capRow === tpl.key ? t('automation.template.capReached') : ''
        const desc = <>
          <span>{templateDescription(tpl, rule?.origin?.params)}</span>
          {on && inst && <button type="button" className="plugin-automation-link" onClick={() => requestOpenRule(inst.id)}>{t('automation.template.viewInAutomations')}</button>}
          {note && <span className="plugin-automation-note" role="status">{note}</span>}
        </>
        const control = (hasSetUp || hasSwitch) ? <div className="plugin-automation-control">
          {hasSetUp && <button type="button" className={`btn ghost sm${open === tpl.key ? ' is-open' : ''}`} aria-expanded={tpl.params.length && !inst ? open === tpl.key : undefined}
            disabled={rowBusy || blocked} data-template-setup={tpl.key} onClick={() => setUp(tpl)}>{t('automation.template.setUp')}</button>}
          {hasSwitch && <SettingsSwitch checked={on} label={name} disabled={rowBusy || blocked} data-template-switch={tpl.key}
            onChange={(next) => void (inst ? flip(tpl, next) : next ? enable(tpl) : Promise.resolve())} />}
        </div> : undefined
        const ready = paramValues(tpl)
        return (
          <React.Fragment key={tpl.key}>
            <SettingsRow fit="inline" className="plugin-automation-row" anchor={`automation-template:${tpl.key}`} label={name} description={desc} control={control} />
            {open === tpl.key && !inst && (
              <div className="plugin-automation-params" data-template-params={tpl.key}>
                {tpl.params.map((p) => {
                  const id = `${tpl.key}.${p.key}`
                  const label = p.name?.[locale === 'zh' ? 'zh' : 'en'] || p.name?.en || p.key
                  return (
                    <label key={p.key} className="plugin-automation-field">
                      <span>{label}</span>
                      <input type={p.type === 'number' ? 'number' : 'text'} aria-label={label} data-template-param={p.key}
                        value={values[id] ?? (p.default !== undefined ? String(p.default) : '')}
                        onChange={(e) => setValues((v) => ({ ...v, [id]: e.target.value }))} />
                    </label>
                  )
                })}
                <div className="plugin-automation-actions">
                  <button type="button" className="btn ghost sm" onClick={() => setOpen(null)}>{t('automation.template.cancel')}</button>
                  <button type="button" className="btn primary sm" data-template-turn-on={tpl.key} disabled={!ready || rowBusy}
                    onClick={() => {
                      if (!ready) return
                      if (tpl.needsReview) { setOpen(null); requestTemplateDraft({ plugin: pluginId, key: tpl.key, params: ready, pluginName, templateName: name }) }
                      else void enable(tpl, ready)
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

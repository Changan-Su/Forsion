/**
 * 自动化详情「规则配置」里的来源(插件随包模板,第 2 步):一格「来源 / From」= 插件名,点了开那个插件的设置页;
 * 用户改过(edited)且插件出了新版时下面一行「插件有新版 · 查看差异　换成新版」。
 * 查看差异只原地列出新版的名字和说明(列表接口不带规则本体,不做逐字段 diff);换成新版 = reset,要过目的按接口返回开草稿。
 */
import React, { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useAutomation } from '../../stores/automationStore'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import { getPluginTemplates, resetPluginTemplate } from '../../services/backendService'
import type { MuseTriggerInfo, PluginTemplateInfo } from '../../types'
import { loadEnginePluginNames, localEngine, pluginSettingsTab, templateDescription, templateName, templatePluginName, templatesAvailable } from './pluginTemplates'

export const RuleOriginFacts: React.FC<{ tr: MuseTriggerInfo }> = ({ tr }) => {
  const { t } = useI18n()
  const origin = tr.origin
  const [, rerender] = useState(0)
  usePluginStore((s) => s.plugins) // 插件名跟着插件表走
  const [tpl, setTpl] = useState<PluginTemplateInfo | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => { void loadEnginePluginNames().then(() => rerender((n) => n + 1)) }, [])
  // 只有改过的才去问有没有新版(列表接口会顺手同步一次没改过的实例);问不到就不显示那一行
  useEffect(() => {
    setTpl(null)
    setDiffOpen(false)
    if (!origin || !tr.edited || !templatesAvailable()) return
    let live = true
    void localEngine().then((target) => getPluginTemplates(target, origin.plugin)).then((list) => {
      if (live) setTpl(list.find((x) => x.key === origin.key) ?? null)
    }).catch(() => {})
    return () => { live = false }
  }, [origin?.plugin, origin?.key, origin?.rev, tr.edited, tr.rev])
  if (!origin) return null
  const name = templatePluginName(origin.plugin)
  const inst = tpl?.instance
  const update = !!(tr.edited && inst && inst.id === tr.id && inst.updateAvailable)

  const useNew = async (): Promise<void> => {
    if (!tpl) return
    setBusy(true)
    try {
      const r = await resetPluginTemplate(await localEngine(), origin.plugin, origin.key)
      if (r.ok) { useAutomation.getState().bump(); useApp.getState().toast(t('automation.template.updated')) }
      else if (r.error === 'needs-review' && r.draft) useAutomation.getState().openTemplateDraft(r.draft, { pluginName: name, templateName: templateName(tpl) })
      else useApp.getState().toast(r.detail || r.error, true)
    } catch (e) {
      useApp.getState().toast(String((e as Error)?.message || e), true)
    } finally { setBusy(false) }
  }

  return <>
    <span className="auto-fact" data-rule-origin={origin.plugin}><b>{t('automation.template.from')}</b>
      <button type="button" className="auto-link" onClick={() => useApp.getState().openSettings(pluginSettingsTab(origin.plugin))}>{name}</button>
    </span>
    {update && <span className="auto-fact auto-fact-line" data-rule-update>
      {t('automation.template.updateAvailable')} ·
      <button type="button" className="auto-link" data-rule-diff-toggle="" aria-expanded={diffOpen} onClick={() => setDiffOpen((v) => !v)}>{t('automation.template.seeChanges')}</button>
      {inst?.updateBlocked
        ? <span className="auto-fact-note">{t('automation.template.updateBlocked', { reason: inst.updateBlocked })}</span>
        : <button type="button" className="auto-link auto-link-gap" data-rule-use-new="" disabled={busy} onClick={() => void useNew()}>{t('automation.template.useNewVersion')}</button>}
    </span>}
    {update && diffOpen && tpl && <span className="auto-fact auto-fact-line auto-template-diff" data-rule-diff>
      <strong>{templateName(tpl)}</strong>
      {!!templateDescription(tpl, origin.params) && <span>{templateDescription(tpl, origin.params)}</span>}
    </span>}
  </>
}

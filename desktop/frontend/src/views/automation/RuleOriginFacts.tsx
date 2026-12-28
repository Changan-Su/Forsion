/**
 * 自动化详情「规则配置」里的来源(插件随包模板,第 2 步):一格「来源 / From」= 插件名,点了开那个插件的设置页;
 * 用户改过(edited)且插件出了新版时下面一行「插件有新版 · 查看差异　换成新版」。
 * 查看差异只原地列出新版的名字和说明(列表接口不带规则本体,不做逐字段 diff);换成新版 = reset,要过目的按接口返回开草稿。
 * 返修(12-19):列表走只读接口;换成新版带看到的模板版本(rev)和规则版本(expectedRev),对不上 409 → 重读并请用户再确认。
 * 第 3 步:商店来的(origin.kind=market)写「来源：商店 · 条目名」,点了开商店的那一条;条目模板出了新版(rev 变了)多一行,
 * 「换成新版」= 用新版重开草稿(带这条规则的 id 和版本,保存才落盘)。
 */
import React, { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { useAutomation } from '../../stores/automationStore'
import { usePluginStore } from '../../amadeus/plugins/pluginStore'
import { getPluginTemplates, resetPluginTemplate } from '../../services/backendService'
import { getMarketDetail } from '../../services/marketService'
import type { MuseTriggerInfo, MuseTriggerOrigin, PluginTemplateInfo } from '../../types'
import { requestMarketDraft } from './marketAutomation'
import { loadEnginePluginNames, localEngine, pluginSettingsTab, templateDescription, templateErrorCode, templateErrorText, templateName, templatePluginName, templatesAvailable } from './pluginTemplates'

type PluginOrigin = Extract<MuseTriggerOrigin, { kind: 'plugin-template' }>
type MarketOrigin = Extract<MuseTriggerOrigin, { kind: 'market' }>

export const RuleOriginFacts: React.FC<{ tr: MuseTriggerInfo }> = ({ tr }) => {
  const o = tr.origin
  if (!o) return null
  return o.kind === 'market' ? <MarketOriginFacts tr={tr} origin={o} /> : <PluginOriginFacts tr={tr} origin={o} />
}

/** 商店来的规则:条目名问商店(读不到就写条目 id、并说「查不到商店状态」);商店模板的内容指纹 rev 和规则记的不一样 = 有新版
 *  (服务端和引擎用同一个指纹算法;只改版本号不改内容不算新版)。 */
const MarketOriginFacts: React.FC<{ tr: MuseTriggerInfo; origin: MarketOrigin }> = ({ tr, origin }) => {
  const { t } = useI18n()
  const [item, setItem] = useState<{ name: string; rev: string } | null>(null)
  const [unknown, setUnknown] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setItem(null); setUnknown(false)
    let live = true
    void getMarketDetail(origin.itemId).then((d) => { if (live) setItem({ name: d.name, rev: typeof d.automation?.rev === 'string' ? d.automation.rev : '' }) })
      .catch((e) => { console.warn(`[automation] store item "${origin.itemId}" unreadable`, e); if (live) setUnknown(true) })
    return () => { live = false }
  }, [origin.itemId, origin.rev])
  const update = !!(item?.rev && origin.rev && item.rev !== origin.rev)
  const useNew = async (): Promise<void> => {
    setBusy(true)
    try {
      const code = await requestMarketDraft(origin.itemId, tr.id)
      if (code !== 'opened' && code !== 'cancelled') useApp.getState().toast(templateErrorText(code), true)
    } finally { setBusy(false) }
  }
  return <>
    <span className="auto-fact" data-rule-origin="market" data-market-item={origin.itemId}><b>{t('automation.template.from')}</b>
      <button type="button" className="auto-link" onClick={() => useApp.getState().openMarket(undefined, { itemId: origin.itemId })}>{t('automation.market.store')} · {item?.name || origin.itemId}</button>
    </span>
    {unknown && <span className="auto-fact auto-fact-line" data-rule-store-unknown>{t('automation.market.storeUnknown')}</span>}
    {update && <span className="auto-fact auto-fact-line" data-rule-update>
      {t('automation.market.updateAvailable')} ·
      <button type="button" className="auto-link auto-link-gap" data-rule-use-new="" disabled={busy} onClick={() => void useNew()}>{t('automation.template.useNewVersion')}</button>
    </span>}
  </>
}

const PluginOriginFacts: React.FC<{ tr: MuseTriggerInfo; origin: PluginOrigin }> = ({ tr, origin }) => {
  const { t } = useI18n()
  const [, rerender] = useState(0)
  usePluginStore((s) => s.plugins) // 插件名跟着插件表走
  const [tpl, setTpl] = useState<PluginTemplateInfo | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => { void loadEnginePluginNames().then(() => rerender((n) => n + 1)) }, [])
  // 只有改过的才去问有没有新版(只读列表,不同步不写);问不到就不显示那一行
  useEffect(() => {
    setTpl(null)
    setDiffOpen(false)
    if (!tr.edited || !templatesAvailable()) return
    let live = true
    void localEngine().then((target) => getPluginTemplates(target, origin.plugin)).then((list) => {
      if (live) setTpl(list.templates.find((x) => x.key === origin.key) ?? null)
    }).catch((e) => console.warn(`[automation] templates of "${origin.plugin}" unreadable`, e))
    return () => { live = false }
  }, [origin.plugin, origin.key, origin.rev, tr.edited, tr.rev, reload])
  const name = templatePluginName(origin.plugin)
  const inst = tpl?.instance
  const update = !!(tr.edited && inst && inst.id === tr.id && inst.updateAvailable)

  const useNew = async (): Promise<void> => {
    if (!tpl) return
    setBusy(true)
    try {
      const r = await resetPluginTemplate(await localEngine(), origin.plugin, origin.key, { ...(tpl.rev ? { rev: tpl.rev } : {}), ...(tr.rev ? { expectedRev: tr.rev } : {}) })
      if (r.ok) { useAutomation.getState().bump(); useApp.getState().toast(t('automation.template.updated')) }
      else if (r.error === 'needs-review' && r.draft) useAutomation.getState().openTemplateDraft(r.draft, { pluginName: name, templateName: templateName(tpl) })
      else { console.warn(`[automation] use new version of ${origin.plugin}/${origin.key}:`, r.detail ?? r.error); useApp.getState().toast(templateErrorText(r.error || 'failed'), true) }
    } catch (e) {
      const code = templateErrorCode(e)
      console.warn(`[automation] use new version of ${origin.plugin}/${origin.key} failed`, e)
      if (code === 'template-changed' || code === 'rule-changed') { useAutomation.getState().bump(); setReload((n) => n + 1) }
      useApp.getState().toast(templateErrorText(code), true)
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

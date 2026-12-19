/**
 * 自动化详情「更多操作 › 发布到商店」(第 3 步,12-19):向本机引擎要只读导出(去掉运行态和库,本机值换成参数位),
 * 弹窗里列流程摘要和参数表(名字可改、中英都要),「保存为文件」打成 `<名称>.automation.zip`(automation.json + 可选 README.md),
 * 存完打开商店的投稿页。整个过程不改这条规则、不写引擎。
 */
import React, { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { exportAutomation } from '../../services/backendService'
import { DialogOverlay } from '../../amadeus/components/DialogOverlay'
import { useEscape } from '../../amadeus/components/Dialogs'
import { AutomationFlow } from '../../components/MarketAutomationParts'
import type { AutomationExportResult, MarketAutomationFacts, MuseTriggerInfo } from '../../types'
import { localEngine } from './pluginTemplates'
import './messages'

type Tpl = AutomationExportResult['template']
type Pair = { zh: string; en: string }
const FILE_MAX = 32 * 1024
const filled = (p: Pair): boolean => !!p.zh.trim() && !!p.en.trim()
const trimPair = (p: Pair): Pair => ({ zh: p.zh.trim(), en: p.en.trim() })
/** 文件名里不许的字符换成「-」,太长截断。 */
const fileBase = (name: string): string => (name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 60) || 'automation')

/** 按当前编辑拼出要写进包里的 automation.json(说明两种语言都空 = 不带)。 */
export function publishedTemplate(tpl: Tpl, name: Pair, desc: Pair, paramNames: Record<string, Pair>): Tpl {
  const out: Tpl = { ...tpl, name: trimPair(name) }
  if (desc.zh.trim() || desc.en.trim()) out.description = trimPair(desc)
  else delete out.description
  if (tpl.params?.length) out.params = tpl.params.map((p) => ({ ...p, name: trimPair(paramNames[p.key] ?? p.name) }))
  return out
}

export const PublishAutomationDialog: React.FC<{ tr: MuseTriggerInfo; onClose: () => void }> = ({ tr, onClose }) => {
  const { t } = useI18n()
  useEscape(onClose)
  const [data, setData] = useState<AutomationExportResult | null>(null)
  const [error, setError] = useState('')
  const [name, setName] = useState<Pair>({ zh: '', en: '' })
  const [desc, setDesc] = useState<Pair>({ zh: '', en: '' })
  const [paramNames, setParamNames] = useState<Record<string, Pair>>({})
  const [readme, setReadme] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void localEngine().then((target) => exportAutomation(target, tr.id)).then((r) => {
      if (!live) return
      if (!r?.ok || !r.template) throw new Error('export: bad response')
      setData(r)
      setName({ zh: r.template.name?.zh ?? '', en: r.template.name?.en ?? '' })
      setDesc({ zh: r.template.description?.zh ?? '', en: r.template.description?.en ?? '' })
      setParamNames(Object.fromEntries((r.template.params ?? []).map((p) => [p.key, { zh: p.name?.zh ?? '', en: p.name?.en ?? '' }])))
    }).catch((e) => {
      console.warn(`[automation] export ${tr.id} failed`, e)
      if (live) setError(String((e as { detail?: unknown })?.detail || (e as Error)?.message || e))
    })
    return () => { live = false }
  }, [tr.id])

  const tpl = useMemo(() => (data ? publishedTemplate(data.template, name, desc, paramNames) : null), [data, name, desc, paramNames])
  const json = useMemo(() => (tpl ? JSON.stringify(tpl, null, 2) : ''), [tpl])
  const facts = useMemo<MarketAutomationFacts | null>(() => {
    if (!tpl) return null
    const rule = tpl.rule ?? {}
    const actions = Array.isArray(rule.actions) ? rule.actions as Array<{ type?: unknown }> : []
    return {
      template: tpl as unknown as Record<string, unknown>, rev: '', needsReview: false,
      does: [...new Set(actions.map((a) => String(a?.type ?? '')).filter(Boolean))],
      params: tpl.params ?? [], requiresPlugins: tpl.requiresPlugins ?? [], trigger: String(rule.cond_type ?? ''),
    }
  }, [tpl])
  const namesOk = filled(name) && (tpl?.params ?? []).every((p) => filled(paramNames[p.key] ?? { zh: '', en: '' }))
  const tooBig = json.length > FILE_MAX || readme.length > FILE_MAX
  const ready = !!tpl && namesOk && !tooBig && !busy

  const save = async (): Promise<void> => {
    if (!ready || !tpl) return
    setBusy(true)
    try {
      const j: any = await import('jszip'); const JSZip = typeof j.default === 'function' ? j.default : j // 要 new:取构造函数,不取命名空间
      const zip = new JSZip()
      zip.file('automation.json', json)
      if (readme.trim()) zip.file('README.md', readme.trim() + '\n')
      const blob: Blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' })
      const file = `${fileBase(name.zh.trim() || name.en.trim())}.automation.zip`
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = file
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      useApp.getState().toast(t('automation.market.saved', { file }))
      useApp.getState().openMarket(undefined, { tab: 'submit', nonce: Date.now() }) // nonce:商店已开着也换到投稿页
      onClose()
    } catch (e) {
      console.warn('[automation] publish zip failed', e)
      useApp.getState().toast(String((e as Error)?.message || e), true)
    } finally { setBusy(false) }
  }

  const pairInputs = (label: string, v: Pair, set: (next: Pair) => void, field: string) => (
    <div className="auto-publish-row" data-publish-field={field}>
      <span className="auto-publish-label">{label}</span>
      <input className="dialog-input" aria-label={`${label} · ${t('automation.market.zh')}`} placeholder={t('automation.market.zh')} maxLength={120} value={v.zh} onChange={(e) => set({ ...v, zh: e.target.value })} />
      <input className="dialog-input" aria-label={`${label} · ${t('automation.market.en')}`} placeholder={t('automation.market.en')} maxLength={120} value={v.en} onChange={(e) => set({ ...v, en: e.target.value })} />
    </div>
  )
  const was = (key: string): string | undefined => data?.replaced.find((r) => r.key === key)?.value

  return (
    <div className="am-app tangu-lovable" style={{ display: 'contents' }}>
      <DialogOverlay trapFocus onMouseDown={onClose}>
        <div className="dialog auto-publish-dialog" role="dialog" aria-modal="true" aria-label={t('automation.market.publish')} data-publish-dialog onMouseDown={(e) => e.stopPropagation()}>
          <div>
            <div className="dialog-title">{t('automation.market.publish')}</div>
            <div className="dialog-msg">{t('automation.market.publishHint')}</div>
          </div>
          {error ? <div className="auto-hint auto-fact-warn" role="alert" data-publish-error>{t('automation.market.exportFailed', { reason: error })}</div>
            : !data || !facts ? <div className="auto-hint">{t('automation.market.loading')}</div>
            : <div className="auto-publish-body">
              {pairInputs(t('automation.market.name'), name, setName, 'name')}
              {pairInputs(t('automation.market.description'), desc, setDesc, 'description')}
              <AutomationFlow facts={facts} />
              <div className="auto-publish-section">{t('automation.market.params')}</div>
              {(tpl?.params ?? []).length === 0 ? <div className="auto-hint">{t('automation.market.noParams')}</div>
                : (tpl?.params ?? []).map((p) => <div key={p.key} data-publish-param={p.key}>
                  {pairInputs(`{{param.${p.key}}}`, paramNames[p.key] ?? { zh: '', en: '' }, (next) => setParamNames((m) => ({ ...m, [p.key]: next })), `param-${p.key}`)}
                  {!!was(p.key) && <div className="auto-publish-was">{t('automation.market.paramWas', { value: was(p.key)! })}</div>}
                </div>)}
              <label className="auto-publish-section" htmlFor="auto-publish-readme">{t('automation.market.readme')}</label>
              <textarea id="auto-publish-readme" className="dialog-input auto-publish-readme" maxLength={FILE_MAX} value={readme} onChange={(e) => setReadme(e.target.value)} />
              {!namesOk && <div className="auto-hint" data-publish-names-needed>{t('automation.market.namesNeeded')}</div>}
            </div>}
          <div className="dialog-actions">
            <button className="dialog-btn" onClick={onClose}>{t('common.cancel')}</button>
            <button className="dialog-btn" data-primary data-publish-save disabled={!ready} onClick={() => void save()}>{t('automation.market.saveFile')}</button>
          </div>
        </div>
      </DialogOverlay>
    </div>
  )
}

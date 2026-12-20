import React, { useEffect, useId, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { PanelsTopLeft, ShieldCheck, Undo2 } from 'lucide-react'
import { DialogOverlay } from '@amadeus/components/DialogOverlay'
import { pluginWanted, usePluginStore } from '@amadeus/plugins/pluginStore'
import { pluginDisplayName } from '@amadeus/plugins/display'
import type { AmadeusPlugin } from '@amadeus/plugins/types'
import { addonControlRevision, addonStatus, originalOnly, setOriginalOnly, subscribeAddonControl } from '@amadeus/plugins/addons/control'
import { deepCheck, hasDeepHistory } from '@amadeus/plugins/addons/deepCheck'
import { addonDeepEnabled } from '@amadeus/plugins/addons/flag'
import { addonRebaseActive, requestAddonRebase } from '@amadeus/plugins/addons/rebaseState'
import { DeepReason, sameDeepPair, type DeepChange, type DeepExpression } from '../../../shared/addonDeep'
import { useI18n } from '../i18n'
import { SettingsSwitch } from './SettingsPrimitives'
import './MarketAddons.css'

type Plugin = AmadeusPlugin
type Operation = DeepChange['op']
export const deepPaused = (a: Plugin) => addonStatus(a).state === 'confirm' && hasDeepHistory(a.id)

function formula(expr: DeepExpression, original: string): string {
  if (expr === 'originalDays') return original
  if (typeof expr === 'number') return String(expr)
  const left = formula(expr[1], original)
  if (expr.length === 2) return `${expr[0]}(${left})`
  const right = formula(expr[2], original)
  const op = expr[0]
  if (op === 'min' || op === 'max') return `${op}(${left}, ${right})`
  return `(${left} ${{ add: '+', sub: '−', mul: '×', div: '÷' }[op]} ${right})`
}

function DeepDialog({ addon, base, op, close }: { addon: Plugin; base: Plugin; op: Operation; close(): void }) {
  const { t, locale } = useI18n()
  const title = useId()
  const [pages, setPages] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [shown] = useState(() => deepCheck(addon, base))
  const current = deepCheck(addon, base)
  const stale = shown.pair ? !current.pair || !sameDeepPair(current.pair, shown.pair) : !!current.pair
  const api = window.tangu?.addonDeep
  useEffect(() => {
    let live = true
    void api?.pages(base.id).then(p => { if (live) setPages(p) }).catch(() => {})
    return () => { live = false }
  }, [base.id, api])
  const target = addon.deep!.target
  const name = pluginDisplayName(addon, locale)
  const baseName = pluginDisplayName(base, locale)
  const enable = op === 'enable' || op === 'resume'
  const allowed = !!api && !!pages && !busy && !failed && !stale && (!enable || (!!shown.pair && !!shown.rows?.length))
  const go = async () => {
    if (!allowed || !pages || !api) return
    setBusy(true)
    try {
      if (await api.change({ op, addonId: addon.id, baseId: base.id, pair: shown.pair, pages })) { close(); return }
    } catch { /* Unknown outcome: never replay this action. */ }
    setBusy(false)
    setFailed(true)
  }
  const store = current.reason === 'unreviewed'
  const rule = addon.deep!.replace
  const description = Array.isArray(rule) && rule[0] === 'round' && Array.isArray(rule[1]) &&
      rule[1][0] === 'mul' && rule[1][1] === 'originalDays' && typeof rule[1][2] === 'number'
    ? t('addon.deep.percent', { percent: Intl.NumberFormat(locale, { style: 'percent', maximumSignificantDigits: 16 }).format(rule[1][2]) })
    : t('addon.deep.rule', { rule: formula(rule, t('addon.original')) })
  const stop = () => { if (!busy) close() }
  return createPortal(<div className="am-app tangu-lovable" style={{ display: 'contents' }} data-addon-deep={addon.id}
    onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); stop() } }}>
    <DialogOverlay trapFocus onMouseDown={stop}>
      <div className="dialog un-dlg mk-addon-confirm" role="dialog" aria-modal="true" aria-labelledby={title} onMouseDown={e => e.stopPropagation()}>
        <div className="dialog-title" id={title}>{t(`addon.deep.title.${op}`, { name, base: baseName })}</div>
        <div className="impact"><strong>{baseName} {target.version} · <code>{target.main}</code> → <code>{target.selector.name}({target.selector.parameter})</code></strong>
          <p>{description}</p>
        </div>
        {!stale && shown.rows?.length ? <table className="trial">
          <thead><tr><th>{t('addon.deep.input')}</th><th>{t('addon.original')}</th><th>{t('addon.deep.after')}</th></tr></thead>
          <tbody>{shown.rows.map((row, i) => <tr key={i}><td>{row.input}</td><td>{row.before}</td><td><b>{row.after}</b></td></tr>)}</tbody>
        </table> : null}
        <div className="un-list">
          <div className="un-row"><PanelsTopLeft size={15} aria-hidden /><div className="un-tx">
            <span className="warn">{!pages ? t('addon.deep.unknownPages') : pages.length ?
              t('addon.deep.pages', { base: baseName, n: pages.length, list: pages.join(t('common.listSep')) }) :
              t('addon.deep.noPages', { base: baseName })}</span><small>{t('addon.deep.save')}</small>
          </div></div>
          <div className="un-row"><ShieldCheck size={16} aria-hidden /><div className="un-tx">
            {t(store ? 'addon.deep.store' : !stale && shown.pair ? 'addon.deep.local' : 'addon.deep.unchecked')}
            <small>{t('addon.deep.pair', { name, version: addon.version, base: baseName, target: target.version })}</small>
          </div></div>
          <div className="un-row"><Undo2 size={16} aria-hidden /><div className="un-tx">{t('addon.deep.undo')}
            <small>{t('addon.deep.undoHint', { base: baseName, name })}</small></div></div>
        </div>
        <div className="un-foot">
          <span className="un-note">{t(failed || stale ? 'addon.deep.failed' : 'addon.deep.onlyPair')}</span>
          <div className="dialog-actions">
            <button type="button" className="dialog-btn" disabled={busy} onClick={stop}>{t('amdlg.cancel')}</button>
            <button type="button" className="dialog-btn" data-primary disabled={!allowed} onClick={() => void go()}>{t(`addon.deep.action.${op}`)}</button>
          </div>
        </div>
      </div>
    </DialogOverlay>
  </div>, document.body)
}

/** All plugin switches share the same confirmation, including the card outside the base detail page. */
export function DeepControls({ addon, base, details, stuck }: { addon: Plugin; base: Plugin; details?: boolean; stuck?: boolean }) {
  const { locale, t } = useI18n()
  const [op, setOp] = useState<Operation>()
  useSyncExternalStore(subscribeAddonControl, addonControlRevision)
  const active = usePluginStore(s => s.activeIds)
  const wanted = pluginWanted(addon, usePluginStore(s => s.disabledIds))
  const paused = deepPaused(addon)
  const on = wanted && (active.includes(addon.id) || hasDeepHistory(addon.id))
  const blocked = !!stuck || !!addon.blocked || originalOnly(base.id) || !active.includes(base.id)
  return <>
    {details && (paused ? <>
      <button type="button" className="btn ghost sm" data-addon-deep-enable={addon.id}
        disabled={blocked || !deepCheck(addon, base).pair} onClick={() => setOp('enable')}>{t('addon.deep.again')}</button>
      {!addonRebaseActive(addon.id) && !stuck && <button type="button" className="btn ghost sm" data-addon-rebase={addon.id} data-addon-rebase-reason="confirm"
        onClick={() => requestAddonRebase({ op: 'start', addonId: addon.id })}>{t('addon.deep.ask')}</button>}
    </> : <button type="button" className="btn ghost sm" data-addon-review={addon.id} disabled={blocked}
      onClick={() => setOp(on ? 'disable' : 'enable')}>{t('addon.deep.review')}</button>)}
    <SettingsSwitch data-plugin-switch="" checked={on} disabled={blocked} label={pluginDisplayName(addon, locale)}
      onChange={next => setOp(next ? 'enable' : 'disable')} />
    {op && <DeepDialog addon={addon} base={base} op={op} close={() => setOp(undefined)} />}
  </>
}

export function DeepOriginalSwitch({ base, addons, only }: { base: Plugin; addons: Plugin[]; only: boolean }) {
  const { t } = useI18n()
  const [change, setChange] = useState<{ addon: Plugin; op: Operation }>()
  const deep = addonDeepEnabled() ? addons.filter(a => a.deep && pluginWanted(a)) : []
  const unknown = deep.some(a => {
    const { reason } = deepCheck(a, base)
    return hasDeepHistory(a.id) && (reason === 'unchecked' || reason === 'unreadable-confirmation' || reason === DeepReason.Unreadable)
  })
  const toggle = (next: boolean) => {
    const active = deep.find(a => deepCheck(a, base).confirmed)
    if (active) setChange({ addon: active, op: next ? 'original-only' : 'resume' })
    else setOriginalOnly(base.id, next)
  }
  return <>
    <SettingsSwitch data-addon-original-only="" checked={only} disabled={unknown} label={t('settings.amadeusPlugins.addons.originalOnly')} onChange={toggle} />
    {change && <DeepDialog {...change} base={base} close={() => setChange(undefined)} />}
  </>
}

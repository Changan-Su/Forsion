import { useEffect, useState } from 'react'
import { Check, ChevronRight, Package, Plus, X } from 'lucide-react'
import { useI18n } from '../../i18n'
import { afterMarketInstall } from '../../marketPostInstall'
import { installedMarketItem, installMarket, listInstalled, listMarket } from '../../services/marketService'
import { isContentAddon } from '../../services/marketSubscriptions'
import type { MarketCard } from '../../types'
import { marketPlatform } from '../MarketRequirements'
import { PluginPermissionNote } from '../MarketLabels'
import { pluginRunsCode } from '../../services/marketCollected'
import { goals, recommendable, suggestions, type Goal } from './recommendations'
import { Signature } from './Signature'

export type Selection = { goals: Goal[]; picked: MarketCard[] }
const toggle = <T,>(all: T[], entry: T) => all.includes(entry) ? all.filter(x => x !== entry) : [...all, entry]
async function catalog(version: string) {
  const [items, installed] = await Promise.all([listMarket('amadeus-plugin'), listInstalled()])
  return items.filter(card => recommendable(card, version, marketPlatform()) && !isContentAddon(card) && !installedMarketItem(card, installed))
}

// Some publishers include both languages and the complete release history in one summary.
function excerpt(summary: string, locale: string) {
  const [first, second] = summary.split(/\s+\|\s+|(?<=[。！])\s*\/\s+(?=[A-Za-z])/)
  const text = (locale === 'en' && second ? second : first).replace(/^Forsion 插件[:：]\s*/, '')
  return text.split(/[。；]|——|\.\s/)[0] || text
}

export function PluginScreen({ value, change, version, commitRef, setLabel, locked }: {
  value: Selection; change: (s: Selection) => void; version: string
  commitRef: React.MutableRefObject<(() => Promise<void | boolean>) | null>
  setLabel: (s: string | null) => void; locked: boolean
}) {
  const { t, locale } = useI18n()
  const [items, setItems] = useState<MarketCard[]>([])
  const [status, setStatus] = useState<'loading' | 'offline' | 'ready'>('loading')
  const [revision, retry] = useState(0)
  const [all, browse] = useState(false)
  const [feedback, show] = useState('')
  const [restart, remind] = useState(false)
  const { goals: selected, picked } = value
  useEffect(() => {
    let live = true
    setStatus('loading')
    void catalog(version).then(cards => { if (live) { setItems(cards); setStatus('ready') } })
      .catch(() => { if (live) setStatus('offline') })
    return () => { live = false }
  }, [revision, version])
  useEffect(() => {
    setLabel(picked.length ? t('guide.install', { n: picked.length }) : null)
  }, [picked.length, locale, setLabel, t])
  useEffect(() => {
    commitRef.current = async () => {
      if (!picked.length) return true
      let current: MarketCard[]
      try { current = await catalog(version) } catch {
        show(t('guide.offline'))
        return false
      }
      let pending = [...picked]
      let needRestart = false
      for (const card of picked) {
        show(t('guide.installing', { name: card.name }))
        try {
          // Recheck ownership before each install. A different window or a bundle may have installed it.
          if (!installedMarketItem(card, await listInstalled())) {
            if (!card.latestVersion || !current.some(item => item.id === card.id && item.latestVersion === card.latestVersion &&
              item.installSlug === card.installSlug && item.author === card.author)) throw Error()
            const result = await installMarket(card.id, card.latestVersion, { type: card.type }, { createOnlySlug: card.installSlug })
            if (!result.ok) throw Error()
            const after = await afterMarketInstall(result.type, result, false, (_text, error) => { if (error) needRestart = true })
            needRestart ||= after.restart
          }
          pending = pending.filter(p => p.id !== card.id)
          change({ goals: selected, picked: pending })
          setItems(prev => prev.filter(p => p.id !== card.id))
          if (needRestart) remind(true)
        } catch {
          show(t('guide.failed', { name: card.name }))
          return false
        }
      }
      show(t('guide.added', { name: picked.map(p => p.name).join(locale === 'en' ? ', ' : '、') }))
      return !needRestart
    }
    return () => { commitRef.current = null }
  }, [value, t, locale, change, commitRef, version])
  const list = all ? items : suggestions(items, selected)
  const remove = (id: string) => {
    show('')
    change({ goals: selected, picked: picked.filter(p => p.id !== id) })
  }
  const [before, after] = t('guide.purpose').split('Forsion')
  return <div className="ob3-col narrow ob-recommend">
    <div className="ob3-head"><h1 tabIndex={-1} data-ob-title="">{before}<Signature />{after}</h1></div>
    <div className="ob-goals">{goals.map(g => <button key={g} disabled={locked} aria-pressed={selected.includes(g)}
      onClick={() => { browse(false); change({ goals: toggle(selected, g), picked }) }}>{t(`guide.${g}`)}</button>)}</div>
    <div className="ob-catalog-head"><strong>{t(all ? 'guide.market' : 'guide.suggested')}</strong>
      <button className="ob3-link" disabled={locked} onClick={() => browse(!all)}>{t(all ? 'guide.suggested' : 'guide.market')}<ChevronRight size={14}/></button></div>
    {status !== 'ready' || !list.length ? <div className="ob3-note" role="status">{t(`guide.${(status === 'ready' ? 'empty' : status)}`)}
      {status === 'offline' && <button className="ob3-link" onClick={() => retry(n => n+1)}>{t('guide.retry')}</button>}</div> :
      <div className="ob-catalog" key={selected.join() + all}>{list.map(card => {
        const on = picked.some(x => x.id === card.id)
        const summary = card.summary?.trim() || ''
        return <div className="ob-listing" key={card.id}>
          <details>
            <summary>
              <span className="ob-plugin-icon"><Package size={20}/>{card.iconUrl && <img loading="lazy" alt="" referrerPolicy="no-referrer" src={card.iconUrl} onError={e => { e.currentTarget.hidden = true }}/>}</span>
              <span className="ob-excerpt"><strong>{card.name}</strong>
                <small>{excerpt(summary, locale) || card.author}</small>
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </summary>
            <div className="ob-description">
              <small>{card.author} · {card.latestVersion}</small>
              {summary}
            </div>
          </details>
          <button className="ob-suggestion ob-pick" disabled={locked} aria-pressed={on}
            aria-label={t(on ? 'guide.remove' : 'guide.pick', { name: card.name })}
            onClick={() => on ? remove(card.id) : change({ goals: selected, picked: [...picked, card] })}>
            {on ? <Check size={15}/> : <Plus size={15}/>}
          </button>
        </div>
      })}</div>}
    {!!picked.length && <div className="ob3-actions">{picked.map(p => <button key={p.id} disabled={locked} className="ob3-pill" onClick={() => remove(p.id)}>{p.name} <X size={12}/></button>)}</div>}
    {picked.some((p) => pluginRunsCode(p)) && <PluginPermissionNote id="guide-picked" />}
    {feedback && <span role="status">{feedback}</span>}
    {restart && <span role="status">{t('market.pluginInstalledRestartHint')}</span>}
  </div>
}

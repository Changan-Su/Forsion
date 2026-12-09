import { useEffect, useRef, useState } from 'react'
import { Download, Loader2, RefreshCw, Wrench } from 'lucide-react'
import type { SkillsShHit } from '../../../../tangu-agent/src/contracts/skillsSh'
import type { MarketDetail } from '../types'
import { registerMessages, useI18n } from '../i18n'
import { compactCount } from '../services/marketCollected'

registerMessages({
  'market.live.loading': { zh: '正在查询 skills.sh…', en: 'Searching skills.sh…' },
  'market.live.failed': { zh: '暂时无法查询 skills.sh', en: 'Couldn’t reach skills.sh' },
  'market.live.browse': { zh: '浏览 skills.sh 热门技能', en: 'Browse popular skills on skills.sh' },
})

export function useLiveSkills(query: string | null) {
  const [attempt, retry] = useState(0)
  const [page, setPage] = useState<{ query: string; attempt: number; hits: SkillsShHit[]; error?: boolean } | null>(null)
  useEffect(() => {
    const search = window.tangu?.marketSourcesSearchSkillsSh
    if (query === null || !search) return
    let current = true
    const timer = setTimeout(() => {
      void search(query).then(hits => {
        if (current) setPage({ query, attempt, hits })
      }).catch(() => {
        if (current) setPage({ query, attempt, hits: [], error: true })
      })
    }, query ? 300 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [query, attempt])
  const result = page?.query === query && page.attempt === attempt ? page : null
  return { hits: result?.hits ?? [], loading: query !== null && !result, error: result?.error, retry: () => retry(n => n + 1) }
}

export function LiveSkillCards({ hits, onSelect, onError }: {
  hits: SkillsShHit[]; onSelect: (card: MarketDetail, install: boolean) => void; onError: (error: string) => void
}) {
  const { t, locale } = useI18n()
  const [busy, setBusy] = useState('')
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const select = async (hit: SkillsShHit, install: boolean) => {
    const call = ++generation.current
    setBusy(hit.repo + '/' + hit.skill)
    try {
      const card = await window.tangu!.marketSourcesResolveSkillsSh!(hit.repo, hit.skill)
      if (call === generation.current) onSelect(card, install)
    } catch (e) {
      if (call === generation.current) onError(e instanceof Error ? e.message : String(e))
    } finally {
      if (call === generation.current) setBusy('')
    }
  }
  return <div className="mk-grid">{hits.map(hit => {
    const key = hit.repo + '/' + hit.skill
    return <article key={key} className="mk-card" data-market-live-skill={key}>
      <div className="mk-card-visual" aria-hidden="true"><Wrench size={24} /></div>
      <div className="mk-card-content">
        <div className="mk-card-eyeline"><span>skills.sh</span><span>{t('market.count.installsLong', { n: compactCount(hit.installs, locale) })}</span></div>
        <button type="button" className="mk-card-title" disabled={!!busy} onClick={() => void select(hit, false)}>{hit.skill}</button>
        <div className="mk-card-foot"><span className="mk-card-meta">{hit.repo}</span>
          <button type="button" className="btn sm primary" disabled={!!busy} onClick={() => void select(hit, true)}>
            {busy === key ? <Loader2 size={13} className="mk-spin" /> : <Download size={13} />}{t('market.install')}
          </button>
        </div>
      </div>
    </article>
  })}</div>
}

export function LiveSkillStatus({ loading, error, retry }: { loading: boolean; error?: boolean; retry: () => void }) {
  const { t } = useI18n()
  if (loading) return <p role="status" className="mk-src-note">{t('market.live.loading')}</p>
  if (error) return <div className="mk-src-unavailable" role="status"><span>{t('market.live.failed')}</span><button className="btn sm" onClick={retry}><RefreshCw size={13} />{t('market.retry')}</button></div>
  return null
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, Loader2, RefreshCw, Wrench } from 'lucide-react'
import type { SkillsShHit } from '../../../../tangu-agent/src/contracts/skillsSh'
import { ReadOnlyMarkdown } from './Markdown'
import { SkillsShLink } from './MarketLabels'
import { registerMessages, useI18n } from '../i18n'
import { compactCount } from '../services/marketCollected'

registerMessages({
  'market.live.loading': { zh: '正在查询 skills.sh…', en: 'Searching skills.sh…' },
  'market.live.failed': { zh: '暂时无法查询 skills.sh', en: 'Couldn’t reach skills.sh' },
  'market.live.excerpt': { zh: '此处显示节选。完整说明可在 skills.sh 查看。', en: 'This is an excerpt. View the full documentation on skills.sh.' },
  'market.live.previewFailed': { zh: '暂时无法读取技能说明。可在 skills.sh 查看原文。', en: 'Couldn’t load the skill documentation. You can view it on skills.sh.' },
  'market.live.installChecking': { zh: '正在核验安装版本…', en: 'Verifying the version…' },
  'market.live.installBlocked': { zh: '这项技能未通过当前版本的安装审计。', en: 'This version did not pass the installation audit.' },
  'market.live.installAuditPending': { zh: '当前版本还没有可用的审计结果，暂时无法安装。', en: 'This version is awaiting an audit and cannot be installed yet.' },
  'market.live.installNotFound': { zh: '在源仓库里找不到与此条目匹配的技能，可能已经改名或移除。', en: 'The matching skill could not be found in the source repository. It may have been renamed or removed.' },
  'market.live.installBusy': { zh: 'GitHub 请求过多，请稍后重试安装。', en: 'GitHub is rate-limiting requests. Try installing again later.' },
  'market.live.installFailed': { zh: '暂时无法验证安装包，请稍后重试。', en: 'Couldn’t verify the package. Try again later.' },
})

const EMPTY_HITS: SkillsShHit[] = []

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
  return { hits: result?.hits ?? EMPTY_HITS, loading: query !== null && !result, error: result?.error, retry: () => retry(n => n + 1) }
}

const keyOf = ({ repo, skill }: { repo: string; skill: string }) => `${repo}/${skill}`
export type LiveSkillSelection = { hit: SkillsShHit; summary?: string; installing?: boolean; error?: string }

export function liveInstallError(error: unknown): string {
  const message = String(error instanceof Error ? error.message : error)
  if (/audit_high/i.test(message)) return 'market.live.installBlocked'
  if (/audit_missing|audit_pending_for_package/i.test(message)) return 'market.live.installAuditPending'
  if (/not_found|skill not found/i.test(message)) return 'market.live.installNotFound'
  if (/rate.limit|lookup is busy/i.test(message)) return 'market.live.installBusy'
  return 'market.live.installFailed'
}

export function LiveSkillCards({ hits, limit, summaryCache, onSelect }: {
  hits: SkillsShHit[]; limit?: number; summaryCache: Map<string, string>; onSelect: (hit: SkillsShHit, summary: string | undefined, install: boolean) => void
}) {
  const { t, locale } = useI18n()
  const grid = useRef<HTMLDivElement>(null)
  const [, refresh] = useState(0)
  const visible = useMemo(() => limit === undefined ? hits : hits.slice(0, limit), [hits, limit])
  const hitsByKey = useMemo(() => new Map(visible.map(hit => [keyOf(hit), hit])), [visible])
  useEffect(() => {
    const summarize = window.tangu?.marketSourcesSkillsShSummaries
    if (!summarize || !grid.current) return
    let current = true
    const waiting = new Set<SkillsShHit>()
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    const flush = async () => {
      if (running || !current) return
      running = true
      try {
        while (current && waiting.size) {
          const batch = [...waiting].slice(0, 6)
          batch.forEach(hit => waiting.delete(hit))
          try {
            const result = await summarize(batch)
            for (const row of result) {
              if (summaryCache.size >= 256 && !summaryCache.has(keyOf(row))) summaryCache.delete(summaryCache.keys().next().value!)
              summaryCache.set(keyOf(row), row.summary)
            }
            if (current) refresh(n => n + 1)
          } catch { /* The card remains usable, and its detail can retry independently. */ }
        }
      } finally { running = false }
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        observer.unobserve(entry.target)
        const hit = hitsByKey.get(entry.target.getAttribute('data-market-live-skill') || '')
        if (hit && !summaryCache.has(keyOf(hit))) waiting.add(hit)
      }
      clearTimeout(timer)
      timer = setTimeout(() => void flush(), 50)
    }, { rootMargin: '240px 0px' })
    grid.current.querySelectorAll('[data-market-live-skill]').forEach(node => observer.observe(node))
    return () => { current = false; clearTimeout(timer); observer.disconnect() }
  }, [hitsByKey, summaryCache])

  return <div className="mk-grid" ref={grid}>{visible.map(hit => {
    const key = keyOf(hit)
    const summary = summaryCache.get(key)
    return <article key={key} className="mk-card" data-market-live-skill={key} onClick={() => onSelect(hit, summary, false)}>
      <div className="mk-card-visual" aria-hidden="true"><Wrench size={24} /></div>
      <div className="mk-card-content">
        <div className="mk-card-eyeline"><span>skills.sh</span><span>{t('market.count.installsLong', { n: compactCount(hit.installs, locale) })}</span></div>
        <button type="button" className="mk-card-title" onClick={event => { event.stopPropagation(); onSelect(hit, summary, false) }}>{hit.skill}</button>
        {summary && <div className="mk-card-summary">{summary}</div>}
        <div className="mk-card-foot"><span className="mk-card-meta">{hit.repo}</span>
          <button type="button" className="btn sm primary" onClick={event => { event.stopPropagation(); onSelect(hit, summary, true) }}>
            <Download size={13} />{t('market.install')}
          </button>
        </div>
      </div>
    </article>
  })}</div>
}

export function LiveSkillPreview({ selection, onBack, onInstall }: {
  selection: LiveSkillSelection; onBack: () => void; onInstall: () => void
}) {
  const { t, locale } = useI18n()
  const { hit, installing, error } = selection
  const [attempt, retry] = useState(0)
  const [page, setPage] = useState<{ summary: string; readme: string; excerpt: boolean } | 'external' | 'failed' | null>(null)
  useEffect(() => {
    let current = true
    const request = window.tangu?.marketSourcesPreviewSkillsSh?.(hit.repo, hit.skill)
    if (!request) setPage('external')
    else void request.then(result => { if (current) setPage(result ?? 'external') }, () => { if (current) setPage('failed') })
    return () => { current = false }
  }, [hit.repo, hit.skill, attempt])
  const preview = typeof page === 'object' ? page : null
  const url = `https://skills.sh/${keyOf(hit)}`

  return <div className="mk-detail" data-market-live-preview>
    <button className="settings-back mk-detail-back" onClick={onBack}><ArrowLeft size={14} />{t('market.detailBack')}</button>
    <div className="mk-detail-hero">
      <div className="mk-detail-icon"><Wrench size={36} /></div>
      <div className="mk-detail-intro">
        <span className="mk-detail-kind">{t('market.kind.skill')} · skills.sh</span>
        <h2>{hit.skill}</h2>
        {(preview?.summary || selection.summary) && <p>{preview?.summary || selection.summary}</p>}
        <div className="mk-detail-byline">{hit.repo} · {t('market.count.installsLong', { n: compactCount(hit.installs, locale) })}</div>
      </div>
    </div>
    <div className="mk-detail-layout">
      <main className="mk-detail-main">
        <div className="mk-detail-section-title">{t('market.overview')}</div>
        {page === null ? <p className="mk-src-note" role="status">{t('market.live.loading')}</p>
          : preview?.readme ? <div className="mk-readme md-body"><ReadOnlyMarkdown content={preview.readme} allowWebLink={href => /^https:\/\//i.test(href)} />{preview.excerpt && <p className="mk-src-note">{t('market.live.excerpt')}</p>}</div>
          : <div className="mk-src-unavailable" role="status"><span>{t('market.live.previewFailed')}</span>{page === 'failed' && <button className="btn sm" onClick={() => { setPage(null); retry(n => n + 1) }}><RefreshCw size={13} />{t('market.retry')}</button>}</div>}
      </main>
      <aside className="mk-detail-sidebar">
        <button className="btn sm primary" disabled={installing} onClick={onInstall}>
          {installing ? <Loader2 size={13} className="mk-spin" /> : <Download size={13} />}
          {t(installing ? 'market.live.installChecking' : 'market.install')}
        </button>
        {error && <p role="alert" className="mk-src-note">{t(error)}</p>}
        <SkillsShLink url={url} />
      </aside>
    </div>
  </div>
}

export function LiveSkillStatus({ loading, error, retry }: { loading: boolean; error?: boolean; retry: () => void }) {
  const { t } = useI18n()
  if (loading) return <p role="status" className="mk-src-note">{t('market.live.loading')}</p>
  if (error) return <div className="mk-src-unavailable" role="status"><span>{t('market.live.failed')}</span><button className="btn sm" onClick={retry}><RefreshCw size={13} />{t('market.retry')}</button></div>
  return null
}

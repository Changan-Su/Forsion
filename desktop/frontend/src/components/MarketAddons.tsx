/**
 * Store detail page → "Add-ons" tab (plugin add-ons, read only): what other people built on this plugin, by kind,
 * with a sort switch and paging. Rows follow the comments / versions tabs (flat rows, a hairline between them);
 * the kind chips and the sort pill are the Store's own. Nothing here installs, subscribes or reports — opening a
 * row goes to that add-on's own detail page, the Store's usual path.
 *
 * The tab only exists when the server says add-ons are on (`useMarketAddonsTab`); see services/marketAddons.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Monitor, Puzzle } from 'lucide-react'
import { registerMessages, useI18n } from '../i18n'
import type { MarketCard } from '../types'
import {
  ADDON_KINDS, ADDON_PAGE_SIZE, ADDON_SORTS, canHaveAddons, forgetMarketAddonsSupport, isKnownKind, listAllMarketAddons, listMarketAddons, marketAddonsSupported,
  type AddonKind, type AddonSort, type MarketAddon, type MarketAddonsPage,
} from '../services/marketAddons'
import './MarketAddons.css'

registerMessages({
  'market.addons': { zh: '拓展', en: 'Add-ons' },
  'market.addons.intro': { zh: '别人给这个插件做的拓展。', en: 'Add-ons other people built on this plugin.' },
  'market.addons.kindsLabel': { zh: '拓展种类', en: 'Add-on kinds' },
  'market.addons.kind.all': { zh: '全部', en: 'All' },
  'market.addons.kind.content': { zh: '内容', en: 'Content' },
  'market.addons.kind.feature': { zh: '功能', en: 'Feature' },
  'market.addons.kind.adapter': { zh: '适配', en: 'Adapter' },
  'market.addons.kind.other': { zh: '其他', en: 'Other' },
  'market.addons.tag.content': { zh: '内容拓展', en: 'Content add-on' },
  'market.addons.tag.feature': { zh: '功能拓展', en: 'Feature add-on' },
  'market.addons.tag.adapter': { zh: '适配拓展', en: 'Adapter add-on' },
  'market.addons.tag.other': { zh: '拓展', en: 'Add-on' },
  'market.addons.sortLabel': { zh: '排序', en: 'Sort' },
  'market.addons.sort.default': { zh: '推荐', en: 'Recommended' },
  'market.addons.sort.new': { zh: '最新上架', en: 'Newest' },
  'market.addons.sort.subscribers': { zh: '订阅最多', en: 'Most subscribed' },
  'market.addons.sort.updated': { zh: '最近更新', en: 'Recently updated' },
  'market.addons.byAuthor': { zh: '作者出品', en: 'By the author' },
  'market.addons.byAuthorHint': { zh: '这个插件的作者自己做的拓展', en: 'Made by the author of this plugin' },
  'market.addons.recommended': { zh: '作者推荐', en: 'Recommended by the author' },
  'market.addons.pinned': { zh: '置顶', en: 'Pinned' },
  'market.addons.absorbed': { zh: '已并入 {version}', en: 'Built into {version}' },
  'market.addons.absorbedNoVersion': { zh: '已并入', en: 'Built in' },
  'market.addons.absorbedSame': { zh: '这个插件的 {version} 已经包含这个拓展的这一版。', en: 'Version {version} of this plugin already includes this release of the add-on.' },
  'market.addons.absorbedOther': { zh: '这个插件的 {version} 包含的是这个拓展的另一版。', en: 'Version {version} of this plugin includes another release of this add-on.' },
  'market.addons.absorbedUnknown': { zh: '这个插件的 {version} 说已经并入了它，没法核对是哪一版。', en: 'Version {version} of this plugin says it has this add-on built in; which release cannot be checked.' },
  'market.addons.absorbedHint': { zh: '这个插件的新版本已经并入了它。', en: 'A newer version of this plugin has this add-on built in.' },
  'market.addons.subscribers': { zh: '{n} 人订阅', en: '{n} subscribed' },
  'market.addons.empty': { zh: '还没有人给这个插件做拓展。', en: 'No one has built an add-on for this plugin yet.' },
  'market.addons.emptyKind': { zh: '这一类还没有拓展。', en: 'No add-ons of this kind yet.' },
  'market.addons.closed': { zh: '这个插件的作者关闭了拓展：现在不接受新的拓展，这里也不列。', en: 'The author of this plugin has closed add-ons: new ones are not accepted and none are listed here.' },
  'market.addons.loadFail': { zh: '没读到拓展。', en: 'Could not load the add-ons.' },
  'market.addons.more': { zh: '加载更多（还有 {n} 个）', en: 'Load more ({n} left)' },
  'market.addons.desktopOnly': { zh: '拓展要在桌面版 Forsion 上用，这里只能看看。', en: 'Add-ons work in Forsion for desktop; here you can only look.' },
})

type Tab = 'all' | AddonKind | 'other'
const KNOWN_COUNT_KEYS = new Set(['all', ...ADDON_KINDS])

/** True once the server has said add-ons are on and this detail is a plugin that can have them. */
export function useMarketAddonsTab(item: { id: string; type?: string; addon?: unknown } | null | undefined): boolean {
  const [on, setOn] = useState(false)
  const eligible = canHaveAddons(item)
  useEffect(() => {
    if (!eligible) { setOn(false); return }
    let alive = true
    void marketAddonsSupported().then((yes) => { if (alive) setOn(yes) })
    return () => { alive = false }
  }, [eligible, item?.id])
  return eligible && on
}

export function MarketAddons({ item, onOpen }: { item: { id: string; name?: string }; onOpen?: (card: MarketCard) => void }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('all')
  const [sort, setSort] = useState<AddonSort>('default')
  const [page, setPage] = useState<MarketAddonsPage | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const ask = useRef(0)
  const mobile = !!window.tangu?.mobile

  const load = useCallback(async (next: { tab: Tab; sort: AddonSort; more?: boolean }) => {
    const seq = ++ask.current
    setLoading(true); setFailed(false)
    try {
      const pageNo = next.more && page ? page.page + 1 : 1
      const got = next.tab === 'other'
        ? await listAllMarketAddons(item.id, next.sort).then((all) => ({ ...all, items: all.items.filter((x) => !isKnownKind(x.kind)) }))
        : await listMarketAddons(item.id, { kind: next.tab === 'all' ? null : next.tab, sort: next.sort, page: pageNo, pageSize: ADDON_PAGE_SIZE })
      if (seq !== ask.current) return
      if (next.tab === 'other') got.total = got.items.length
      const merged = next.more && page && !got.closed ? { ...got, items: [...page.items, ...got.items.filter((x) => !page.items.some((y) => y.id === x.id))] } : got
      setPage(merged)
      // Another page only while the server says there is one and this page brought something (a list that moved
      // under us must not leave a "Load more" that never ends). Closed: nothing more, ever.
      setHasMore(next.tab !== 'other' && !got.closed && got.items.length > 0 && got.page * got.pageSize < got.total && merged.items.length < got.total)
      // Chips come from the first "all" answer and stay put while switching tabs (a kind answer counts the same way);
      // a closed answer replaces them (it lists nothing).
      setCounts((old) => (got.closed ? got.counts : old ?? got.counts))
    } catch (e) {
      // Signed out, or the switch went off since the tab appeared: the next detail page asks /features again.
      const status = (e as { status?: number } | null)?.status
      if (status === 401 || status === 404) forgetMarketAddonsSupport()
      if (seq === ask.current) setFailed(true)
    } finally {
      if (seq === ask.current) setLoading(false)
    }
  }, [item.id, page])

  useEffect(() => { void load({ tab: 'all', sort: 'default' }) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [item.id])

  const pick = (next: Tab) => { if (next === tab) return; setTab(next); setPage(null); setHasMore(false); void load({ tab: next, sort }) }
  const order = (next: AddonSort) => { setSort(next); setPage(null); setHasMore(false); void load({ tab, sort: next }) }

  const c = counts ?? {}
  // Kinds this client does not know: their own count keys, or what "all" has beyond the known kinds.
  const otherCount = Math.max(
    Object.entries(c).filter(([k]) => !KNOWN_COUNT_KEYS.has(k)).reduce((n, [, v]) => n + v, 0),
    (c.all ?? 0) - ADDON_KINDS.reduce((n, k) => n + (c[k] ?? 0), 0),
  )
  const kindTabs: Tab[] = [...ADDON_KINDS.filter((k) => (c[k] ?? 0) > 0), ...(otherCount > 0 ? ['other' as const] : [])]
  // One kind only: its chip would repeat "All", so no chips at all.
  const chips: Tab[] = kindTabs.length > 1 ? ['all', ...kindTabs] : []
  const countOf = (x: Tab) => (x === 'all' ? c.all ?? 0 : x === 'other' ? otherCount : c[x] ?? 0)
  const closed = !!page?.closed
  const items = page?.items ?? []
  const left = page ? Math.max(0, page.total - items.length) : 0
  const tagOf = (kind: string) => t(isKnownKind(kind) ? `market.addons.tag.${kind}` : 'market.addons.tag.other')

  const row = (x: MarketAddon) => {
    const absorbed = x.absorbed
    const absorbedHint = !absorbed ? '' : absorbed.version
      ? t(`market.addons.absorbed${absorbed.match === 'same' ? 'Same' : absorbed.match === 'other' ? 'Other' : 'Unknown'}`, { version: absorbed.version })
      : t('market.addons.absorbedHint')
    return <article key={x.id} className="mk-addon-row" data-market-addon={x.id} data-addon-kind={x.kind || 'unknown'}>
      <span className="mk-addon-glyph" aria-hidden="true"><Puzzle size={16} /></span>
      <div className="mk-addon-body">
        <div className="mk-addon-head">
          {onOpen ? <button type="button" className="mk-addon-name" onClick={() => onOpen(x.card)}>{x.name}</button> : <strong className="mk-addon-name">{x.name}</strong>}
          <span className="pvb-tag">{tagOf(x.kind)}</span>
          {x.pinned && <span className="pvb-tag is-accent" data-addon-mark="pinned">{t('market.addons.pinned')}</span>}
          {x.recommended && <span className="pvb-tag is-accent" data-addon-mark="recommended">{t('market.addons.recommended')}</span>}
          {x.byAuthor && <span className="pvb-tag" data-addon-mark="by-author" title={t('market.addons.byAuthorHint')}>{t('market.addons.byAuthor')}</span>}
          {absorbed && <span className="pvb-tag" data-addon-mark="absorbed" data-absorbed-match={absorbed.match} title={absorbedHint}>{absorbed.version ? t('market.addons.absorbed', { version: absorbed.version }) : t('market.addons.absorbedNoVersion')}</span>}
        </div>
        {!!x.summary && <p className="mk-addon-summary">{x.summary}</p>}
        <div className="mk-addon-meta">
          {!!x.author && <span>{x.author}</span>}
          <span data-addon-subscribers>{t('market.addons.subscribers', { n: x.subscribers })}</span>
          {!!x.latestVersion && <span>v{x.latestVersion}</span>}
        </div>
      </div>
    </article>
  }

  return <section className="mk-addons" data-market-addons={item.id} aria-busy={loading || undefined}>
    {mobile && <p className="mk-addons-note" data-addons-desktop-only><Monitor size={13} aria-hidden="true" />{t('market.addons.desktopOnly')}</p>}
    <div className="mk-addons-bar">
      <p className="mk-muted">{t('market.addons.intro')}</p>
      <div className="mk-addons-tools">
        {chips.length > 0 && !closed && <div className="mk-src-chips" role="group" aria-label={t('market.addons.kindsLabel')} data-addons-kinds>
          {chips.map((x) => <button key={x} type="button" className="mk-filter-chip" aria-pressed={tab === x} data-addons-kind={x} onClick={() => pick(x)}>{t(`market.addons.kind.${x}`)}<small>{countOf(x)}</small></button>)}
        </div>}
        {!closed && <label className="mk-sort" data-addons-sort><span>{t('market.addons.sortLabel')}</span>
          <select value={sort} onChange={(e) => order(e.target.value as AddonSort)}>{ADDON_SORTS.map((s) => <option key={s} value={s}>{t(`market.addons.sort.${s}`)}</option>)}</select></label>}
      </div>
    </div>
    {closed && <p className="mk-addons-note" data-addons-closed>{t('market.addons.closed')}</p>}
    {failed && <p role="alert" className="mk-addons-fail">{t('market.addons.loadFail')} <button type="button" className="btn sm" onClick={() => void load({ tab, sort, more: !!page && items.length > 0 })}>{t('market.retry')}</button></p>}
    {loading && !items.length && <p role="status" className="mk-muted">{t('market.loading')}</p>}
    {!loading && !failed && !closed && page && !items.length && <p className="mk-muted" data-addons-empty>{t(tab === 'all' ? 'market.addons.empty' : 'market.addons.emptyKind')}</p>}
    {items.length > 0 && <div className="mk-addon-list">{items.map(row)}</div>}
    {!failed && hasMore && left > 0 && <button type="button" className="btn sm mk-addons-more" disabled={loading} data-addons-more onClick={() => void load({ tab, sort, more: true })}>{t('market.addons.more', { n: left })}</button>}
  </section>
}

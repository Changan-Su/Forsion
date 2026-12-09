/**
 * Store detail page → "Add-ons" tab (plugin add-ons): what other people built on this plugin, by kind, with a sort
 * switch and paging. Rows follow the comments / versions tabs (flat rows, a hairline between them); the kind chips
 * and the sort pill are the Store's own. Opening a row goes to that add-on's own detail page, the Store's usual path.
 *
 * The tab only exists when the server says add-ons are on (`useMarketAddonsTab`); see services/marketAddons.ts.
 *
 * Subscribing (C2, desktop only): each row, and an add-on's own detail page, carry "Subscribe / Subscribed". Subscribe
 * = recorded on the account + installed through the Store's own install path, after one confirm card; unsubscribe =
 * off the account + the normal uninstall (to the trash), after one confirm. The Store's "Installed" tab lists what the
 * account subscribes to (`MarketSubscriptions`). Restoring on another device: services/marketSubscriptions.ts.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Box, Check, Cloud, Loader2, Monitor, Puzzle, Settings, ShieldCheck, SlidersHorizontal } from 'lucide-react'
import { DialogOverlay } from '@amadeus/components/DialogOverlay'
import { useEscape } from '@amadeus/components/Dialogs'
import { addonsEnabled } from '@amadeus/plugins/addons/flag'
import { pluginDisplayName } from '@amadeus/plugins/display'
import { externalPluginsLoaded, usePluginStore } from '@amadeus/plugins/pluginStore'
import { compareAppVersions, marketplaceCompatibility } from '../../../shared/marketplace'
import { registerMessages, useI18n } from '../i18n'
import { ipcErrorText } from '../ipcError'
import type { MarketCard } from '../types'
import {
  ADDON_KINDS, ADDON_PAGE_SIZE, ADDON_SORTS, canHaveAddons, forgetMarketAddonsSupport, isKnownKind, listAllMarketAddons, listMarketAddons, marketAddonsSupported,
  type AddonAbsorbed, type AddonKind, type AddonSort, type MarketAddon, type MarketAddonsPage,
} from '../services/marketAddons'
import { getMarketDetail, type InstalledItem } from '../services/marketService'
import {
  baseState, currentAccount, deviceRecord, listSubscriptions, localBase, markInstalledHere, MAX_FAILS, myItemIds, pluginBySlug, subscribeAddon, subscribedTo, SubscriptionError,
  unsubscribeAndRemove, type AddonParentRef, type Subscription, type SubscriptionList,
} from '../services/marketSubscriptions'
import { marketPlatform, requirementsText, useMarketVersion } from './MarketRequirements'
import { panelToast } from './PanelNotice'
import { UninstallDialog, type UninstallRow } from './UninstallDialog'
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
  'market.addons.own': { zh: '这是你自己做的', en: 'You made this' },
  'market.subs.subscribe': { zh: '订阅', en: 'Subscribe' },
  'market.subs.subscribed': { zh: '已订阅', en: 'Subscribed' },
  'market.subs.unsubscribeHint': { zh: '点一下退订', en: 'Click to unsubscribe' },
  'market.subs.title': { zh: '订阅「{name}」', en: 'Subscribe to "{name}"' },
  'market.subs.titleHere': { zh: '把「{name}」装到这台', en: 'Install "{name}" on this device' },
  'market.subs.intro': { zh: '订阅 = 装上并跟着更新；换台设备登录同一个账号，会自动装回来。', en: 'Subscribing installs it and keeps it updated; sign in on another device and it is installed there too.' },
  'market.subs.reviewed': { zh: '商店 · 已审核', en: 'Store · Reviewed' },
  'market.subs.sitsOn': { zh: '叠在「{name}」上', en: 'Sits on "{name}"' },
  'market.subs.needs': { zh: '要求 {version} 及以上', en: 'Needs {version} or later' },
  'market.subs.local': { zh: '本机 v{version}', en: 'Here: v{version}' },
  'market.subs.base.ready': { zh: '已装', en: 'Installed' },
  'market.subs.base.missing': { zh: '先装', en: 'Installs first' },
  'market.subs.base.old': { zh: '版本太低', en: 'Too old' },
  'market.subs.base.placeholder': { zh: '还装不了', en: 'Not installable' },
  'market.subs.base.closed': { zh: '拓展已关闭', en: 'Add-ons closed' },
  'market.subs.thisApp': { zh: '本机 {version}', en: 'This app: {version}' },
  'market.subs.absorbed': { zh: '原版 {version} 起自带这个功能。', en: 'The original plugin has this built in from {version}.' },
  'market.subs.absorbedNoVersion': { zh: '原插件的新版本已经自带这个功能。', en: 'A newer version of the original plugin has this built in.' },
  'market.subs.switchOff': { zh: '要先在设置里打开插件拓展。', en: 'Turn on plugin add-ons in Settings first.' },
  'market.subs.switchOffList': { zh: '插件拓展没打开：订阅的拓展装着也不运行。', en: 'Plugin add-ons are off: subscribed add-ons stay installed but do not run.' },
  'market.subs.openSetting': { zh: '去设置', en: 'Open Settings' },
  'market.subs.blockPlaceholder': { zh: '「{name}」在商店里还没有安装包，暂时装不了，所以还不能订阅。', en: '"{name}" has no package in the Store yet, so this add-on cannot be subscribed to.' },
  'market.subs.blockClosed': { zh: '「{name}」的作者关掉了拓展，现在不能订阅。', en: 'The author of "{name}" has closed add-ons, so this cannot be subscribed to now.' },
  'market.subs.blockOld': { zh: '这台的「{name}」是 v{local}，这个拓展要 {version} 及以上：先在商店把它更新。', en: '"{name}" here is v{local} and this add-on needs {version} or later: update it in the Store first.' },
  'market.subs.blockVersion': { zh: '这个拓展要 Forsion {req}，这台是 {version}。', en: 'This add-on needs Forsion {req}; this app is {version}.' },
  'market.subs.blockPlatform': { zh: '这个拓展不支持这台设备的系统。', en: 'This add-on does not support this system.' },
  'market.subs.blockNoBase': { zh: '没说它叠在哪个插件上，没法订阅。', en: 'It does not say which plugin it sits on, so it cannot be subscribed to.' },
  'market.subs.baseIncompatible': { zh: '「{name}」装不到这台（版本或系统不合），拓展也就订阅不了。', en: '"{name}" cannot be installed here (version or system), so neither can this add-on.' },
  'market.subs.baseStoreOld': { zh: '商店里的「{name}」是 {version}，这个拓展要 {need} 及以上，先不装也不订阅。', en: 'The Store has "{name}" {version}; this add-on needs {need} or later, so nothing was installed or subscribed.' },
  'market.subs.baseStill': { zh: '「{name}」还没就绪，订阅先放着。', en: '"{name}" is not ready yet; nothing was subscribed.' },
  'market.subs.installBasesThen': { zh: '先装「{list}」再订阅', en: 'Install "{list}", then subscribe' },
  'market.subs.installBasesThenHere': { zh: '先装「{list}」再装它', en: 'Install "{list}", then this' },
  'market.subs.installHere': { zh: '装到这台', en: 'Install here' },
  'market.subs.working': { zh: '正在处理…', en: 'Working…' },
  'market.subs.foot': { zh: '退订时，本机这份进回收站，原插件不受影响。', en: 'Unsubscribing moves this copy to the trash; the original plugin is not affected.' },
  'market.subs.done': { zh: '已订阅「{name}」，装好了。', en: 'Subscribed to "{name}" and installed it.' },
  'market.subs.doneNotHere': { zh: '已订阅「{name}」，但这台没装上，原因见上一条；下次启动再试。', en: 'Subscribed to "{name}", but it could not be installed here (see above); it is tried again next start.' },
  'market.subs.unsubTitle': { zh: '退订「{name}」？', en: 'Unsubscribe from "{name}"?' },
  'market.subs.unsubMsg': { zh: '其他设备上不会再自动装它。', en: 'Your other devices will no longer install it.' },
  'market.subs.rowAccount': { zh: '账号上的订阅', en: 'Subscription on your account' },
  'market.subs.rowHere': { zh: '这台的这份', en: 'The copy on this device' },
  'market.subs.rowSettings': { zh: '它的设置', en: 'Its settings' },
  'market.subs.rowBase': { zh: '原插件', en: 'The original plugin' },
  'market.subs.destRemoved': { zh: '移除', en: 'Removed' },
  'market.subs.destTrash': { zh: '进回收站', en: 'To the trash' },
  'market.subs.destKept': { zh: '保留', en: 'Kept' },
  'market.subs.destUntouched': { zh: '不动', en: 'Untouched' },
  'market.subs.unsubscribe': { zh: '退订', en: 'Unsubscribe' },
  'market.subs.unsubscribed': { zh: '已退订「{name}」。', en: 'Unsubscribed from "{name}".' },
  'market.subs.mine': { zh: '我订阅的拓展', en: 'Subscribed add-ons' },
  'market.subs.mineCount': { zh: '{n} 个', en: '{n}' },
  'market.subs.loadFail': { zh: '没读到订阅。', en: 'Could not load your subscriptions.' },
  'market.subs.st.here': { zh: '已装在这台', en: 'Installed here' },
  'market.subs.st.delistedHere': { zh: '已下架，本机这份照常用', en: 'Delisted; the copy here keeps working' },
  'market.subs.st.delisted': { zh: '已下架', en: 'Delisted' },
  'market.subs.st.parentGone': { zh: '原插件不在商店里了', en: 'The original plugin is no longer in the Store' },
  'market.subs.st.parentClosed': { zh: '原插件的作者关掉了拓展', en: 'The original plugin\'s author closed add-ons' },
  'market.subs.st.notAddon': { zh: '它不再是拓展了', en: 'It is no longer an add-on' },
  'market.subs.st.failed': { zh: '没装上：{reason}', en: 'Could not install: {reason}' },
  'market.subs.st.waitBase': { zh: '等「{name}」装上后，下次启动自动装', en: 'Installs on the next start once "{name}" is installed' },
  'market.subs.st.removedHere': { zh: '你在这台移除过', en: 'You removed it on this device' },
  'market.subs.st.notHere': { zh: '还没装到这台', en: 'Not on this device yet' },
  'market.subs.retry': { zh: '重试', en: 'Retry' },
  'market.subs.goneName': { zh: '已删除的拓展', en: 'A deleted add-on' },
  'market.subs.accountMoved': { zh: '登录的账号换了，这次没有订阅。', en: 'The signed-in account changed; nothing was subscribed.' },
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

export function MarketAddons({ item, onOpen, store }: { item: { id: string; name?: string }; onOpen?: (card: MarketCard) => void; store?: AddonStore }) {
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
  // One account read for all the rows (each read checks the token with the server), not one per row
  const rowAccount = useAccount(!!store && !mobile && canSubscribeHere())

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
      {store && !mobile && <div className="mk-addon-act"><AddonSubscribe card={x.card} absorbed={x.absorbed} store={store} shared account={rowAccount} /></div>}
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

// ── Subscribing (C2) ──

/** What the Store hands the subscribe controls: its own install path, its install records and its navigation. */
export interface AddonStore {
  /** Install a Store card through the Store's normal path, quietly (the caller says the result; a failure is said by the Store). */
  install: (card: MarketCard) => Promise<{ ok: boolean }>
  /** The Store's install record for an install slug (a Forsion plugin), if it is installed here. */
  installed: (slug: string) => InstalledItem | undefined
  /** Re-read the install records after a change. */
  refresh: () => unknown
  /** Close the Store and open Settings at a target (the plugin add-ons switch lives at advanced/a-experimental). */
  openSettings: (target: string) => void
}
type AddonCard = MarketCard & { addon?: { kind?: string; parents?: AddonParentRef[] }; subscribed?: boolean; absorbedBy?: unknown }
const parentsOf = (card: AddonCard | null | undefined): AddonParentRef[] => (Array.isArray(card?.addon?.parents) ? card!.addon!.parents! : [])
const ADDONS_SETTING = 'advanced/a-experimental'

/** Subscribing exists on the desktop only: phones and the web cannot run add-ons. */
export const canSubscribeHere = (): boolean => !window.tangu?.mobile && !!window.tangu?.marketInstall && !!window.tangu?.cloudFetch

/** The server answers add-ons (switch on, signed in): the subscribe controls show only then. `on` false = never asks. */
export function useAddonsLive(on: boolean): boolean {
  const [live, setLive] = useState(false)
  useEffect(() => {
    if (!on) { setLive(false); return }
    let alive = true
    void marketAddonsSupported().then((yes) => { if (alive) setLive(yes) })
    return () => { alive = false }
  }, [on])
  return on && live
}

/** The signed-in account (undefined while asking, null when signed out). `on` false = does not ask. */
function useAccount(on = true): string | null | undefined {
  const [acc, setAcc] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    if (!on) return
    let alive = true
    const read = (): void => { void currentAccount().then((a) => { if (alive) setAcc(a) }) }
    read()
    const off = window.tangu?.onAuthChanged?.(() => read())
    return () => { alive = false; off?.() }
  }, [on])
  return acc
}

/** Whether this account submitted the item (null while asking). */
function useMine(account: string | null | undefined, id: string): boolean | null {
  const [mine, setMine] = useState<boolean | null>(null)
  useEffect(() => {
    if (!account) { setMine(null); return }
    let alive = true
    setMine(null)
    void myItemIds(account).then((ids) => { if (alive) setMine(ids.has(id)) })
    return () => { alive = false }
  }, [account, id])
  return mine
}

/** The add-on's absorbed note from a card's `absorbedBy` (list cards and subscriptions carry it; detail pages do not). */
function absorbedOfCard(card: AddonCard): AddonAbsorbed | null {
  const hit = Array.isArray(card.absorbedBy) ? card.absorbedBy.find((x) => x && typeof x === 'object') as { version?: unknown; match?: unknown } | undefined : undefined
  return hit ? { version: typeof hit.version === 'string' && hit.version ? hit.version : null, match: hit.match === 'same' || hit.match === 'other' ? hit.match : 'unknown' } : null
}

/**
 * "Subscribe / Subscribed" for one add-on. `fallback` shows next to "You made this" (the detail page passes its plain
 * install button there: an author can still install their own published release the usual way).
 */
export function AddonSubscribe({ card, absorbed, store, wide, fallback, onChange, shared, account: given }: {
  card: AddonCard; absorbed?: AddonAbsorbed | null; store: AddonStore; wide?: boolean; fallback?: ReactNode; onChange?: (subscribed: boolean) => void
  /** The caller reads the account once for many buttons and passes it in `account` (undefined while it asks). */
  shared?: boolean; account?: string | null
}) {
  const { t } = useI18n()
  const own = useAccount(!shared)
  const account = shared ? given : own
  const mine = useMine(account, card.id)
  // List cards carry `subscribed` (signed-in read); an add-on's own page comes from the anonymous detail read and does
  // not, so it asks the signed-in detail once.
  const [subscribed, setSubscribed] = useState<boolean | null>(typeof card.subscribed === 'boolean' ? card.subscribed : null)
  const [asking, setAsking] = useState<'subscribe' | 'unsubscribe' | null>(null)
  useEffect(() => {
    if (typeof card.subscribed === 'boolean') { setSubscribed(card.subscribed); return }
    if (!account || !canSubscribeHere()) return
    let alive = true
    setSubscribed(null)
    void subscribedTo(card.id).then((v) => { if (alive) setSubscribed(v ?? false) })
    return () => { alive = false }
  }, [card.id, card.subscribed, account])
  if (!canSubscribeHere() || !account || mine === null || subscribed === null) return null
  if (mine) return <><span className={`mk-addon-own${wide ? ' is-wide' : ''}`} data-addon-own={card.id}><Check size={13} aria-hidden="true" />{t('market.addons.own')}</span>{fallback}</>
  const cls = `btn sm${wide ? ' mk-wide-btn' : ''}`
  const done = (next: boolean) => { setSubscribed(next); onChange?.(next) }
  return <>
    {subscribed
      ? <button type="button" className={cls} data-addon-subscribe="on" aria-pressed="true" title={t('market.subs.unsubscribeHint')} onClick={() => setAsking('unsubscribe')}><Check size={13} />{t('market.subs.subscribed')}</button>
      : <button type="button" className={`${cls} primary`} data-addon-subscribe="off" aria-pressed="false" onClick={() => setAsking('subscribe')}>{t('market.subs.subscribe')}</button>}
    {asking === 'subscribe' && <AddonSubscribeDialog card={card} absorbed={absorbed ?? absorbedOfCard(card)} store={store} account={account} onClose={() => setAsking(null)} onDone={() => done(true)} />}
    {asking === 'unsubscribe' && <AddonUnsubscribeDialog itemId={card.id} name={card.name} slug={card.installSlug} store={store} account={account} onClose={() => setAsking(null)} onDone={() => done(false)} />}
  </>
}

type BaseRow = { p: AddonParentRef; name: string; localVersion: string | null; state: 'ready' | 'missing' | 'old' | 'placeholder' | 'closed' }

/**
 * The confirm card before subscribing (or, for an add-on already subscribed, before installing it here): what it is,
 * which plugin it sits on and whether that is here, the Forsion requirements, then one button. Missing original plugins
 * are installed first through the Store (each of an adapter's). `dataAccess` = the slot for the install card's
 * data-access row (C3); nothing fills it yet.
 */
export function AddonSubscribeDialog({ card, absorbed, store, account, mode = 'subscribe', dataAccess, onClose, onDone }: {
  card: AddonCard; absorbed?: AddonAbsorbed | null; store: AddonStore; account: string; mode?: 'subscribe' | 'install'
  dataAccess?: ReactNode; onClose: () => void; onDone: () => void
}) {
  const { t, locale } = useI18n()
  const titleId = useId()
  const appVersion = useMarketVersion()
  const plugins = usePluginStore((s) => s.plugins)
  // A Store window reads its plugins a moment after it opens: until then every original plugin would look missing.
  const [loaded, setLoaded] = useState(externalPluginsLoaded)
  useEffect(() => {
    if (loaded) return
    const timer = setInterval(() => { if (externalPluginsLoaded()) setLoaded(true) }, 200)
    return () => clearInterval(timer)
  }, [loaded])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  useEscape(() => { if (!busy) onClose() })
  const parents = parentsOf(card)
  const switchOn = addonsEnabled()
  const compat = marketplaceCompatibility(card, appVersion, marketPlatform())
  const bases: BaseRow[] = parents.map((p) => {
    const local = localBase(p.packageId, plugins)
    const state = p.placeholder ? 'placeholder' : p.addonsClosed ? 'closed' : baseState(p, plugins) ?? 'ready'
    return { p, name: local ? pluginDisplayName(local, locale) : p.name || p.packageId, localVersion: local?.version ?? null, state }
  })
  const missing = bases.filter((b) => b.state === 'missing')
  const blockers = [
    ...(!parents.length ? [t('market.subs.blockNoBase')] : []),
    ...bases.filter((b) => b.state === 'placeholder').map((b) => t('market.subs.blockPlaceholder', { name: b.name })),
    ...bases.filter((b) => b.state === 'closed').map((b) => t('market.subs.blockClosed', { name: b.name })),
    ...bases.filter((b) => b.state === 'old').map((b) => t('market.subs.blockOld', { name: b.name, local: b.localVersion ?? '?', version: b.p.minVersion ?? '' })),
    ...(compat === 'version' ? [t('market.subs.blockVersion', { req: requirementsText(card), version: appVersion })] : []),
    ...(compat === 'platform' ? [t('market.subs.blockPlatform')] : []),
  ]
  const blocked = !switchOn || !loaded || blockers.length > 0
  const sep = t('common.listSep')
  const label = busy ? t('market.subs.working')
    : missing.length ? t(mode === 'install' ? 'market.subs.installBasesThenHere' : 'market.subs.installBasesThen', { list: missing.map((b) => b.name).join(sep) })
    : t(mode === 'install' ? 'market.subs.installHere' : 'market.subs.subscribe')

  const go = async (): Promise<void> => {
    setBusy(true); setError('')
    try {
      // Read every missing original first: one that cannot be installed here, or whose Store version is below what the
      // add-on needs, stops the whole thing before anything is installed (an adapter must not end up with half its originals)
      const toInstall: MarketCard[] = []
      for (const b of missing) {
        const base = await getMarketDetail(b.p.id)
        const fit = marketplaceCompatibility(base, appVersion, marketPlatform())
        if (fit === 'version' || fit === 'platform') throw new Error(t('market.subs.baseIncompatible', { name: b.name }))
        // A Store version that cannot be compared (none given) is left to the re-check after installing
        const cmp = b.p.minVersion && base.latestVersion ? compareAppVersions(base.latestVersion, b.p.minVersion) : null
        if (cmp !== null && cmp < 0) throw new Error(t('market.subs.baseStoreOld', { name: b.name, version: base.latestVersion!, need: b.p.minVersion! }))
        toInstall.push(base)
      }
      for (const base of toInstall) {
        if (!(await store.install(base)).ok) return // the Store said why; nothing subscribed
      }
      const now = usePluginStore.getState().plugins
      const still = parents.find((p) => baseState(p, now) !== null)
      if (still) throw new Error(t('market.subs.baseStill', { name: still.name || still.packageId }))
      if ((await currentAccount()) !== account) throw new Error(t('market.subs.accountMoved')) // signed in as someone else meanwhile
      // "Install here" is for what the list says is subscribed: it does not subscribe again (that may have been undone elsewhere)
      if (mode === 'subscribe') await subscribeAddon(card.id)
      let here = !!store.installed(card.installSlug)
      if (!here) here = (await store.install(card)).ok
      if (here) markInstalledHere(account, card.id)
      panelToast(t(here ? 'market.subs.done' : 'market.subs.doneNotHere', { name: card.name }), !here)
      onDone()
      onClose()
    } catch (e) {
      if (alive.current) setError(e instanceof SubscriptionError ? e.message : ipcErrorText(e))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const ic = { size: 15, strokeWidth: 1.8 }
  const pill = (b: BaseRow) => !loaded ? <span className="un-pill"><Loader2 size={12} className="mk-spin" aria-hidden="true" /></span>
    : <span className="un-pill" data-tone={b.state === 'ready' ? 'keep' : b.state === 'missing' ? undefined : 'del'}>{t(`market.subs.base.${b.state}`)}</span>
  const compatKey = compat === 'compatible' ? 'market.compatible' : compat === 'version' ? 'market.requiresUpdate' : compat === 'platform' ? 'market.platformUnavailable' : 'market.requirementsUnknown'
  return createPortal(
    <div className="am-app tangu-lovable" style={{ display: 'contents' }} data-addon-confirm={card.id}>
      <DialogOverlay onMouseDown={() => { if (!busy) onClose() }}>
        <div className="dialog un-dlg mk-addon-confirm" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(e) => e.stopPropagation()}>
          <div className="dialog-title" id={titleId}>{t(mode === 'install' ? 'market.subs.titleHere' : 'market.subs.title', { name: card.name })}</div>
          {mode === 'subscribe' && <div className="dialog-msg">{t('market.subs.intro')}</div>}
          <div className="un-list">
            <div className="un-row" data-addon-confirm-row="item"><Puzzle {...ic} /><div className="un-tx">{card.name}<small>{[card.author, card.latestVersion ? `v${card.latestVersion}` : ''].filter(Boolean).join(' · ')}</small></div>
              <span className="un-pill" data-tone="keep"><ShieldCheck size={12} aria-hidden="true" /> {t('market.subs.reviewed')}</span></div>
            {bases.map((b) => <div className="un-row" key={b.p.id} data-addon-confirm-base={loaded ? b.state : 'checking'}><Box {...ic} />
              <div className="un-tx">{t('market.subs.sitsOn', { name: b.name })}<small>{[b.p.minVersion ? t('market.subs.needs', { version: b.p.minVersion }) : '', b.localVersion ? t('market.subs.local', { version: b.localVersion }) : ''].filter(Boolean).join(' · ') || ' '}</small></div>{pill(b)}</div>)}
            <div className="un-row" data-addon-confirm-row="app" data-addon-confirm-compat={compat}><Monitor {...ic} /><div className="un-tx">{t('market.forsionVersion')}<small>{requirementsText(card)} · {t('market.subs.thisApp', { version: appVersion })}</small></div>
              <span className="un-pill" data-tone={compat === 'version' || compat === 'platform' ? 'del' : 'keep'}>{t(compatKey)}</span></div>
            {dataAccess}
          </div>
          {absorbed && <p className="mk-addon-confirm-note" data-addon-confirm-note="absorbed">{absorbed.version ? t('market.subs.absorbed', { version: absorbed.version }) : t('market.subs.absorbedNoVersion')}</p>}
          {!switchOn && <p className="mk-addon-confirm-note is-block" data-addon-confirm-note="switch-off">{t('market.subs.switchOff')}
            <button type="button" className="btn sm ghost" data-addon-open-setting onClick={() => { onClose(); store.openSettings(ADDONS_SETTING) }}><Settings size={13} />{t('market.subs.openSetting')}</button></p>}
          {blockers.map((x) => <p key={x} className="mk-addon-confirm-note is-block" data-addon-confirm-note="blocked">{x}</p>)}
          {!!error && <p role="alert" className="mk-addon-confirm-note is-block" data-addon-confirm-note="error">{error}</p>}
          <div className="un-foot">
            <span className="un-note">{t('market.subs.foot')}</span>
            <div className="dialog-actions">
              <button className="dialog-btn" disabled={busy} onClick={onClose}>{t('amdlg.cancel')}</button>
              <button className="dialog-btn" data-primary autoFocus disabled={blocked || busy} data-addon-confirm-go={missing.length ? 'with-bases' : mode} onClick={() => void go()}>{busy && <Loader2 size={13} className="mk-spin" />}{label}</button>
            </div>
          </div>
        </div>
      </DialogOverlay>
    </div>,
    document.body,
  )
}

/** One confirm, then: off the account, and this device's copy through the normal uninstall (to the trash, settings kept). */
function AddonUnsubscribeDialog({ itemId, name, slug, store, account, onClose, onDone }: {
  itemId: string; name: string; slug: string | null; store: AddonStore; account: string; onClose: () => void; onDone: () => void
}) {
  const { t } = useI18n()
  const here = !!(slug && (store.installed(slug) || pluginBySlug(slug))) // shown on the card; the removal looks again itself
  const ic = { size: 15, strokeWidth: 1.8 }
  const rows: UninstallRow[] = [
    { icon: <Cloud {...ic} />, title: t('market.subs.rowAccount'), dest: t('market.subs.destRemoved'), tone: 'del' },
    ...(here ? [
      { icon: <Puzzle {...ic} />, title: t('market.subs.rowHere'), sub: name, dest: t('market.subs.destTrash'), tone: 'del' as const },
      { icon: <SlidersHorizontal {...ic} />, title: t('market.subs.rowSettings'), dest: t('market.subs.destKept'), tone: 'keep' as const },
    ] : []),
    { icon: <Box {...ic} />, title: t('market.subs.rowBase'), dest: t('market.subs.destUntouched'), tone: 'keep' },
  ]
  const run = async (): Promise<void> => {
    try {
      const r = await unsubscribeAndRemove(account, itemId, slug || `market-${itemId}`, name)
      onDone()
      await store.refresh()
      if (!r.here) panelToast(t('market.subs.unsubscribed', { name })) // with a copy here the uninstall said how it went (its undo, or its error)
    } catch (e) {
      panelToast(e instanceof SubscriptionError ? e.message : ipcErrorText(e), true)
    }
  }
  return <UninstallDialog title={t('market.subs.unsubTitle', { name })} message={t('market.subs.unsubMsg')} rows={rows} confirmLabel={t('market.subs.unsubscribe')} onConfirm={() => void run()} onClose={onClose} />
}

/** Store › Installed: what this account subscribes to, and how each stands on this device. Nothing subscribed = nothing shown. */
export function MarketSubscriptions({ store }: { store: AddonStore }) {
  const { t, locale } = useI18n()
  const live = useAddonsLive(canSubscribeHere())
  const account = useAccount(live) // the server switch off: not even the account is asked (Store › Installed stays as on main)
  const plugins = usePluginStore((s) => s.plugins)
  const [list, setList] = useState<SubscriptionList | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  const [asking, setAsking] = useState<{ kind: 'install' | 'unsubscribe'; s: Subscription } | null>(null)
  useEffect(() => {
    setAsking(null) // a card opened for another account's list
    if (!live || !account) { setList(null); setFailed(false); return }
    let alive = true
    listSubscriptions().then((l) => { if (alive) { setList(l); setFailed(false) } }).catch((e) => {
      if (!alive) return
      const status = (e as { status?: number } | null)?.status
      if (status === 401 || status === 404) { forgetMarketAddonsSupport(); setList(null) } else setFailed(true)
    })
    return () => { alive = false }
  }, [live, account, tick])
  if (!live || !account) return null
  if (failed) return <section className="mk-subs" data-market-subscriptions="failed"><p role="alert" className="mk-addons-fail">{t('market.subs.loadFail')} <button type="button" className="btn sm" onClick={() => setTick((n) => n + 1)}>{t('market.retry')}</button></p></section>
  if (!list?.items.length) return null
  const device = deviceRecord(account)
  const switchOn = addonsEnabled()
  const reload = () => { setTick((n) => n + 1); void store.refresh() }

  const row = (s: Subscription) => {
    const slug = s.install?.installSlug ?? s.item?.installSlug ?? `market-${s.itemId}`
    const rec = store.installed(slug)
    const local = pluginBySlug(slug, plugins)
    const name = s.item?.name || (local ? pluginDisplayName(local, locale) : t('market.subs.goneName')) // deleted, nothing here to name it by
    const bases = parentsOf(s.item)
    const waiting = bases.find((p) => baseState(p, plugins) === 'missing')
    const fail = device.failed[s.itemId]
    let status: string
    let tone: 'ok' | 'warn' | 'muted' = 'muted'
    if (!s.available) {
      tone = 'warn'
      status = s.reason === 'deleted' || s.reason === 'unlisted' ? t(rec ? 'market.subs.st.delistedHere' : 'market.subs.st.delisted')
        : s.reason === 'parent_closed' ? t('market.subs.st.parentClosed') : s.reason === 'not_addon' ? t('market.subs.st.notAddon') : t('market.subs.st.parentGone')
    } else if (rec) { status = t('market.subs.st.here'); tone = 'ok' }
    else if (fail && fail.n >= MAX_FAILS) { status = t('market.subs.st.failed', { reason: fail.reason }); tone = 'warn' }
    else if (device.seen.includes(s.itemId)) status = t('market.subs.st.removedHere')
    else if (waiting) status = t('market.subs.st.waitBase', { name: waiting.name || waiting.packageId })
    else status = t('market.subs.st.notHere')
    const canInstall = s.available && !rec && !!s.item && switchOn
    const absorbed = s.absorbed[0]
    return <article key={s.itemId} className="mk-addon-row" data-subscription={s.itemId} data-subscription-state={!s.available ? (s.reason ?? 'unavailable') : rec ? 'here' : fail && fail.n >= MAX_FAILS ? 'failed' : 'absent'}>
      <span className="mk-addon-glyph" aria-hidden="true"><Puzzle size={16} /></span>
      <div className="mk-addon-body">
        <div className="mk-addon-head"><strong className="mk-addon-name" title={s.itemId}>{name}</strong>
          {!!absorbed && <span className="pvb-tag" data-addon-mark="absorbed">{absorbed.version ? t('market.addons.absorbed', { version: absorbed.version }) : t('market.addons.absorbedNoVersion')}</span>}</div>
        <div className="mk-addon-meta">
          {bases.length > 0 && <span>{bases.map((p) => t('market.subs.sitsOn', { name: p.name || p.packageId })).join(t('common.listSep'))}</span>}
          {!!rec?.version && <span>v{rec.version}</span>}
        </div>
        <p className="mk-subs-status" data-tone={tone}>{status}</p>
      </div>
      <div className="mk-addon-act">
        {canInstall && <button type="button" className="btn sm primary" data-subscription-install={s.itemId} onClick={() => setAsking({ kind: 'install', s })}>{fail && fail.n >= MAX_FAILS ? t('market.subs.retry') : t('market.subs.installHere')}</button>}
        <button type="button" className="btn sm ghost" data-subscription-unsubscribe={s.itemId} onClick={() => setAsking({ kind: 'unsubscribe', s })}>{t('market.subs.unsubscribe')}</button>
      </div>
    </article>
  }

  return <section className="mk-subs" data-market-subscriptions={list.items.length}>
    <div className="mk-subs-head"><h3>{t('market.subs.mine')}</h3><span className="mk-muted">{t('market.subs.mineCount', { n: list.items.length })}</span></div>
    {!switchOn && <p className="mk-addons-note" data-subscriptions-switch-off>{t('market.subs.switchOffList')}
      <button type="button" className="btn sm ghost" data-addon-open-setting onClick={() => store.openSettings(ADDONS_SETTING)}><Settings size={13} />{t('market.subs.openSetting')}</button></p>}
    <div className="mk-addon-list">{list.items.map(row)}</div>
    {asking?.kind === 'install' && asking.s.item && <AddonSubscribeDialog mode="install" card={asking.s.item} absorbed={asking.s.absorbed[0] ? { version: asking.s.absorbed[0].version, match: 'unknown' } : null} store={store} account={account} onClose={() => setAsking(null)} onDone={reload} />}
    {asking?.kind === 'unsubscribe' && <AddonUnsubscribeDialog itemId={asking.s.itemId} name={asking.s.item?.name || t('market.subs.goneName')} slug={asking.s.install?.installSlug ?? asking.s.item?.installSlug ?? `market-${asking.s.itemId}`} store={store} account={account} onClose={() => setAsking(null)} onDone={reload} />}
  </section>
}

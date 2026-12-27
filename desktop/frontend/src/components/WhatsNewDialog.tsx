/**
 * What's new:两栏弹窗。左栏 = 版本列表(新 → 旧,含全部历史版本),右栏 = 那一版的官网更新文章(forsion.net/releases)。
 * 官网没有文章的版本、或官网连不上时,右栏显示打包进来的 CHANGELOG 那一节。
 *
 * 入口:① 检测到新版本时自动弹出(bootstrap,只在主窗);② 设置 → 关于「What's new」。
 * 设置是独立浮窗 —— 在那里点会经主进程转到主窗弹(window.tangu.openWhatsNew),不在设置窗里弹。
 * 方案页:docs/ToBeImproved/更新弹窗方案_2026-10-17/(用户选 B,并要求历史版本也能看)。
 */
import { useAvailableViewport } from '../amadeus/components/useAvailableViewport'
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { ArrowUpRight, Ellipsis, X } from 'lucide-react'
import { renderPublicMarkdown } from '@amadeus-shared/publishing/publicMarkdown'
import { mountPublishedMedia } from '@amadeus-shared/publishing/mediaPlayer'
import { buildWhatsNewEntries, hasReleaseBody, parseWebsiteReleases, WEBSITE_ORIGIN, WEBSITE_RELEASES_URL, websiteReleaseUrl, type WebsiteRelease, type WhatsNewEntry } from '../../../shared/websiteReleases'
import { APP_VERSION, changelogFor, changelogMarkdown } from '../changelog'
import { registerMessages, useI18n } from '../i18n'
import { windowKind } from '../windowKind'
import { POPUP_PRIORITY, usePopupTurn } from '../stores/popupQueue'
import { Markdown } from './Markdown'
import { SKIP_KEY } from './updateSkip'
import { OverlayAt, rectAnchor, type TextAnchor } from '@lcl/engine'
import { useNativeChromeClaim } from '@lcl/engine/nativeChrome'
import { isPrerelease, parseReleaseVersion } from '../../../shared/updateVersion'
import { websiteBehind } from '../../../shared/updateSource'
import { UpdateFooter, type UpdateLayer } from './UpdateFooter'
import { useFocusTrap } from '../hooks/useFocusTrap'
import type { UpdaterStatusInfo } from '../types'
import './whatsNew.css'

const hiddenChrome = { mode: 'hidden' } as const

registerMessages({
  'wn.title': { zh: '软件更新', en: 'Software update' },
  'wn.history': { zh: '历史版本', en: 'History' },
  'wn.more': { zh: '更多操作', en: 'More actions' },
  'wn.includes': { zh: '同时包含 {version} 的改进', en: 'Also included from {version}' },
  'wn.empty': { zh: '此版本暂无更新说明。', en: 'Release notes are not available for this version yet.' },
  'wn.return': { zh: '返回 {version}', en: 'Back to {version}' },
  'whatsNew.title': { zh: '更新内容', en: "What's new" },
  'whatsNew.updateTitle': { zh: 'Forsion {version} 已发布', en: 'Forsion {version} is out' },
  'whatsNew.current': { zh: '当前 {version}', en: 'Current {version}' },
  'whatsNew.groupNew': { zh: '新版本', en: 'New' },
  'whatsNew.groupHistory': { zh: '历史版本', en: 'Earlier versions' },
  'whatsNew.installed': { zh: '正在用', en: 'Installed' },
  'whatsNew.later': { zh: '稍后', en: 'Later' },
  'whatsNew.skip': { zh: '跳过这个版本', en: 'Skip this version' },
  'whatsNew.close': { zh: '关闭', en: 'Close' },
  'whatsNew.onWebsite': { zh: '在官网查看', en: 'View on website' },
  'whatsNew.offline': { zh: '连不上 forsion.net，先显示更新日志。', en: "Couldn't reach forsion.net. Showing the changelog instead." },
  'whatsNew.loading': { zh: '正在加载…', en: 'Loading…' },
  'whatsNew.open': { zh: '更新内容', en: "What's new" },
})

const shownThisRun = new Set<string>()
/** 本次运行里交给后台自动下载过的版本:下好(downloaded)那一下必弹一次 */
const autoStarted = new Set<string>()
/** GitHub 下不动、当时官网还没有的版本('github-only'):报错里说了官网上传后再提醒,所以官网有了要再弹一次 */
const awaitingWebsite = new Set<string>()

// status:bootstrap 收到的每一次更新状态都记在这里,弹窗直接读(触发弹出的那次广播在弹窗挂载之前就到了)
const useWhatsNew = create<{ open: boolean; status: UpdaterStatusInfo }>(() => ({ open: false, status: { phase: 'idle' } }))

/** 打开 What's new。主窗以外(设置浮窗等)转到主窗弹。 */
export function openWhatsNew(): void {
  if (windowKind() !== 'main' && window.tangu?.openWhatsNew) { window.tangu.openWhatsNew(); return }
  useWhatsNew.setState({ open: true })
}

/**
 * 检测到新版本时要不要自动弹:只在主窗;点过「跳过这个版本」的不弹;同一次运行里每个版本只弹一次
 * (6 小时定时检查 / 唤醒检查不重复打扰)。「稍后」= 下次启动再提醒。
 *
 * 主进程标了 autoDownload(GitHub 源、能应用内装)的新版:先不弹,在后台下载,下好(downloaded)再弹,
 * 左下角「重启更新」同时亮起;自动下载没成,主进程会把 autoDownload 清掉再发一次 available,那时照常弹、等用户点。
 * 跳过的版本也不自动下。
 */
export function maybeAutoOpenWhatsNew(st: UpdaterStatusInfo): void {
  useWhatsNew.setState({ status: st })
  if (st.phase === 'error' && st.error === 'github-only' && st.version) awaitingWebsite.add(st.version)
  if ((st.phase !== 'available' && st.phase !== 'downloaded') || !st.version || windowKind() !== 'main') return
  // 已下好、等重启时又出了更新的一版(GitHub、能应用内装):没跳过它就交给后台下,主进程真开始下那一刻才换掉手上这份,
  // 下好新版时照常弹一次;跳过了就当没有,手上这份照旧(往下按它本身走)
  const newer = st.phase === 'downloaded' && st.newerVersion && st.newerVersion !== st.version ? st.newerVersion : null
  let newerSkipped = false
  try { newerSkipped = !!newer && localStorage.getItem(SKIP_KEY) === newer } catch { newerSkipped = true /* 读不到 ≠ 没跳过:不替用户换掉手上这份 */ }
  if (newer && !newerSkipped) {
    autoStarted.add(newer)
    void window.tangu?.downloadUpdate?.({ auto: true, version: newer })?.catch(() => { /* 没换成手上这份照旧能装 */ })
    return
  }
  try { if (localStorage.getItem(SKIP_KEY) === st.version) return } catch { /* 读不到就照常弹 */ }
  if (st.phase === 'available' && st.autoDownload && st.manualInstall === false) {
    autoStarted.add(st.version)
    void window.tangu?.downloadUpdate?.({ auto: true, version: st.version })?.catch(() => { /* 没下成主进程会再发一次 available */ })
    return
  }
  // 后台下好的:就算这次运行里为它弹过一次「没下成、请手动」,下好时也再弹一次(Codex 评审)
  if (st.phase === 'downloaded' && autoStarted.delete(st.version)) {
    shownThisRun.add(st.version)
    useWhatsNew.setState({ open: true })
    return
  }
  const onWebsiteNow = awaitingWebsite.has(st.version) && !!st.sourceVersions?.website && !websiteBehind(st.version, st.sourceVersions)
  if (onWebsiteNow) awaitingWebsite.delete(st.version)
  else if (shownThisRun.has(st.version)) return
  shownThisRun.add(st.version)
  useWhatsNew.setState({ open: true })
}

export function WhatsNewHost() {
  const open = useWhatsNew((s) => s.open)
  // 排队:协议更新 / 插件公告正在显示时等它关了再出(stores/popupQueue)
  const turn = usePopupTurn('whatsNew', open, POPUP_PRIORITY.whatsNew)
  useEffect(() => window.tangu?.onOpenWhatsNew?.(() => useWhatsNew.setState({ open: true })), [])
  return turn ? <WhatsNewDialog onClose={() => useWhatsNew.setState({ open: false })} /> : null
}

async function loadWebsiteReleases(): Promise<WebsiteRelease[] | null> {
  if (window.tangu?.getWebsiteReleases) return window.tangu.getWebsiteReleases().catch(() => null)
  try { // 网页版 / 手机:直接拉(服务端按来源回 CORS 头)
    const res = await fetch(WEBSITE_RELEASES_URL, { signal: AbortSignal.timeout(10_000) })
    return res.ok ? parseWebsiteReleases(await res.json()) : null
  } catch { return null }
}

function openLink(url: string): void {
  if (window.tangu?.openExternal) void window.tangu.openExternal(url)
  else window.open(url, '_blank', 'noopener')
}

function WhatsNewDialog({ onClose }: { onClose: () => void }) {
  const { t, locale } = useI18n()
  const lang = locale === 'en' ? 'en' : 'zh'
  const [website, setWebsite] = useState<WebsiteRelease[] | null | undefined>(undefined) // undefined = 加载中
  const upd = useWhatsNew((s) => s.status)
  const [desktopVersion, setInstalled] = useState(APP_VERSION)
  const installed = upd.installedVersion || desktopVersion
  const [picked, setPicked] = useState<string | null>(null)
  const [layer, setLayer] = useState<UpdateLayer>(null)
  // 「更多操作」菜单锚在 ⋯ 按钮下方、右缘对齐(OverlayAt alignEnd)。锚点 owner = 弹窗:滚动、窗口尺寸、界面缩放、
  // 弹窗自己变尺寸(官网请求回来切成紧凑版)都会现量按钮重摆,不停在打开那一刻的坐标。
  const moreBtn = useRef<HTMLButtonElement>(null)
  const modalRef = useRef<HTMLDivElement>(null)
  const [moreAt, setMoreAt] = useState<{ x: number; y: number; top: number; anchor: TextAnchor | null } | null>(null)
  const openMore = (): void => {
    const btn = moreBtn.current
    const r = btn?.getBoundingClientRect()
    if (!btn || !r) return
    const owner = modalRef.current ?? btn
    setMoreAt({ x: r.right, y: r.bottom + 6, top: r.top - 6, anchor: rectAnchor(owner, () => btn.isConnected ? btn.getBoundingClientRect() : null) })
    setLayer('more')
  }
  // 菜单收起而弹窗还开着(Esc、点菜单外):焦点回到 ⋯ 按钮,不掉到 body。
  const wasMore = useRef(false)
  useEffect(() => {
    if (wasMore.current && layer !== 'more') moreBtn.current?.focus()
    wasMore.current = layer === 'more'
  }, [layer])
  useNativeChromeClaim(hiddenChrome)
  // aria-modal 的焦点陷阱:Tab 在遮罩层(面板 + 菜单)里转,菜单开着就只在菜单里转;关掉弹窗焦点还给打开它的按钮。
  const backdropRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null) // 打开时焦点落在正文滚动区:键盘直接能翻页,遮罩本身不可聚焦
  useAvailableViewport(backdropRef)
  useFocusTrap(backdropRef, { scope: menuRef, initial: scrollRef })
  // Discovering a second APK may finish while the user is reading history.
  useEffect(() => {
    setLayer(open => open === 'history' ? open : null)
  }, [upd.source, upd.phase])
  useEffect(() => { setPicked(null); setLayer(null) }, [upd.version])

  useEffect(() => {
    let alive = true
    void loadWebsiteReleases().then((list) => { if (alive) setWebsite(list) })
    void window.tangu?.appVersion?.().then((v) => { if (alive && v) setInstalled(v) }).catch(() => {})
    return () => { alive = false }
  }, [])
  useEffect(() => {
    const back = (e: Event): void => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      if ((e as CustomEvent).detail?.probe) return
      if (layer) setLayer(null)
      else onClose()
    }
    window.addEventListener('keydown', back, true)
    window.addEventListener('forsion:mobile-back', back, true)
    return () => {
      window.removeEventListener('keydown', back, true)
      window.removeEventListener('forsion:mobile-back', back, true)
    }
  }, [layer, onClose])

  const hasUpdate = (upd.phase === 'available' || upd.phase === 'downloading' || upd.phase === 'downloaded') && !!upd.version
  const entries = useMemo(() => buildWhatsNewEntries({
    website: website ?? null, changelog: changelogFor(locale), installed, locale: lang,
    update: hasUpdate ? { version: upd.version, notes: (lang === 'en' && upd.releaseNotesEn) || upd.releaseNotes } : undefined,
  }), [website, locale, lang, installed, hasUpdate, upd.version, upd.releaseNotes, upd.releaseNotesEn])
  const target = hasUpdate ? entries.find(e => e.version === upd.version) : undefined
  const current = entries.find(e => e.version === picked) ?? target ?? entries[0]
  const extra = target && current === target ? entries.slice(entries.indexOf(target) + 1)
    .filter(e => e.isNew && parseReleaseVersion(e.version) && !isPrerelease(e.version) && hasContent(e)) : []
  const compact = website !== undefined && current && !hasContent(current) && !extra.length && layer !== 'source' && layer !== 'history'
  const canSkip = hasUpdate && upd.phase !== 'downloaded' && !upd.opened
  const select = (version: string): void => { setPicked(version); setLayer(null) }
  const fresh = entries.filter((e) => e.isNew), history = entries.filter((e) => !e.isNew)

  const skip = (): void => {
    try { if (upd.version) localStorage.setItem(SKIP_KEY, upd.version) } catch { /* ignore */ }
    onClose()
  }
  const item = (e: WhatsNewEntry) => (
    <button key={e.version} type="button" className={`wn-ver${e === current ? ' on' : ''}`} onClick={() => select(e.version)} aria-current={e === current}>
      <span className="wn-ver-name">{e.displayVersion || e.version}{e.installed && <i>{t('whatsNew.installed')}</i>}</span>
      {(e.date || e.scope) && <small>{[e.date.replace(/-/g, '/'), e.scope?.split('\n')[0]].filter(Boolean).join(' · ')}</small>}
    </button>
  )

  return (
    // 对话框语义挂在遮罩这一层:它同时包住面板和下面的「更多操作」菜单,菜单里的「跳过」仍在 aria-modal 范围内。
    <div data-viewport-layer="" ref={backdropRef} className="u-backdrop wn-backdrop" onMouseDown={onClose}
      role="dialog" aria-modal="true" aria-label={t('whatsNew.title')}>
      <div ref={modalRef} className={`modal wn-modal${compact ? ' wn-compact' : ''}${window.tangu?.mobile ? ' wn-phone' : ''}`}
        onMouseDown={e => e.stopPropagation()}>
        <div className="wn-head">
          <b>{t(hasUpdate ? 'wn.title' : 'whatsNew.title')}</b>
          <span className="grow" />
          <button className="btn ghost sm wn-history" aria-expanded={layer === 'history'}
            onClick={() => setLayer(layer === 'history' ? null : 'history')}>{t('wn.history')}</button>
          {canSkip && <button ref={moreBtn} className="icon-btn wn-more" aria-label={t('wn.more')} aria-expanded={layer === 'more'}
            onClick={openMore}><Ellipsis size={18} /></button>}
          <button className="icon-btn" aria-label={t('whatsNew.close')} onClick={onClose}><X size={18} /></button>
        </div>
        <div className="wn-body">
          <nav className={`wn-vers${layer === 'history' ? ' expanded' : ''}`} aria-label={t('wn.history')}>
            {fresh.length > 0 && <div className="wn-group">{t('whatsNew.groupNew')}</div>}
            {fresh.map(item)}
            {history.length > 0 && <div className="wn-group">{t('whatsNew.groupHistory')}</div>}
            {history.map(item)}
          </nav>
          <div ref={scrollRef} tabIndex={-1} className="wn-scroll" key={current?.version}>
            {website === null && <div className="wn-note">{t('whatsNew.offline')}</div>}
            {target && target !== current && <button className="btn ghost sm wn-return" onClick={() => select(target.version)}>{t('wn.return', { version: target.version })}</button>}
            {current && <WhatsNewArticle entry={current} installed={installed} loading={website === undefined} />}
            {extra.map((entry, i) => <EarlierRelease entry={entry} key={entry.version} initial={i === 0} />)}
          </div>
        </div>
        <UpdateFooter key={upd.version} upd={upd} layer={layer} setLayer={setLayer} onClose={onClose} />
      </div>
      {/* 菜单挂在弹窗遮罩里、排在弹窗之后(同一层叠上下文,盖在弹窗上),不放进 .modal:主题给 .modal 的 backdrop-filter
          会变成 fixed 浮层的包含块并把它裁掉。点菜单外只收菜单:mousedown 不冒泡到遮罩的「关弹窗」;Esc 由上面的捕获监听收。 */}
      {layer === 'more' && canSkip && moreAt && <div ref={menuRef} className="ui-popover-backdrop" onMouseDown={e => e.stopPropagation()}
        onClick={e => { if (e.target === e.currentTarget) setLayer(null) }}>
        <OverlayAt x={moreAt.x} y={moreAt.y} anchorTop={moreAt.top} anchor={moreAt.anchor} gap={6} alignEnd className="ui-popover wn-menu">
          <button autoFocus onClick={skip}>{t('whatsNew.skip')} · {upd.version}</button>
        </OverlayAt>
      </div>}
    </div>
  )
}

function hasContent(entry: WhatsNewEntry): boolean {
  return !!(hasReleaseBody(entry.markdown) || entry.lines?.length || entry.notes?.trim())
}

function EarlierRelease({ entry, initial }: { entry: WhatsNewEntry; initial: boolean }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(initial)
  return <details className="wn-extra" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>{t('wn.includes', { version: entry.displayVersion || entry.version })}</summary>
    {expanded && <WhatsNewArticle entry={entry} />}
  </details>
}

function WhatsNewArticle({ entry, installed, loading }: { entry: WhatsNewEntry; installed?: string; loading?: boolean }) {
  const { locale, t } = useI18n()
  const lang = locale === 'en' ? 'en' : 'zh'
  const ref = useRef<HTMLDivElement>(null)
  const published = useMemo(() => entry.markdown
    ? renderPublicMarkdown(entry.markdown, { locale: lang, baseUrl: WEBSITE_ORIGIN, idPrefix: `wn-${entry.version.replace(/\./g, '-')}`, priorityFirstImage: true })
    : null, [entry.markdown, entry.version, lang])
  useEffect(() => (ref.current && published ? mountPublishedMedia(ref.current, lang) : undefined), [published, lang])
  // 正文里的链接一律去系统浏览器:在 Electron 里直接跟随会把整个窗口导航走。捕获阶段拦下并停止传播,
  // 免得回退正文(<Markdown> 的 ChatWebLink)自己再开一次(Codex 评审 P2)。
  const onClick = (e: React.MouseEvent): void => {
    const a = (e.target as HTMLElement).closest('a[href]') as HTMLAnchorElement | null
    if (!a || a.getAttribute('href')!.startsWith('#')) return
    e.preventDefault(); e.stopPropagation()
    openLink(a.href)
  }
  return (
    <article className="wn-article md-body" onClickCapture={onClick}>
      {installed && <h2 className="wn-title">{entry.displayVersion ? `Forsion ${entry.displayVersion}` : published?.title || `Forsion ${entry.version}`}</h2>}
      <div className="wn-kick">
        {entry.date && <span>{entry.date.replace(/-/g, '/')}</span>}
        {entry.scope && <i>{entry.scope.split('\n')[0]}</i>}
        {installed && <span>{t('whatsNew.current', { version: installed })}</span>}
      </div>
      {published?.html.trim() ? <div ref={ref} className="amadeus-published" dangerouslySetInnerHTML={{ __html: published.html }} />
        : entry.lines?.length ? <Markdown content={changelogMarkdown(entry.lines)} />
        : entry.notes?.trim() ? <Markdown content={entry.notes} />
        : <p>{t(loading ? 'whatsNew.loading' : 'wn.empty')}</p>}
      <button className="wn-site" onClick={() => openLink(entry.markdown ? websiteReleaseUrl(entry.version) : `${WEBSITE_ORIGIN}/releases/`)}>
        <ArrowUpRight size={14} />{t('whatsNew.onWebsite')}
      </button>
    </article>
  )
}

/** The store's "For you" group and its settings. The list is made by the engine (services/storePicks.ts) and read once
 *  per visit: a new one made meanwhile shows on the next visit, so the page never shifts under the pointer.
 *  An engine without this (older, or in the cloud) answers 404: no group, no settings button. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import { DialogFrame } from '@amadeus/components/DialogFrame'
import { setActiveSpace, useSpaceStore } from '@lcl/engine'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import { marketplaceCompatibility } from '../../../shared/marketplace'
import { formatDate } from '../format/time'
import { registerMessages, useI18n } from '../i18n'
import { getStorePicks, refreshStorePicks, setPluginDismissed, setStoreSuggestions, type StorePicksInfo } from '../services/backendService'
import { focusTarget, homeTarget, targetKeyOf, type EngineTarget } from '../services/engine/targets'
import { useApp } from '../stores/appStore'
import type { MarketCard } from '../types'
import { pluginOfSpace } from '../userSpaces'
import { windowKind } from '../windowKind'
import { marketPlatform } from './MarketRequirements'
import { panelToast } from './PanelNotice'
import { SettingsRow, SettingsSwitch } from './SettingsPrimitives'
import './MarketForYou.css'

registerMessages({
  'market.forYou.title': { zh: '为你推荐', en: 'For you' },
  'market.forYou.rest': { zh: '全部', en: 'All' },
  'market.forYou.settings': { zh: '推荐设置', en: 'Recommendation settings' },
  'market.forYou.dismiss': { zh: '不感兴趣', en: 'Not interested' },
  'market.forYou.dismissed': { zh: '不再推荐 {name}', en: '{name} won’t be suggested again' },
  'market.forYou.undo': { zh: '撤销', en: 'Undo' },
  'market.forYou.open': { zh: '打开', en: 'Open' },
  'market.forYou.failed': { zh: '没有保存，请再试一次。', en: 'Not saved. Try again.' },
  'market.forYou.switch': { zh: '推荐插件', en: 'Suggest plugins' },
  'market.forYou.switchHint': { zh: '在对话、Muse 和商店首页，按你在做的事推荐。', en: 'In chats, from Muse and on the store’s front page, based on what you are working on.' },
  'market.forYou.sentTitle': { zh: '生成名单时会发送什么', en: 'What is sent to make the list' },
  'market.forYou.sentTo': { zh: '每周自动生成一次，没成功就隔天再试。每次把下面四类信息发给{model}：', en: 'Made once a week, or again the next day if that fails. Each time, these four kinds of information go to {model}:' },
  'market.forYou.defaultModel': { zh: '你的默认模型', en: 'your default model' },
  'market.forYou.sent.titles': { zh: '最近 30 天里你起的或自动生成的对话标题；还显示着首句原话的不发送', en: 'Conversation titles from the last 30 days that you typed or Forsion wrote. Ones still showing your first message are left out' },
  'market.forYou.sent.files': { zh: '打开和编辑过的文件类型和次数，不含文件名', en: 'Types of files you opened or edited and how often, without names' },
  'market.forYou.sent.needs': { zh: '在商店里搜过、没找到的需求', en: 'Store searches that found nothing' },
  'market.forYou.sent.installed': { zh: '已安装的插件', en: 'Installed plugins' },
  'market.forYou.notSent': { zh: '对话正文、笔记内容、电脑历史和电脑上装了哪些软件都不发送。名单存在这台电脑上，Muse 也会用它。', en: 'Messages, notes, computer history and the apps on your computer are not sent. The list stays on this computer, and Muse uses it too.' },
  'market.forYou.notSentRemote': { zh: '对话正文、笔记内容、电脑历史和电脑上装了哪些软件都不发送。名单存在你正在连接的电脑上，那里的 Muse 也会用它。', en: 'Messages, notes, computer history and the apps on your computer are not sent. The list stays on the computer you are connected to, and Muse there uses it too.' },
  'market.forYou.turnOnThere': { zh: '要重新打开，请在那台电脑的商店里打开。', en: 'To turn this back on, use the store on that computer.' },
  'market.forYou.list': { zh: '推荐名单', en: 'Current list' },
  'market.forYou.madeAt': { zh: '{date} 生成', en: 'Made {date}' },
  'market.forYou.never': { zh: '还没有生成', en: 'Not made yet' },
  'market.forYou.remake': { zh: '立即重算', en: 'Update now' },
  'market.forYou.making': { zh: '正在生成…', en: 'Updating…' },
  'market.forYou.made': { zh: '名单已更新', en: 'List updated' },
  'market.forYou.kept': { zh: '这次没有生成新名单，继续用原来的。', en: 'No new list this time. The previous one stays.' },
  'market.forYou.lost': { zh: '没有拿到新名单，过一会儿重新打开商店看看。', en: 'The new list did not arrive. Reopen the store in a while to check.' },
  'market.forYou.off': { zh: '不感兴趣的插件', en: 'Plugins you turned down' },
  'market.forYou.offEmpty': { zh: '没有。点过「不感兴趣」的插件会列在这里。', en: 'None. Plugins marked “Not interested” are listed here.' },
  'market.forYou.restore': { zh: '恢复推荐', en: 'Suggest again' },
  'market.forYou.done': { zh: '完成', en: 'Done' },
})

/** Three in one column, so the catalog stays in sight. The width is where MarketBrowse.css goes to one column. */
const MAX_SHOWN = 4, MAX_NARROW = 3, NARROW_PX = 745
/** The page waits this long for the list before showing without it. */
const WAIT_MS = 800

/** A computer keeps its own list; a phone or browser reads the one on the computer it is working with. */
const ownList = () => !!window.tangu?.marketInstall && !window.tangu.mobile
const storeTarget = () => ownList() ? homeTarget() : focusTarget()
/** What another computer last answered. Over a slow link its list may miss the wait on every visit, so the next one starts from here. */
const lastSeen = new Map<string, StorePicksInfo>()

export interface ForYou {
  /** Settled: the list is in, or it is not coming in time. */
  ready: boolean
  /** null: this engine has no suggestions. */
  info: StorePicksInfo | null
  /** What to show now, with why. */
  shown: { card: MarketCard; reason: string; installed: boolean }[]
  dismiss(card: MarketCard): void
  restore(id: string): Promise<void>
  setOn(on: boolean): Promise<void>
  remake(): Promise<void>
}

export function useForYou(catalog: MarketCard[], isInstalled: (c: MarketCard) => boolean, version: string, page: RefObject<HTMLElement | null>): ForYou {
  const { t } = useI18n()
  const [info, setInfo] = useState<StorePicksInfo | null>(null)
  const [ready, setReady] = useState(false)
  const [late, setLate] = useState(false)
  const kept = useRef(new Set<string>()) // installed from here on this visit: the card stays, with "Open"
  const target = useRef<EngineTarget | null>(null) // changes go to the computer this list came from
  const load = async () => getStorePicks(target.current ??= storeTarget(), version, marketPlatform())
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const el = page.current?.closest('.settings-main')
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width <= NARROW_PX))
    ro.observe(el)
    return () => ro.disconnect()
  }, [page])
  useEffect(() => {
    let alive = true, waited = false
    const from = target.current ??= storeTarget(), key = ownList() ? '' : targetKeyOf(from.ref)
    const timer = setTimeout(() => { waited = true; if (alive) { setInfo(lastSeen.get(key) ?? null); setReady(true) } }, WAIT_MS)
    load().then((r) => {
      const before = waited ? lastSeen.get(key) : undefined
      if (key) lastSeen.set(key, r)
      if (!alive) return
      // Too late for the list, in time for the switch and what was turned down.
      setInfo(before ? (cur) => ({ ...r, picks: (cur ?? before).picks }) : r); setLate(waited && !before)
    }, () => {}).finally(() => { clearTimeout(timer); if (alive) setReady(true) })
    return () => { alive = false; clearTimeout(timer) }
    // Read once per visit; the version arriving a moment later does not change which list this is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const off = new Set(info?.dismissed)
  const platform = marketPlatform()
  const shown = !info?.on || late ? [] : info.picks.flatMap(({ id, reason }) => {
    const card = catalog.find((c) => c.id === id)
    if (!card || off.has(id) || (isInstalled(card) && !kept.current.has(id))) return []
    const state = marketplaceCompatibility(card, version, platform)
    return state === 'platform' || state === 'version' ? [] : [{ card, reason, installed: isInstalled(card) }]
  }).slice(0, narrow ? MAX_NARROW : MAX_SHOWN)
  for (const { card } of shown) kept.current.add(card.id)

  const save = async (run: (target: EngineTarget) => Promise<(cur: StorePicksInfo) => StorePicksInfo>, failed = 'market.forYou.failed'): Promise<boolean> => {
    try { const next = await run(target.current ??= storeTarget()); setInfo((cur) => cur && next(cur)); return true } catch { panelToast(t(failed), true); return false }
  }
  // Only this one changes: two answers arriving out of order must not undo each other.
  const setDismissed = (id: string, dismissed: boolean) => save(async (to) => {
    await setPluginDismissed(to, id, dismissed)
    return (cur) => ({ ...cur, dismissed: [...(dismissed ? [id] : []), ...cur.dismissed.filter((x) => x !== id)] })
  })
  const withList = (next: StorePicksInfo) => (cur: StorePicksInfo): StorePicksInfo => ({ ...next, dismissed: cur.dismissed })
  return {
    ready, info, shown,
    dismiss: (card) => { void setDismissed(card.id, true).then((ok) => { if (ok) panelToast(t('market.forYou.dismissed', { name: card.name }), false, { action: { label: t('market.forYou.undo'), run: () => void setDismissed(card.id, false) } }) }) },
    restore: async (id) => { await setDismissed(id, false) },
    setOn: async (on) => {
      await save(async (to) => { const saved = await setStoreSuggestions(to, on); return (cur) => ({ ...cur, ...saved }) })
      if (on) await load().then((next) => { setInfo((cur) => cur && withList(next)(cur)); setLate(false) }, () => {}) // the stored list, which is not told while off
    },
    remake: async () => {
      let outcome = ''
      const ok = await save(async (to) => { outcome = (await refreshStorePicks(to)).outcome; return withList(await load()) }, 'market.forYou.lost')
      if (ok) { setLate(false); panelToast(t(outcome === 'made' ? 'market.forYou.made' : 'market.forYou.kept')) }
    },
  }
}

export function ForYouGroup({ forYou, renderCard, onSettings }: { forYou: ForYou; renderCard: (c: MarketCard, why: ReactNode) => ReactNode; onSettings: () => void }) {
  const { t } = useI18n()
  return <section className="mk-for-you" data-for-you>
    <div className="mk-for-you-head"><h2>{t('market.forYou.title')}</h2><button type="button" data-for-you-settings onClick={onSettings}>{t('market.forYou.settings')}</button></div>
    <div className="mk-grid">{forYou.shown.map(({ card, reason, installed }) => renderCard(card, <>
      <span className="mk-why" data-for-you-why>{reason}</span>
      {!installed && <button type="button" className="mk-not-interested" data-for-you-dismiss={card.id} onClick={(e) => { e.stopPropagation(); forYou.dismiss(card) }}>{t('market.forYou.dismiss')}</button>}
    </>))}</div>
  </section>
}

export function ForYouSettings({ forYou, catalog, onClose }: { forYou: ForYou; catalog: MarketCard[]; onClose: () => void }) {
  const { t } = useI18n()
  const [busy, setBusy] = useState('')
  const models = useApp((s) => s.modelsResp?.models)
  const info = forYou.info
  if (!info) return null
  const remote = info.canTurnOn === false
  const act = (key: string, run: () => Promise<void>) => { if (!busy) { setBusy(key); void run().finally(() => setBusy('')) } }
  const model = models?.find((m) => m.id === info.model)?.name || info.model || t('market.forYou.defaultModel')
  return createPortal(<div className="am-app tangu-lovable" style={{ display: 'contents' }}><DialogFrame title={t('market.forYou.settings')} onClose={onClose} sheet={!!window.tangu?.mobile} panelClass="mk-for-you-dialog"
    footer={<div className="dialog-actions"><button className="dialog-btn primary" data-initial-focus onClick={onClose}>{t('market.forYou.done')}</button></div>}>
    <div data-for-you-dialog>
      <SettingsRow fit="inline" anchor="store-suggestions" label={t('market.forYou.switch')} description={t(remote && !info.on ? 'market.forYou.turnOnThere' : 'market.forYou.switchHint')}
        control={<SettingsSwitch data-for-you-switch checked={info.on} disabled={!!busy || (remote && !info.on)} label={t('market.forYou.switch')} onChange={(on) => act('on', () => forYou.setOn(on))} />} />
      {info.on && <SettingsRow fit="inline" anchor="store-suggestions-list" label={t('market.forYou.list')} description={info.madeAt ? t('market.forYou.madeAt', { date: formatDate(info.madeAt) }) : t('market.forYou.never')}
        control={<button className="btn sm" data-for-you-remake disabled={!!busy} onClick={() => act('make', forYou.remake)}>{busy === 'make' && <Loader2 size={13} className="tangu-spin" />}{t(busy === 'make' ? 'market.forYou.making' : 'market.forYou.remake')}</button>} />}
      <section className="mk-for-you-sent" data-for-you-sent>
        <strong>{t('market.forYou.sentTitle')}</strong>
        <p>{t('market.forYou.sentTo', { model })}</p>
        <ul>{['titles', 'files', 'needs', 'installed'].map((k) => <li key={k}>{t(`market.forYou.sent.${k}`)}</li>)}</ul>
        <p>{t(remote ? 'market.forYou.notSentRemote' : 'market.forYou.notSent')}</p>
      </section>
      <section className="mk-for-you-off">
        <strong>{t('market.forYou.off')}</strong>
        {info.dismissed.length ? <ul>{info.dismissed.map((id) => <li key={id}><span>{catalog.find((c) => c.id === id)?.name ?? id}</span>
          <button className="btn ghost sm" data-for-you-restore={id} disabled={!!busy} onClick={() => act(id, () => forYou.restore(id))}>{t('market.forYou.restore')}</button></li>)}</ul>
          : <p>{t('market.forYou.offEmpty')}</p>}
      </section>
    </div>
  </DialogFrame></div>, document.body)
}

/** "Open" for an installed plugin that brings its own Space; nothing for one that works inside other views. */
export function OpenPluginButton({ card, onOpen }: { card: Pick<MarketCard, 'installSlug'>; onOpen?: () => void }) {
  const { t } = useI18n()
  const plugins = usePluginStore((s) => s.plugins), activeIds = usePluginStore((s) => s.activeIds)
  const spaces = useSpaceStore((s) => s.spaces)
  const plugin = plugins.find((p) => activeIds.includes(p.id) && (p.id === card.installSlug || p.dir === card.installSlug))
  const space = plugin && spaces.find((s) => pluginOfSpace(s.id) === plugin.id)
  if (!space) return null
  return <button type="button" className="btn sm" data-plugin-open={plugin.id} onClick={(e) => {
    e.stopPropagation()
    if (windowKind() !== 'main' && window.tangu?.requestMainAction) window.tangu.requestMainAction('open-space', space.id)
    else setActiveSpace(space.id)
    onOpen?.()
  }}>{t('market.forYou.open')}</button>
}

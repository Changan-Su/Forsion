/** macOS 系统桌面小组件的数据来源(小组件数据脸方案 PR 2,docs/ToBeImproved/小组件数据脸方案_2026-12-19/)。
 *  每个放在桌面上的实例在系统「编辑小组件」里选显示哪张;这里一轮做三件事:
 *   ① 问主进程桌面上放着哪几张(助手 placed;读不到 = 上一次已知的,不当成一个都没放),并上今日待办;
 *   ② 内置的(今日待办、本周日程)宿主自己拼,插件的走 fetchWidgetData(surface 'system')/ manifest 卡的 provide;
 *      取数失败给 null(主进程留它上一份);private 在这里去内容(数据脸本身不管);缩略图不带;
 *   ③ 连同选单清单(内置 / 各插件 / 固定的)和旧的今日待办快照(给还没升级的扩展)一起发。
 *  何时发:启动后(DesktopWidgetHost 延后挂载)、数据变了(待办 / 日程 / 插件 invalidate / 插件和固定的有增减)、
 *  窗口回前台、App 开着时每 15 分钟;一轮最多 30 秒一次(节流),内容没变不发。
 *  换账号 / 换库:立刻发一份清空的(reset),之前在飞的那一轮作废,插件数据脸的缓存也丢掉(不发上一个账号的数据)。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { usePendingTasks, useAgendaItems } from './DashboardCompactViews'
import { startOfDay, startOfWeek } from './calendar/dateUtils'
import { useDatabasesReady } from '../amadeus/store/dbAggregateStore'
import { usePageStore } from '../amadeus/store/pageStore'
import { inlineMarkdownToPlain } from '../components/chatbox/chatBoxMarkdown'
import { registerMessages, useI18n } from '../i18n'
import { useApp } from '../stores/appStore'
import { formatDateName, formatTime } from '../format/time'
import { useHomePlace } from './homeDestination'
import { useHomeFileWidgets } from '../services/homePlaces'
import { CALENDAR_TODO, isOnHome, pluginWidgetId, useHomeLayout } from './homeWidgets'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { widgetTitle } from '../amadeus/plugins/widgetFaces'
import { fetchManifestWidgetData, fetchWidgetData } from '../amadeus/plugins/widgetData'
import { invalidatePluginWidget, onPluginWidgetInvalidate } from '../amadeus/plugins/pluginWidgets'
import { useBoardWidgets } from '../services/widgetPlaces'
import { componentKey, parseComponentKey } from '@amadeus-shared/componentRef'
import {
  buildCatalog, buildTasksItem, buildTasksSnapshot, buildWeekItem, createThrottle, faceToItem, pinnedWidgetKey, planSystemWidgets,
  TASKS_KEY, WEEK_KEY, type CatalogEntry, type PlacedWidget, type SystemWidgetItem,
} from './desktopWidgetSnapshot'

registerMessages({
  'desktopWidget.tasks': { zh: '今日待办', en: 'Today’s tasks' },
  'desktopWidget.noTasks': { zh: '今天的待办已经清空', en: 'All clear for today' },
  'desktopWidget.week': { zh: '本周日程', en: 'This week' },
  'desktopWidget.noWeek': { zh: '这周没有日程了', en: 'Nothing else this week' },
  'desktopWidget.allDay': { zh: '全天', en: 'All day' },
  'desktopWidget.untitled': { zh: '无标题', en: 'Untitled' },
  'desktopWidget.deleted': { zh: '原内容已删除', en: 'The original was deleted' },
  'desktopWidget.groupBuiltin': { zh: '内置', en: 'Built-in' },
  'desktopWidget.groupPinned': { zh: '固定的', en: 'Pinned' },
})

const ROUND_GAP_MS = 30_000
const PERIOD_MS = 15 * 60_000

type Resolved =
  | { kind: 'data'; pluginId: string; widgetId: string; params: Readonly<Record<string, unknown>>; title: string; private: boolean }
  | { kind: 'manifest'; pluginId: string; widgetId: string; layout: 'list' | 'stat' | 'progress' | 'item'; title: string; private: boolean }

export default function DesktopWidgetPublisher(): null {
  const { t, locale } = useI18n()
  const [midnight, setMidnight] = useState(() => startOfDay(new Date()).getTime())
  useEffect(() => {
    const id = setInterval(() => setMidnight(startOfDay(new Date()).getTime()), 60_000)
    return () => clearInterval(id)
  }, [])
  const rows = usePendingTasks(midnight, { view: 'today' })
  const weekStart = startOfWeek(new Date(midnight)).getTime()
  const agenda = useAgendaItems(weekStart)
  const ready = useDatabasesReady()
  const place = useHomePlace()
  const layout = useHomeLayout()
  const homeFile = useHomeFileWidgets(place)
  const onHome = place.kind === 'layout' ? isOnHome(layout, CALENDAR_TODO) : homeFile.status === 'ok' && homeFile.ids.includes(CALENDAR_TODO)
  const account = useApp((s) => (s.authAsked ? s.authInfo?.accountId ?? '' : null))
  const vault = usePageStore((s) => s.vaultRoot)
  const plugins = usePluginStore((s) => s.plugins)
  const activeIds = usePluginStore((s) => s.activeIds)
  const widgetFaces = usePluginStore((s) => s.widgetFaces)
  const rail = useBoardWidgets('rail')
  const today = useBoardWidgets('today')

  // ── 内置两张 + 旧快照(库还没读完 = null:别把「清空了」当真发出去,主进程留上一份)──
  const tasks = useMemo(() => {
    if (!ready || account === null) return null
    const names = rows.map((r) => (r.md ? inlineMarkdownToPlain(r.name) : r.name))
    return {
      item: buildTasksItem({ title: t('desktopWidget.tasks'), names, empty: t('desktopWidget.noTasks') }),
      legacy: buildTasksSnapshot({ title: t('desktopWidget.tasks'), names, empty: t('desktopWidget.noTasks'), widgetId: onHome ? CALENDAR_TODO : undefined }),
    }
  }, [rows, ready, account, onHome, t])
  const week = useMemo(() => {
    if (!ready || account === null) return null
    const end = weekStart + 7 * 86_400_000
    return buildWeekItem({
      title: t('desktopWidget.week'), events: agenda.map((e) => ({ title: e.md ? inlineMarkdownToPlain(e.title) : e.title, start: e.start, end: e.end, allDay: e.allDay, source: e.source })),
      now: new Date(), weekEnd: end, empty: t('desktopWidget.noWeek'), untitled: t('desktopWidget.untitled'), allDay: t('desktopWidget.allDay'),
      fmtTime: (d) => formatTime(d), fmtDay: (d) => formatDateName(d, 'weekdayShort'),
    })
  }, [agenda, ready, account, weekStart, t])

  // ── 组件键 → 怎么取;以及选单清单 ──
  const registry = useMemo(() => {
    const map = new Map<string, Resolved>()
    const groups: Array<{ id: string; name: string; entries: CatalogEntry[] }> = []
    const active = new Set(activeIds)
    for (const plugin of plugins) {
      if (plugin.blocked || !active.has(plugin.id)) continue // 停用的从清单里消失;桌面上已放的那张显示最后一份 + 「打开 Forsion」
      const name = pluginDisplayName(plugin, locale)
      const entries: CatalogEntry[] = []
      // 组件键:manifest 卡与组件库里的组件 = plugin:<插件>/<组件>(同主页卡 id,点开能高亮那张);
      // 固定的带参数实例 = pwh:<插件>/<组件>~<实例键摘要>(下面;参数原文不出应用)
      for (const spec of plugin.widgets ?? []) {
        const key = pluginWidgetId(plugin.id, spec.id)
        const title = locale === 'en' && spec.titleEn ? spec.titleEn : spec.title
        map.set(key, { kind: 'manifest', pluginId: plugin.id, widgetId: spec.id, layout: spec.layout ?? 'list', title, private: spec.private === true })
        entries.push({ key, name: title })
      }
      for (const w of widgetFaces) {
        if (w.pluginId !== plugin.id || !w.item.data || !w.item.library) continue
        const ref = componentKey(plugin.id, w.item.id, w.item.library.params ?? {})
        const key = pluginWidgetId(plugin.id, w.item.id)
        if (!ref || map.has(key)) continue // 同一个 id 已是 manifest 卡:仪表盘上也按列表卡画
        const title = widgetTitle(w.item, locale)
        map.set(key, { kind: 'data', pluginId: plugin.id, widgetId: w.item.id, params: parseComponentKey(ref)!.params, title, private: w.item.private === true })
        entries.push({ key, name: title })
      }
      if (entries.length) groups.push({ id: plugin.id, name, entries })
    }
    // 固定的:仪表盘 / 卡片区上带参数、有数据脸的组件实例
    const pinned: CatalogEntry[] = []
    for (const board of [today, rail]) {
      if (board.status !== 'ok' || board.root !== vault) continue // 换库后还没读到新库的:不拿旧库的板
      for (const { ref } of board.items) {
        const c = parseComponentKey(ref.id)
        if (!c || !Object.keys(c.params).length || !active.has(c.pluginId)) continue
        const key = pinnedWidgetKey(c.pluginId, c.widgetId, ref.id)
        if (map.has(key)) continue
        const w = widgetFaces.find((x) => x.pluginId === c.pluginId && x.item.id === c.widgetId)
        if (!w?.item.data) continue
        const title = widgetTitle(w.item, locale)
        map.set(key, { kind: 'data', pluginId: c.pluginId, widgetId: c.widgetId, params: c.params, title, private: w.item.private === true })
        pinned.push({ key, name: title })
      }
    }
    const builtin = [{ key: TASKS_KEY, name: t('desktopWidget.tasks') }, { key: WEEK_KEY, name: t('desktopWidget.week') }]
    const catalog = buildCatalog({ lang: locale === 'en' ? 'en' : 'zh', builtin: { name: t('desktopWidget.groupBuiltin'), entries: builtin },
      plugins: groups, pinned: { name: t('desktopWidget.groupPinned'), entries: pinned } })
    return { map, catalog, builtinOnly: buildCatalog({ lang: locale === 'en' ? 'en' : 'zh', builtin: { name: t('desktopWidget.groupBuiltin'), entries: builtin }, plugins: [], pinned: { name: '', entries: [] } }) }
  }, [plugins, activeIds, widgetFaces, rail, today, vault, locale, t])

  // 一轮里读最新的;effect 只管「什么时候跑」
  const deleted = t('desktopWidget.deleted')
  // 账号 + 库:主进程算不可逆摘要给每份快照打标记;缺一个就不发(不知道是谁的)。没登录 = 本机账号
  const scope = account !== null && vault ? { account: account || '(signed-out)', vault } : null
  const latest = useRef({ tasks, week, registry, account, deleted, scope })
  latest.current = { tasks, week, registry, account, deleted, scope }
  const epoch = useRef(0)
  const fetchedPlugins = useRef(new Set<string>())
  const lastSent = useRef<string | null>(null)
  /** 每张上一次拿到的数据脸对象和拿到的时刻:fetchWidgetData 取数失败时回的是同一个旧对象,时间不刷新(超 6 小时扩展写「N 小时前」)。 */
  const seen = useRef(new Map<string, { face: object; at: string }>())

  const publish = (pub: Parameters<NonNullable<NonNullable<typeof window.tangu>['publishDesktopWidgets']>>[0]): void => {
    const key = JSON.stringify(pub)
    if (key === lastSent.current) return
    lastSent.current = key
    // 没写成(写失败 / 被后一次顶掉)就忘掉「发过」,下一轮同样的内容照发
    void window.tangu?.publishDesktopWidgets?.(pub).then((r) => { if (!r?.ok && lastSent.current === key) lastSent.current = null }, () => { lastSent.current = null })
  }

  const round = useMemo(() => async (): Promise<void> => {
    const mine = epoch.current
    const w = window.tangu
    if (!w?.publishDesktopWidgets) return
    const scopeAt = latest.current.scope
    if (!scopeAt) return
    let placed: PlacedWidget[] = []
    try { placed = (await w.desktopWidgetsPlaced?.())?.placed ?? [] } catch { placed = [] } // 读不到:只发今日待办 + 清单
    if (epoch.current !== mine) return
    const plan = planSystemWidgets(placed)
    const { registry: reg } = latest.current
    const items: Record<string, SystemWidgetItem | null> = {}
    await Promise.all([...plan].map(async ([key, tier]) => {
      if (key === TASKS_KEY) { items[key] = latest.current.tasks?.item ?? null; return }
      if (key === WEEK_KEY) { items[key] = latest.current.week ?? null; return }
      const r = reg.map.get(key)
      if (!r) { items[key] = null; return } // 插件停用 / 还没装载:留上一份
      fetchedPlugins.current.add(r.pluginId)
      try {
        const face = r.kind === 'data'
          ? await fetchWidgetData(r.pluginId, r.widgetId, { params: r.params, size: tier, surface: 'system' })
          : await fetchManifestWidgetData(r.pluginId, r.widgetId, r.layout, tier)
        // 返回的是共享对象:faceToItem 只读它、拼新的
        if (!face) { items[key] = null; return }
        const was = seen.current.get(key)
        const at = was && was.face === face ? was.at : new Date().toISOString()
        seen.current.set(key, { face, at })
        items[key] = { ...faceToItem(face, { title: r.title, private: r.private, deleted: latest.current.deleted }), updatedAt: at }
      } catch { items[key] = null }
    }))
    // 换账号 / 换库了:这一轮作废,不把上一个账号的数据发出去
    const cur = latest.current
    if (epoch.current !== mine || !cur.scope || cur.scope.account !== scopeAt.account || cur.scope.vault !== scopeAt.vault) return
    // 现在是 private 的(不只这次放着的):主进程把上一份里它们的正文立刻剥掉
    const priv = [...cur.registry.map].filter(([, r]) => r.private).map(([k]) => k)
    publish({ scope: scopeAt, items, catalog: cur.registry.catalog, private: priv, ...(cur.tasks ? { legacy: cur.tasks.legacy } : {}) })
  }, [])

  // 一轮和清空走同一个节流:清空用 now() 立刻发并记下时刻,之后的一轮至少隔 30 秒(新账号的数据读稳了再发)
  const throttle = useMemo(() => createThrottle<{ n: number; reset?: true }>((v) => {
    if (!v.reset) { void round(); return }
    // 新的账号 + 库还不知道(库关了):只清空,不写清单
    const sc = latest.current.scope
    void window.tangu?.publishDesktopWidgets?.(sc
      ? { scope: sc, reset: true, items: {}, legacy: { lines: [] }, catalog: latest.current.registry.builtinOnly }
      : { reset: true }).catch(() => {})
  }, ROUND_GAP_MS), [round])
  const tick = useRef(0)
  const quiet = useRef(false)
  const request = useMemo(() => () => { if (!quiet.current) throttle.push({ n: ++tick.current }) }, [throttle])
  useEffect(() => () => throttle.cancel(), [throttle])

  // 换账号 / 换库:立刻清空(上一个账号的内容不留在桌面上),丢掉插件数据脸缓存,再按新账号发
  // 库:启动时从「还没开」到开上不算换(否则每次启动都清一遍);开着的库换了 / 关了才算
  const prevAccount = useRef<string | null>(null)
  const prevVault = useRef<string | null>(null)
  useEffect(() => {
    if (account === null) return
    const accountChanged = prevAccount.current !== null && prevAccount.current !== account
    const vaultChanged = !!prevVault.current && prevVault.current !== vault
    prevAccount.current = account
    if (vault) prevVault.current = vault
    else if (vaultChanged) prevVault.current = null
    if (accountChanged || vaultChanged) {
      epoch.current++
      // 丢掉插件数据脸缓存(不发上一个账号的);invalidate 会回调 request,这里不让它起新的一轮
      quiet.current = true
      try { for (const id of fetchedPlugins.current) invalidatePluginWidget(id) } finally { quiet.current = false }
      fetchedPlugins.current.clear()
      seen.current.clear()
      lastSent.current = null
      throttle.now({ n: ++tick.current, reset: true })
    }
  }, [account, vault, throttle])

  // 数据变了 → 一轮(节流)
  useEffect(() => { if (account !== null) request() }, [tasks, week, registry, account, vault, request])
  // 插件说数据变了 / 窗口回前台 / 每 15 分钟
  useEffect(() => {
    const off = onPluginWidgetInvalidate(() => request())
    const onFocus = (): void => request()
    window.addEventListener('focus', onFocus)
    const id = setInterval(request, PERIOD_MS)
    return () => { off(); window.removeEventListener('focus', onFocus); clearInterval(id) }
  }, [request])
  return null
}

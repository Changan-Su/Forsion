/**
 * 视图卡片(view widget)—— 把**任意已注册视图**活化成 Dashboard 里的一张卡片。
 * 原住 AmadeusDashboardView.tsx(旧 24 列网格版);2026-08-25 旧版整体移除后独立成文件,
 * 现由画布版 DashboardCanvasView 使用。**嵌入白名单(embeddable)在调用方复查**,不在这里。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DashboardCardSize, Leaf } from '@lcl/engine'
import { getView, subscribeViews } from '@lcl/engine'
import { setActivePageScope, useScopedPageStore } from '@amadeus/store/pageStore'
import { useDbStore } from '@amadeus/store/dbStore'
import { dbId, viewsOf, type DbView } from '@amadeus-shared/db/schema'
import { InDashboardCard } from '@amadeus/plugins/databaseCore'
import { WidgetSession, createWidgetSession } from './widgetSession'
import { faceFor, modeOf } from '../builtins/widgetCatalog'
import { defaultTaskView, embeddedType, fullViewFor, viewOptions, patchViewFields } from './widgetModes'
import { parseWidget, widgetSource } from '@amadeus-shared/dashboard'
import { registerMessages, useI18n } from '../i18n'

registerMessages({
  'viewcard.openFull': { zh: '打开完整视图', en: 'Open full view' },
  'viewcard.missingType': { zh: '卡片源码里缺 `type:`（视图注册键）', en: 'The card source is missing `type:` (the view registration key)' },
  'viewcard.unavailable': { zh: '视图「{type}」不可用 —— 可能来自未启用的插件', en: 'View "{type}" is unavailable — it may come from a plugin that is not enabled' },
})

/** 视图卡片:把**任意已注册视图**(日历 / 待办 / 收件箱 / 活动日志 / 插件视图……)活化在格子里。
 *  卡片源码 = ```view 围栏,`type:` 记注册键,其余键即该视图的 params。
 *
 *  做法是合成一个 Leaf 句柄喂给视图工厂 —— 视图不知道自己在仪表盘里,照常按 leaf.id 建作用域、
 *  按 leaf.params 重建状态。三条刻意的取舍:
 *  · leaf.id 不在 mainTabs 里:视图里那些「我是不是当前活动 tab」的判定一律得 false。这是对的 ——
 *    卡片不是 tab,不该去抢活动作用域(如 setActivePageScope)、也不该被当成导航目标。
 *  · setParams 写回卡片源码 → 随笔记落盘、重启还原;**只落标量**(源码是给人读的纯文本)。
 *  · 不认 singleton:那是「开 tab」的约束;一份仪表盘里放两张日历是合理需求。 */
export function ViewCard({ dashLeafId, dashPath, blockId, opts, size, frame, onClose }: {
  dashLeafId: string
  dashPath: string
  blockId: string
  opts: Record<string, string>
  size?: DashboardCardSize
  frame?: { width: number; height: number; moving: boolean; open: (() => void) | null }
  onClose: () => void
}) {
  const store = useScopedPageStore()
  const { t } = useI18n()
  const source = opts.type
  const mode = modeOf(opts.dashMode)
  const session = useMemo(() => createWidgetSession(fullViewFor(source)), [dashLeafId, dashPath, blockId, source])
  const desired = faceFor(source, mode, frame?.width ?? 0, frame?.height ?? 0)
  const [settled, setSettled] = useState(desired)
  // Use final grid geometry. Resizing or sorting must not mount an app on every pointer move.
  useEffect(() => {
    if (!frame?.moving) setSettled(desired)
  }, [desired, frame?.moving])
  const face = frame?.moving ? settled : desired
  const target = fullViewFor(source)
  const canEmbed = target && getView(target)?.embeddable && !EMBED_DENY.has(target)
  const full = !!canEmbed && (face === 'full' || face === 'list')
  // A full Agent brief still needs its source selector. Only Muse uses the Muse workspace.
  const type = full && source !== 'home-brief' ? embeddedType(opts, true) : source
  const [, force] = useState(0)
  // 插件视图可能晚于本卡片注册(插件在运行期 registerView)→ 订阅注册表,否则永远停在「不可用」。
  useEffect(() => subscribeViews(() => force((n) => n + 1)), [])
  // onClose 每帧新身份 → 走 ref,免得 leaf 跟着换身份(视图里以 leaf 为依赖的 effect 会空转)。
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  // parseWidget 每次都产新对象,同样不能直接当依赖 —— 用序列化值(opts 全是字符串,round-trip 安全)。
  const optsKey = JSON.stringify(opts)
  const params = useMemo(() => {
    const { type: _t, ...rest } = JSON.parse(optsKey) as Record<string, string>
    if (fullViewFor(_t)) delete rest.dashMode
    if (_t === 'home-tasks' && !rest.view) rest.view = defaultTaskView(_t, opts.dashMode)
    if (_t === 'home-brief') return { ...rest, briefCard: JSON.stringify([dashPath, blockId]), briefFull: full }
    return rest as Record<string, unknown>
  }, [optsKey, opts.dashMode, dashPath, blockId, full])

  const live = useRef({ type, full, mode })
  live.current = { type, full, mode }
  const leaf = useMemo<Leaf>(() => ({
    id: `${dashLeafId}::${blockId}`,
    type,
    loc: 'main',
    params,
    setTitle: () => {}, // 卡片没有标题栏可写
    setParams: (p) => {
      const st = store.getState()
      if (st.activePage !== dashPath) return // 换页/已删 → 绝不写进别人的笔记
      const current = parseWidget(st.blocks[blockId]?.content ?? '')
      if (current?.kind !== 'view' || current.opts.type !== source || live.current.type !== type ||
        live.current.full !== full || live.current.mode !== mode || modeOf(current.opts.dashMode) !== mode) return
      const next = viewOptions(current.opts, p)
      const changes = Object.fromEntries(Object.entries(next).filter(([key, v]) => v !== current.opts[key]))
      if (target && !Object.keys(changes).length) return
      const src = target ? patchViewFields(st.blocks[blockId].content, changes) : widgetSource('view', next)
      if ((st.blocks[blockId]?.content ?? '').trim() === src) return // 没变就不写(堵住写盘自激)
      st.setBlockContent(blockId, src)
    },
    close: () => closeRef.current(),
  }), [dashLeafId, dashPath, blockId, type, params, store, source, full, mode, target])

  if (!type) return <div className="dash-widget"><div className="dash-widget-note">{t('viewcard.missingType')}</div></div>
  const def = getView(type)
  if (!def || !def.embeddable || EMBED_DENY.has(type)) return <div className="dash-widget"><div className="dash-widget-note">{t('viewcard.unavailable', { type })}</div></div>
  const cardSize = size ?? def.dashboard?.defaultSize ?? 'lg'
  const compact = !full && def.dashboard?.factory
  const body = compact
    ? compact({ leaf, params }, { size: cardSize })
    : def.factory({ leaf, params })
  // 有专用卡片面就渲染摘要；没有时只会由 Dashboard 尺寸契约放进 lg/full，再复用完整 view。
  return (
    <div
      className={`wb-view dash-viewcard${compact ? ' dash-viewcard--compact' : ' dash-viewcard--interactive'}`}
      data-view-type={type}
      data-widget-face={full ? face : compact ? (face === 'metric' ? 'metric' : 'summary') : 'full'}
      onPointerDownCapture={() => {
        // Dashboard 外层先恢复自己的 scope；进入笔记编辑器时再把活动作用域交给这张卡，
        // 这样斜杠菜单、全局编辑命令和保存都作用在卡内文档，而不是 Dashboard 文件。
        if (type === 'amadeus-editor') setActivePageScope(leaf.id)
      }}
    >
      {compact && face === 'narrow' && canEmbed && frame?.open &&
        <button type="button" className="dash3-open-full" onClick={frame.open}>{t('viewcard.openFull')}</button>}
      <InDashboardCard.Provider value={JSON.stringify([dashPath, blockId])}>
        <WidgetSession.Provider value={session}>{body}</WidgetSession.Provider>
      </InDashboardCard.Provider>
    </div>
  )
}

// ───────────────── 嵌卡白名单与身份判定(网格版 / 画布版共用,勿各写一份) ─────────────────

/** 渲染层也拒的嵌入禁区(安全 / 全局语义炸弹)。添加菜单另按 `embeddable` 白名单收窄。
 *  ⚠️ 白名单必须在**渲染入口**复查,不能只做菜单过滤:卡片源码是 md 文本,同步/共享/手写都能
 *  往里塞任意注册键,那样 embeddable 就只是建议而不是安全边界(Codex 2026-08-25 评审)。 */
export const EMBED_DENY = new Set(['chat', 'browser', 'terminal', 'dashboard', 'amadeus-dashboard', 'sidebar-empty', 'home'])

/** 这张视图卡需不需要先挑一个文件?返回 `{param, accept}` = 需要,把选中的路径写进 `param`。
 *  判据来自 P0 的声明元数据,不另立表:`idParam` + `fileMatch` = 文件类实体视图。
 *  大纲是唯一例外 —— aux 类没有 idParam,但不给身份就恒空(方案 §6.4 C 类),故显式配。 */
export function pickSpecOf(
  v: { type: string; idParam?: string; fileMatch?: unknown },
  fileMatchViewType: (path: string) => string | null,
): { param: string; accept: (kind: string, path: string) => boolean } | null {
  if (v.type === 'outline') return { param: 'sourcePath', accept: (_k, path) => fileMatchViewType(path) === 'amadeus-editor' }
  if (!v.idParam || !v.fileMatch) return null
  return { param: v.idParam, accept: (_k, path) => fileMatchViewType(path) === v.type }
}

/** 仪表盘「图表(多维表)」快捷径:保证这份 .db 上有一个 chart 视图,返回其名字(加卡时写进
 *  卡片的 `view:` 参数)。已有图表视图 → 直接复用,不重复造;一个都没有 → 建一个(视图定义存
 *  .db,该 db 的所有嵌入处都会看到 —— Notion 同语义,2026-08-31 拍板)。失败(文件缺/损坏)
 *  返回 null,调用方照常插 db 卡(默认视图),不拦流程。 */
export async function ensureChartView(dbPath: string): Promise<string | null> {
  const store = useDbStore.getState()
  await store.load(dbPath, dbPath)
  const data = useDbStore.getState().entries[dbPath]?.data
  if (!data) return null
  const views = viewsOf(data)
  const existing = views.find((v) => v.type === 'chart')
  if (existing) return existing.name
  const names = new Set(views.map((v) => v.name))
  let name = '图表'
  for (let n = 2; names.has(name); n++) name = `图表 ${n}`
  const view: DbView = { id: dbId(), name, type: 'chart' }
  store.mutate(dbPath, (d) => ({ ...d, views: [...viewsOf(d), view] })) // viewsOf:顺带物化隐式默认视图
  return name
}

/** 一张视图卡在统一外壳上显示的标题:视图名 +(带身份时)文件名。
 *  外壳由 Dashboard 画、标题由 Dashboard 取 —— 视图自己不再画标题栏,这是「统一」的来源。 */
export function viewCardTitle(opts: Record<string, string>, displayName: string): string {
  const idish = Object.entries(opts).find(([k, v]) => k !== 'type' && /path$/i.test(k) && v)
  if (!idish) return displayName
  const base = (idish[1].split(/[\\/]/).pop() ?? idish[1]).replace(/\.[^.]+$/, '')
  return base ? `${displayName} · ${base}` : displayName
}

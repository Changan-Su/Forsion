import { businessSections, useBusinessMenu } from '../components/CtxMenuButtons'
import {useDashboardBackground} from './DashboardBackground'
/**
 * 结构化网格版 Dashboard(2026-08-27 拍板:「用户能简单拼凑出一个统一、美观的复合 view」)。
 *
 * 与画布版同一份 `.dashboard.md`、同一套块与 widget 围栏,**只换几何语义**——布局键 `dashboard3:`
 * 记 `[order, w, h]`,没有坐标(见 shared/amadeus/dashboard3.ts 顶注)。这一条决定了本文件的全部形状:
 *
 *  · **没有画布**。没有视口、没有平移缩放、没有小地图、没有点阵、没有手势状态机 —— 卡片流进
 *    CSS Grid,位置由排版算出来。旧版第一张锁定态截图那个「拉伸海报 + 大片空洞」的根因就在这:
 *    它按 x/w 与 y/h 各自的百分比映射,那是拉伸;这里是**重排**。
 *  · **两态语义与画布版同源(2026-08-28 用户拍板)**:锁定 = 成品页,内容单击直达;解锁 = 排版台,
 *    **整卡罩层起拖、双击进入卡片**(dash2-shield 同款)。交互态那张卡撤罩,内容恢复原生 ——
 *    「拖哪儿都能拖」与「配置内容」由双击分层,不再靠小把手分面。
 *  · **外壳由本文件画**,不由每个 view 自己画:标题、图标、圆角、内边距、描边、打开按钮全在这层。
 *    这是「统一」的唯一来源(Apple widget 那条:容器归系统,widget 只管内容)。
 *
 * 落盘防线与前两版同源:换页不写 / 坏 YAML 冻结 / 布局与块全不相交停手 / 迁移绝不自动跑。
 */
import { lazy, Suspense, useContext } from 'react'
import { LinkedCards, HomeVault, Binding, type Drill } from '@amadeus/blocks/database/linkedCards'
import { patchViewFields } from './widgetModes'
import { DatabaseDirectory } from '@amadeus/blocks/database/DatabaseDirectory'
import { useDatabaseCore } from '@amadeus/plugins/databaseCore'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  BarChart3, Check, Clock, CloudSun, ExternalLink, Hash, Heading, LayoutGrid, FileText, Link2,
  MoreHorizontal, Pencil, Pin, Plus, Trash2, Type,
} from 'lucide-react'
import type { DashboardCardSize, DashboardCardSurface, ViewProps } from '@lcl/engine'
import { allViews, getView, subscribeViews, label, rectAnchor, type TextAnchor, useEdgeNudge, useWorkspace } from '@lcl/engine'
import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, useSensor, useSensors,
  type Announcements, type DragEndEvent, type DragMoveEvent, type DragStartEvent, type UniqueIdentifier,
} from '@dnd-kit/core'
import { SortableContext, useSortable, type SortingStrategy } from '@dnd-kit/sortable'
import { AnimatePresence, motion } from 'framer-motion'
import { useReducedMotionPref } from '../theme/motionTheme'
import { useQuickFind } from '../quickFind'
import { fileMatchViewType } from '../viewFileMatch'
import { PageScopeCtx, setActivePageScope, usePageStore, useScopedPageStore } from '@amadeus/store/pageStore'
import { BlockHost } from '@amadeus/components/BlockHost'
import { askString } from '@amadeus/components/askString'
import { dashBaseName, parseWidget, webviewUrlAllowed, widgetSource } from '@amadeus-shared/dashboard'
import { homeIdOfBlock, parseWidgetRef, widgetRefSource } from '@amadeus-shared/widgetBoard'
import { componentKey, looksLikeComponentKey, parseComponentKey } from '@amadeus-shared/componentRef'
import { findWidget, widgetTitle as pluginWidgetTitle, type WidgetSize } from '../amadeus/plugins/widgetFaces'
import { usePluginStore } from '../amadeus/plugins/pluginStore'
import { findListWidget, TIER_DASH_DEFAULT, TIER_DASH_SIZES } from '../amadeus/plugins/pluginWidgets'
import { widgetDefaultTier, widgetTiers, type PluginWidgetSpec } from '@amadeus-shared/ipc'
import { pluginDisplayName } from '../amadeus/plugins/display'
import { launchSpace } from '../objects/space'
import { WidgetHost } from '../components/WidgetHost'
import { HomeWidgetPicker } from './HomeWidgetPicker'
import { useWidgets, invalidateWidgets } from '../services/widgetClient'
import {
  DASH3_COLS, DASH3_DEFAULT, DASH3_DEFAULT_MINI, DASH3_DEFAULT_TEXT, DASH3_GAP_PX,
  DASH3_MAX_ROWS, DASH3_ROW_PX, DASH3_SIZES, colsForWidth, dash3BucketOf, dash3MinCell, dash3Size,
  dropIntoRow, grid3IsStale, layoutDash3Rows, moveBeside, nextPinRow, orderedIds, readDash3Layout, readDash3Pins,
  reconcileGrid, reconcilePins, renumber, setDash3InFm, setDash3PinsInFm, readDash3Sized, reconcileSized, setDash3SizedInFm, setDashModeInFm, spanFor,
  type Cell, type Dash3Layout, type Dash3Pins, type Dash3SizeKey,
} from '@amadeus-shared/dashboard3'
import { DashFiltersCtx, DashFieldsCtx, useDashSources } from '@amadeus/dashboard/dashFiltersCtx'
import { registerMessages, useI18n, translate } from '../i18n'
import { useVisualTheme as useTheme } from '../stores/themeStore'
import { useApp } from '../stores/appStore'
import { useAmadeusPrefs } from '../amadeusPrefs'
import { Breadcrumb } from '../amadeusViews'
import { importToPage } from '../amadeusImport'
import { WidgetCard, localTimeZone } from '@amadeus/dashboard/widgets'
import { readDashFilters, setDashFiltersInFm, type DashFilter } from '@amadeus-shared/dashboardData'
import { EMBED_DENY, ViewCard, ensureChartView, pickSpecOf, viewCardTitle } from './dashboardViewCard'
import { WidgetLibrary, type LibraryItem } from './WidgetLibrary'
import { availableSizes, modeOf, orderLibrary, presentations, fullSizes } from '../builtins/widgetCatalog'
import { BriefText, caption } from './HomeMaintenance'
import { fullViewFor, configureView, defaultTaskView } from './widgetModes'
import { DashFilterBar } from './dashFilterBar'
import '@amadeus/blocks'
import './dashGrid.css'
import { useVaultRelParam } from './vaultRelParam'

const SharedHomeWidget = lazy(()=>import('./SharedHomeWidget'))
registerMessages({
  'homeSync.missing':{zh:'未找到可用的组件原件。请检查智库同步或原件版本。',en:'Widget unavailable. Check vault sync and the original version.'},
  'homeSync.title':{zh:'同步组件',en:'Synced widget'},
  // 7.25 拖卡片的读屏提示(dnd-kit accessibility;界面上看不见)
  'dashgrid.a11y.instructions': { zh: '按空格拿起这张卡片。拿起后用方向键移动，再按空格放下；按 Esc 取消。', en: 'Press Space to pick up this card. Use the arrow keys to move it, then Space to drop it, or Esc to cancel.' },
  'dashgrid.a11y.pickedUp': { zh: '已拿起「{card}」。', en: 'Picked up “{card}”.' },
  'dashgrid.a11y.over': { zh: '「{card}」移到第 {n} 格。', en: '“{card}” moved to position {n}.' },
  'dashgrid.a11y.dropped': { zh: '「{card}」放在第 {n} 格。', en: '“{card}” dropped at position {n}.' },
  'dashgrid.a11y.cancelled': { zh: '已取消，「{card}」回到原位。', en: 'Cancelled. “{card}” is back where it was.' },
  'dashgrid.a11y.untitled': { zh: '未命名卡片', en: 'Untitled card' },
  // 加卡菜单
  'dashgrid.add.section': { zh: '分区标题', en: 'Section heading' },
  // 落盘默认名:会写进 .dashboard.md 的 widget 参数。跟随语言,不是标识符(无处比较它)。
  'dashgrid.default.section': { zh: '新分区', en: 'New section' },
  'dashgrid.tpl.today': { zh: '今天', en: 'Today' },
  'dashgrid.tpl.doing': { zh: '在办', en: 'In progress' },
  'dashgrid.tpl.recent': { zh: '最近', en: 'Recent' },
  'dashgrid.add.stat': { zh: '数字卡…', en: 'Stat card…' },
  'dashgrid.add.chart': { zh: '图表（多维表）…', en: 'Chart (database)…' },
  'dashgrid.add.text': { zh: '文本块', en: 'Text block' },
  'dashgrid.add.clock': { zh: '时钟', en: 'Clock' },
  'dashgrid.add.weather': { zh: '天气', en: 'Weather' },
  'dashgrid.add.webview': { zh: '网页', en: 'Web page' },
  // 开箱模板
  'dashgrid.tpl.today.name': { zh: '今日', en: 'Today' },
  'dashgrid.tpl.today.hint': { zh: '时钟 · 天气 · 待办 · 日历', en: 'Clock · Weather · To-dos · Calendar' },
  'dashgrid.tpl.work.name': { zh: '工作台', en: 'Workbench' },
  'dashgrid.tpl.work.hint': { zh: '收件箱 · 待办 · 活动日志', en: 'Inbox · To-dos · Activity log' },
  'dashgrid.tpl.blank.name': { zh: '空白', en: 'Blank' },
  'dashgrid.tpl.blank.hint': { zh: '自己拼', en: 'Build your own' },
  // 卡片尺寸档(几何真源在 shared/amadeus/dashboard3.ts,这里只是它的中英文面)
  'dashgrid.size.sm': { zh: '小', en: 'Small' },
  'dashgrid.size.md': { zh: '中', en: 'Medium' },
  'dashgrid.size.wide': { zh: '宽', en: 'Wide' },
  'dashgrid.size.tall': { zh: '高', en: 'Tall' },
  'dashgrid.size.lg': { zh: '大', en: 'Large' },
  'dashgrid.size.full': { zh: '整行', en: 'Full row' },
  'dashgrid.size.workspace': { zh: '工作区', en: 'Workspace' },
  // 工具条
  'dashgrid.pin': { zh: '置顶', en: 'Pin' },
  'dashgrid.unpin': { zh: '取消置顶', en: 'Unpin' },
  'dashgrid.editLayout': { zh: '编辑布局', en: 'Edit layout' },
  'dashgrid.editLayoutTip': { zh: '编辑布局（拖动排序 / 改大小 / 增删卡片）', en: 'Edit layout (drag to reorder, resize, add or remove cards)' },
  'dashgrid.done': { zh: '完成', en: 'Done' },
  'dashgrid.addCard': { zh: '添加卡片', en: 'Add card' },
  'dashgrid.dbViews': { zh: '选择多维表视图…', en: 'Choose database view…' },
  'dashgrid.menuViews': { zh: '视图', en: 'Views' },
  'dashgrid.more': { zh: '更多操作', en: 'More actions' },
  // 横幅与空态
  'dashgrid.noFile': { zh: '未指定仪表盘文件。', en: 'No dashboard file specified.' },
  'dashgrid.fmBroken': { zh: '这份笔记的 frontmatter 无法解析（{error}），布局已冻结、不会自动改写。请先修好 YAML。', en: "Could not parse this note's frontmatter ({error}). The layout is frozen and will not be rewritten — please fix the YAML first." },
  'dashgrid.staleBanner': { zh: '布局记录的块 id 与当前块对不上（笔记可能被重编号过），已停止自动重排以免丢失布局。', en: 'The block ids in the saved layout do not match the current blocks (the note may have been renumbered), so automatic reflow is off to avoid losing the layout.' },
  'dashgrid.reflowNow': { zh: '按当前顺序重排', en: 'Reflow in current order' },
  'dashgrid.emptyTitle': { zh: '从模板开始', en: 'Start from a template' },
  'dashgrid.emptySub': { zh: '先放下常用组合，再拖动排序、按格调整大小。', en: 'Drop in a common combination first, then drag to reorder and resize by the grid.' },
  'dashgrid.templatesLabel': { zh: '仪表盘模板', en: 'Dashboard templates' },
  // 加卡流程里的询问与提示
  'dashgrid.prompt.weather': { zh: '天气卡片 — 城市', en: 'Weather card — city' },
  'dashgrid.prompt.webview': { zh: '网页卡片 — 地址', en: 'Web card — address' },
  'dashgrid.webviewRejected': { zh: '只允许公网 http(s) 地址（拒绝 file/data、localhost 与内网）', en: 'Only public http(s) addresses are allowed — file/data, localhost and private networks are rejected' },
  'dashgrid.pickDbStat': { zh: '数字卡 — 选一份多维表（.db）…', en: 'Stat card — pick a database (.db)…' },
  'dashgrid.prompt.statCol': { zh: '统计哪一列？（留空 = 数行数）', en: 'Which column to measure? (leave empty to count rows)' },
  'dashgrid.prompt.statFn': { zh: '统计方式（count/sum/avg/min/max）', en: 'Aggregation (count/sum/avg/min/max)' },
  'dashgrid.pickDbChart': { zh: '图表 — 选一份多维表（.db）…', en: 'Chart — pick a database (.db)…' },
  'dashgrid.pickFileFor': { zh: '选择要放进「{name}」卡片的文件…', en: 'Pick a file for the "{name}" card…' },
  'dashgrid.layoutUnreadable': { zh: '这份笔记的布局读不出来，已停手 —— 请先修好 frontmatter', en: "Could not read this note's layout, so nothing was changed — please fix the frontmatter first" },
  // 卡片与笔记菜单
  'dashgrid.menuSize': { zh: '大小', en: 'Size' },
  'dashgrid.restoreAuto': { zh: '恢复自动排版', en: 'Restore automatic layout' },
  'dashgrid.deleteCard': { zh: '删除卡片', en: 'Delete card' },
  'dashgrid.switchToCanvas': { zh: '切换到自由摆位（高级）', en: 'Switch to free-form canvas (advanced)' },
  'dashgrid.renameTitle': { zh: '重命名仪表盘', en: 'Rename dashboard' },
  'dashgrid.rename': { zh: '重命名', en: 'Rename' },
  'dashgrid.delete': { zh: '删除', en: 'Delete' },
  'dashgrid.confirmDelete': { zh: '删除仪表盘「{name}」？', en: 'Delete the dashboard "{name}"?' },
  'dashgrid.deleteFailed': { zh: '删除失败：{error}', en: 'Delete failed: {error}' },
  'dashgrid.deleted': { zh: '已删除', en: 'Deleted' },
  // 卡片外壳
  'dashgrid.viewUnavailable': { zh: '视图「{type}」不可用', en: 'View "{type}" is unavailable' },
  'dashgrid.viewNotEmbeddable': { zh: '视图「{type}」不支持嵌入卡片', en: 'View "{type}" cannot be embedded in a card' },
  'dashgrid.nativeWidget': {zh:'Agent 小组件', en:'Agent widget'},
  'dashgrid.relink': {zh:'重新关联', en:'Reconnect'},
  'dashgrid.reload': {zh:'重新检查原件', en:'Check original again'},
  'dashgrid.upgrade': { zh: '需要更新 Forsion 才能使用此组件。配置已保留。', en: 'Update Forsion to use this widget. Its settings are preserved.' },
  'dashgrid.elsewhere': { zh: '「{name}」在另一个智库里，打开那个智库就能看到', en: '{name} is in another vault. Open that vault to see it' },
  'dashgrid.reconnect': { zh: '来源未连接，请在卡片菜单中重新关联。', en: 'Source unavailable. Reconnect from the card menu.' },
  'dashgrid.bindHere': { zh: '数据源与联动', en: 'Source and linked cards' },
  'dashgrid.openInTab': { zh: '在标签页里打开', en: 'Open in a tab' },
  'dashgrid.openInTabAria': { zh: '在标签页里打开{title}', en: 'Open {title} in a tab' },
  'dashgrid.dragToReorder': { zh: '拖动排序', en: 'Drag to reorder' },
  'dashgrid.dragOrEnter': { zh: '拖动排序；双击进入卡片', en: 'Drag to reorder; double-click to enter the card' },
  'dashgrid.sizeAndMore': { zh: '大小与更多', en: 'Size and more' },
  'dashgrid.setCardSize': { zh: '设置卡片大小', en: 'Set card size' },
  'dashgrid.deleteThisCard': { zh: '删除这张卡片', en: 'Delete this card' },
  'dashgrid.resize': { zh: '调整大小', en: 'Resize' },
})

/** ⚠️ 模块级表只存**键**,渲染时才 `t()` —— 存文案会在模块加载那一刻冻死,切语言不跟。 */
const ADD_MENU = [
  { key: 'section', labelKey: 'dashgrid.add.section', icon: Heading },
  { key: 'stat', labelKey: 'dashgrid.add.stat', icon: Hash },
  { key: 'chart', labelKey: 'dashgrid.add.chart', icon: BarChart3 },
  { key: 'text', labelKey: 'dashgrid.add.text', icon: Type },
  { key: 'clock', labelKey: 'dashgrid.add.clock', icon: Clock },
  { key: 'weather', labelKey: 'dashgrid.add.weather', icon: CloudSun },
  { key: 'webview', labelKey: 'dashgrid.add.webview', icon: LayoutGrid },
] as const

/** 尺寸档的中英文面。`Record<Dash3SizeKey, string>` 是刻意的:shared 里新增一档而这里没跟,
 *  tsc 当场红,不会静默漏一个档位的文案。 */
const SIZE_LABEL_KEY: Record<Dash3SizeKey, string> = {
  sm: 'dashgrid.size.sm',
  md: 'dashgrid.size.md',
  wide: 'dashgrid.size.wide',
  tall: 'dashgrid.size.tall',
  lg: 'dashgrid.size.lg',
  full: 'dashgrid.size.full',
  workspace: 'dashgrid.size.workspace',
}

/** 开箱模板。只用**不需要挑文件**的全局视图 —— 模板要一键就成型,中途弹选择器就不是模板了。 */
const TEMPLATES: Array<{ key: string; nameKey: string; hintKey: string; cards: Array<{ content: string; w: number; h: number }> }> = [
  {
    key: 'today',
    nameKey: 'dashgrid.tpl.today.name',
    hintKey: 'dashgrid.tpl.today.hint',
    // 视图卡由 Dashboard 卡片面负责摘要；受控分行会把不同高度族自然拆行。
    cards: [
      { content: widgetSource('section', { title: translate('dashgrid.tpl.today') }), w: 12, h: 1 },
      { content: widgetSource('clock', {}), w: 6, h: 2 },
      { content: widgetSource('weather', { city: '上海' }), w: 6, h: 2 },
      { content: widgetSource('view', { type: 'todo-list' }), w: 6, h: 5 },
      { content: widgetSource('view', { type: 'calendar' }), w: 6, h: 5 },
    ],
  },
  {
    key: 'work',
    nameKey: 'dashgrid.tpl.work.name',
    hintKey: 'dashgrid.tpl.work.hint',
    cards: [
      { content: widgetSource('section', { title: translate('dashgrid.tpl.doing') }), w: 12, h: 1 },
      { content: widgetSource('view', { type: 'inbox-list' }), w: 6, h: 5 },
      { content: widgetSource('view', { type: 'todo-list' }), w: 6, h: 5 },
      { content: widgetSource('section', { title: translate('dashgrid.tpl.recent') }), w: 12, h: 1 },
      { content: widgetSource('view', { type: 'activity-log' }), w: 12, h: 5 },
    ],
  },
  { key: 'blank', nameKey: 'dashgrid.tpl.blank.name', hintKey: 'dashgrid.tpl.blank.hint', cards: [] },
]

/** 分区标题不是卡片,是页面的排版元素 —— 不给外壳、不给描边、恒整行。 */
const isChrome = (kind: string | undefined): boolean => kind === 'section'

type CardSurface = DashboardCardSurface | 'note' | 'chrome'
interface CardProfile {
  sizes: readonly Dash3SizeKey[]
  defaultSize: Dash3SizeKey
  surface: CardSurface
  /** resize 每轴下界覆盖;缺省 = 声明档各轴最小(dash3MinCell)。 */
  min?: { w: number; h: number }
}

/** 视图卡的通用下界 = 4 格(≈1/3 宽)。判据:整个渲染层本就支持移动端 ~380px 宽,
 *  嵌进 4 格的视图与手机上是同一量级 —— 半宽下界(6)是 08-31 首轮的保守值,用户要更窄。 */
const VIEW_MIN = { w: 4, h: 3 }
const DEFAULT_VIEW_PROFILE: CardProfile = { sizes: ['lg', 'full'], defaultSize: 'lg', surface: 'workspace', min: VIEW_MIN }
const WIDGET_PROFILES: Record<string, CardProfile> = {
  section: { sizes: ['full'], defaultSize: 'full', surface: 'chrome' },
  clock: { sizes: ['sm', 'wide'], defaultSize: 'sm', surface: 'metric' },
  weather: { sizes: ['sm', 'wide'], defaultSize: 'sm', surface: 'metric' },
  stat: { sizes: ['sm', 'md', 'wide'], defaultSize: 'sm', surface: 'metric' },
  chart: { sizes: ['wide', 'lg', 'full'], defaultSize: 'wide', surface: 'summary', min: { w: 4, h: 2 } },
  webview: { sizes: ['lg', 'full'], defaultSize: 'lg', surface: 'workspace', min: VIEW_MIN },
  text: { sizes: ['md', 'wide', 'lg', 'full'], defaultSize: 'wide', surface: 'note' },
}

/** 该卡 resize 的每轴下界:registry/profile 显式覆盖优先,否则取声明档各轴最小。 */
const minOf = (profile: CardProfile): { w: number; h: number } => profile.min ?? dash3MinCell(profile.sizes)

/** 卡片类型 → 真正支持的尺寸与视觉表面。未知 view 缺省 lg/full 两档 + 视图通用下界。 */
/** 小组件(对话里做的卡,```widget 围栏只写 id):和内置卡分开,表格 / 合计要地方,缺省「大」。 */
/** 插件自绘组件的插件没在运行时:不知道它允许哪些档,一律放行,存着的格子原样。 */
const PLUGIN_OFF_PROFILE: CardProfile = { sizes: ['sm', 'md', 'wide', 'lg', 'full'], defaultSize: 'lg', surface: 'summary' }
const WIDGET_REF_PROFILE: CardProfile = { sizes: ['md', 'wide', 'lg', 'full'], defaultSize: 'lg', surface: 'summary', min: { w: 3, h: 3 } }

/** 插件列表卡在仪表盘上能停的档:manifest 写的三档换成仪表盘的具名档,缺省档同理。 */
function listProfile(spec: PluginWidgetSpec): CardProfile {
  const sizes = widgetTiers(spec).flatMap((tier) => TIER_DASH_SIZES[tier]) as DashboardCardSize[]
  return { sizes, defaultSize: TIER_DASH_DEFAULT[widgetDefaultTier(spec)], surface: 'summary' }
}

function profileOf(content: string): CardProfile {
  const ref = parseWidgetRef(content)
  if (ref) {
    // 插件组件:尺寸按它注册时声明的(没在运行 = 照小组件的缺省,摆放不变)
    if (!looksLikeComponentKey(ref.id)) return WIDGET_REF_PROFILE
    const c = parseComponentKey(ref.id)
    const sizes = c ? findWidget(usePluginStore.getState().widgetFaces, c.pluginId, c.widgetId)?.item.sizes : undefined
    // 插件 manifest 的列表卡先认(小 / 中 / 大 → sm / md·wide / lg·full;仪表盘上同 id 的自绘组件让开)
    const list = findListWidget(usePluginStore.getState().plugins, c)?.spec
    if (list) return listProfile(list)
    if (sizes?.length) return { sizes: sizes as DashboardCardSize[], defaultSize: sizes.includes('lg') ? 'lg' : sizes[sizes.length - 1], surface: 'summary' }
    // 插件没在运行:放开所有档、下界取最小档 —— 占位不把存着的格子撑大,也不挤动邻居
    return PLUGIN_OFF_PROFILE
  }
  const widget = parseWidget(content)
  if (widget?.kind === 'view') {
    if (widget.opts.type === 'home-agent-note' || widget.opts.type === 'home-widget-file') return { sizes:['md','wide','lg','full'], defaultSize:'md', surface:'summary', min:{w:3,h:2} }
    if (widget.opts.type === 'amadeus-db' && ['list','number','chart'].includes(widget.opts.dashFace)) {
      return { sizes: ['md', 'wide', 'lg', 'full'], defaultSize: 'md', surface: 'summary', min: VIEW_MIN }
    }
    if (widget.opts.dashMode === 'full' && fullViewFor(widget.opts.type)) {
      return { ...DEFAULT_VIEW_PROFILE, sizes: fullSizes, defaultSize: 'workspace' }
    }
    const card = getView(widget.opts.type ?? '')?.dashboard
    return card
      ? { sizes: availableSizes(modeOf(widget.opts.dashMode), card.sizes, widget.opts.type), defaultSize: card.defaultSize, surface: card.surface ?? 'workspace', min: card.min ?? VIEW_MIN }
      : DEFAULT_VIEW_PROFILE
  }
  return WIDGET_PROFILES[widget?.kind ?? 'text'] ?? WIDGET_PROFILES.text
}

const cellForSize = (key: Dash3SizeKey, order = 0): Cell => {
  const size = dash3Size(key)
  return { order, w: size.w, h: size.h }
}

/** dnd-kit 的排序 strategy 一律关掉:`rectSortingStrategy` 假设「等尺寸槽位换座」,对
 *  变尺寸卡片 + DP 行编排的预测精度是零(上游 issue #720 的场景)。让位动画的真身是
 *  「拖动中实时改预览序 → 重跑编排 → useCellSpring 走到新格」,与 RGL/HA 同一条路。 */
const NO_SORT: SortingStrategy = () => null

/** 换位的两道闸:同一落点停够这么久、离上次换位走够这么远。手不动,布局就不动。 */
const DRAG_DWELL_MS = 90
const DRAG_TRAVEL_PX = 14

/** 一笔拖动算出来的落点:新的顺序与行位。`route` 记走的哪条路(卡上 = 排序,空白 = 行位)。 */
interface DragPlan { seq: string[]; pins: Dash3Pins; route: 'order' | 'row'; key: string }
/** 排定的行带与各卡位置:内容盒 CSS px,外加 12 列参考位。 */
interface DragGeom {
  bands: Array<{ top: number; h: number; ids: string[]; used: number }>
  byId: Map<string, { col: number; w: number; x: number; y: number; pxW: number; pxH: number; solo: boolean }>
}
const planKey = (seq: string[], pins: Dash3Pins): string => `${seq.join('\n')}|${JSON.stringify(pins)}`

/** 几何 → 摘要面 bucket:自由格下尺寸多半不等于任何具名档,取**最近**那档喂给卡片面。 */
const sizeOfCell = (cell: Cell, allowed: readonly Dash3SizeKey[]): Dash3SizeKey =>
  dash3BucketOf(cell, allowed) ?? allowed[0] ?? 'lg'

/** 页面级筛选的稳定空值:别让 `?? []` 每帧换身份把全部图表卡拖着重渲染。 */
const NO_FILTERS: DashFilter[] = []
const NO_PINS: Dash3Pins = {}

const samePins = (a: Dash3Pins | null, b: Dash3Pins): boolean => {
  if (!a) return false
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => b[k] && a[k].row === b[k].row && a[k].col === b[k].col)
}

/** footer:卡片网格下面、同一滚动区里的附加节(主页的「Space」一节由 Surface 传进来)。 */
export function DashboardGridView(props: ViewProps & { footer?: ReactNode; toolbarStart?: ReactNode }) {
  return (
    <PageScopeCtx.Provider value={props.leaf.id}>
      <GridInner {...props} />
    </PageScopeCtx.Provider>
  )
}

function GridInner({ leaf, footer, toolbarStart }: ViewProps & { footer?: ReactNode; toolbarStart?: ReactNode }) {
  const { t, locale } = useI18n()
  const widgetFaces = usePluginStore((s) => s.widgetFaces)
  const pluginsList = usePluginStore((s) => s.plugins)
  const store = useScopedPageStore()
  const dashPath = useVaultRelParam(leaf, 'dashPath')
  const isObject = dashPath.startsWith('plugin:')
  const isMuse = dashPath.startsWith('plugin:forsion-home/agent/') || dashPath === 'plugin:forsion-home/muse/Muse.dashboard.md'
  // frozen:主页正画着缓存副本,没读到真文件前不许进排版
  const frozen = leaf.params.frozen === true
  const locked = isMuse || frozen || leaf.params.locked !== false
  const mode = useTheme((s) => s.mode)
  const manifest = usePageStore((s) => s.manifest)
  const blocks = usePageStore((s) => s.blocks)
  const activePage = usePageStore((s) => s.activePage)
  const fmExtra = usePageStore((s) => s.manifest?.fmExtra ?? '')
  const pinned = useAmadeusPrefs((s) => !!dashPath && s.pins.includes(dashPath))
  const reduceMotion = useReducedMotionPref()

  const [directory, setDirectory] = useState<boolean | string>(false)
  const homeVault = useContext(HomeVault)
  const art = useDashboardBackground(dashPath, homeVault ?? '')
  const [widgetPicker, chooseOriginal] = useState<string>()
  const [point, pick] = useState<Drill>()
  useEffect(() => { pick(undefined); chooseOriginal(undefined) }, [dashPath,locked])
  const supported = (opts: Record<string,string>) => !opts.dashVersion || opts.dashVersion === '1'
  const boundOptions = (id: string) => {
    const opts = parseWidget(blocks[id]?.content || '')?.opts
    return opts && supported(opts) ? opts : undefined
  }
  const rebind = typeof directory === 'string' ? directory : ''
  const databaseCore = useDatabaseCore(s => s.context)
  const [addMenu, setAddMenu] = useState<TextAnchor | null>(null)
  const [noteMenu, setNoteMenu] = useState<{ x: number; y: number } | null>(null)
  const [cardMenu, setCardMenu] = useState<{ x: number; y: number; id: string; nonce: unknown } | null>(null)
  const [configure, setConfigure] = useState<string | null>(null)
  useEffect(() => {
    setConfigure(null); setAddMenu(null); setCardMenu(null); setDirectory(false)
  }, [dashPath, locked])
  const noteMenuFix = useEdgeNudge(noteMenu ? `${noteMenu.x},${noteMenu.y}` : '')

  const [dragOver, setDragOver] = useState(false)

  useEffect(() => { if (dashPath) leaf.setTitle(dashBaseName(dashPath)) }, [dashPath]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isObject && dashPath && dashPath !== store.getState().activePage) void store.getState().loadPage(dashPath)
  }, [dashPath]) // eslint-disable-line react-hooks/exhaustive-deps
  const isActiveLeaf = useWorkspace((s) => s.mainTabs.find((t) => t.id === leaf.id)?.active ?? false)
  useEffect(() => { if (isActiveLeaf) setActivePageScope(leaf.id) }, [isActiveLeaf, leaf.id])
  // ⚠️ scope 的**销毁**归路由(DashboardView),不归这里:grid ↔ canvas 互换时两个子视图管同一个
  //    scope,旧的 cleanup 会把新的正在用的 store 摘成孤儿(Codex 2026-08-27 评审 P1)。

  const ids = useMemo(() => {
    if (!manifest) return []
    const out: string[] = []
    for (const row of manifest.root.children) for (const col of row.columns) for (const r of col.children) out.push(r.ref)
    return out
  }, [manifest])

  const read3 = useMemo(() => readDash3Layout(fmExtra), [fmExtra])
  const layout: Dash3Layout = read3.ok ? read3.layout : {}
  // 板上的小组件:卡头标题读原件(同一份缓存,原件改了跟着变)
  // 插件组件的引用键不进这张表(它们不是引擎里的原件,名字和卡身按注册现取)
  const refIds: string[] = ids.flatMap((id) => parseWidgetRef(blocks[id]?.content ?? '')?.id ?? []).filter((id) => !looksLikeComponentKey(id))
  const refStates = useWidgets(refIds)
  // 「自由摆位 → 自动排版」的迁移横幅住在**画布版**里(路由把带 dashboard2: 的老文件送去那边),
  // 这里不会遇到待迁移的文件。
  const stale = read3.ok && grid3IsStale(layout, ids)
  /** 手工行位。读不懂只**停掉 pin 的写入**、整页按自动排版渲染 —— 卡一张不少,不像布局键那样必须冻结。 */
  const readPins = useMemo(() => readDash3Pins(fmExtra), [fmExtra])
  const pins: Dash3Pins = readPins.ok ? readPins.pins : NO_PINS
  /** 用户亲手定过尺寸的卡(选档 / 拖把手):自动排版不再给它换档。读不懂 = 不知道:按旧规则排、不写这个键。 */
  const readSized = useMemo(() => readDash3Sized(fmExtra), [fmExtra])
  const sized = useMemo(() => new Set(readSized.ok ? readSized.ids : []), [readSized])
  /** 页面级筛选:一处改、全页跟随。读不懂就当没有筛选 —— 它只影响取数,不像布局那样丢了就回不来。 */
  const fields = useDashSources()
  const readFilters = useMemo(() => readDashFilters(fmExtra), [fmExtra])
  const dashFilters: DashFilter[] = readFilters.ok ? readFilters.filters : NO_FILTERS

  /** 这一笔改动归谁 = **这一份文档的整页装载身份**(`pageStore.loadNonce`,每次整页 hydrate ——
   *  换页 / 改名 / 外部回灌 —— 都换新对象)。
   *  ⚠️ 只比 `activePage === dashPath` 挡不住:A→B→A 往返、或云同步把同一路径整页回灌之后,
   *  路径相同、块 id 也都从 1 起,「路径对不对 / id 在不在」两道检查**都会通过**,在途手势的旧几何
   *  就写进了新文档。画布版早有这条防线,网格版一开始漏了(Codex 2026-08-27 评审)。 */
  const identity = (): unknown => {
    const st = store.getState()
    return st.activePage === dashPath ? st.loadNonce : null
  }

  /** `expect` 在场 = 这是一笔**在途手势的落笔**,必须与起手时的身份逐字一致,否则整笔作废。 */
  const writeFm = (next: string | null, expect?: unknown): boolean => {
    const st = store.getState()
    if (st.activePage !== dashPath) return false // 换页/已删 → 绝不写进别人的笔记
    if (expect !== undefined && (expect === null || st.loadNonce !== expect)) return false
    const cur = st.manifest?.fmExtra ?? ''
    if (next === null || next === cur) return false
    st.setFmExtra(next)
    return true
  }
  const applyLayout = (next: Dash3Layout, expect?: unknown): boolean =>
    writeFm(setDash3InFm(store.getState().manifest?.fmExtra ?? '', next), expect)
  /** 用户亲手改尺寸(菜单选档 / 拖把手):布局和「定过尺寸」一次落笔。选的恰好是缺省档也算定过 ——
   *  否则和「没动过」分不出来,自动排版会把它换掉(列表卡选「中」被缩回小档)。标记键读不懂就只写布局。 */
  const applySize = (id: string, cur: Dash3Layout, w: number, h: number, expect?: unknown, mark = true): boolean => {
    let fm = setDash3InFm(store.getState().manifest?.fmExtra ?? '', { ...cur, [id]: { ...cur[id], w, h } })
    const marks = readDash3Sized(store.getState().manifest?.fmExtra ?? '')
    if (mark && fm !== null && marks.ok && !marks.ids.includes(id)) fm = setDash3SizedInFm(fm, [...marks.ids, id]) ?? fm
    return writeFm(fm, expect)
  }
  /** 布局现读:落笔要对**当下**磁盘那份判,不能用渲染闭包里的旧值(画布版同源纪律)。 */
  const freshLayout = (): Dash3Layout | null => {
    const r = readDash3Layout(store.getState().manifest?.fmExtra ?? '')
    return r.ok ? r.layout : null
  }

  // 自愈:补新块(接末尾)、清孤儿、稠密重编号。迁移待决 / 坏 YAML / 布局对不上 → 一律停手。
  // 布局与 pin 串在**同一份 fmExtra** 上一次写完:两笔会拆两个 undo 步,中间态还会被外部回灌撞上。
  useEffect(() => {
    if (!manifest || activePage !== dashPath || !ids.length) return
    // 只读画面(主页缓存、重读中)不自愈:写进去也落不了盘,只会把它标成「改过」而换掉整个 store
    if (frozen || !read3.ok || stale) return
    const nextLayout = reconcileGrid(layout, ids)
    const nextPins = readPins.ok ? reconcilePins(pins, ids) : null
    // 标记按落笔这一刻的 frontmatter 现算(渲染快照可能已旧:同步回灌 / 刚选的档会被旧列表盖掉)
    const liveSized = readDash3Sized(store.getState().manifest?.fmExtra ?? '')
    const nextSized = liveSized.ok ? reconcileSized(liveSized.ids, ids) : null
    if (!nextLayout && !nextPins && !nextSized) return
    let fm = store.getState().manifest?.fmExtra ?? ''
    if (nextLayout) fm = setDash3InFm(fm, nextLayout) ?? fm
    if (nextPins) fm = setDash3PinsInFm(fm, nextPins) ?? fm
    if (nextSized) fm = setDash3SizedInFm(fm, nextSized) ?? fm
    writeFm(fm)
  }, [ids, layout, pins, readSized, manifest, activePage, dashPath, read3.ok, readPins.ok, stale, frozen]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── 响应式列数:唯一的「几何计算」。窗口宽度 → 12 的偶因数里放得下的最大那档。
  const hostRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const [gridW, setGridW] = useState(0)
  useLayoutEffect(() => {
    const el = gridRef.current
    if (!el) return
    // ⚠️ 量的是**内容宽**:`.dash3-grid` 两侧有页面留白,拿 clientWidth 会把 padding 也算成列宽,
    //    列数档位与把手的量化阈值都会漂(Codex 2026-08-27 评审)。ResizeObserver 的 contentRect 已扣掉。
    const ro = new ResizeObserver(([entry]) => setGridW(entry.contentRect.width))
    ro.observe(el)
    const cs = getComputedStyle(el)
    setGridW(el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0'))
    return () => ro.disconnect()
  }, [])
  // Reflow only the narrow Home surface. Keep the saved grid intact on other devices.
  const homeSurface = leaf.id.startsWith('plugin:portable-home:') || leaf.id.startsWith('home-vault-')
  const cols = homeSurface && gridW < 520 ? 1 : colsForWidth(gridW)
  const cellW = cols > 0 ? (gridW - DASH3_GAP_PX * (cols - 1)) / cols : 0

  const ordered = useMemo(() => orderedIds(layout, ids), [layout, ids])

  // ── 调整大小:右下角把手,按格量化。无级 resize 是「统一」的敌人,量化后任意组合天然对齐。
  const [sizing, setSizing] = useState<{ id: string; w: number; h: number } | null>(null)
  const visualCellsRef = useRef(new Map<string, Cell>())
  /** ⚠️ 在途尺寸必须同时进 ref:松手那一下如果与最后一次 move 同批,从 state 闭包里读到的还是上一格
   *  (Codex 2026-08-27 评审)。state 只用来驱动渲染,**落笔一律读 ref**。 */
  const sizingRef = useRef<{ id: string; w: number; h: number } | null>(null)
  const sizeRef = useRef<{ id: string; pointerId: number; nonce: unknown; x: number; y: number; w: number; h: number } | null>(null)
  const onGripDown = (e: React.PointerEvent, id: string): void => {
    if (locked || sizeRef.current) return // 已有一笔在途 → 第二根指头不许插队
    e.preventDefault()
    e.stopPropagation()
    const profile = profileOf(blocks[id]?.content ?? '')
    // 自动编排可能让「存下的偏好」临时换成更合群的一档；resize 必须从屏幕上这档起步，
    // 否则按下把手的一瞬间卡片会先跳回存储尺寸，再开始拖。
    const min = minOf(profile)
    const base = layout[id] ?? cellForSize(profile.defaultSize)
    const cur = visualCellsRef.current.get(id) ?? { ...base, w: Math.max(min.w, base.w), h: Math.max(min.h, base.h) }
    sizeRef.current = { id, pointerId: e.pointerId, nonce: identity(), x: e.clientX, y: e.clientY, w: cur.w, h: cur.h }
    sizingRef.current = { id, w: cur.w, h: cur.h }
    setSizing({ id, w: cur.w, h: cur.h })
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onGripMove = (e: React.PointerEvent): void => {
    const s = sizeRef.current
    if (!s || s.pointerId !== e.pointerId || cellW <= 0) return // 别的指头别来推进这一笔
    const startSpan = spanFor(s.w, cols)
    const pxW = startSpan * cellW + (startSpan - 1) * DASH3_GAP_PX + (e.clientX - s.x)
    const span = Math.max(1, Math.min(cols, Math.round((pxW + DASH3_GAP_PX) / (cellW + DASH3_GAP_PX))))
    // 实际跨度 → 12 列参考跨度(存的永远是参考系,换个窗宽比例才守得住)
    const w = Math.max(1, Math.min(DASH3_COLS, Math.round((span * DASH3_COLS) / cols)))
    const pxH = s.h * DASH3_ROW_PX + (s.h - 1) * DASH3_GAP_PX + (e.clientY - s.y)
    const h = Math.max(1, Math.min(DASH3_MAX_ROWS, Math.round((pxH + DASH3_GAP_PX) / (DASH3_ROW_PX + DASH3_GAP_PX))))
    const profile = profileOf(blocks[s.id]?.content ?? '')
    // 自由格(2026-08-31 拍板):把手可停任意整数格,只保每轴下界 —— 比最小声明档更小的
    // 形状,这张卡的内容面没有承诺能装下。不再吸具名档。
    const min = minOf(profile)
    const fitted = { w: Math.max(min.w, w), h: Math.max(min.h, h) }
    sizingRef.current = { id: s.id, w: fitted.w, h: fitted.h }
    setSizing((cur) => (cur && cur.w === fitted.w && cur.h === fitted.h ? cur : { id: s.id, w: fitted.w, h: fitted.h }))
  }
  const onGripUp = (e?: React.PointerEvent): void => {
    const s = sizeRef.current
    if (s && e && s.pointerId !== e.pointerId) return
    const live = sizingRef.current // ⚠️ 读 ref 不读 state(见 sizingRef 的注释)
    sizeRef.current = null
    sizingRef.current = null
    setSizing(null)
    if (!s || !live) return
    if (live.w === s.w && live.h === s.h) return
    const cur = freshLayout()
    if (!cur || !cur[s.id]) return // 手势期间这张卡没了 → 别把它写回来
    // 被系统取消的手势(pointercancel)照旧落几何,但不算用户定过档
    applySize(s.id, cur, live.w, live.h, s.nonce, e?.type !== 'pointercancel')
  }

  /** 手工行的回头路(pin 否则是单行道):把这一行整行交回自动编排器。 */
  const releaseRow = (id: string): void => {
    const cur = readDash3Pins(store.getState().manifest?.fmExtra ?? '')
    if (!cur.ok || !cur.pins[id]) return
    const row = cur.pins[id].row
    const next: Dash3Pins = {}
    for (const [k, v] of Object.entries(cur.pins)) if (v.row !== row) next[k] = v
    writeFm(setDash3PinsInFm(store.getState().manifest?.fmExtra ?? '', next))
  }

  const setCardSize = (id: string, w: number, h: number): void => {
    const cur = freshLayout()
    if (!cur || !cur[id]) return
    applySize(id, cur, w, h)
  }

  // ── 拖拽重排:拖动中按指针实时改**预览序**,编排重跑、其它卡由弹簧真实让位(RGL/Home Assistant
  //    同款);跟手的是 DragOverlay 里的壳,原卡降透明度当落点占位。松手才落盘 —— 预览与最终布局
  //    走同一份编排输入,零跳变。
  // 鼠标 4px 起拖;触屏按住 150ms 才起拖(Home Assistant 的 delayOnTouchOnly 口径)——
  // 手指第一职责是滚页面,不加延迟就会和滚动抢手指。
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
  )
  const [dragId, setDragId] = useState<string | null>(null)
  /** 排版台的交互态(画布同款):罩层整卡可拖,**双击**才进卡片;interactId 那张卡撤罩、内容原生。 */
  const [interactId, setInteractId] = useState<string | null>(null)
  // 锁定翻真必须 useLayoutEffect 清交互态(画布版同一条纪律,勿改成普通 effect)。
  useLayoutEffect(() => { if (locked) setInteractId(null) }, [locked])
  const [previewSeq, setPreviewSeq] = useState<string[] | null>(null)
  const previewRef = useRef<string[] | null>(null)
  const [previewPins, setPreviewPins] = useState<Dash3Pins | null>(null)
  const previewPinsRef = useRef<Dash3Pins | null>(null)
  /** 这一笔拖拽新占的行号(拖动全程恒定,否则每帧换号 = pin 抖动)。 */
  const dragRowKeyRef = useRef(0)
  /** 渲染算好的格子位 —— 判定只读它,不读动画途中的 DOM。 */
  const geomRef = useRef<DragGeom>({ bands: [], byId: new Map() })
  /** 在途一笔:视口指针(原生事件直接记)、抓点(指针到卡左沿)、换算用的内容盒留白;
   *  当前指针(内容盒坐标)、上次换位时的指针、走过哪条路、等闸的落点。 */
  const gestureRef = useRef<{
    clientX: number; clientY: number; grab: number; padX: number; padY: number; untrack: () => void
    x: number; y: number; ax: number; ay: number
    route: DragPlan['route'] | null
    pending: { plan: DragPlan; at: number } | null
    timer: number
  } | null>(null)
  /** 刚松手的那张:DragOverlay 自己飞向落点,卡再走一遍弹簧就成了两张。只活一次提交。 */
  const landingRef = useRef<string | null>(null)
  useEffect(() => { landingRef.current = null })
  const dragNonce = useRef<unknown>(null)
  useEffect(() => () => {
    if (gestureRef.current) window.clearTimeout(gestureRef.current.timer)
    gestureRef.current?.untrack()
  }, [])
  /** ⚠️ body 端级 zoom ≠ 1 时 DragOverlay 的 fixed 坐标整体被再乘一次 zoom(壳脱离指针,
   *  探针实测 ×1.25 漂移)。反补偿 = 给 overlay 包一层 1/zoom;倍率用实测 rect/offsetWidth
   *  比值(本仓惯用法,勿用 zoomOf)。 */
  const overlayZoomRef = useRef(1)
  const onDragStart = (e: DragStartEvent): void => {
    dragNonce.current = identity()
    setInteractId(null) // 起拖 = 回到排版语境,别让一张卡还开着交互态
    const el = gridRef.current
    const z = el && el.offsetWidth > 0 ? el.getBoundingClientRect().width / el.offsetWidth : 1
    overlayZoomRef.current = Math.abs(z - 1) < 0.005 ? 1 : z
    dragRowKeyRef.current = nextPinRow(pins)
    previewPinsRef.current = null
    const self = geomRef.current.byId.get(String(e.active.id))
    gestureRef.current = null
    if (el && self) {
      const grid = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      const act = e.activatorEvent as { clientX?: number; clientY?: number; touches?: ArrayLike<{ clientX: number; clientY: number }> } | null
      const clientX = act?.clientX ?? act?.touches?.[0]?.clientX ?? grid.left // 触屏是 TouchEvent
      const clientY = act?.clientY ?? act?.touches?.[0]?.clientY ?? grid.top
      const padX = parseFloat(cs.paddingLeft || '0')
      const padY = parseFloat(cs.paddingTop || '0')
      const x = (clientX - grid.left) / overlayZoomRef.current - padX
      const y = (clientY - grid.top) / overlayZoomRef.current - padY
      // ⚠️ 指针自己记,不靠 onDragMove:它排在 React 渲染之后,主线程一忙,松手时最后几步还没算进来,
      //    卡就落在手几十毫秒前的位置(G25 偶发红)。e.delta 也不用:它含滚动,而滚动量是 CSS px、指针是视觉 px。
      const track = (ev: MouseEvent | TouchEvent): void => {
        const p = 'touches' in ev ? ev.touches[0] : ev
        const g = gestureRef.current
        if (g && p) { g.clientX = p.clientX; g.clientY = p.clientY }
      }
      window.addEventListener('mousemove', track, true)
      window.addEventListener('touchmove', track, { capture: true, passive: true })
      gestureRef.current = {
        clientX, clientY, grab: x - self.x, padX, padY, x, y, ax: x, ay: y, route: null, pending: null, timer: 0,
        untrack: () => {
          window.removeEventListener('mousemove', track, true)
          window.removeEventListener('touchmove', track, true)
        },
      }
    }
    setDragId(String(e.active.id))
  }
  const setPreviewPinsIfNew = (next: Dash3Pins): void => {
    if (samePins(previewPinsRef.current, next)) return
    previewPinsRef.current = next
    setPreviewPins(next)
  }
  /** 指针 → 落点,整笔只这一条路。判定读排定的格子位:动画途中的 DOM 位置和 dnd-kit 的 over 都靠不住
   *  (over 的 rect 只在顺序变时重量,行位预览不换序就过期)。返回 null = 这里不换。 */
  const planDrop = (id: string, { bands, byId }: DragGeom, seq: string[], curPins: Dash3Pins): DragPlan | null => {
    const g = gestureRef.current
    if (!g) return null
    const self = byId.get(id)
    if (!self) return null
    // 指针 = 落在谁身上;列锚 = 卡片左沿(它就是要落进的那一格)。高卡的几何中心离手指能有两百多像素,
    // 拿中心判行会挑中手指根本没在的那一行(探针实证)。
    const { x, y } = g
    const plan = (nextSeq: string[], nextPins: Dash3Pins, route: DragPlan['route']): DragPlan | null => {
      if (nextSeq.join('\n') === seq.join('\n') && samePins(curPins, nextPins)) return null
      return { seq: nextSeq, pins: nextPins, route, key: planKey(nextSeq, nextPins) }
    }
    // 卡片间的缝算卡上,按「半条缝」归给两边:穿缝时不该绕去空白那条路摆行位。
    const halfGap = DASH3_GAP_PX / 2
    let over: string | null = null
    for (const [cardId, c] of byId) {
      if (x >= c.x - halfGap && x < c.x + c.pxW + halfGap && y >= c.y - halfGap && y < c.y + c.pxH + halfGap) {
        over = cardId
        if (cardId !== id) break
      }
    }
    if (over && over !== id) {
      // 落在别的卡身上 = 顺序重排。被拖的那张顺势**退出手工行**回自动流 —— 它已经离开原来那一行了,
      // 留着 pin 就是两条路打架。过中线才换:换位后邻居挪开、指针还压在同一半边,不会立刻翻回去;
      // 门槛只看起手序,同一位置算出同一结果,又能拖回原位。独占一行的卡看上下。
      const c = byId.get(over)!
      const frac = c.solo ? (y - c.y) / c.pxH : (x - c.x) / c.pxW
      const nextSeq = moveBeside(seq, id, over, frac >= (ordered.indexOf(id) < ordered.indexOf(over) ? 0.45 : 0.55))
      if (nextSeq.join('\n') !== seq.join('\n')) {
        const cleared = { ...pins }
        delete cleared[id]
        return plan(nextSeq, cleared, 'order')
      }
      // 这一侧本来就是它的位置,顺序没得换,也就不算离开手工行。同一行里接着往邻居身上推 = 行内摆放(排斥)。
      if (!bands.some((b) => b.ids.includes(id) && b.ids.includes(over as string))) return null
    }
    // 空白落点:把指针换算成 (行带, 列) 摆进那一行,同行邻居实时让位、行尾放不下的退回自动流 =
    // 视觉上挤到下一行(用户拍板三条)。指针还在卡上(over 非空)时不一定是要摆行位:刚换过位的卡,
    // 壳和占位本来就不对齐;排满的行没有空白可摆,一动就会把行尾挤下去。
    if (isChrome(parseWidget(blocks[id]?.content ?? '')?.kind)) return null // 分区标题恒整行,给它记行位是死键
    if (!readPins.ok || cellW <= 0) return null // 行位读不懂 = 这一笔落不了盘;别让手势看着能用、松手弹回
    const unit = DASH3_ROW_PX + DASH3_GAP_PX
    const band = bands.findIndex((b) => y >= b.top && y < b.top + b.h * unit)
    if (band < 0) return null
    if (over && (g.route === 'order' || bands[band].used >= cols)) return null
    const actual = Math.round((x - g.grab) / (cellW + DASH3_GAP_PX))
    const col = Math.max(0, Math.min(DASH3_COLS - self.w, Math.round((actual * DASH3_COLS) / cols)))
    if (over && col === self.col) return null
    const members = bands[band].ids.filter((m) => m !== id)
    if (members.some((m) => isChrome(parseWidget(blocks[m]?.content ?? '')?.kind))) return null // 分区标题恒整行
    // ⚠️ 同一行里基线取**上一帧的预览**而不是磁盘那份:被顶出行尾的卡下一帧就不在这个 band 里了,
    //    拿磁盘基线重算等于把它的旧行位又发回去 —— 渲染上它已经在下一行,存的却还是老列位
    //    (仪器实证:pin 该没了却还是 [1,6])。逐出是累积的,与「松手即定」同向。
    //    换到别的行则回起手状态:这一笔只有一个行号,上一行的预览留着,两行就并成一行了(G25 实证)。
    const stay = bands[band].ids.includes(id)
    const next = dropIntoRow(stay ? seq : ordered, stay ? curPins : pins, [
      { id, col, w: self.w }, // 正在拖的放首位:平手时「我挤进来、你让开」
      ...members.map((m) => ({ id: m, col: byId.get(m)?.col ?? 0, w: byId.get(m)?.w ?? 1 })),
    ], dragRowKeyRef.current)
    return plan(next.ids, next.pins, 'row')
  }
  const applyPlan = (next: DragPlan): void => {
    const g = gestureRef.current
    if (g) { g.ax = g.x; g.ay = g.y; g.route = next.route; g.pending = null }
    setPreviewPinsIfNew(next.pins)
    if (next.seq.join('\n') === (previewRef.current ?? ordered).join('\n')) return
    previewRef.current = next.seq
    setPreviewSeq(next.seq)
  }
  /** ⚠️ 变尺寸卡片换一次位,整段能错开好几行,指针就压到另一张卡上,算出来又是上一态 —— 两道闸只能限速,
   *  拦不住这种互翻(格点扫实证)。所以换之前先算一步:换完指针落在哪,会翻回现在这一态就不走。 */
  const flipsBack = (id: string, next: DragPlan): boolean =>
    planDrop(id, placeRows(composeRows(next.seq, next.pins)), next.seq, next.pins)?.key
      === planKey(previewRef.current ?? ordered, previewPinsRef.current ?? pins)
  /** 过闸就换。闸没过的落点留着,手再动时重算(onDragMove)。 */
  const stepDrag = (id: string, dwelled: boolean): void => {
    const g = gestureRef.current
    if (!g?.pending) return
    if (!dwelled && performance.now() - g.pending.at < DRAG_DWELL_MS) return
    if (Math.hypot(g.x - g.ax, g.y - g.ay) < DRAG_TRAVEL_PX) return
    const next = g.pending.plan
    if (flipsBack(id, next)) { g.pending = null; return }
    applyPlan(next)
  }
  /** 视口指针 → 内容盒坐标。原点每次现量:页面在滚、拖动中窗口变宽(居中的网格会横移)都算进去。 */
  const syncPointer = (): void => {
    const g = gestureRef.current
    const grid = gridRef.current?.getBoundingClientRect()
    if (!g || !grid) return
    g.x = (g.clientX - grid.left) / overlayZoomRef.current - g.padX
    g.y = (g.clientY - grid.top) / overlayZoomRef.current - g.padY
  }
  const onDragMove = (e: DragMoveEvent): void => {
    const g = gestureRef.current
    if (!g) return
    syncPointer()
    const id = String(e.active.id)
    const next = planDrop(id, geomRef.current, previewRef.current ?? ordered, previewPinsRef.current ?? pins)
    if (next && next.key === g.pending?.plan.key) { stepDrag(id, false); return }
    window.clearTimeout(g.timer)
    g.pending = next && { plan: next, at: performance.now() }
    if (next) g.timer = window.setTimeout(() => stepDrag(id, true), DRAG_DWELL_MS)
  }
  /** Esc 取消拖拽:预览序整份丢弃,卡片弹回原位;不清 dragId 的话那张卡会一直挂着
   *  data-dragging 的透明度与层级(Codex 评审)。 */
  const endDrag = (): { nonce: unknown; seq: string[] | null; pins: Dash3Pins | null } => {
    const out = { nonce: dragNonce.current, seq: previewRef.current, pins: previewPinsRef.current }
    dragNonce.current = null
    previewRef.current = null
    previewPinsRef.current = null
    if (gestureRef.current) {
      window.clearTimeout(gestureRef.current.timer)
      gestureRef.current.untrack()
    }
    gestureRef.current = null
    setDragId(null)
    setPreviewSeq(null)
    setPreviewPins(null)
    return out
  }
  const onDragCancel = (): void => { endDrag() }
  const onDragEnd = (e: DragEndEvent): void => {
    // 按手最后的位置再算一次。新落点和还在停留窗口里的落点算数(快甩就松手不等);等够了还没换的是被闸挡下的,
    // 不算,防回摆拒掉的也不算 —— 屏幕上是什么就落什么。
    const g = gestureRef.current
    const id = String(e.active.id)
    if (g) {
      syncPointer()
      const next = planDrop(id, geomRef.current, previewRef.current ?? ordered, previewPinsRef.current ?? pins)
      const fresh = next && (next.key !== g.pending?.plan.key || performance.now() - g.pending.at < DRAG_DWELL_MS)
      if (next && fresh && Math.hypot(g.x - g.ax, g.y - g.ay) >= DRAG_TRAVEL_PX && !flipsBack(id, next)) applyPlan(next)
    }
    landingRef.current = id
    const { nonce, seq, pins: nextPins } = endDrag()
    // ⚠️ 「行内平移」这一支顺序压根没变(previewSeq 恒 null),不能被 `if (!seq) return` 吞掉 ——
    //    实证:第一版就是这样把 pin 落盘整个丢了(探针里 frontmatter 一个字节没动)。
    if (!seq && !nextPins) return // 没经过任何 over / 空白落点 → 什么都没动
    const cur = freshLayout()
    if (!cur) return
    // 预览序 → 落盘:只认当下真实存在的块,拖拽期间新出现的块接末尾,renumber 保 order 稠密。
    const present = (seq ?? ordered).filter((id) => ids.includes(id))
    for (const id of ids) if (!present.includes(id)) present.push(id)
    const orderMoved = present.join('\n') !== ordered.join('\n')
    // 行内平移不改顺序,只改 pin —— 这一支不能被 order 短路吞掉。
    const pinMoved = !!nextPins && readPins.ok && !samePins(nextPins, pins)
    if (!orderMoved && !pinMoved) return
    let fm = store.getState().manifest?.fmExtra ?? ''
    if (orderMoved) fm = setDash3InFm(fm, renumber(cur, present)) ?? fm
    if (pinMoved) fm = setDash3PinsInFm(fm, nextPins!) ?? fm
    writeFm(fm, nonce) // 两个键一次落笔:一个 undo 步,没有能被回灌撞上的中间态
  }

  // ── 加卡
  const insertCard = (content: string, size: Cell): string | null => {
    const st = store.getState()
    if (st.activePage !== dashPath) return null
    const last = ids[ids.length - 1] ?? null
    const id = st.insertBlockAfter(last, undefined, content)
    if (!id) return null
    const fresh = readDash3Layout(store.getState().manifest?.fmExtra ?? '')
    if (fresh.ok) {
      const order = Object.values(fresh.layout).reduce((m, c) => Math.max(m, c.order + 1), 0)
      applyLayout({ ...fresh.layout, [id]: { order, w: size.w, h: size.h } })
    }
    return id
  }

  const addCard = (kindKey: (typeof ADD_MENU)[number]['key']): void => {
    setAddMenu(null)
    void (async () => {
      if (kindKey === 'text') { insertCard('', DASH3_DEFAULT_TEXT); return }
      if (kindKey === 'section') {
        // ⚠️ 第二参数是**落盘的分区标题**默认值(写进笔记的 widget 围栏),不是界面文案 —— 不翻。
        const title = await askString(t('dashgrid.add.section'), t('dashgrid.default.section'))
        if (!title?.trim()) return
        insertCard(widgetSource('section', { title: title.trim() }), { order: 0, w: 12, h: 1 })
        return
      }
      if (kindKey === 'clock') { insertCard(widgetSource('clock', { tz: localTimeZone() }), DASH3_DEFAULT_MINI); return }
      if (kindKey === 'weather') {
        // ⚠️ 「上海」是落盘的 city 值 + 地理编码查询串,不是界面文案 —— 不翻。
        const city = await askString(t('dashgrid.prompt.weather'), '上海')
        if (!city?.trim()) return
        insertCard(widgetSource('weather', { city: city.trim() }), DASH3_DEFAULT_MINI)
        return
      }
      if (kindKey === 'stat') { await addDataCard(); return }
      if (kindKey === 'chart') { await addChartCard(); return }
      const url = await askString(t('dashgrid.prompt.webview'), 'https://')
      if (!url?.trim()) return
      if (!webviewUrlAllowed(url.trim())) {
        useApp.getState().toast(t('dashgrid.webviewRejected'), true)
        return
      }
      insertCard(widgetSource('webview', { url: url.trim() }), DASH3_DEFAULT)
    })()
  }

  /** 挑一份 `.db`(复用快速查找,勿另造 picker)。 */
  const pickDb = (title: string): Promise<string | null> =>
    new Promise((resolve) => {
      useQuickFind.getState().openPicker({
        title,
        accept: (_k: string, p: string) => fileMatchViewType(p) === 'amadeus-db',
        onPick: (p: string) => resolve(p),
      })
    })

  /** 数字卡:挑 `.db` 后只问必填项;更细的配置去笔记里改那段围栏 —— 给人读的纯文本。 */
  const addDataCard = async (): Promise<void> => {
    const path = await pickDb(t('dashgrid.pickDbStat'))
    if (!path) return
    const col = (await askString(t('dashgrid.prompt.statCol'), ''))?.trim() ?? ''
    if (!col) { insertCard(widgetSource('stat', { source: path }), DASH3_DEFAULT_MINI); return }
    const stat = (await askString(t('dashgrid.prompt.statFn'), 'sum'))?.trim()
    if (!stat) return
    insertCard(widgetSource('stat', { source: path, col, stat }), DASH3_DEFAULT_MINI)
  }

  /** 图表 = 多维表的 chart 视图(Notion 模型,2026-08-31 拍板):挑 `.db` → 保证其上有一个
   *  图表视图 → 插一张 db 视图卡并激活该视图。配置(分组/聚合/图形)在卡里用真实下拉改,
   *  告别盲打列名;旧 chart 围栏卡照常渲染,只从加卡菜单退场。 */
  const addChartCard = async (): Promise<void> => {
    const path = await pickDb(t('dashgrid.pickDbChart'))
    if (!path) return
    const viewName = await ensureChartView(path)
    insertCard(
      widgetSource('view', { type: 'amadeus-db', dbPath: path, ...(viewName ? { view: viewName } : {}) }),
      cellForSize('lg'),
    )
  }

  /** 可嵌视图清单:宿主 `embeddable` 白名单(插件自声明不足信 → 插件 view 目前恒不在列)。 */
  const [registryVersion, setRegistryVersion] = useState(0)
  useEffect(() => subscribeViews(() => setRegistryVersion(v => v + 1)), [])
  const viewItems = useMemo(
    () => allViews()
      .filter((v) => v.embeddable && !EMBED_DENY.has(v.type))
      .map((v) => ({ type: v.type, name: label(v.displayName), Icon: v.icon ?? LayoutGrid, spec: pickSpecOf(v, fileMatchViewType) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    [addMenu, configure, cardMenu, locale, registryVersion], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const viewItem = (item: (typeof viewItems)[number], id?: string): LibraryItem => {
    const { type, name, Icon, spec } = item
    const def = getView(type)
    const opts = id ? parseWidget(blocks[id]?.content ?? '')?.opts : undefined
    const target = fullViewFor(type)
    const canExpand = !!target && !!getView(target)?.embeddable && !EMBED_DENY.has(target)
    const profile = def?.dashboard ?? DEFAULT_VIEW_PROFILE
    const presentation = presentations.get(type)
    const display = canExpand && !id ? 'auto' : modeOf(opts?.dashMode)
    const current = id && layout[id]
    return {
      id: type, title: name, Icon, canExpand, display, presentation, opts, sizes: profile.sizes, summarySize: profile.defaultSize,
      initial: current ? DASH3_SIZES.find(v => v.w === current.w && v.h === current.h)?.key : profile.defaultSize,
      source: (spec && opts?.[spec.param]) || opts?.db || undefined,
      group: presentation?.group ?? (type.includes('muse') ? 'agent'
        : type.startsWith('home-') ? 'daily' : type === 'amadeus-db' ? 'data' : 'views'),
      next: spec && !id ? 'choose' : undefined,
      apply(size, requested, filters) {
        if (!getView(type)?.embeddable || EMBED_DENY.has(type)) return
        const mode = canExpand ? requested ?? display : 'summary'
        if (mode !== 'summary' && (!target || !getView(target)?.embeddable || EMBED_DENY.has(target))) return
        const initial = cellForSize(size ?? (mode === 'full' ? 'workspace' : profile.defaultSize))
        if (id) {
          const st = store.getState()
          const before = st.blocks[id]?.content
          if (!before || !supported(parseWidget(before)?.opts ?? {}) || st.activePage !== dashPath || !freshLayout() || parseWidget(before)?.opts.type !== type) return
          const changed = canExpand && display !== mode
          const currentOpts = parseWidget(before)!.opts
          const next = configureView(before, currentOpts, changed ? mode : modeOf(currentOpts.dashMode), filters?.src ? { ...filters,dashUnbound:'',dashVault:filters.db && homeVault ? homeVault : '' } : filters)
          if (next !== before) st.setBlockContent(id, next)
          if (size || (changed && mode !== 'auto')) setCardSize(id, initial.w, initial.h)
          return
        }
        const defaults = type === 'home-tasks' ? { view: 'today' } : undefined
        const add = (params: Record<string, string>) =>
          insertCard(widgetSource('view', { type, dashVersion:'1', ...defaults, ...params, ...filters, ...(filters?.db && homeVault ? {dashVault:homeVault} : {}), ...(mode !== 'summary' ? { dashMode: mode } : {}) }), initial)
        if (!spec) { add({}); return }
        useQuickFind.getState().openPicker({
          title: t('dashgrid.pickFileFor', { name }), accept: spec.accept,
          onPick: (path) => { add({ [spec.param]: path }) },
        })
      },
    }
  }
  const libraryItems = (): LibraryItem[] => {
    const items = viewItems.map(v => viewItem(v))
    items.push({id:'native-widget',title:t('dashgrid.nativeWidget'),group:'agent',Icon:LayoutGrid,
      next:'choose',apply:() => chooseOriginal('')})
    // One tile per family. Existing native faces remain selectable and searchable.
    for (const item of [...items]) {
      const target = item.presentation?.workspace
      if (!target || target === item.id) continue
      const index = items.findIndex(other => other.id === target)
      if (index < 0) continue
      const [other] = items.splice(index, 1)
      item.alias = other.title + ' ' + other.id
      if (item.presentation?.alternate) item.alternate = other
    }
    if (databaseCore && items.some(item => item.id === 'amadeus-db')) {
      items.push({ id: 'directory', title: t('dashgrid.dbViews').replace(/…$/, ''), group: 'data', Icon: LayoutGrid,
        next: 'choose', apply: () => setDirectory(true) })
    }
    // 插件自绘组件里声明了 library 的(带固定参数就能摆;只对某个对象有意义的组件从聊天里固定,不在这里)
    for (const { pluginId, item } of widgetFaces) {
      if (!item.library) continue
      const key = componentKey(pluginId, item.id, item.library.params ?? {})
      if (!key) continue
      const plugin = pluginsList.find((p) => p.id === pluginId)
      // 同一个键在仪表盘上画成 manifest 列表卡(下面那一组列出来):这里不再重复一块
      if (plugin && findListWidget([plugin], parseComponentKey(key))) continue
      const sizes = (item.sizes?.length ? item.sizes : ['md', 'wide', 'lg', 'full']) as DashboardCardSize[]
      const size = sizes.includes('lg') ? 'lg' : sizes[sizes.length - 1]
      items.push({ id: `plugin-widget:${pluginId}/${item.id}`, title: pluginWidgetTitle(item, locale), Icon: LayoutGrid, group: 'content',
        alias: plugin ? pluginDisplayName(plugin, locale) : pluginId, sizes, initial: size,
        apply: (picked) => {
          // 同一组参数板上已有一张:不再摆第二张(拿掉时按键拿,两张会一起没)
          if (Object.keys(blocks).some((b) => parseWidgetRef(blocks[b]?.content ?? '')?.id === key)) return
          insertCard(widgetRefSource({ id: key }), cellForSize(picked && sizes.includes(picked) ? picked : size))
        } })
    }
    // 插件 manifest 的列表卡(2026-12-19 起也能摆进仪表盘,按小 / 中 / 大取数)
    for (const plugin of pluginsList) {
      if (plugin.blocked) continue
      for (const spec of plugin.widgets ?? []) {
        const key = componentKey(plugin.id, spec.id, {})
        if (!key) continue
        const profile = listProfile(spec)
        items.push({ id: `plugin-list:${plugin.id}/${spec.id}`, title: locale === 'en' && spec.titleEn ? spec.titleEn : spec.title, Icon: LayoutGrid, group: 'content',
          alias: pluginDisplayName(plugin, locale), sizes: profile.sizes, initial: profile.defaultSize,
          apply: (picked) => {
            if (Object.keys(blocks).some((b) => parseWidgetRef(blocks[b]?.content ?? '')?.id === key)) return
            insertCard(widgetRefSource({ id: key }), cellForSize(picked && profile.sizes.includes(picked) ? picked : profile.defaultSize))
          } })
      }
    }
    for (const { key, labelKey, icon } of ADD_MENU) {
      items.push({ id: key, title: t(labelKey).replace(/…$/, ''), Icon: icon,
        group: key === 'stat' || key === 'chart' ? 'data' : 'content',
        next: key === 'stat' || key === 'chart' ? 'choose' : key === 'text' || key === 'clock' ? undefined : 'setup',
        apply: () => addCard(key) })
    }
    return orderLibrary(items)
  }
  const configFor = (id: string | null) => {
    if (!id) return
    const widget = parseWidget(blocks[id]?.content ?? '')
    if (widget?.kind !== 'view' || !supported(widget.opts)) return
    const item = viewItems.find(v => v.type === widget.opts.type)
    return item && viewItem(item, id)
  }

  const editingItem = configFor(configure)
  const applyTemplate = (tpl: (typeof TEMPLATES)[number]): void => {
    const st = store.getState()
    if (st.activePage !== dashPath || !tpl.cards.length) return
    // ⚠️ 读不懂就**停手**。`freshLayout() ?? {}` 会把「合法 YAML 的坏布局」当成空布局,插完块再整份
    //    重写 —— 用户原来的布局当场永久丢失,正是三态冻结要挡的那件事(Codex 2026-08-27 评审)。
    const base = freshLayout()
    if (!base) { useApp.getState().toast(t('dashgrid.layoutUnreadable'), true); return }
    let after: string | null = ids[ids.length - 1] ?? null
    const next: Dash3Layout = { ...base }
    let order = Object.values(next).reduce((m, c) => Math.max(m, c.order + 1), 0)
    for (const card of tpl.cards) {
      const id = st.insertBlockAfter(after, undefined, card.content)
      if (!id) break
      next[id] = { order: order++, w: card.w, h: card.h }
      after = id
    }
    applyLayout(next)
  }

  const removeCard = (id: string): void => {
    if (store.getState().activePage !== dashPath) return
    void store.getState().deleteBlock(id) // 布局键交给自愈清(deleteBlock 有反链二次确认)
  }

  const cardActions = (id: string) => {
    const options = boundOptions(id)
    const content = blocks[id]?.content ?? ''
    const choices = DASH3_SIZES.filter(s => profileOf(content).sizes.includes(s.key))
    const items: import('@lcl/engine').SheetMenuItem[] = []
    if (options?.type === 'home-slot' || !looksLikeComponentKey(parseWidgetRef(content)?.id ?? 'pw:')) {
      // 选择器只列 Agent 原件，插件卡片误用会被替换。
      items.push({ id: 'relink', label: t('dashgrid.relink'), icon: <ExternalLink size={14} />, run: () => chooseOriginal(id) })
    }
    if (databaseCore && options?.type === 'amadeus-db') {
      items.push({ id: 'directory', label: t('dashgrid.bindHere'), icon: <LayoutGrid size={14} />, run: () => setDirectory(id) })
    }
    if (configFor(id)) items.push({ id: 'configure', label: t('widgets.configure'), icon: <Pencil size={14} />, run: () => setConfigure(id) })
    if (choices.length) items.push({
      id: 'size', label: t('dashgrid.menuSize'), icon: <LayoutGrid size={14} />,
      children: [{ items: choices.map(s => ({
        id: `size-${s.key}`, label: `${t(SIZE_LABEL_KEY[s.key])} ${s.w}×${s.h}`,
        run: () => setCardSize(id, s.w, s.h),
      })) }],
    })
    if (pins[id]) items.push({ id: 'auto', label: t('dashgrid.restoreAuto'), icon: <Pin size={14} />, run: () => releaseRow(id) })
    items.push({ id: 'remove', label: t('dashgrid.deleteCard'), icon: <Trash2 size={14} />, danger: true,
      run: () => { if (cardMenu?.nonce === store.getState().loadNonce) removeCard(id) } })
    return businessSections(items, ['configure', 'directory', 'relink'])
  }
  useBusinessMenu(cardMenu, cardMenu && !locked && blocks[cardMenu.id] && cardMenu.nonce === store.getState().loadNonce
    ? { sections: cardActions(cardMenu.id) } : null, () => setCardMenu(null))

  const setFilters = (next: DashFilter[]): void => {
    writeFm(setDashFiltersInFm(store.getState().manifest?.fmExtra ?? '', next))
  }

  /** 退回自由摆位(高级)。写模式键即可 —— dashboard2: 一直在文件里,没丢过。 */
  const switchToCanvas = (): void => {
    setNoteMenu(null)
    writeFm(setDashModeInFm(store.getState().manifest?.fmExtra ?? '', 'canvas'))
  }

  // 读屏播报读最新的序与卡名(ref,下面算完 displaySeq 再填):announcements 只随语言重建,拖动中的每次重排不让 dnd-kit 反复换监听。
  const a11yRef = useRef<{ seq: string[]; name: (id: string) => string }>({ seq: [], name: () => '' })
  const accessibility = useMemo(() => {
    const card = (id: UniqueIdentifier) => a11yRef.current.name(String(id))
    const pos = (id: UniqueIdentifier) => String(a11yRef.current.seq.indexOf(String(id)) + 1)
    return {
      screenReaderInstructions: { draggable: t('dashgrid.a11y.instructions') },
      announcements: {
        onDragStart: ({ active }) => t('dashgrid.a11y.pickedUp', { card: card(active.id) }),
        // 位置报被拖那张自己在预览序里的格子:预览序已经让过位,over 可能是被挤开的邻居
        onDragOver: ({ active, over }) => over ? t('dashgrid.a11y.over', { card: card(active.id), n: pos(active.id) }) : undefined,
        onDragEnd: ({ active }) => t('dashgrid.a11y.dropped', { card: card(active.id), n: pos(active.id) }),
        onDragCancel: ({ active }) => t('dashgrid.a11y.cancelled', { card: card(active.id) }),
      } satisfies Announcements,
    }
  }, [t])

  if (!dashPath) return <div className="amx-draw-state">{t('dashgrid.noFile')}</div>

  const cardOf = (id: string): { widget: ReturnType<typeof parseWidget>; title: string | null; Icon: typeof LayoutGrid | null; openable: null | (() => void) } => {
    const ref = parseWidgetRef(blocks[id]?.content ?? '')
    if (ref && looksLikeComponentKey(ref.id)) {
      const c = parseComponentKey(ref.id)
      const list = findListWidget(pluginsList, c)
      const reg = c && !list ? findWidget(widgetFaces, c.pluginId, c.widgetId) : undefined
      const listTitle = list ? (locale === 'en' && list.spec.titleEn ? list.spec.titleEn : list.spec.title) : ''
      const space = list?.spec.space
      return { widget: null, title: reg ? pluginWidgetTitle(reg.item, locale) : listTitle || t('widget.kind'), Icon: LayoutGrid, openable: space ? () => launchSpace(space) : null }
    }
    if (ref) {
      const st = refStates[refIds.indexOf(ref.id)]
      return { widget: null, title: st?.status === 'ok' ? st.widget.title || st.widget.name : t('widget.kind'), Icon: LayoutGrid, openable: null }
    }
    const widget = parseWidget(blocks[id]?.content ?? '')
    if (widget?.kind !== 'view') return { widget, title: null, Icon: null, openable: null }
    if (!supported(widget.opts)) return { widget, title: t('widget.kind'), Icon: LayoutGrid, openable:null }
    const vt = widget.opts.type ?? ''
    if (vt==='home-widget-file') return {widget,title:t('homeSync.title'),Icon:Link2,openable:null}
    if (vt==='home-agent-note') return {widget,title:caption(widget.opts.caption),Icon:widget.opts.link?Link2:FileText,openable:null}
    const def = getView(vt)
    if (!def) return { widget, title: t('dashgrid.viewUnavailable', { type: vt }), Icon: LayoutGrid, openable: null }
    const { type: _t, ...params } = widget.opts
    const openType = fullViewFor(vt)
    if (openType) delete params.dashMode
    if (vt === 'amadeus-db' && widget.opts.dashViewId) {
      for (const key of Object.keys(params)) if (key.startsWith('dash')) delete params[key]
      params.view = '@view/' + encodeURIComponent(widget.opts.dashViewId)
      params.requiredTable = widget.opts.dashTableId
      params.requiredRevision = widget.opts.dashRevision
    }
    if (vt === 'home-tasks' && !params.view) params.view = defaultTaskView(vt, widget.opts.dashMode)
    return {
      widget,
      title: widget.opts.dashFace && !widget.opts.title ? (widget.opts.dbPath || label(def.displayName)).replace(/\.db$/i,'') : viewCardTitle(widget.opts, label(def.displayName)),
      Icon: def.icon ?? LayoutGrid,
      openable: widget.opts.dashUnbound || (widget.opts.dashVault && widget.opts.dashVault !== homeVault) ? null : () => useWorkspace.getState().openView(openType && getView(openType)?.embeddable ? openType : vt, params, 'main', { newTab: true }),
    }
  }

  const renderBody = (id: string, size: DashboardCardSize, width: number, height: number, open: (() => void) | null): ReactNode => {
    const ref = parseWidgetRef(blocks[id]?.content ?? '')
    if (ref && looksLikeComponentKey(ref.id)) {
      // 锁着 / 冻结的板不给占位上的「从这里拿掉」(和卡片菜单一样)
      return <div className="dash-widget wgt-dash-body"><WidgetHost id={ref.id} surface="dashboard" size={size as WidgetSize} onRemove={locked ? undefined : () => removeCard(id)} /></div>
    }
    if (ref) {
      const state = refStates[refIds.indexOf(ref.id)]
      const raw = blocks[id]?.content || ''
      const owner = /^homeOwner: (.+)$/m.exec(raw)?.[1]
      const rev = Number(/^homeRev: (.+)$/m.exec(raw)?.[1] || 0)
      if (state && state.status !== 'loading' && (state.status !== 'ok' || (owner &&
        (owner !== state.widget.scope+'/'+(state.widget.agentSlug || state.widget.scope) || state.widget.rev < rev)))) {
        return <div className="dash-widget"><button onClick={() => invalidateWidgets()}>{t('dashgrid.reload')}</button></div>
      }
      return <div className="dash-widget wgt-dash-body"><WidgetHost id={ref.id} onRemove={() => removeCard(id)} /></div>
    }
    const widget = parseWidget(blocks[id]?.content ?? '')
    if (widget?.kind === 'view') {
      const vt = widget.opts.type ?? ''
      if (!supported(widget.opts)) return <div className="dash-widget-note">{t('dashgrid.upgrade')}</div>
      if (vt==='home-widget-file') return <div className="dash-widget wgt-dash-body"><Suspense fallback={null}><SharedHomeWidget token={widget.opts.key||''}/></Suspense></div>
      if (vt === 'home-agent-note') return <BriefText opts={widget.opts} local={dashPath.startsWith('plugin:forsion-home/human/')}/>
      if (vt === 'home-slot') return <div className="dash-widget"><button disabled={locked}
        onClick={() => chooseOriginal(id)}>{t('dashgrid.relink')}</button></div>
      // ⚠️ 白名单必须在**渲染入口**复查:卡片源码是 md 文本,同步/共享/手写都能塞任意注册键。
      const def = getView(vt)
      if (!def || EMBED_DENY.has(vt) || !def.embeddable) {
        return <div className="dash-widget"><div className="dash-widget-note">{t('dashgrid.viewNotEmbeddable', { type: vt })}</div></div>
      }
      const opts = widget.opts
      const bound = vt === 'amadeus-db' && !!opts.dashFace
      if (opts.dashUnbound || (opts.dashVault && opts.dashVault !== homeVault)) {
        return <div className="dash-widget"><div className="dash-widget-note">{!opts.dashUnbound && opts.dbPath ? t('dashgrid.elsewhere', { name: opts.dbPath.split('/').pop()!.replace(/\.db$/i, '') }) : t('dashgrid.reconnect')}</div></div>
      }
      const body = <ViewCard dashLeafId={leaf.id} dashPath={dashPath} blockId={id} opts={widget.opts} size={size} frame={{ width, height, open, moving: !!sizing || !!dragId }} onClose={() => removeCard(id)} />
      return bound ? <Binding.Provider value={{ id, opts, open: () => open?.() }}>{body}</Binding.Provider> : body
    }
    if (widget) return <WidgetCard widget={widget} filters={dashFilters} />
    // 布局锁只控制排版控件；内容在两态里都可编辑。拖拽只从专用把手开始，不再覆盖正文。
    return <BlockHost blockId={id} webEmbedMenuLocked={locked} />
  }

  // 拖动中按预览序渲染;预览里缺的块(拖拽期间新插的)接末尾,保证一个都不丢。
  const displaySeq = ((): string[] => {
    if (!previewSeq) return ordered
    const present = previewSeq.filter((id) => ids.includes(id))
    for (const id of ordered) if (!present.includes(id)) present.push(id)
    return present
  })()

  a11yRef.current = { seq: displaySeq, name: (id: string) => { const c = cardOf(id); return c.title || c.widget?.opts.title || c.widget?.opts.label || t('dashgrid.a11y.untitled') } }

  const composeRows = (seq: string[], rowPins: Dash3Pins) => layoutDash3Rows(seq.map((id) => {
    const profile = profileOf(blocks[id]?.content ?? '')
    // ⚠️ 拖动中不冻结档位:预览与落盘必须吃同一份输入,否则松手时 DP 重排,卡会再跳一次(探针实证 6×3 → 3×2)。
    const base = layout[id] ?? cellForSize(profile.defaultSize)
    const live = sizing?.id === id ? { ...base, ...sizing } : base
    const chrome = isChrome(parseWidget(blocks[id]?.content ?? '')?.kind)
    // ⚠️ 自定义档必须夹每轴下界:存量布局里低于最小声明档的尺寸(旧文件/手写)不许被
    //    「合法化」,否则内容面没承诺装下的形状会渲染出来,把手还会在起拖瞬间幽灵进档。
    const min = minOf(profile)
    const custom = { key: sizeOfCell(live, profile.sizes), w: Math.max(min.w, live.w), h: Math.max(min.h, live.h) }
    // **手调过的卡,尺寸是铁的**(2026-08-31 打回后收窄):存值 ≠ 该卡默认档 = 用户表过态,
    // choices 只剩它自己 —— DP 只排版,绝不把手调宽高换成「更合群」的档(此前空列代价 2.25/列
    // vs 距离 2/格,拼行几乎恒赢 → 松手弹回,resize 形同虚设 = 用户实报)。
    // 还在默认档的卡(从没动过/模板刚落)保留具名档备选,自动拼行照旧(拍板保留的 DP 观感)。
    // 选的恰好就是默认档也算表过态:dashboard3s: 里记着(applySize),不然「中」会被换成小档。
    // 摆过位置(有 pin)同样蕴含「尺寸是铁的」:DP 换档会当场把手工行的列位算错。
    const def = dash3Size(profile.defaultSize)
    const untouched = !rowPins[id] && !sized.has(id) && (!layout[id] || (layout[id].w === def.w && layout[id].h === def.h))
    const choices = sizing?.id === id || !untouched
      ? [custom]
      : [custom, ...profile.sizes.map((key) => dash3Size(key)).filter((s) => s.w !== custom.w || s.h !== custom.h)]
    return { id, preferred: live, choices, chrome }
  }), rowPins, cols)

  /** 编排行 → 单一 CSS Grid 的显式坐标。**只有一个 grid 容器、卡片永不换父** —— 跨行移动
   *  因此是同一实例的位移,useCellSpring 天然成立(多行容器时代的「淡出+淡入」与
   *  退场残影都是 reparent 的产物)。两轴都显式定位,不留任何 auto-flow。 */
  const stepX = cellW + DASH3_GAP_PX
  const stepY = DASH3_ROW_PX + DASH3_GAP_PX
  const placeRows = (rows: ReturnType<typeof composeRows>) => {
    const slots: Array<{ id: string; rowStart: number; rowSpan: number; colStart: number; colSpan: number; size: DashboardCardSize; cell: Cell; chrome?: boolean }> = []
    const geom: DragGeom = { bands: [], byId: new Map() }
    let unit = 1
    for (const row of rows) {
      let cursor = 1
      const members: string[] = []
      for (const item of row.items) {
        const colStart = item.start ?? cursor
        // ⚠️ rowSpan 用**每卡自己的** h,不是行高:手工行允许不等高并排(band 高 = 最高那张,
        //    矮卡下方留白),这一条是「6×5 大卡右边塞得下 3×2 小挂件」的全部落点。
        slots.push({ id: item.id, rowStart: unit, rowSpan: item.h, colStart, colSpan: item.span, size: item.size, cell: item.cell, chrome: item.chrome })
        cursor = colStart + item.span
        members.push(item.id)
        geom.byId.set(item.id, {
          col: Math.round(((colStart - 1) * DASH3_COLS) / cols), w: item.cell.w,
          x: (colStart - 1) * stepX, y: (unit - 1) * stepY,
          pxW: item.span * stepX - DASH3_GAP_PX, pxH: item.h * stepY - DASH3_GAP_PX,
          solo: row.items.length === 1,
        })
      }
      geom.bands.push({ top: (unit - 1) * stepY, h: row.h, ids: members, used: row.items.reduce((sum, item) => sum + item.span, 0) })
      unit += row.h
    }
    return { slots, ...geom }
  }
  const { slots: placed, ...geom } = placeRows(composeRows(displaySeq, previewPins ?? pins))
  geomRef.current = geom
  visualCellsRef.current = new Map(placed.map((f) => [f.id, f.cell]))

  /** DragOverlay 的跟手壳:只画外壳与标题,**绝不二次挂载活视图**(嵌卡带 PageScope/loadPage
   *  语义,克隆一份就是双挂载)。原卡留在预览槽位里当落点占位。 */
  const overlayShell = ((): ReactNode => {
    if (!dragId) return null
    const widget = parseWidget(blocks[dragId]?.content ?? '')
    const kind = widget?.kind ?? 'text'
    if (widget && isChrome(kind)) {
      return (
        <div className="dash3-card dash3-card--chrome dash3-card--lift">
          <div className="dash3-card-body"><WidgetCard widget={widget} /></div>
        </div>
      )
    }
    const meta = cardOf(dragId)
    return (
      <div className="dash3-card dash3-card--lift" data-kind={kind} data-surface={profileOf(blocks[dragId]?.content ?? '').surface}>
        {meta.title && (
          <div className="dash3-card-head">
            {meta.Icon && <meta.Icon size={13} className="dash3-card-icon" />}
            <span className="dash3-card-title">{meta.title}</span>
          </div>
        )}
        <div className="dash3-card-body dash3-overlay-ghost" />
      </div>
    )
  })()

  return (
    <div
      className={`am-app tangu-lovable amx-pane amx-editor dash3${dragOver ? ' amx-dragover' : ''}`}
      data-mode={mode}
      onPointerDownCapture={(e) => {
        setActivePageScope(leaf.id)
        // 点到交互中那张卡之外的任何地方 → 退出交互态(画布「点空白清选」的网格版对应物)
        if (interactId && !(e.target as HTMLElement).closest?.(`.dash3-card[data-key="${CSS.escape(interactId)}"]`)) {
          setInteractId(null)
        }
      }}
      onDragOver={(e) => {
        if (isObject || locked || !Array.from(e.dataTransfer?.types ?? []).includes('Files')) return
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false) }}
      onDrop={(e) => {
        setDragOver(false)
        const files = Array.from(e.dataTransfer?.files ?? [])
        if (isObject || locked || !files.length) return
        e.preventDefault()
        setActivePageScope(leaf.id)
        void importToPage(files, dashPath)
      }}
    >
      {art.layer}
      {!isMuse && <div className="amx-toolbar">
        {toolbarStart}
        {!isObject && <><Breadcrumb />
        <button
          className={`amx-mode-btn amx-pin-btn${pinned ? ' amx-pin-on' : ''}`}
          title={pinned ? t('dashgrid.unpin') : t('dashgrid.pin')}
          onClick={() => useAmadeusPrefs.getState().togglePin(dashPath)}
        >
          <Pin size={14} />
        </button></>}
        {art.button}
        <button
          className={`amx-mode-btn dash3-mode-btn${locked ? '' : ' amx-pin-on'}`}
          title={locked ? t('dashgrid.editLayoutTip') : t('dashgrid.done')}
          disabled={frozen}
          onClick={() => leaf.setParams({ ...leaf.params, locked: !locked })}
        >
          {locked ? <Pencil size={13} /> : <Check size={14} />}
          <span>{locked ? t('dashgrid.editLayout') : t('dashgrid.done')}</span>
        </button>
        <AnimatePresence initial={false}>
          {!locked && (
          <motion.div
            className="dash-add-wrap"
            initial={reduceMotion ? false : { opacity: 0, scale: 0.9, x: -4 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, x: -4 }}
            transition={{ duration: reduceMotion ? 0 : 0.18, ease: [0.16, 1, 0.3, 1] }}
          >
            <button className="amx-mode-btn wl-trigger amx-pin-on" title={t('widgets.add')} aria-expanded={!!addMenu} onClick={(e) => {
              e.stopPropagation()
              const button = e.currentTarget
              setAddMenu(addMenu ? null : rectAnchor(button, () => button.isConnected ? button.getBoundingClientRect() : null))
            }}>
              <Plus size={14} /><span>{t('widgets.add')}</span>
            </button>
            {directory && databaseCore && <DatabaseDirectory key={dashPath} close={() => setDirectory(false)}
              binding={boundOptions(rebind) ?? {}}
              choose={(dbPath, _, view, config) => {
                if (isObject && !homeVault) return
                const patch = { dbPath, view, dashVersion:'1', ...config, ...(homeVault ? {dashVault: homeVault} : {}) }
                if (!rebind) {
                  insertCard(widgetSource('view', { type: 'amadeus-db', ...Object.fromEntries(Object.entries(patch).filter(([,v]) => !!v)) }),
                    cellForSize(config?.dashFace === 'native' ? 'lg' : 'md'))
                  return
                }
                const st = store.getState()
                const old = st.blocks[rebind]?.content
                if (!freshLayout() || !old || !supported(parseWidget(old)?.opts ?? {}) || st.activePage !== dashPath || parseWidget(old)?.opts.type !== 'amadeus-db') return
                st.setBlockContent(rebind, patchViewFields(old, { ...patch, dashUnbound: '' }))
              }}/>}
          </motion.div>
          )}
        </AnimatePresence>
        {!isObject && <button
          className="amx-mode-btn amx-more-btn"
          title={t('dashgrid.more')}
          onClick={(e) => {
            e.stopPropagation()
            const r = e.currentTarget.getBoundingClientRect()
            setNoteMenu({ x: Math.max(8, Math.min(r.right - 180, window.innerWidth - 196)), y: r.bottom + 4 })
          }}
        >
          <MoreHorizontal size={14} />
        </button>}
      </div>}

      {!read3.ok && (
        <div className="dash-banner dash-banner-warn">
          {t('dashgrid.fmBroken', { error: read3.error })}
        </div>
      )}
      {stale && (
        <div className="dash-banner">
          {t('dashgrid.staleBanner')}
          <button onClick={() => applyLayout(reconcileGrid({}, ids) ?? {})}>{t('dashgrid.reflowNow')}</button>
        </div>
      )}

      <DashFilterBar sources={fields.sources} filters={dashFilters} editable={!locked} onChange={setFilters} />

      {/* 页面级筛选下发接缝:卡里的多维表 chart 视图经 DashFiltersCtx 消费(围栏数据卡走
          WidgetCard 的 filters prop,两条都吃 —— 一处改、全页跟随)。 */}
      <LinkedCards.Provider value={{point,pick}}>
      <DashFieldsCtx.Provider value={fields.register}>
      <DashFiltersCtx.Provider value={dashFilters}>
      <div className="da-scene">
      <div ref={hostRef} className="dash3-host" data-locked={locked || undefined} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={onGripUp}>
        <DndContext
          sensors={sensors}
          // over 不再决定落点(见 planDrop)。留 pointerWithin:closestCenter 在让位时每帧都要算一遍全部卡的中心。
          collisionDetection={pointerWithin}
          accessibility={accessibility}
          onDragStart={onDragStart}
          onDragMove={onDragMove}
          onDragEnd={onDragEnd}
          onDragCancel={onDragCancel}
        >
          <SortableContext items={displaySeq} strategy={NO_SORT}>
            <div
              ref={gridRef}
              className="dash3-grid"
              style={{ ['--dash3-cols' as string]: cols, ['--dash3-row' as string]: `${DASH3_ROW_PX}px`, ['--dash3-gap' as string]: `${DASH3_GAP_PX}px` }}
            >
              {/* 列数未测得前不挂卡片:首帧按 1 列编排再跳 12 列,framer 会把这次校正当成
                  真位移放大成开屏乱飞(交互面板里复现过的「永久残影」正出自这里)。 */}
              {gridW > 0 && (
                <AnimatePresence initial={false} mode="popLayout">
                  {placed.map(({ id, rowStart, rowSpan, colStart, colSpan, size }) => {
                    const meta = cardOf(id)
                    return (
                      <GridCard
                        key={id}
                        id={id}
                        rowStart={rowStart}
                        rowSpan={rowSpan}
                        colStart={colStart}
                        colSpan={colSpan}
                        stepX={stepX}
                        stepY={stepY}
                        snap={!!reduceMotion || landingRef.current === id}
                        locked={locked}
                        chrome={isChrome(meta.widget?.kind)}
                        kind={parseWidgetRef(blocks[id]?.content ?? '') ? 'widget' : meta.widget?.kind ?? 'text'}
                        homeId={homeIdOfBlock(blocks[id]?.content ?? '')}
                        surface={profileOf(blocks[id]?.content ?? '').surface}
                        size={size}
                        dragging={dragId === id}
                        sizing={sizing?.id === id}
                        interact={interactId === id}
                        reduceMotion={!!reduceMotion}
                        title={meta.title}
                        Icon={meta.Icon}
                        onOpen={meta.openable}
                        onInteract={() => setInteractId(id)}
                        onDelete={() => removeCard(id)}
                        onMenu={(x, y) => setCardMenu({ x, y, id, nonce: store.getState().loadNonce })}
                        onGripDown={(e) => onGripDown(e, id)}
                      >
                        {renderBody(id, size, colSpan * stepX - DASH3_GAP_PX, rowSpan * stepY - DASH3_GAP_PX, meta.openable)}
                      </GridCard>
                    )
                  })}
                </AnimatePresence>
              )}
            </div>
          </SortableContext>
          {/* 不 portal:留在 .dash3 子树里才吃得到主题 token(浮层双类纪律)。 */}
          <DragOverlay
            zIndex={30}
            style={overlayZoomRef.current !== 1 ? { zoom: 1 / overlayZoomRef.current } : undefined}
            dropAnimation={reduceMotion ? null : { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }}
          >
            {overlayShell}
          </DragOverlay>
        </DndContext>
        {footer && ids.length > 0 && <div className="dash3-footer">{footer}</div>}

        {!ids.length && (
          <div className="dash3-empty">
            <div className="dash3-empty-panel">
              <div className="dash3-empty-mark" aria-hidden="true"><LayoutGrid size={18} /></div>
              <div className="dash3-empty-copy">
                <div className="dash3-empty-title">{t('dashgrid.emptyTitle')}</div>
                <div className="dash3-empty-sub">{t('dashgrid.emptySub')}</div>
              </div>
              <div className="dash3-templates" aria-label={t('dashgrid.templatesLabel')}>
                {TEMPLATES.filter((tpl) => tpl.cards.length).map((tpl) => {
                  const TemplateIcon = tpl.key === 'today' ? Clock : LayoutGrid
                  return (
                    <button key={tpl.key} type="button" className="dash3-template" onClick={() => applyTemplate(tpl)}>
                      <span className="dash3-template-icon" aria-hidden="true"><TemplateIcon size={16} /></span>
                      <span className="dash3-template-copy">
                        <span className="dash3-template-name">{t(tpl.nameKey)}</span>
                        <span className="dash3-template-hint">{t(tpl.hintKey)}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>
      {art.panel}
      </div>
      </DashFiltersCtx.Provider>
      </DashFieldsCtx.Provider></LinkedCards.Provider>

      {addMenu && !locked &&
        <WidgetLibrary items={libraryItems()} anchor={addMenu} dismiss={() => setAddMenu(null)}/>}
      {widgetPicker !== undefined && !locked && <HomeWidgetPicker close={() => chooseOriginal(undefined)} choose={content => {
        if (!freshLayout() || store.getState().activePage !== dashPath) return
        if (!widgetPicker) insertCard(content,cellForSize('lg'))
        else if (store.getState().blocks[widgetPicker]) store.getState().setBlockContent(widgetPicker,content)
      }}/>}
      {editingItem && !locked &&
        <WidgetLibrary items={[]} editing={editingItem} dismiss={() => setConfigure(null)}/>}
      {noteMenu && (
        <>
          <div className="dash-menu-scrim" onClick={() => setNoteMenu(null)} />
          <div ref={noteMenuFix.ref} className="dash-add-menu" style={{ position: 'fixed', left: noteMenu.x, top: noteMenu.y, ...noteMenuFix.style }}>
            <button onClick={switchToCanvas}>{t('dashgrid.switchToCanvas')}</button>
            <button
              onClick={() => {
                setNoteMenu(null)
                void (async () => {
                  const name = (await askString(t('dashgrid.renameTitle'), dashBaseName(dashPath)))?.trim().replace(/[\\/]/g, '')
                  if (!name) return
                  const ok = await store.getState().renamePage(`${name}.dashboard`)
                  const next = store.getState().activePage
                  if (ok && next && next !== dashPath) leaf.setParams({ ...leaf.params, dashPath: next })
                })()
              }}
            >
              {t('dashgrid.rename')}
            </button>
            <button
              className="dash-danger"
              onClick={() => {
                setNoteMenu(null)
                if (!window.confirm(t('dashgrid.confirmDelete', { name: dashBaseName(dashPath) }))) return
                void store.getState().deletePage(dashPath).then(() => {
                  const err = store.getState().error
                  if (err) { useApp.getState().toast(t('dashgrid.deleteFailed', { error: err }), true); return }
                  useApp.getState().toast(t('dashgrid.deleted'))
                  useWorkspace.getState().closeLeaf(leaf.id) // leaf 攥着已删路径必须关
                })
              }}
            >
              {t('dashgrid.delete')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

/** 卡换格时的弹簧(临界阻尼,不回弹):从当前位置、当前大小,带着当前速度走向新格。
 *  不用 framer 的 layout 动画:它每次打断都从零速重启(`velocity: 0` 写死),连续让位时卡走走停停;
 *  它量视觉 px 再写 CSS px,body zoom 110% 时换位第一帧先往反方向跳约 5%(实测);改档时靠 scale,内容会被压扁。
 *  这里按格子算,不量 DOM;位置走 transform,大小走真实宽高。写在内层卡上:外层 slot 的 transform 归 framer。 */
const SPRING_K = 420
const SPRING_D = 41
function useCellSpring(ref: RefObject<HTMLElement | null>, cell: string, box: readonly number[], snap: boolean): void {
  const s = useRef({ cell, box, off: [0, 0, 0, 0], vel: [0, 0, 0, 0], raf: 0, last: 0 }).current
  const [x, y, w, h] = box
  useLayoutEffect(() => {
    const el = ref.current
    const delta = s.box.map((v, i) => v - box[i])
    const moved = s.cell !== cell
    s.cell = cell
    s.box = box // 窗宽变化只改像素不换格:记下新基线,不算走位
    if (!el) return
    const paint = (): void => {
      const [ox, oy, ow, oh] = s.off
      el.style.transform = ox || oy ? `translate(${ox}px, ${oy}px)` : ''
      el.style.width = ow ? `calc(100% + ${ow}px)` : ''
      el.style.height = oh ? `calc(100% + ${oh}px)` : ''
    }
    const rest = (): void => {
      s.off = [0, 0, 0, 0]
      s.vel = [0, 0, 0, 0]
      s.raf = 0
      paint()
    }
    if (snap) {
      cancelAnimationFrame(s.raf)
      rest()
      return
    }
    if (!moved) return
    s.off = s.off.map((v, i) => v + delta[i])
    paint()
    if (s.raf) return
    s.last = performance.now()
    const tick = (t: number): void => {
      const dt = Math.min(32, t - s.last) / 1000
      s.last = t
      s.vel = s.vel.map((v, i) => v + (-SPRING_K * s.off[i] - SPRING_D * v) * dt)
      s.off = s.off.map((v, i) => v + s.vel[i] * dt)
      if (Math.max(...s.off.map(Math.abs)) < 0.3 && Math.max(...s.vel.map(Math.abs)) < 8) { rest(); return }
      paint()
      s.raf = requestAnimationFrame(tick)
    }
    s.raf = requestAnimationFrame(tick)
  }, [ref, cell, x, y, w, h, snap, s]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => cancelAnimationFrame(s.raf), [s])
}

/** 统一外壳。**卡片长什么样只由这里决定** —— 圆角、描边、内边距、标题条、把手全在这一层,
 *  卡里装的是日历还是笔记都一个样。这是「统一」的唯一来源。 */
function GridCard({
  id, rowStart, rowSpan, colStart, colSpan, stepX, stepY, snap, locked, chrome, kind, homeId, surface, size, dragging, sizing, interact, reduceMotion, title, Icon, children,
  onOpen, onInteract, onDelete, onMenu, onGripDown,
}: {
  id: string
  /** 这张卡在主页上的卡 id(widgetBoard.homeIdOfBlock):系统桌面小组件深链按它在仪表盘主页上找卡。 */
  homeId?: string | null
  rowStart: number
  rowSpan: number
  colStart: number
  colSpan: number
  stepX: number
  stepY: number
  snap: boolean
  locked: boolean
  chrome: boolean
  kind: string
  surface: CardSurface
  size: DashboardCardSize
  dragging: boolean
  sizing: boolean
  interact: boolean
  reduceMotion: boolean
  title: string | null
  Icon: typeof LayoutGrid | null
  children: ReactNode
  onOpen: null | (() => void)
  onInteract: () => void
  onDelete: () => void
  onMenu: (x: number, y: number) => void
  onGripDown: (e: React.PointerEvent) => void
}) {
  const { t } = useI18n()
  // transition: null + strategy 恒 null:dnd-kit 不碰 transform,位移一律是真实布局变化 + useCellSpring。
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({ id, disabled: locked, transition: null })
  const cardRef = useRef<HTMLDivElement>(null)
  useCellSpring(cardRef, `${rowStart}/${colStart}/${rowSpan}/${colSpan}`, [(colStart - 1) * stepX, (rowStart - 1) * stepY, colSpan * stepX - DASH3_GAP_PX, rowSpan * stepY - DASH3_GAP_PX], snap)
  const slotStyle: React.CSSProperties = {
    gridRow: `${rowStart} / span ${rowSpan}`,
    gridColumn: `${colStart} / span ${colSpan}`,
  }
  return (
    <motion.div
      ref={setNodeRef}
      className="dash3-card-slot"
      style={slotStyle}
      initial={reduceMotion ? false : { opacity: 0, scale: 0.97, y: 8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -6 }}
      transition={{ duration: reduceMotion ? 0 : 0.28, ease: [0.16, 1, 0.3, 1] }}
    >
      <div
        ref={cardRef}
        className={`dash3-card${chrome ? ' dash3-card--chrome' : ''}`}
        data-key={id}
        data-dash-home-id={homeId || undefined}
        data-kind={kind}
        data-surface={surface}
        data-size={size}
        data-dragging={isDragging || dragging || undefined}
        data-sizing={sizing || undefined}
        data-interact={interact || undefined}
        onContextMenu={e => {
          if (e.defaultPrevented || interact || locked || !window.getSelection()?.isCollapsed ||
            (e.target as Element).closest('a, input, textarea, button, [contenteditable="true"]')) return
          e.preventDefault()
          e.stopPropagation()
          onMenu(e.clientX, e.clientY)
        }}
      >
        {title && !chrome && (
          <div className="dash3-card-head">
            {Icon && <Icon size={13} className="dash3-card-icon" />}
            <span className="dash3-card-title">{title}</span>
            {locked && onOpen && (
              <button type="button" className="dash3-card-open" title={t('dashgrid.openInTab')} aria-label={t('dashgrid.openInTabAria', { title })} onClick={onOpen}>
                <ExternalLink size={12} />
              </button>
            )}
          </div>
        )}
        <div className="dash3-card-body">{children}</div>
        {!locked && (
          <>
              {/* 排版台与画布同一套拖拽语汇(2026-08-28 用户拍板):**整卡罩层起拖,双击进入卡片**
                  —— dash2-shield 的网格版对应物。交互态那张卡撤罩,内容恢复原生;按钮与右下把手
                  z 位高于罩层,照常可点。 */}
              {!interact && (
                <div
                  className="dash3-shield"
                  {...attributes}
                  {...listeners}
                  onDoubleClick={chrome ? undefined : onInteract}
                  title={chrome ? t('dashgrid.dragToReorder') : t('dashgrid.dragOrEnter')}
                />
              )}
              <button type="button" className="dash3-card-btn dash3-card-more" title={t('dashgrid.sizeAndMore')} aria-label={t('dashgrid.setCardSize')} onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); onMenu(Math.max(8, Math.min(r.left - 60, window.innerWidth - 196)), r.bottom + 4) }}>
                <MoreHorizontal size={12} />
              </button>
              <button type="button" className="dash3-card-btn dash3-card-del" title={t('dashgrid.deleteThisCard')} aria-label={t('dashgrid.deleteThisCard')} onClick={(e) => { e.stopPropagation(); onDelete() }}>
                <Trash2 size={12} />
              </button>
              {!chrome && <div className="dash3-grip" title={t('dashgrid.resize')} onPointerDown={onGripDown} />}
          </>
        )}
      </div>
    </motion.div>
  )
}

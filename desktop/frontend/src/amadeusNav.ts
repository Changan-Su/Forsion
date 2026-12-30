import { vaultKindOf } from '@amadeus/store/vaultKind'
// Amadeus「打开笔记」的统一门面:搜索/标签/快切/反链等一律走这里,别直接调 loadPage。
// 语义(类 Obsidian):已有认领该笔记的编辑器 tab → 激活它;newTab(⌘点击)→ 新开 tab;
// 一个编辑器都没有(全被关掉)→ 带 notePath 新开;否则在当前(最近活动)编辑器里加载。
import { activePageScope, pageStoreFor, setActivePageScope, usePageStore } from '@amadeus/store/pageStore'
import { UNTITLED_RE } from '@amadeus/chrome/pageChrome'
import { useWorkspace, activeMainPanel, inSingleColumnShell, mainOpensBeside, setActiveSpace } from '@lcl/engine'
import { amadeus } from '@amadeus/api'
import { hasUnifiedInstance, unifiedFocusBody, unifiedFocusTitle, unifiedHeadings, unifiedRevealBlock, unifiedRevealHeading, unifiedRevealText, unifiedScopeFor, unifiedScopeLive } from '@amadeus/unified/lifecycle'
import { findHeadingIndex, isMediaPath, parseBlockSubpath } from '@amadeus-shared/pdfLink'
import { askString } from '@amadeus/components/askString'
import { askNewDrawing } from '@amadeus/components/askNewDrawing'
import { BLANK_SCENE_JSON, blankDrawing, isDrawingPath } from '@amadeus-shared/excalidraw/format'
import { DEFAULT_BOARD, writeBoard } from '@amadeus-shared/excalidraw/board'
import { isDashboardPath } from '@amadeus-shared/dashboard'
import { isNotebookPath, notebookOfPage } from '@amadeus-shared/notebook'
import { convertBoard, createNotebookFiles, useNotebooks } from '@amadeus/store/notebookStore'
import { askNewNotebook } from '@amadeus/components/askNewNotebook'
import { revealRightView } from './views/revealRight'
import { COMPILER_VERSION, PAGE_SCHEMA, compile, generatePageId, type PageManifest } from '@amadeus-shared/compiler'
import { matchFileType } from '@amadeus/plugins/pluginStore'
import { openCalendarSourceVia } from '@amadeus/plugins/calendarSourceOpener'
import { isOverridableBuiltinType } from '@amadeus-shared/builtinTypes'
import { extHit } from './viewFileMatch'
import { act, actThrottled } from './activity/log'
import { track } from './achievements/store'
import { openLocalHtml } from './builtins'
import { registerMessages, translate } from './i18n'
import { isCoarsePointer } from './touch'
import { isDelegatedAdmin } from './services/delegatedAdmin'
import { currentPlatform } from './services/platform'
import { countTelemetry } from './telemetrySend'

// 本文件自己的文案(命名空间 `amnav.*`,勿与 i18n.tsx 的 `amadeus.*` 基础词条混用)。
registerMessages({
  'amnav.dashboardCreateFailedRenamed': {
    zh: '新建仪表盘失败：文件名被占用，系统改成了「{name}」（后缀已破）。请换个名字重试。',
    en: 'Could not create the dashboard: that name is taken, so it was saved as “{name}” and the suffix is no longer valid. Try a different name.',
  },
  'amnav.dashboardCreateFailed': {
    zh: '新建仪表盘失败：{msg}',
    en: 'Could not create the dashboard: {msg}',
  },
  'amnav.drawingRenamedSuffixBroken': {
    zh: '已存在同名文件，新建的白板被改名成「{name}」，后缀已破坏。请重命名为 .excalidraw.md 后再打开。',
    en: 'A file with that name already exists, so the new whiteboard was saved as “{name}” and its suffix is broken. Rename it to .excalidraw.md before opening it.',
  },
  'amnav.toNotebook.unsaved': {
    zh: '这块白板还有没存好的笔迹，没有转。等它存好再试。',
    en: 'This whiteboard still has unsaved ink, so it was not turned into a notebook. Try again once it is saved.',
  },
  'amnav.toNotebook.unreadable': {
    zh: '读不出这块白板，没有转。',
    en: 'This whiteboard cannot be read, so it was not turned into a notebook.',
  },
  'amnav.toNotebook.failed': {
    zh: '没有转成：笔记本写不下去。原来的白板没有动。',
    en: 'The notebook could not be written. The whiteboard is unchanged.',
  },
  'amnav.notebookCreateFailed': {
    zh: '新建笔记本失败，没有留下文件。请再试一次。',
    en: 'Could not create the notebook. No files were left behind. Try again.',
  },
  'amnav.drawingCreateFailed': {
    zh: '新建白板失败：{msg}',
    en: 'Could not create the whiteboard: {msg}',
  },
})

interface PanelLike { id: string; params?: Record<string, unknown> }

/** 打开的落点:newTab = 新标签页;split = 开在旁边那半屏(主区只有一半时向右分出一半),已经开着就只激活。
 *  编辑器里点文件类双链默认走 split(图片不算,见 openFile);单列壳(手机)没有分屏,照旧就地打开。 */
export interface OpenWhere { newTab?: boolean; split?: boolean }
const viewOpts = (o?: OpenWhere): OpenWhere | undefined => (o?.newTab ? { newTab: true } : o?.split ? { split: true } : undefined)

/** focus:'body' = 打开后把焦点给正文(评审 G4-06:从快速查找 / 日记进入**已有**笔记后直接打字;
 *  Obsidian 同)。新建流不传它 —— 新建聚焦标题(requestTitleFocus)才是对的。粗指针不做:手机上点开一篇就弹软键盘。 */
export async function openNote(path: string, opts?: OpenWhere & { reuseKey?: string; activate?: boolean; focus?: 'body' }): Promise<void> {
  await openNoteInner(path, opts)
  if (opts?.focus !== 'body' || opts.activate === false || isCoarsePointer()) return
  // 未命名笔记先落标题(已挂着的实例路径没变、挂载 effect 不重跑,所以这里显式要一次);没有标题可聚焦(画布满铺等)才回正文。
  if (UNTITLED_RE.test((path.split('/').pop() ?? '').replace(/\.md$/i, '')) && await focusTitleWhenReady(path)) return
  await focusBodyWhenReady(path)
}

/** Select an ordinary note without navigating to files handled by another view. */
export async function pickNote(title: string, onPick: (path: string) => void): Promise<void> {
  const { useQuickFind } = await import('./quickFind')
  if (isDelegatedAdmin()) return
  useQuickFind.getState().openPicker({
    title,
    accept: (kind, path) => kind === 'note' && fileViewRef(path)?.type === 'amadeus-editor',
    onPick,
  })
}

async function focusTitleWhenReady(path: string): Promise<boolean> {
  for (let tries = 0; tries < 12; tries++) {
    const r = unifiedFocusTitle(path)
    if (r != null) return r
    await new Promise((res) => setTimeout(res, 150))
  }
  return false
}

/** openNote(focus:'body')的后半段:实例挂上、编辑器建好之后把焦点给正文。节拍同 revealHeadingWhenReady;
 *  v3 笔记 / 非笔记文件没有 unified 实例,重试几拍后自然放弃。 */
async function focusBodyWhenReady(path: string): Promise<void> {
  for (let tries = 0; tries < 12; tries++) {
    if (unifiedFocusBody(path)) return
    await new Promise((r) => setTimeout(r, 150))
  }
}

async function openNoteInner(path: string, opts?: OpenWhere & { reuseKey?: string; activate?: boolean }): Promise<void> {
  // 画板文件绝不进笔记编辑器(compiler 会把插件载荷改写成块 = 在 Obsidian 那边毁档)→ 一律改道白板视图。
  if (isDrawingPath(path)) {
    openDrawing(path, viewOpts(opts))
    return
  }
  // 笔记本的目录(.notebook.md)是一篇合法笔记,掉进编辑器也不会坏文件;打开它 = 接着写上次那一页。
  if (isNotebookPath(path)) {
    openNotebook(path, viewOpts(opts))
    return
  }
  // 仪表盘改道网格视图。它**是**一份合法笔记(掉进编辑器也不会坏文件,布局键走 fmExtra 原样保留),
  // 所以这里只是「打开对的那个视图」,不是毁档防线。
  if (isDashboardPath(path)) {
    openDashboard(path, viewOpts(opts))
    return
  }
  // 插件声明的文件类型同理:磁盘是 .md 但绝不进笔记编辑器 → 改道其专属文件类型视图。
  if (matchFileType(path)) {
    openFile(path, viewOpts(opts))
    return
  }
  // 共享列表、深链按路径开,可能是单独分享的多维表;进笔记编辑器会被当成 .md 存坏
  if (/\.db$/i.test(path)) {
    openDb(path, viewOpts(opts))
    return
  }
  countTelemetry('openNote') // 匿名遥测只数「开了哪类文件」,路径不报;改道白板 / 仪表盘 / 插件文件的由它们自己数
  actThrottled('view.open', { f: path }, `view.open|${path}`)
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const editors = api?.panels.filter((p) => p.params?.__type === 'amadeus-editor') ?? []
  // Space 声明的文档伴随栏:插件只给稳定 reuseKey 与 notePath,宿主负责找到真 Amadeus leaf 并原地换文档。
  // activate:false 是联动的关键 —— 点视频/收藏条目时文档跟着换,焦点仍留在刚操作的来源面板。
  if (opts?.reuseKey) {
    const keyed = editors.find((p) => p.params?.reuseKey === opts.reuseKey)
    if (keyed) {
      ws.leafById(keyed.id)?.setParams({ notePath: path, reuseKey: opts.reuseKey })
      if (opts.activate !== false) {
        ws.activateLeaf(keyed.id)
        await waitForActive(path)
      }
      return
    }
    // 配方被用户改掉 / 老保存布局里没有伴随栏:另开原生编辑器而不是把当前插件 leaf 顶掉。
    // 若调用方要求后台联动,创建后恢复先前焦点;新 leaf 仍会按 notePath 自行加载。
    const before = ws.getActiveLeaf()
    ws.openView('amadeus-editor', { notePath: path, reuseKey: opts.reuseKey }, 'main', { newTab: true })
    if (opts.activate === false && before) ws.activateLeaf(before.id)
    else await waitForActive(path)
    return
  }
  // 同一篇开在几个标签里(评审 G1-02):落到当前活动的那个,其次最近用过的(实例自报)、再其次各组的前台标签 ——
  // 此前恒取第一个,于是「打开已开着的笔记」总把人拽回最早那个标签,跳转 / 大纲随后也作用在它身上。
  const hits = editors.filter((p) => p.params?.notePath === path)
  const activeId = ws.api ? activeMainPanel(ws.api)?.id : undefined
  const recentScope = hits.length > 1 ? unifiedScopeFor(path) : null
  const hit = hits.find((p) => p.id === activeId)
    ?? hits.find((p) => p.id === recentScope)
    ?? hits.find((p) => ws.mainTabs?.some((t) => t.id === p.id && t.front))
    ?? hits[0]
  // ⚠️ newTab 要**先于**「已开着就激活」判定:⌘/Ctrl 点击的语义是「再开一个标签」,
  //    目标恰好已经开着时如果只是切过去,用户按了修饰键却什么新东西都没得到(Codex 评审实证)。
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id) // 激活触发该 leaf 的 activate 效果异步加载
    await waitForActive(path)
    return
  }
  // mainOpensBeside:悬停预览里点的 / 从列表拖出来的(见引擎 openBeside.ts)—— 交给 openView 开在当前标签旁边,
  // 不能落到下面「装进当前编辑器」那条:那是就地换掉用户正看着的那篇。
  if (opts?.newTab || opts?.split || editors.length === 0 || mainOpensBeside()) {
    // newTab(⌘点击)显式新开;split(双链右键「在分屏中打开」)开到旁边那半屏;「一个编辑器都没有」走 openView 默认的就地导航(当前 tab 变编辑器)。
    ws.openView('amadeus-editor', { notePath: path }, 'main', viewOpts(opts))
    await waitForActive(path)
    return
  }
  // 焦点在非编辑器主 leaf(空白新标签等)→ 先把它就地切成编辑器,笔记才落进「聚焦的 tab」而非旧编辑器。
  // 就地切换时**带上 notePath 即可**:新面板挂载后会自己把它装进自己那份 store(分屏后每个面板一份)。
  // ⚠️ 这里不能再用 usePageStore.getState().loadPage() —— 那解析到「当前活动面板」,而 navigateLeaf
  // 之后 React 还没提交、活动面板仍是旧的,笔记会落到隔壁那半屏去。要装就对着目标面板的 store 装。
  const focused = ws.api ? activeMainPanel(ws.api) : null
  if (focused && ((focused.params ?? {}) as { __type?: string }).__type !== 'amadeus-editor') {
    ws.navigateLeaf(focused.id, 'amadeus-editor', { notePath: path })
    await waitForActive(path)
    return
  }
  // 装进哪个面板,「当前这篇」(门面活动作用域)就指向哪个面板。这条分支不激活面板(焦点留在左栏树),
  // effect ② 只在面板被激活时认领 —— 编辑器从没拿过焦点时门面还挂在启动那份 'main' 上:树高亮 / 状态栏 /
  // 大纲 / 插件 getActivePage 全读启动那篇,v3 导航历史漏记,waitForActive 空等到超时(09-22)。
  if (focused) setActivePageScope(focused.id)
  const store = pageStoreFor(focused?.id ?? activePageScope()).getState()
  // A Web editor already reads the source when its path changes. Let that read own progress,
  // retry and cancellation. Keep the block editor's save and load ordering when it owns a page.
  const leaf = focused && currentPlatform() === 'web' && vaultKindOf(store) === 'online'
    && !store.activePage && !store.pendingPage ? ws.leafById(focused.id) : null
  if (leaf) leaf.setParams({ ...leaf.params, notePath: path })
  else await store.loadPage(path)
  await waitForActive(path)
}

/** 打开笔记并滚到标题(聊天里的 `[[笔记#标题]]` 引用条)。匹配规则(含嵌套链的祖先校验)
 *  见 shared 的 findHeadingIndex;找不到就只开笔记不动(与大纲跳转同语义:宁可不动,
 *  不静默跳到别的标题)。就绪竞态:openNote 等到实例挂上,但 doc 可能还空着
 *  (unifiedHeadings 给空)—— 重试几拍再放弃。v3 渲染的笔记没有 unified 实例,同样自然放弃。 */
export async function openNoteAtHeading(path: string, heading: string, opts?: OpenWhere): Promise<void> {
  await openNote(path, opts)
  await revealHeadingWhenReady(path, heading)
}

/** openNoteAtHeading 的后半段(「已经在打开了,等实例挂上再滚到标题」),单独导出给不走 openNote 门面的
 *  打开路径复用 —— 编辑器里点 `[[笔记#标题]]` / `[[#标题]]`(pageStore.openWikiLink,评审 L-05)。
 *  重试节拍、600ms 补跳、「找不到就不动」全部与聊天引用条同一份,别在调用方另写一套。 */
export async function revealHeadingWhenReady(path: string, heading: string, scope?: string): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    const hs = unifiedHeadings(path, scope)
    if (hs && hs.length) {
      const hit = findHeadingIndex(hs, heading)
      if (hit >= 0) {
        unifiedRevealHeading(path, hit, hs[hit].text, false, scope)
        // 补一跳(600ms 后):当年「立即 reveal 不滚、600ms 后正常」的真因不是布局未稳,而是 reveal 先
        // dispatch scrollIntoView 再 focus —— PM 只在 DOM 选区已在编辑器里时才滚(C-03 已改为先 focus、
        // 显式贴顶滚动,首跳即生效)。补跳留着兜真正的晚到布局:目标上方的嵌入 / 图片异步撑高会把落点
        // 顶下去。reveal 幂等,落点没漂时第二跳视觉上是 no-op。e2e:filecite F7 钉这条。
        // 落点提醒动画只挂在**补跳**这一次:首跳之后落点还可能被晚到布局顶走,那时闪也闪在别处;
        // 两次都闪则是「闪到一半重来」的抖动。代价是反馈晚 600ms,换来必定闪在用户眼前。
        setTimeout(() => unifiedRevealHeading(path, hit, hs[hit].text, true, scope), 600)
      }
      return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

/** 打开笔记并滚到 Obsidian 块锚 `^abc`(聊天里的 `[[笔记#^abc]]` 引用条)。
 *  语义与 openNoteAtHeading 一字不差(含 600ms 补跳与「找不到就只开笔记不动」),只是定位判据
 *  从「标题文本」换成「块尾部的 `^id` 字面量」。
 *  ⚠️ 只在 v4 渲染的笔记上有效 —— `^id` 是外来格式,来源只有从 Obsidian 导入的素文件,
 *     而素文件恒走 UnifiedPage;v3 老笔记按构造不可能带 `^id`,unifiedRevealBlock 返 false 后
 *     自然停在「只开了笔记」,与本轮之前的行为一致。 */
export async function openNoteAtBlock(path: string, blockId: string, opts?: OpenWhere): Promise<void> {
  await openNote(path, opts)
  await revealBlockWhenReady(path, blockId)
}

export async function revealNoteSubpath(path: string, subpath: string, scope?: string): Promise<void> {
  await waitForActive(path, 3000, scope)
  const block = parseBlockSubpath(subpath)
  if (block) await revealBlockWhenReady(path, block, scope)
  else if (!subpath.startsWith('^')) await revealHeadingWhenReady(path, subpath, scope)
}

/** openNoteAtBlock 的后半段,复用口径同 revealHeadingWhenReady(编辑器里点 `[[笔记#^块]]`,评审 L-05)。 */
export async function revealBlockWhenReady(path: string, blockId: string, scope?: string): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    // 一次调用同时回答「实例挂上了吗」与「这篇里有没有这个块」—— 两种 false 都该再等一拍
    // (编辑器刚挂载时 doc 常常还是空的,与 openNoteAtHeading 轮询 headings 同一个理由)。
    if (unifiedRevealBlock(path, blockId, false, scope)) {
      // 补跳同标题锚:兜目标上方晚到的布局(嵌入 / 图片异步撑高);首跳本身已即时生效(C-03)。
      // 落点提醒动画只挂在补跳这一次(首跳之后落点还可能漂)。
      setTimeout(() => unifiedRevealBlock(path, blockId, true, scope), 600)
      return
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

/** 全智库搜索 / 标签面板点命中之后的定位(评审 G4-01):笔记已经在打开了,等 v4 实例挂上再把第一处命中
 *  亮出来(命中在会话折叠里先展开)。节拍与补跳同 revealHeadingWhenReady;v3 笔记没有 unified 实例,
 *  重试几拍后自然放弃(v3 那条定位在调用方,按 data-block-id 找)。needles 依次尝试:整串优先,切词兜底。 */
export async function revealTextWhenReady(path: string, needles: string[], opts?: { tag?: boolean }): Promise<boolean> {
  for (let tries = 0; tries < 5; tries++) {
    if (unifiedRevealText(path, needles, opts)) {
      setTimeout(() => unifiedRevealText(path, needles, { ...opts, flash: true }), 600)
      return true
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

/** `tag:` 搜索点到一行:先按这行的文字找(nth = 它前面有几条逐字相同的行),找不到(行里有链接,摘录和正文对不上)
 *  退到这行实际命中的标签第 tagNth 处。两个找法在同一拍试,文字对不上时不用白等完重试。v3 同 revealTextWhenReady。 */
export async function revealLineWhenReady(path: string, line: { text: string; nth: number; tag: string | null; tagNth: number }): Promise<boolean> {
  const attempt = (flash?: boolean): boolean =>
    unifiedRevealText(path, [line.text], { nth: line.nth, flash }) ||
    (!!line.tag && unifiedRevealText(path, [`#${line.tag}`], { tag: true, nth: line.tagNth, flash }))
  for (let tries = 0; tries < 5; tries++) {
    if (attempt()) {
      setTimeout(() => attempt(true), 600)
      return true
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

/** 打开独立 .db 数据库视图:已有认领该文件的 tab → 激活;否则主区打开(语义同 openNote 的简版)。 */
export function openDb(dbPath: string, opts?: OpenWhere): void {
  actThrottled('view.open', { f: dbPath }, `view.open|${dbPath}`)
  countTelemetry('openDatabase')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-db' && p.params?.dbPath === dbPath)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    return
  }
  ws.openView('amadeus-db', { dbPath }, 'main', viewOpts(opts))
}

/** 打开多维表并停在一个视图上:view = 存好的视图(选择符),draft = 没存的条件(只在那个标签里有效,见 DatabaseEmbed 的 draftView);
 *  row = 顺手打开那条记录。已经有停在同一处的标签就激活它;别的标签不动 —— 不替用户把正开着的表换到别的视图。 */
export function openDbAt(dbPath: string, at: { view?: string; draft?: object; row?: string; table?: string }, opts?: OpenWhere): void {
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const draft = at.draft // 空对象也算:没有条件的「这次查的」不等于表里带筛选的第一个视图
  const same = (p: PanelLike): boolean => p.params?.__type === 'amadeus-db' && p.params?.dbPath === dbPath && (!p.params?.requiredTable || p.params.requiredTable === at.table) &&
    (p.params?.view ?? undefined) === (draft ? undefined : at.view) && JSON.stringify(p.params?.draft ?? null) === JSON.stringify(draft ?? null)
  const hit = at.row || opts?.newTab ? undefined : api?.panels.find(same)
  if (hit) { ws.activateLeaf(hit.id); return }
  actThrottled('view.open', { f: dbPath }, `view.open|${dbPath}`)
  countTelemetry('openDatabase')
  ws.openView('amadeus-db', { dbPath, ...(draft ? { draft } : at.view ? { view: at.view } : {}), ...(at.row ? { row: at.row } : {}), ...(at.table ? { requiredTable: at.table } : {}) }, 'main', viewOpts(opts))
}

/** 打开内置 PDF 阅读器(只读):已有认领该文件的 tab → 激活(带页号则广播跳页);否则主区打开。page = 1-based。 */
export function openPdf(pdfPath: string, page?: number, opts?: OpenWhere & { quote?: string }): void {
  actThrottled('view.open', { f: pdfPath }, `view.open|${pdfPath}`)
  countTelemetry('openPdf')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-pdf' && p.params?.pdfPath === pdfPath)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    // 已开着 → 广播跳页(PdfAnnotator 听 amadeus:pdf-goto,避免 navigateLeaf remount 重下 PDF)。
    if (page && page >= 1) window.dispatchEvent(new CustomEvent('amadeus:pdf-goto', { detail: { pdfPath, page, q: opts?.quote } }))
    return
  }
  const params: Record<string, unknown> = { pdfPath }
  if (page) params.page = page
  if (opts?.quote) params.q = opts.quote
  ws.openView('amadeus-pdf', params, 'main', viewOpts(opts))
}

/** 打开独立图片视图:已有认领该文件的 tab → 激活;否则主区打开(语义同 openPdf 的简版,无批注)。 */
export function openImage(imagePath: string, opts?: { newTab?: boolean }): void {
  actThrottled('view.open', { f: imagePath }, `view.open|${imagePath}`)
  countTelemetry('openOther')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-image' && p.params?.imagePath === imagePath)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    return
  }
  ws.openView('amadeus-image', { imagePath }, 'main', viewOpts(opts))
}

/** 打开独立音视频视图并停在 `loc.at` 秒:已有认领该文件的 tab → 激活 + 广播 `amadeus:media-goto`
 *  就地跳(**绝不 navigateLeaf**:那会 remount 播放器 = 整段视频重新起流);否则主区新开。
 *  ⚠️ 只吃 **vault 相对路径** —— 载体是 `amadeus-asset://`,它只有 `v/<vaultRel>` 一个面。
 *  库外绝对路径的媒体请走 wsFileNav.openWsFile(见 ChatWikiLink 的 openMediaCitation 注释)。 */
export function openMedia(vaultRel: string, loc?: { at: number; to?: number }, opts?: OpenWhere): void {
  actThrottled('view.open', { f: vaultRel }, `view.open|${vaultRel}`)
  countTelemetry('openOther')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-media' && p.params?.path === vaultRel)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    if (loc) {
      // 同步派发 + handled 回执(与 pageStore.openWikiLink 同一条通路);这里不看回执 ——
      // 视图刚被激活,里面的 MediaPlayer 必然在场,没人接也只是「没跳」,不该再回落开第二个。
      window.dispatchEvent(new CustomEvent('amadeus:media-goto', { detail: { path: vaultRel, at: loc.at, to: loc.to, handled: false } }))
    }
    // 不带 loc 地激活一个**已开着**的播放器 = 普通打开:两份状态都得清 ——
    //  · params 里的锚(冷挂载真源:不清的话下一次重挂又按上一条引用起播、在旧终点暂停);
    //  · 已挂载播放器里的活体 gotoTo(发一条 `clear` 的 media-goto,它只清暂停点、不动播放位置)。
    // ⚠️ 这条路**够得着**:聊天里的媒体引用条锚点解不开时 loc 就是 null(见 openMediaCitation),
    //    Desk 关着就走到这儿 —— 早先注释写「今天没有这种调用方」是错的(Codex 四审反证)。
    else {
      ws.leafById?.(hit.id)?.setParams({ at: undefined, to: undefined })
      window.dispatchEvent(new CustomEvent('amadeus:media-goto', { detail: { path: vaultRel, clear: true, handled: false } }))
    }
    return
  }
  const params: Record<string, unknown> = { path: vaultRel }
  if (loc) { params.at = loc.at; if (loc.to) params.to = loc.to }
  ws.openView('amadeus-media', params, 'main', viewOpts(opts))
}

/** 打开笔记本视图(.notebook.md):已有认领该文件的 tab → 激活;否则主区打开。停在上次看的那一页;要停在别的页先 `goTo`。 */
export function openNotebook(notebookPath: string, opts?: OpenWhere): void {
  actThrottled('view.open', { f: notebookPath }, `view.open|${notebookPath}`)
  countTelemetry('openBoard')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-notebook' && p.params?.notebookPath === notebookPath)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    return
  }
  ws.openView('amadeus-notebook', { notebookPath }, 'main', viewOpts(opts))
}

/** 这份白板是不是某本笔记本的一页(目录文件还在才算;目录没了,页就是普通白板)。 */
function homeOfPage(path: string): { notebook: string; file: string } | null {
  const home = notebookOfPage(path)
  return home && usePageStore.getState().pages.some((p) => p.replace(/\\/g, '/') === home.notebook) ? home : null
}

/** 打开笔记本的一页。目录里没排它(「没排进来」的那些)→ 当普通白板打开,不然人会停在另一页上还不知道为什么。 */
async function openNotebookPage(home: { notebook: string; file: string }, path: string, opts?: OpenWhere): Promise<void> {
  await useNotebooks.getState().load(home.notebook)
  if (!useNotebooks.getState().books[home.notebook]?.pages.includes(home.file)) { showDrawing(path, opts); return }
  useNotebooks.getState().goTo(home.notebook, home.file)
  openNotebook(home.notebook, opts)
}

/** 打开独立白板视图(.excalidraw.md 画布,兼容 Obsidian Excalidraw 插件):已有认领该文件的 tab → 激活;否则主区打开。
 *  笔记本里的一页打开它所在的本子,停在这一页。 */
export function openDrawing(drawingPath: string, opts?: OpenWhere): void {
  const home = homeOfPage(drawingPath)
  if (home) { void openNotebookPage(home, drawingPath, opts); return }
  showDrawing(drawingPath, opts)
}

function showDrawing(drawingPath: string, opts?: OpenWhere): void {
  actThrottled('view.open', { f: drawingPath }, `view.open|${drawingPath}`)
  countTelemetry('openBoard')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-drawing' && p.params?.drawingPath === drawingPath)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    return
  }
  ws.openView('amadeus-drawing', { drawingPath }, 'main', viewOpts(opts))
}

/** 打开仪表盘视图(.dashboard.md,P3a 起一律画布版 'dashboard';旧网格 view 只为布局恢复保留,
 *  不再从这里开)。已有认领该文件的 tab → 激活;否则主区打开。
 *  `unlocked` 只在「刚建好」时给 —— 新建完直接能摆,不必先点一下解锁。 */
export function openDashboard(dashPath: string, opts?: OpenWhere & { unlocked?: boolean }): void {
  actThrottled('view.open', { f: dashPath }, `view.open|${dashPath}`)
  countTelemetry('openDashboard')
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => (p.params?.__type === 'dashboard' || p.params?.__type === 'amadeus-dashboard') && p.params?.dashPath === dashPath)
  if (hit && !opts?.newTab) {
    ws.activateLeaf(hit.id)
    return
  }
  ws.openView('dashboard', opts?.unlocked ? { dashPath, locked: false } : { dashPath }, 'main', viewOpts(opts))
}

/** 新建仪表盘(.dashboard.md),建成即打开(解锁态)。返回 vault 相对路径(取消/失败 null)。
 *  同 createDrawing:出生即命名 + 先挡重名 —— saveAttachment 撞名把 -N 插在最后一个扩展名前,
 *  `x.dashboard.md` 会变成 `x.dashboard-1.md`,复合后缀一破就掉出仪表盘判定、混回普通笔记。 */
export async function createDashboard(parent: string): Promise<string | null> {
  const dir = parent.replace(/\\/g, '/').replace(/\/+$/, '')
  const name = (await askString(
    dir ? translate('amadeus.new.dashboardIn', { folder: dir.split('/').pop() }) : translate('amadeus.new.dashboard'),
    translate('amadeus.default.dashboard'),
  ))
    ?.trim().replace(/[\\/]/g, '').replace(/\.dashboard(\.md)?$/i, '')
  if (!name) return null
  const rel = dir ? `${dir}/${name}.dashboard.md` : `${name}.dashboard.md`
  const ps = usePageStore.getState()
  if ([...ps.files, ...ps.pages].some((f) => f.replace(/\\/g, '/') === rel)) {
    window.alert(translate('amadeus.exists', { name: `${name}.dashboard.md` }))
    return null
  }
  try {
    const bytes = new TextEncoder().encode(blankDashboard(name))
    // ⚠️ 上面的重名预检读的是缓存清单,与写入不是原子的(并行会话/大小写不敏感文件系统会撞)。
    // 撞名时附件层会把名字改成 `x.dashboard-1.md` —— 复合后缀一破就掉出仪表盘判定,混回普通笔记树。
    // 所以以**返回的真实文件名**为准,后缀不对就说清楚,别拿预算的路径去开视图(Codex 评审)。
    const saved = await amadeus.saveAttachment('', `${name}.dashboard.md`, bytes, { mode: 'vault', folder: dir })
    const actual = dir ? `${dir}/${saved.base}` : saved.base
    if (!isDashboardPath(actual)) {
      window.alert(translate('amnav.dashboardCreateFailedRenamed', { name: saved.base }))
      return null
    }
    act('dashboard.create', { f: actual })
    await usePageStore.getState().refreshStructure()
    openDashboard(actual, { unlocked: true })
    return actual
  } catch (e) {
    window.alert(translate('amnav.dashboardCreateFailed', { msg: e instanceof Error ? e.message : String(e) }))
    return null
  }
}

/** 出厂仪表盘:**空**。不种任何布局键 → 路由缺省即结构化网格(2026-08-27 拍板的默认;
 *  dashboard2: 只属于老的自由摆位文件),空态自带「今日/工作台」模板起步,比预置卡片更好上手。
 *  ⚠️ 曾经在这里种 dashboard2: 出厂键 —— 每个新建仪表盘都被路由进画布版,与拍板相反(08-28 修)。 */
function blankDashboard(title: string): string {
  const now = new Date().toISOString()
  const manifest: PageManifest = {
    schema: PAGE_SCHEMA,
    id: generatePageId(),
    title,
    createdAt: now,
    updatedAt: now,
    compiler: { version: COMPILER_VERSION },
    root: { type: 'stack', children: [] },
    blocks: {},
    fmExtra: '',
  }
  return compile(manifest, {})
}

/** openFile 会不会把这份文件开成主区里的一个标签(= 认得「新标签页 / 开在旁边」)。本地 .html(内置浏览器不认落点)、
 *  没人认领的类型(交系统默认程序)不算 —— 双链右键菜单据此决定给不给那两项。次序照 openFile。 */
export function opensAsTab(path: string): boolean {
  if (isDrawingPath(path) || isNotebookPath(path) || isDashboardPath(path)) return true
  if (!(isOverridableBuiltinType(path) && matchFileType(path)) && ['amadeus-db', 'amadeus-pdf', 'amadeus-image'].some((t) => extHit(path, t))) return true
  return isMediaPath(path) || (!/\.html?$/i.test(path) && !!matchFileType(path))
}

/** 这份库内文件「打开」会开成哪个主区视图({type, params}),只算不开 —— Desk ⋯ 的「向右 / 向下拆分」「在新窗口中打开」
 *  要先知道开成什么,才能拆到指定的组、交给新窗口重建(11-23 Desk 标签栏互通方案)。
 *  ⚠️ 次序 = openNote 与 openFile 的分派次序(白板、笔记本、仪表盘、未被插件接管的内置类型、音视频、插件文件类型、笔记)。
 *  改那两处时这里同改:插件文件类型或 .db 开进笔记编辑器 = 毁档。仪器 amadeusNav.fileViewRef.test.ts。
 *  开不成主区标签的(本地 .html 交内置浏览器、没人认领的交系统默认程序)回 null。 */
export function fileViewRef(path: string): { type: string; params: Record<string, unknown> } | null {
  if (isDrawingPath(path)) {
    const home = homeOfPage(path)
    return home ? { type: 'amadeus-notebook', params: { notebookPath: home.notebook, page: home.file } } : { type: 'amadeus-drawing', params: { drawingPath: path } }
  }
  if (isNotebookPath(path)) return { type: 'amadeus-notebook', params: { notebookPath: path } }
  if (isDashboardPath(path)) return { type: 'dashboard', params: { dashPath: path } }
  if (!(isOverridableBuiltinType(path) && matchFileType(path))) {
    if (extHit(path, 'amadeus-db')) return { type: 'amadeus-db', params: { dbPath: path } }
    if (extHit(path, 'amadeus-pdf')) return { type: 'amadeus-pdf', params: { pdfPath: path } }
    if (extHit(path, 'amadeus-image')) return { type: 'amadeus-image', params: { imagePath: path } }
  }
  if (isMediaPath(path)) return { type: 'amadeus-media', params: { path } }
  if (/\.html?$/i.test(path)) return null
  if (matchFileType(path)) return { type: 'amadeus-plugin-file', params: { filePath: path } }
  if (/\.md$/i.test(path)) return { type: 'amadeus-editor', params: { notePath: path } }
  return null
}

/** 打开一个「插件文件类型」文件到通用 amadeus-plugin-file 视图:已有认领该文件的 tab
 *  → 激活;否则主区打开。新建后打开时该文件可能还没进结构 → 先刷新树再开。非插件文件类型回落系统默认程序。
 *  page / quote = 带落点的打开(笔记里的 `[[x.pdf#page=3]]`、聊天引用;目前只有 PDF 有落点):跟着「默认打开方式」
 *  走到底 —— 内置阅读器照旧跳页,接管了 PDF 的插件视图经 `file.onGoto` 收到同一个落点。「打开这份 PDF」的入口
 *  一律走这里,别直调 openPdf(那是「用内置阅读器打开」):直调的两回都让装了插件的人落进内置阅读器。 */
export function openFile(path: string, opts?: OpenWhere & { page?: number; quote?: string }): void {
  // 内置文件类型先接管:插件的 ctx.app.openFile('x.excalidraw.md') 也落在这里,而 matchFileType 已经
  // 拒绝内置后缀(内置优先),不特判的话它会掉到下面的「非插件文件类型 → 交给系统默认程序」。
  if (isDrawingPath(path)) { openDrawing(path, opts); return }
  if (isNotebookPath(path)) { openNotebook(path, opts); return }
  if (isDashboardPath(path)) { openDashboard(path, opts); return }
  // 单后缀分派查声明单源表(viewFileMatch;复合后缀在上面两行走 shared 判定函数=毁档防线,次序不动)。
  // 可覆盖的内置类型(目前只有 .pdf)被启用的插件以 override 认领了 → 不走内置分派,落到下面的插件文件视图。
  if (!(isOverridableBuiltinType(path) && matchFileType(path))) {
    if (extHit(path, 'amadeus-db')) { openDb(path, opts); return }
    if (extHit(path, 'amadeus-pdf')) { openPdf(path, opts?.page, opts); return }
    if (extHit(path, 'amadeus-image')) { openImage(path, { newTab: opts?.newTab }); return } // 图片不分屏
  }
  if (isMediaPath(path)) { openMedia(path, undefined, opts); return }
  // 本地库里的 .html → 内置浏览器(云端库没有本机路径 / 内置浏览器关着 → 照旧交系统默认程序)。
  if (/\.html?$/i.test(path)) {
    const ps0 = usePageStore.getState()
    const root = vaultKindOf(ps0) === 'local' ? ps0.vaultRoot : null
    if (root && openLocalHtml(`${root.replace(/\/+$/, '')}/${path.replace(/\\/g, '/').replace(/^\/+/, '')}`)) { countTelemetry('openOther'); return }
  }
  if (!matchFileType(path)) {
    countTelemetry('openOther')
    void amadeus.openVaultFile(path).catch(() => {})
    return
  }
  countTelemetry('openPluginFile')
  const ps = usePageStore.getState()
  const norm = path.replace(/\\/g, '/')
  const known =
    ps.files.some((f) => f.replace(/\\/g, '/') === norm) || ps.pages.some((p) => p.replace(/\\/g, '/') === norm)
  const go = (): void => {
    actThrottled('view.open', { f: path }, `view.open|${path}`)
    const ws = useWorkspace.getState()
    const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
    const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-plugin-file' && p.params?.filePath === path)
    // 落点同内置阅读器的走法:冷挂载放进视图参数,已开着的标签不重挂、广播 amadeus:pdf-goto(同一个事件,
    // AmadeusPluginFileView 把两路合成 file.onGoto 交给插件)。
    const loc = opts?.page ? { page: opts.page, ...(opts.quote ? { q: opts.quote } : {}) } : null
    if (hit && !opts?.newTab) {
      ws.activateLeaf(hit.id)
      if (loc) window.dispatchEvent(new CustomEvent('amadeus:pdf-goto', { detail: { pdfPath: path, ...loc } }))
      return
    }
    ws.openView('amadeus-plugin-file', { filePath: path, ...loc }, 'main', viewOpts(opts))
  }
  // 先跳转后加载:面板立即开(视图按 filePath 自行拉内容),树刷新在后台补 ——
  // 弱网下不再让 GET /tree 挡住跳转(此前「文件还没进缓存清单」要先等整棵树才开面板)。
  go()
  if (!known) void ps.refreshStructure().catch(() => {})
}

/** 新建白板(.excalidraw.md),建成即打开;返回 vault 相对路径(取消/失败 null)。
 *  同 newBase:出生即命名 + 先挡重名 —— saveAttachment 撞名把 -N 插在最后一个扩展名前,
 *  `x.excalidraw.md` 会变成 `x.excalidraw-1.md`,后缀一破就掉出白板判定、混回笔记树。 */
export async function createDrawing(parent: string): Promise<string | null> {
  const dir = parent.replace(/\\/g, '/').replace(/\/+$/, '')
  const picked = await askNewDrawing(
    dir ? translate('amadeus.new.drawingIn', { folder: dir.split('/').pop() }) : translate('amadeus.new.drawing'),
    translate('amadeus.default.drawing'),
  )
  const name = picked?.name.trim().replace(/[\\/]/g, '').replace(/\.excalidraw(\.md)?$/i, '')
  if (!picked || !name) return null
  const rel = dir ? `${dir}/${name}.excalidraw.md` : `${name}.excalidraw.md`
  if (usePageStore.getState().files.some((f) => f.replace(/\\/g, '/') === rel)) {
    window.alert(translate('amadeus.exists', { name: `${name}.excalidraw.md` }))
    return null
  }
  try {
    const src = writeBoard(blankDrawing(BLANK_SCENE_JSON), { ...DEFAULT_BOARD, paper: picked.paper, landscape: picked.landscape })
    const bytes = new TextEncoder().encode(src)
    // 上面的重名预检不是原子的:预检到落盘之间别人可能刚建了同名文件,saveAttachment 就会改名。
    // **一律以它返回的 base 为准** —— 拿预检时的 rel 去开,开的是个不存在的路径。
    const saved = await amadeus.saveAttachment('', `${name}.excalidraw.md`, bytes, { mode: 'vault', folder: dir })
    const final = dir ? `${dir}/${saved.base}` : saved.base
    if (!isDrawingPath(final)) {
      // `-N` 插在最后一个扩展名前 → `x.excalidraw-1.md`,后缀一破就掉出白板判定、混回笔记树。
      window.alert(translate('amnav.drawingRenamedSuffixBroken', { name: saved.base }))
      await usePageStore.getState().refreshStructure()
      return null
    }
    track('drawing.create')
    act('drawing.create', { f: final })
    await usePageStore.getState().refreshStructure()
    openDrawing(final)
    return final
  } catch (e) {
    window.alert(translate('amnav.drawingCreateFailed', { msg: e instanceof Error ? e.message : String(e) }))
    return null
  }
}

/** 新建笔记本(.notebook.md + 同名 .fd 里的第一页),建成即打开;返回 vault 相对路径(取消 / 失败 null)。 */
export async function createNotebook(parent: string): Promise<string | null> {
  const dir = parent.replace(/\\/g, '/').replace(/\/+$/, '')
  const picked = await askNewNotebook(
    dir ? translate('amadeus.new.notebookIn', { folder: dir.split('/').pop() }) : translate('amadeus.new.notebook'),
    translate('amadeus.default.notebook'),
  )
  const name = picked?.name.trim().replace(/[\\/]/g, '').replace(/\.notebook(\.md)?$/i, '')
  if (!picked || !name) return null
  const path = `${dir ? `${dir}/` : ''}${name}.notebook.md`
  const made = await createNotebookFiles(path, picked.paper)
  if (made !== 'ok') {
    window.alert(made === 'exists' ? translate('amadeus.exists', { name: `${name}.notebook.md` }) : translate('amnav.notebookCreateFailed'))
    return null
  }
  act('notebook.create', { f: path })
  await usePageStore.getState().refreshStructure()
  openNotebook(path)
  // 新本子第一次打开就看得见「页面」在哪;以后右栏开不开随用户
  if (!inSingleColumnShell()) revealRightView('notebook-pages')
  return path
}

/** 正在转的白板:连点两下不出两本。 */
const converting = new Set<string>()
/** 白板「⋯」里的「转成笔记本」:在旁边新写一本,转完打开。原来的白板不动。 */
export async function boardToNotebook(path: string): Promise<string | null> {
  if (converting.has(path)) return null
  converting.add(path)
  const vault = usePageStore.getState().vaultRoot
  try {
    const made = await convertBoard(path)
    if (usePageStore.getState().vaultRoot !== vault) return null // 换到别的库了:不在那边打开
    if (typeof made === 'string') {
      window.alert(translate(`amnav.toNotebook.${made}`))
      return null
    }
    act('notebook.create', { f: made.path })
    openNotebook(made.path)
    return made.path
  } finally {
    converting.delete(path)
  }
}

/** 打开全文搜索视图(singleton:已开即激活)。 */
export function openSearch(): void {
  const ws = useWorkspace.getState()
  const api = (ws as unknown as { api?: { panels: PanelLike[] } }).api
  const hit = api?.panels.find((p) => p.params?.__type === 'amadeus-search')
  if (hit) {
    ws.activateLeaf(hit.id)
    return
  }
  ws.openView('amadeus-search', {}, 'main')
}

// The mount timeout should not expire while this pane is still reading the target.
const webReads = new Map<string, { path: string }>()
export function trackWebNoteRead(scope: string, path: string): () => void {
  const read = { path }
  webReads.set(scope, read)
  return () => { if (webReads.get(scope) === read) webReads.delete(scope) }
}

/** resolve 时笔记必须真的加载完(调用方靠它定位/高亮块);超时兜底防 leaf 效果没接住。
 *  v3 的就绪信号 = activePage 落到本路径;**v4 永不设 activePage**,就绪信号换成
 *  「该路径上有活着的 unified 实例」(registerUnifiedPipe 是它挂载后才登记的)。
 *  没有这一路时 v4 的每一次跳转都要空等满 3s 超时才继续。 */
const noteReady = (path: string): boolean =>
  usePageStore.getState().activePage === path || hasUnifiedInstance(path)

function waitForActive(path: string, timeoutMs = 3000, scope?: string): Promise<void> {
  // A link can open another instance of a note that is already mounted behind it.
  const ready = (): boolean => scope ? unifiedScopeLive(path, scope) : noteReady(path)
  if (ready()) return Promise.resolve()
  const owner = scope ?? activePageScope()
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(t)
      clearInterval(poll)
      off()
      resolve()
    }
    const timeout = (): void => {
      if (webReads.get(owner)?.path === path) t = setTimeout(timeout, timeoutMs)
      else finish()
    }
    // Unified editors register outside the store, so also check after a quiet mount.
    const check = (): void => { if (ready()) finish() }
    const off = usePageStore.subscribe(check)
    const poll = setInterval(check, 250)
    let t = setTimeout(timeout, timeoutMs)
  })
}

/** 日历 / 待办来源(Muse 起手卡、Muse 建议、主页建议卡;2026-12-19 随用随走第 4 项):先交给日历插件 —— 有锚点、不是 ⌘ / Ctrl 点
 *  = 在链接旁弹那一条的卡;⌘ / Ctrl 点 / 没有锚点 = 整页定位到那一天 / 那一条。插件没登记(旧插件)或认不了 → 照旧切到日历 Space。
 *  只有最后一次点击能退回切 Space:前一次还在等插件时又点了别的,前一次的回落作废(别把人从新弹的卡上拽走)。 */
let calendarSourceClicks = 0
/** 'YYYY-MM-DD' 且这一天真的存在(`2026-02-31` 不算:日历按本地日期换算会落到三月)。 */
const realDay = (v: unknown): string | undefined => {
  const s = typeof v === 'string' ? v.trim() : ''
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return undefined
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? s : undefined
}
export async function openCalendarSource(src: { kind: 'calendar' | 'todo'; label: string; ref?: unknown },
  at?: { anchor?: HTMLElement | null; metaKey?: boolean; ctrlKey?: boolean }): Promise<boolean> {
  const mine = ++calendarSourceClicks
  const date = src.kind === 'calendar' ? realDay(src.ref) : undefined
  const anchor = at?.anchor && !at.metaKey && !at.ctrlKey ? at.anchor : undefined
  const ok = await openCalendarSourceVia({ kind: src.kind, label: typeof src.label === 'string' ? src.label : '', ...(date ? { date } : {}),
    ...(anchor ? { mode: 'peek' as const, anchor } : { mode: 'page' as const }) })
  if (!ok && mine === calendarSourceClicks) setActiveSpace('calendar')
  return ok
}

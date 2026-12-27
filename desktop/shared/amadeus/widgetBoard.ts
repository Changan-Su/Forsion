// 小组件(用户 / Agent 在对话里做的卡)摆进看板:卡片区(`Dashboards/卡片区.dashboard.md`)与仪表盘
// 都是普通 `.dashboard.md`,一张小组件 = 一个块,正文是 ```widget 围栏,只写 id(卡片区再写显示范围)。
// 原件按 id 从引擎读,看板里不拷字节 —— Agent 改原件、记一笔,每处一起变。
//
// 与内置七种卡片(dashboard.ts 的 DASH_WIDGETS)分开解析:那张表是宿主卡片,这里是小组件,不进那张表。
// 纪律同 dashboardRecipe:复用真 compile();读不懂(schema 更新 / 布局坏值 / frontmatter 坏)一律拒,
// 整文件重写发生在编辑之后,坏值当空会把用户布局永久覆盖。
import { compile } from './compiler/compile'
import { parsePageSource } from './compiler/page'
import { bumpNextId, generateColumnId, generatePageId, generateRowId, nextBlockId } from './compiler/names'
import { COMPILER_VERSION, PAGE_SCHEMA, type BlockId, type PageManifest } from './compiler/types'
import { readDash2Layout } from './dashboard'
import { componentKey, isComponentKey, parseComponentKey, paramsJson } from './componentRef'
import { moveCard, readDash3Layout, readDashMode, reconcileGrid, setDash3InFm, orderedIds, clampCell, grid3IsStale, type Dash3Layout } from './dashboard3'

export interface WidgetRef {
  /** Agent 小组件的 `w_…`;插件组件是它的引用键 `pw:…`(componentRef.ts),围栏里写成 component + params 两行。 */
  id: string
  /** 卡片区的显示范围:缺省 = 只在归属者(这个 Agent / 这个项目)的会话里;`all` = 所有会话。 */
  scope?: 'all'
}
export interface BoardWidget { blockId: BlockId; ref: WidgetRef }
export type BoardRead = { ok: true; items: BoardWidget[] } | { ok: false; error: string }
export type BoardEdit = { ok: true; text: string; changed: boolean } | { ok: false; error: string }

const ID_RE = /^w_[A-Za-z0-9_-]{1,64}$/
const REF_RE = /^```widget[ \t]*\r?\n([\s\S]*?)\r?\n?```$/
/** 新放进来的卡:落在板的最后,dash3 的「大」档(12 列参考系 6 × 5)。 */
export const WIDGET_CELL = { w: 6, h: 5 } as const

export function parseWidgetRef(content: string): WidgetRef | null {
  return readRef(content).ref
}

/** ref = 认得的小组件;broken = 看着是插件组件围栏(写了 component:)却读不懂 —— 这种板一律不写,免得在它旁边再摆一张。 */
function readRef(content: string): { ref: WidgetRef | null; broken: boolean } {
  const no = { ref: null, broken: false }
  const m = REF_RE.exec(content.trim())
  // 一块里只能有这一道围栏:中间还有 ``` 就是几道围栏连在一起(正则从第一道开头吞到最后一道结尾)
  if (!m || m[1].includes('```')) return no
  const opts: Record<string, string> = {}
  for (const line of m[1].split('\n')) {
    const kv = /^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line)
    if (kv) opts[kv[1]] = kv[2].trim()
  }
  const scope = opts.scope === 'all' ? { scope: 'all' as const } : {}
  // 老围栏照旧:写了合法的 id: w_… 就是 Agent 小组件,别的字段不看(老版本也是这么读的)
  if (ID_RE.test(opts.id ?? '')) return { ref: { id: opts.id, ...scope }, broken: false }
  // 插件组件:`component: <插件 id>/<组件 id>` + `params: <一行 JSON>`(没有 params 行 = {});身份是规范化后的引用键
  if (opts.component === undefined) return no
  const cm = /^([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{0,47})$/.exec(opts.component)
  let params: unknown = {}
  if ('params' in opts) { try { params = JSON.parse(opts.params) } catch { params = null } }
  const key = cm && params ? componentKey(cm[1], cm[2], params) : null
  return key ? { ref: { id: key, ...scope }, broken: false } : { ref: null, broken: true }
}

/** 这块在主页上是哪张卡:插件组件 → `plugin:<插件 id>/<组件 id>`(参数不论,经典主页的卡 id 同形),Agent 小组件 → `w_…`;
 *  别的(文字、视图卡、读不懂的围栏)= null。系统桌面小组件 / forsion://widget/<id> 落到仪表盘主页时按它找卡。 */
export function homeIdOfBlock(content: string): string | null {
  const ref = parseWidgetRef(content)
  if (!ref) return null
  const c = parseComponentKey(ref.id)
  if (c) return `plugin:${c.pluginId}/${c.widgetId}`
  return ID_RE.test(ref.id) ? ref.id : null
}

export function widgetRefSource(ref: WidgetRef): string {
  const scope = ref.scope === 'all' ? ['scope: all'] : []
  const c = parseComponentKey(ref.id)
  if (c) return ['```widget', `component: ${c.pluginId}/${c.widgetId}`, `params: ${paramsJson(c.params)}`, ...scope, '```'].join('\n')
  return ['```widget', `id: ${ref.id}`, ...scope, '```'].join('\n')
}

/** canvas = 这块板按画布打开(显式 dashLayout,或只排过 dashboard2):不碰 dashboard3,写了路由就会把它切成网格。 */
interface Board { manifest: PageManifest; contents: Record<BlockId, string>; layout: Dash3Layout; canvas: boolean }

function load(raw: string, path: string, now: string): { ok: true; board: Board } | { ok: false; error: string } {
  const page = parsePageSource(path, raw, now)
  if (page.manifest.schemaTooNew) return { ok: false, error: 'board written by a newer format' }
  const lay = readDash3Layout(page.manifest.fmExtra ?? '')
  if (!lay.ok) return { ok: false, error: lay.error }
  const fm = page.manifest.fmExtra ?? ''
  const mode = readDashMode(fm)
  const c2 = readDash2Layout(fm)
  const canvas = mode ? mode === 'canvas' : !Object.keys(lay.layout).length && c2.ok && Object.keys(c2.layout).length > 0
  const contents: Record<BlockId, string> = {}
  for (const [id, b] of Object.entries(page.blocks)) contents[id] = b.content
  return { ok: true, board: { manifest: page.manifest, contents, layout: lay.layout, canvas } }
}

const hasBroken = (b: Board): boolean => Object.keys(b.manifest.blocks).some((id) => readRef(b.contents[id] ?? '').broken)
/** 能写进围栏的 id:Agent 小组件的 w_… 或规范形的插件组件键。 */
const placeable = (id: string): boolean => ID_RE.test(id) || isComponentKey(id)

function widgetsOf(b: Board): BoardWidget[] {
  const ids = Object.keys(b.manifest.blocks)
  const out: BoardWidget[] = []
  for (const blockId of orderedIds(b.layout, ids)) {
    const ref = parseWidgetRef(b.contents[blockId] ?? '')
    if (ref) out.push({ blockId, ref })
  }
  return out
}

/** 板上的小组件,按板上的顺序(dashboard3 的 order;没排过版 = 文档序)。 */
export function readBoardWidgets(raw: string, path: string, now = new Date().toISOString()): BoardRead {
  const l = load(raw, path, now)
  return l.ok ? { ok: true, items: widgetsOf(l.board) } : l
}

function emptyBoard(title: string, now: string): Board {
  return {
    manifest: {
      schema: PAGE_SCHEMA, id: generatePageId(), title, createdAt: now, updatedAt: now,
      compiler: { version: COMPILER_VERSION }, root: { type: 'stack', children: [] }, blocks: {}, fmExtra: '',
    },
    contents: {},
    layout: {},
    canvas: false,
  }
}

/** 读 → 改 → 编译。raw = null 表示文件还不存在(建一块新板,title 是板名)。edit 返回 false = 没变。 */
function editBoard(raw: string | null, path: string, title: string, edit: (b: Board) => boolean): BoardEdit {
  const now = new Date().toISOString()
  let board: Board
  if (raw == null) board = emptyBoard(title, now)
  else {
    const l = load(raw, path, now)
    if (!l.ok) return l
    board = l.board
    // 布局键和块对不上(块 id 整体换过):仪表盘那边冻结不动,这里也不能拿缺省几何整篇写回
    if (!board.canvas && grid3IsStale(board.layout, Object.keys(board.manifest.blocks))) return { ok: false, error: 'board layout does not match its blocks' }
    // 板上有读不懂的插件组件围栏(更新的格式 / 手改坏了):不知道它是不是要摆的这张,不写
    if (hasBroken(board)) return { ok: false, error: 'board has a widget this version cannot read' }
  }
  if (!edit(board)) return { ok: true, text: raw ?? '', changed: false }
  const fmExtra = board.canvas ? board.manifest.fmExtra ?? '' : setDash3InFm(board.manifest.fmExtra ?? '', board.layout)
  if (fmExtra === null) return { ok: false, error: 'frontmatter is not valid YAML' }
  try {
    return { ok: true, text: compile({ ...board.manifest, fmExtra }, board.contents), changed: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export function addWidgetToBoard(raw: string | null, path: string, title: string, ref: WidgetRef): BoardEdit {
  if (!placeable(ref.id)) return { ok: false, error: 'not a widget id' }
  return editBoard(raw, path, title, (b) => {
    if (widgetsOf(b).some((w) => w.ref.id === ref.id)) return false
    const m = b.manifest
    const existing = Object.keys(m.blocks)
    // 没排过版的板先补齐(否则只有新卡有 order,会排到所有老卡前面)
    const base = reconcileGrid(b.layout, existing) ?? b.layout
    const id = nextBlockId(existing, m.nextId)
    const lastRow = m.root.children[m.root.children.length - 1]
    if (lastRow) lastRow.columns[lastRow.columns.length - 1].children.push({ ref: id })
    else m.root.children.push({ type: 'row', id: generateRowId(), columns: [{ id: generateColumnId(), width: 1, children: [{ ref: id }] }] })
    m.blocks[id] = { type: 'markdown' }
    m.nextId = bumpNextId(m.nextId, id)
    b.contents[id] = widgetRefSource(ref)
    b.layout = { ...base, [id]: clampCell({ order: existing.length, ...WIDGET_CELL }) }
    return true
  })
}

export function removeWidgetFromBoard(raw: string, path: string, widgetId: string): BoardEdit {
  return editBoard(raw, path, '', (b) => {
    const hit = widgetsOf(b).filter((w) => w.ref.id === widgetId).map((w) => w.blockId)
    if (!hit.length) return false
    const m = b.manifest
    for (const id of hit) {
      delete m.blocks[id]
      delete b.contents[id]
      delete b.layout[id]
      m.nextId = bumpNextId(m.nextId, id) // 删了也抬水位,别让下一张卡复用这个号
    }
    for (const row of m.root.children) for (const col of row.columns) col.children = col.children.filter((c) => !hit.includes(c.ref))
    m.root.children = m.root.children
      .map((row) => ({ ...row, columns: row.columns.filter((c) => c.children.length) }))
      .filter((row) => row.columns.length)
    for (const row of m.root.children) {
      const sum = row.columns.reduce((s, c) => s + (c.width > 0 ? c.width : 0), 0) || 1
      row.columns.forEach((c) => (c.width = (c.width > 0 ? c.width : 0) / sum))
    }
    return true
  })
}

/** 把小组件挪到 beforeId 那张之前(null = 末尾)。卡片区里拖动排序写回这里。 */
export function moveWidgetOnBoard(raw: string, path: string, widgetId: string, beforeWidgetId: string | null): BoardEdit {
  return editBoard(raw, path, '', (b) => {
    const items = widgetsOf(b)
    const from = items.find((w) => w.ref.id === widgetId)?.blockId
    if (!from) return false
    const before = beforeWidgetId == null ? null : items.find((w) => w.ref.id === beforeWidgetId)?.blockId ?? null
    const ids = Object.keys(b.manifest.blocks)
    const next = moveCard(reconcileGrid(b.layout, ids) ?? b.layout, ids, from, before)
    if (orderedIds(next, ids).join() === orderedIds(b.layout, ids).join() && Object.keys(b.layout).length === ids.length) return false
    b.layout = next
    return true
  })
}

export function setWidgetScope(raw: string, path: string, widgetId: string, scope: WidgetRef['scope']): BoardEdit {
  return editBoard(raw, path, '', (b) => {
    const hit = widgetsOf(b).filter((w) => w.ref.id === widgetId && w.ref.scope !== scope)
    for (const w of hit) b.contents[w.blockId] = widgetRefSource({ id: widgetId, ...(scope ? { scope } : {}) })
    return hit.length > 0
  })
}

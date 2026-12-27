// 块菜单「转换为 › 页面」/ ⌘⌥9(Notion Turn into › Page,方案 docs/ToBeImproved/块转页面与Notion借鉴方案_2026-12-04)。
//  · 选中的块搬进当前笔记 `.fd` 里的一篇新子页面(与斜杠「页面」、左栏 ＋ 同一落点,createChildNote 去重取名);
//  · 原处留一行 `[[页名]]`(编辑器把「一段只有一条指向笔记的双链」画成页面行,见 wikilink.ts);
//  · 写盘顺序照「移动到…」:先把子页面带内容建好、落盘成功,再替换原处;期间这几块被改过 → 原文不动(多一份,不丢);
//  · 原页 ⌘Z 撤回这一步时,子页面若和刚建时一字不差就进回收站;再 ⌘⇧Z 重做 → 子页面按原内容建回来。
// 纯 md:子页面就是一篇普通笔记,原处就是一行双链,旧版本 / Obsidian 打开照常。
import { Fragment, type Node as PMNode } from '@milkdown/kit/prose/model'
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { closeHistory } from '@milkdown/kit/prose/history'
import { $prose } from '@milkdown/kit/utils'
import { FOLD_HEAD_RE, readCalloutToken } from '@amadeus-shared/calloutToken'
import { sectionEnd } from './headingFold'
import { carryFolds } from './foldCarry'
import { movedMarkdown } from './blockLinks'
import type { BacklinkRef } from '@amadeus-shared/ipc'
import { normAnchor, type MovedAnchors } from '@amadeus-shared/movedAnchors'
import type { RetargetedNote } from './turnPageLinks'
import { trailingBlockId } from '@amadeus-shared/pdfLink'
import { registerMessages, translate } from '../../i18n'

registerMessages({
  'turnpage.menu': { zh: '页面', en: 'Page' },
  'turnpage.done': { zh: '已转成页面「{name}」', en: 'Turned into page “{name}”' },
  'turnpage.open': { zh: '打开', en: 'Open' },
  'turnpage.failed': { zh: '没能转成页面，原文没动', en: 'Couldn’t turn this into a page — nothing was changed' },
  'turnpage.backlinksFailed': { zh: '无法读取反链，原文已保留', en: 'Couldn’t load backlinks. The original text was kept.' },
  'turnpage.keptSource': { zh: '已建好页面「{name}」，但这几块期间被改过，原文先留着', en: 'Created page “{name}”, but these blocks changed meanwhile, so they were kept here too' },
  'turnpage.childKept': { zh: '子页面「{name}」已改过，留下了', en: 'The subpage “{name}” was edited, so it was kept' },
  'turnpage.unavailable': { zh: '这里不能转成页面', en: 'This can’t be turned into a page here' },
  'turnpage.linksFailed': { zh: '{n} 篇笔记里指向这几块的链接没改成：{names}', en: 'Links in {n} notes still point to the old spot: {names}' },
  'turnpage.undoLinksFailed': { zh: '{n} 篇笔记里的链接没能改回：{names}，子页面「{name}」先留着', en: 'Links in {n} notes couldn’t be changed back ({names}), so the subpage “{name}” was kept' },
  'turnpage.redoFailed': { zh: '没能把子页面「{name}」建回来', en: 'Couldn’t recreate the subpage “{name}”' },
})

/** 结构容器:它们本身不转(要转里面的块);表格单元格里的块不转(搬走会把格子掏空)。 */
const CONTAINER = new Set(['amadeusColumnRow', 'amadeusColumnCell', 'amadeusCanvasCard', 'table', 'table_row', 'table_header', 'table_cell'])
const LIST = new Set(['bullet_list', 'ordered_list'])

export interface TurnPagePlan {
  kind: 'heading' | 'fold' | 'callout' | 'listItem' | 'para' | 'block' | 'multi'
  /** 从父页拿走的区间(整节点边界)。 */
  from: number
  to: number
  /** 页名的原文(未清洗)。空 = 用缺省名。 */
  title: string
  /** 进子页面的内容。 */
  body: Fragment
  /** 原处换成什么:列表项留在列表里(保留勾选态),其余是一段。 */
  inList?: { attrs: Record<string, unknown> }
}

/** 一段的纯文字(双链按显示名,块 ID 去掉)。 */
function lineText(node: PMNode | null | undefined): string {
  if (!node) return ''
  return node.textContent.replace(/\s\^[\w-]+\s*$/, '')
}

/** 页名清洗:双链取显示名,去掉文件名里不能有 / 链接里有含义的字符,压空白,首尾点去掉,最长 max 个字。 */
export function cleanPageTitle(raw: string, max = 60): string {
  let t = raw.replace(/!?\[\[([^\]|#\n]*)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g, (_m, a: string, b?: string) => b || a)
  t = t.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').trim()
  const chars = [...t]
  if (chars.length > max) t = chars.slice(0, max).join('').trim()
  return t
}

/** 一段里只有一个嵌入(`![[x]]` / `![](x)`)= 没有能当页名的文字。 */
const EMBED_ONLY = /^\s*(?:!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^)\n]+\))\s*$/

function isFold(node: PMNode): boolean {
  return node.type.name === 'blockquote' && !!node.firstChild?.isTextblock && FOLD_HEAD_RE.test(node.firstChild.textContent)
}

/** 折叠 / 标注的标题行文字(去掉 `[!type]` 令牌)。 */
function calloutTitle(node: PMNode): string {
  const head = node.firstChild
  if (!head?.isTextblock) return ''
  const text = head.textContent
  const tok = readCalloutToken(text)
  return (tok ? text.slice(tok.token.length) : text).trim()
}

/** 页名最长几个字(按字符,CJK 算一个)。 */
const TITLE_MAX = 60

/** 拿这一行当页名会不会丢东西:带格式 / 行内节点(双链、图片、公式、换行)、或清洗 / 截断改了字 → 丢。
 *  丢的话这一行照样留进子页面正文(页名只是它的一个纯文字副本),免得「转成页面」吞掉内容。 */
function titleLossy(line: PMNode | null | undefined): boolean {
  if (!line) return false
  let rich = false
  line.forEach((c) => { if (!c.isText || c.marks.length) rich = true })
  if (rich) return true
  const text = lineText(line).trim()
  return cleanPageTitle(text, TITLE_MAX) !== text
}

const tail = (node: PMNode): PMNode[] => {
  const kids: PMNode[] = []
  node.forEach((c, _o, i) => { if (i > 0) kids.push(c) })
  return kids
}

/** 单个块 → 方案。pos = 块的起点。 */
function planNode(state: EditorState, node: PMNode, pos: number): TurnPagePlan | null {
  const name = node.type.name
  if (CONTAINER.has(name)) return null
  const $pos = state.doc.resolve(pos)
  for (let d = $pos.depth; d > 0; d--) if (/^table/.test($pos.node(d).type.name)) return null
  if (LIST.has(name)) {
    // 整只列表:原样搬进子页面,页名取第一项前 40 字,原处一段页面行
    return { kind: 'multi', from: pos, to: pos + node.nodeSize, title: [...lineText(node.firstChild?.firstChild)].slice(0, 40).join(''), body: Fragment.from(node) }
  }
  if (name === 'heading') {
    // 标题 = 整节(到下一个同级或更高的标题为止);标题本身变页名,不进正文(当页名会丢东西时照样留着)。
    const end = sectionEnd(state.doc, pos) ?? pos + node.nodeSize
    const from = titleLossy(node) ? pos : pos + node.nodeSize
    return { kind: 'heading', from: pos, to: end, title: lineText(node), body: state.doc.slice(from, end).content }
  }
  if (name === 'list_item') {
    const kids = titleLossy(node.firstChild) ? [node.firstChild!, ...tail(node)] : tail(node)
    return { kind: 'listItem', from: pos, to: pos + node.nodeSize, title: lineText(node.firstChild), body: Fragment.fromArray(kids), inList: { attrs: { ...node.attrs } } }
  }
  if (isFold(node)) {
    const title = calloutTitle(node)
    const lossy = titleLossy(node.firstChild) || cleanPageTitle(title, TITLE_MAX) !== title
    return { kind: 'fold', from: pos, to: pos + node.nodeSize, title, body: lossy ? Fragment.from(node) : Fragment.fromArray(tail(node)) }
  }
  if (name === 'blockquote') {
    // 标注 / 引用:整块原样进正文;页名取标注标题,没有就取第一行。
    const head = calloutTitle(node) || lineText(node.child(Math.min(1, node.childCount - 1)))
    return { kind: 'callout', from: pos, to: pos + node.nodeSize, title: [...head].slice(0, 40).join(''), body: Fragment.from(node) }
  }
  if (name === 'paragraph' && !EMBED_ONLY.test(node.textContent) && node.textContent.trim()) {
    // 一段话转页面 = 用它当页名新开一页,正文空(同 Notion);太长 / 带格式时这段照样留进正文。
    return { kind: 'para', from: pos, to: pos + node.nodeSize, title: lineText(node), body: titleLossy(node) ? Fragment.from(node) : Fragment.empty }
  }
  // 表格、代码、图片、嵌入……:页名用缺省名,整块进正文。
  return { kind: 'block', from: pos, to: pos + node.nodeSize, title: '', body: Fragment.from(node) }
}

/**
 * 算出这一次要搬什么。range = 跨块选区覆盖到的整块区间(blockLayer.topRangeOf,两端同父);没有就看选区本身:
 * NodeSelection 转那个节点,文字光标转光标所在的块(在列表项里 = 那一项,在引用 / 折叠里 = 整只)。
 */
export function planTurnIntoPage(state: EditorState, range: { from: number; to: number } | null): TurnPagePlan | null {
  // 文字选区拖过同一只列表里的几项:按这几项算(topRangeOf 只认顶层块,给的会是整只列表)
  const tsel = state.selection
  if (tsel instanceof TextSelection && !tsel.empty && !tsel.$from.sameParent(tsel.$to)) {
    const br = tsel.$from.blockRange(tsel.$to, (n) => LIST.has(n.type.name))
    if (br) range = { from: br.start, to: br.end }
  }
  if (range && range.to > range.from) {
    const $f = state.doc.resolve(range.from)
    const parent = $f.parent
    // 直接数同父的子节点(nodesBetween 会先走到它们共同的列表 / 引用上,在那儿就停了)
    const nodes: Array<{ node: PMNode; pos: number }> = []
    const base = $f.start()
    parent.forEach((n, off) => {
      const p = base + off
      if (p >= range.from && p + n.nodeSize <= range.to) nodes.push({ node: n, pos: p })
    })
    if (!nodes.length) return null
    if (nodes.length === 1) return planNode(state, nodes[0].node, nodes[0].pos)
    for (let d = $f.depth; d > 0; d--) if (/^table/.test($f.node(d).type.name)) return null
    if (nodes.some((x) => CONTAINER.has(x.node.type.name))) return null
    const from = nodes[0].pos
    const to = nodes[nodes.length - 1].pos + nodes[nodes.length - 1].node.nodeSize
    const first = nodes[0].node
    if (LIST.has(parent.type.name)) {
      // 列表里的几项:搬成子页面里的一只列表(全部项原样),原处留一项链接(属性跟第一项)。
      const list = parent.type.create(parent.attrs, Fragment.fromArray(nodes.map((x) => x.node)))
      return { kind: 'multi', from, to, title: [...lineText(first.firstChild)].slice(0, 40).join(''), body: Fragment.from(list), inList: { attrs: { ...first.attrs } } }
    }
    const rest = nodes.slice(1).map((x) => x.node)
    if (first.type.name === 'heading') {
      return { kind: 'multi', from, to, title: lineText(first), body: Fragment.fromArray(titleLossy(first) ? [first, ...rest] : rest) }
    }
    if (isFold(first)) {
      const title = calloutTitle(first)
      const lossy = titleLossy(first.firstChild) || cleanPageTitle(title, TITLE_MAX) !== title
      return { kind: 'multi', from, to, title, body: Fragment.fromArray(lossy ? [first, ...rest] : [...tail(first), ...rest]) }
    }
    // 其余:页名取第一块前 40 字,第一块原样留在正文里(不丢)
    const text = first.type.name === 'blockquote' ? calloutTitle(first) || lineText(first.child(Math.min(1, first.childCount - 1))) : EMBED_ONLY.test(first.textContent) ? '' : lineText(first.isTextblock ? first : first.firstChild)
    return { kind: 'multi', from, to, title: [...text].slice(0, 40).join(''), body: Fragment.fromArray(nodes.map((x) => x.node)) }
  }
  const sel = state.selection
  if (sel instanceof NodeSelection) return planNode(state, sel.node, sel.from)
  const $from = sel.$from
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d)
    if (n.type.name === 'list_item' || n.type.name === 'blockquote') return planNode(state, n, $from.before(d))
  }
  if ($from.depth > 0 && $from.parent.isTextblock) return planNode(state, $from.parent, $from.before($from.depth))
  return null
}

/** 原处换上的节点:一段 `[[名]]`;列表里换成一项(保留勾选态)。 */
export function pageLinkNode(state: EditorState, linkName: string, plan: TurnPagePlan): PMNode | null {
  const { paragraph, list_item: item } = state.schema.nodes
  if (!paragraph) return null
  const para = paragraph.create(null, state.schema.text(`[[${linkName}]]`))
  if (plan.inList && item) return item.create(plan.inList.attrs, para)
  return para
}

/** 页名取自哪一行(那一行不进新页正文):标题 = 它本身;折叠 / 列表项 = 第一行;一段话 = 它本身;其余没有。 */
function titleLinePos(doc: PMNode, plan: TurnPagePlan): number | null {
  const first = doc.nodeAt(plan.from)
  if (!first) return null
  if (plan.kind === 'heading' || plan.kind === 'para') return plan.from
  if (plan.kind === 'fold' || plan.kind === 'listItem') return plan.from + 1
  if (plan.kind === 'multi') {
    if (first.type.name === 'heading') return plan.from
    if (isFold(first)) return plan.from + 1
  }
  return null
}

const headingKey = (n: PMNode): string => normAnchor(n.textContent.replace(/\s\^[\w-]+\s*$/, ''))

/** 搬走了哪些锚(在转换前的文档上算):标题与行尾 `^id`。成了页名的那一行 → 链接去掉锚直接指新页;
 *  原页剩下的部分里也有同名标题的不算(说不清别处指的是哪一个)。titleAnchor = 撤销时没锚的链接回到哪儿。 */
export function movedAnchorsOf(doc: PMNode, plan: TurnPagePlan): { moved: MovedAnchors; titleAnchor: string } {
  const titlePos = titleLinePos(doc, plan)
  const headings = new Map<string, boolean>()
  const ids = new Map<string, boolean>()
  let titleAnchor = ''
  doc.nodesBetween(plan.from, plan.to, (n, pos) => {
    if (!n.isTextblock) return true
    const isTitle = pos === titlePos
    if (n.type.name === 'heading') {
      const k = headingKey(n)
      if (k) headings.set(k, !isTitle)
      if (isTitle) titleAnchor = n.textContent.replace(/\s\^[\w-]+\s*$/, '').replace(/[[\]|#^]/g, ' ').replace(/\s+/g, ' ').trim()
    }
    const id = trailingBlockId(n.textContent)
    if (id) {
      ids.set(id, !isTitle)
      if (isTitle && !titleAnchor) titleAnchor = `^${id}`
    }
    return false
  })
  doc.descendants((n, pos) => {
    if (pos >= plan.from && pos < plan.to) return false
    if (n.type.name === 'heading') headings.delete(headingKey(n))
    return !n.isTextblock
  })
  return { moved: { headings, ids }, titleAnchor }
}

// ── 撤销联动 / 区间追踪 ───────────────────────────────────────────────────────────
// 每次转换记一条(每个编辑器一串,最近 30 条):撤销把文档撤回到某条转换前那一刻 → 那条的子页面没被改过就进回收站;
// 重做回到转换后那一刻 → 子页面不在了就按原内容建回来。只在历史事务(undo / redo)后比对,平时零开销。
// 转换那一笔前后都断开撤销组(closeHistory):前面的打字、后面紧跟着的打字都不和它并成一步,⌘Z / ⌘⇧Z 才能正好落在那两刻。
// 建子页面那几百毫秒里,原处的区间跟着别的事务映射(前面插了一段 → 区间跟着往后挪),不按旧偏移去换。

export interface TurnRecord {
  before: PMNode
  after: PMNode
  /** 子页面路径与刚建时写进去的全文。 */
  child: string
  written: string
  state: 'done' | 'undone'
  /** 宿主给的两件事(读盘 / 删 / 建都在宿主那边,这里不碰存储)。 */
  onUndo: (rec: TurnRecord) => void
  onRedo: (rec: TurnRecord) => void
}

const records = new WeakMap<EditorView, TurnRecord[]>()

interface TrackState {
  hist: number
  ranges: ReadonlyMap<number, { from: number; to: number }>
}
const trackKey = new PluginKey<TrackState>('turnPageTrack')
let trackSeq = 0

export function rememberTurn(view: EditorView, rec: TurnRecord): void {
  const list = records.get(view) ?? []
  list.push(rec)
  if (list.length > 30) list.shift()
  records.set(view, list)
}

/** 盯历史事务、映射待换区间的小插件(放进编辑器的插件表)。 */
export const turnPageUndoPlugin = $prose(() => new Plugin<TrackState>({
  key: trackKey,
  state: {
    init: () => ({ hist: 0, ranges: new Map() }),
    apply: (tr, v) => {
      let ranges = v.ranges
      if (tr.docChanged && ranges.size) {
        ranges = new Map([...ranges].map(([id, r]) => [id, { from: tr.mapping.map(r.from, 1), to: tr.mapping.map(r.to, -1) }]))
      }
      const meta = tr.getMeta(trackKey) as { add?: { id: number; from: number; to: number }; drop?: number } | undefined
      if (meta?.add) { const m = new Map(ranges); m.set(meta.add.id, { from: meta.add.from, to: meta.add.to }); ranges = m }
      if (meta?.drop != null) { const m = new Map(ranges); m.delete(meta.drop); ranges = m }
      // prosemirror-history 的 undo / redo 事务带 'history$' 元数据
      return { hist: tr.getMeta('history$') ? v.hist + 1 : v.hist, ranges }
    },
  },
  view: () => ({
    update(view, prev) {
      if (trackKey.getState(view.state)?.hist === trackKey.getState(prev)?.hist) return
      for (const rec of records.get(view) ?? []) {
        if (rec.state === 'done' && view.state.doc.eq(rec.before)) { rec.state = 'undone'; rec.onUndo(rec) }
        else if (rec.state === 'undone' && view.state.doc.eq(rec.after)) { rec.state = 'done'; rec.onRedo(rec) }
      }
    },
  }),
}))

/** 开始追踪一段区间(之后的事务都映射它);返回取回 / 放掉它的两件事。插件没装 → 取回的永远是原区间。 */
function trackRange(view: EditorView, from: number, to: number): { get: () => { from: number; to: number } | null; drop: () => void } {
  const id = ++trackSeq
  const on = !!trackKey.getState(view.state)
  if (on) view.dispatch(view.state.tr.setMeta(trackKey, { add: { id, from, to } }).setMeta('addToHistory', false))
  return {
    get: () => (on ? trackKey.getState(view.state)?.ranges.get(id) ?? null : { from, to }),
    drop: () => { if (on && !view.isDestroyed) view.dispatch(view.state.tr.setMeta(trackKey, { drop: id }).setMeta('addToHistory', false)) },
  }
}

/** 换上页面行的那一笔事务(折叠锚随内容离开,选中新节点)。返回换上去的节点起点;做不成 null。 */
export function replaceWithPageLink(view: EditorView, plan: TurnPagePlan, linkName: string): number | null {
  const node = pageLinkNode(view.state, linkName, plan)
  if (!node) return null
  const tr = view.state.tr.replaceWith(plan.from, plan.to, node)
  carryFolds(view.state, tr, { from: plan.from, to: plan.to, drop: true })
  try {
    tr.setSelection(NodeSelection.create(tr.doc, plan.from))
  } catch { /* 选不中就保持映射后的选区 */ }
  // 自成一步撤销:⌘Z 恰好撤回到转换前那一刻(撤销联动靠这一刻的文档比对)……
  view.dispatch(closeHistory(tr).scrollIntoView())
  // ……之后紧跟着的打字也另起一步,⌘⇧Z 才恰好回到转换后那一刻。
  view.dispatch(closeHistory(view.state.tr))
  return plan.from
}

export interface TurnDeps {
  view: EditorView
  plan: TurnPagePlan
  /** 父笔记(库相对路径)。 */
  parent: string
  /** 子页面所在目录(父笔记的 .fd),算相对链接用。 */
  childDir: string
  serialize: (content: Fragment) => string | null
  pages: string[]
  /** 在父笔记的 .fd 里带内容建子页面,返回最终路径(去重后);建不成就抛。 */
  createChild: (name: string, body: string) => Promise<string>
  readText: (path: string) => Promise<string | null>
  /** 这条路径上开着的编辑器把没落盘的字写下去(严格:写不下去就抛)。 */
  flush: (path: string) => Promise<void>
  /** 这条路径上还有没落盘的字。 */
  dirty: (path: string) => boolean
  trash: (path: string) => Promise<void>
  /** 按原内容把子页面建回来;建成 true。 */
  rebirth: (path: string, text: string) => Promise<boolean>
  notify: (text: string, action?: { label: string; run: () => void }) => void
  open: (path: string) => void
  /** 原处换完之后(宿主排保存、拉平派生)。 */
  changed: () => void
  /** 还是不是转换时那个库(换了库,撤销 / 重做 / 改链接一律不再碰盘)。 */
  alive: () => boolean
  /** 别处指向搬走锚的链接改指新页 / 按记录改回来(读写在宿主那边,turnPageLinks.ts)。 */
  backlinks: () => Promise<BacklinkRef[]>
  retarget: (child: string, moved: MovedAnchors, refs: BacklinkRef[]) => Promise<{ notes: RetargetedNote[]; failed: string[] }>
  restore: (notes: RetargetedNote[]) => Promise<{ rewritten: string[]; failed: string[] }>
}

const baseOf = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')
const sameText = (a: string, b: string): boolean => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n')
const namesOf = (paths: string[]): string => paths.slice(0, 3).map(baseOf).join('、') + (paths.length > 3 ? '…' : '')

/** 转换前先查搬走的锚点有哪些引用。子页面落盘后才替换原文，返回是否换成了。 */
export async function runTurnIntoPage(d: TurnDeps): Promise<boolean> {
  const { view, plan } = d
  const doc0 = view.state.doc
  const content0 = doc0.slice(plan.from, plan.to).content
  const anchors = movedAnchorsOf(doc0, plan)
  let display = ''
  if (plan.body.size) {
    const out = d.serialize(plan.body)
    if (out == null) { d.notify(translate('turnpage.failed')); return false }
    display = out
  }
  const md = display.trim() ? movedMarkdown(display, d.parent, `${d.childDir}/_.md`, d.pages) : ''
  const written = md ? `${md}\n` : ''
  const name = cleanPageTitle(plan.title, TITLE_MAX) || translate('amadeus.default.note')
  const tracked = trackRange(view, plan.from, plan.to)
  const hasAnchors = anchors.moved.headings.size > 0 || anchors.moved.ids.size > 0
  let refs: BacklinkRef[] = []
  if (hasAnchors) {
    let found: BacklinkRef[] | null
    try { found = await d.backlinks() } catch { found = null }
    if (!Array.isArray(found) || !d.alive() || view.isDestroyed) {
      tracked.drop()
      if (!Array.isArray(found)) d.notify(translate('turnpage.backlinksFailed'))
      return false
    }
    refs = found
  }
  let child: string
  try {
    child = await d.createChild(name, written)
  } catch {
    tracked.drop()
    d.notify(translate('turnpage.failed'))
    return false
  }
  const linkName = baseOf(child)
  const kept = (): false => {
    d.notify(translate('turnpage.keptSource', { name: linkName }), { label: translate('turnpage.open'), run: () => d.open(child) })
    return false
  }
  // 建子页面这段时间(出生排队、刷新结构)原处被改过 / 删掉了 → 只建、不删(内容多一份,绝不丢)。区间是映射过的:
  // 前面插进来一段一模一样的,换的仍是原来那几块。
  const at = view.isDestroyed ? null : tracked.get()
  tracked.drop()
  if (!d.alive() || !at || at.to - at.from !== plan.to - plan.from || at.to > view.state.doc.content.size || !view.state.doc.slice(at.from, at.to).content.eq(content0)) return kept()
  const before = view.state.doc
  if (replaceWithPageLink(view, { ...plan, from: at.from, to: at.to }, linkName) == null) return kept()
  d.changed()
  // 撤销 / 重做 / 改链接都是一串异步读写:排成一条队,一件做完才做下一件。
  let ops: Promise<void> = Promise.resolve()
  const enqueue = (fn: () => Promise<void>): void => { ops = ops.then(fn).catch(() => {}) }
  let links: RetargetedNote[] = []
  const relink = async (rec: TurnRecord, sources: BacklinkRef[]): Promise<void> => {
    if (!d.alive()) return
    const { notes, failed } = await d.retarget(rec.child, anchors.moved, sources)
    links = notes
    if (failed.length) d.notify(translate('turnpage.linksFailed', { n: String(failed.length), names: namesOf(failed) }))
  }
  const rec: TurnRecord = {
    before,
    after: view.state.doc,
    child,
    written,
    state: 'done',
    // 撤销 / 重做一认出来就先把编辑器此刻的正文交给保存链(同前向那句 d.changed()):Milkdown 监听器 200ms 防抖、
    // 只跟「上次报出去的 doc」比 —— 撤销后这边冲洗过父页(正文副本已是撤销后的),200ms 内又重做回来,监听器看
    // 「之后 → 之前 → 之后」没变化一声不吭,正文副本就一直停在撤销后的样子,不再自动存(真 Electron 台架实测)。
    // 同步做:后面出生子页面时补 children 那一笔 frontmatter 写盘,带的也得是此刻的正文。
    onUndo: (rec) => { d.changed(); enqueue(async () => {
      if (!d.alive()) return
      const keep = (): void => d.notify(translate('turnpage.childKept', { name: baseOf(rec.child) }))
      // 先把别处的链接改回原页;有改不回去的 → 子页面留着(删了它们就成了断链)。
      if (links.length) {
        const r = await d.restore(links).catch(() => ({ rewritten: [], failed: links.map((n) => n.path) }))
        links = links.filter((n) => r.failed.includes(n.path))
        if (r.failed.length) {
          d.notify(translate('turnpage.undoLinksFailed', { n: String(r.failed.length), names: namesOf(r.failed), name: baseOf(rec.child) }))
          return
        }
      }
      // 子页面开在别处、还有没落盘的字 → 先让它写下去,再按盘上那份判断改没改过。
      try { await d.flush(rec.child) } catch { keep(); return }
      if (d.dirty(rec.child)) { keep(); return }
      const cur = await d.readText(rec.child).catch(() => null)
      if (cur == null) return
      if (!sameText(cur, rec.written)) { keep(); return }
      // 原页撤回来的那几块先落盘,再删子页面:中途退出也不会只剩一行指向回收站的链接。
      try { await d.flush(d.parent) } catch { keep(); return }
      if (!d.alive() || rec.state !== 'undone') return
      await d.trash(rec.child).catch(() => {})
    }) },
    onRedo: (rec) => { d.changed(); enqueue(async () => {
      if (!d.alive()) return
      const cur = await d.readText(rec.child).catch(() => null)
      if (cur == null && !(await d.rebirth(rec.child, rec.written).catch(() => false))) {
        d.notify(translate('turnpage.redoFailed', { name: baseOf(rec.child) }))
        return
      }
      if (hasAnchors && d.alive()) await relink(rec, await d.backlinks())
    }) },
  }
  rememberTurn(view, rec)
  if (hasAnchors) enqueue(() => relink(rec, refs))
  d.notify(translate('turnpage.done', { name: linkName }), { label: translate('turnpage.open'), run: () => d.open(child) })
  return true
}

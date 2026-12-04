// 块菜单「转换为 › 页面」/ ⌘⌥9(Notion Turn into › Page,方案 docs/ToBeImproved/块转页面与Notion借鉴方案_2026-12-04)。
//  · 选中的块搬进当前笔记 `.fd` 里的一篇新子页面(与斜杠「页面」、左栏 ＋ 同一落点,createChildNote 去重取名);
//  · 原处留一行 `[[页名]]`(编辑器把「一段只有一条指向笔记的双链」画成页面行,见 wikilink.ts);
//  · 写盘顺序照「移动到…」:先把子页面带内容建好、落盘成功,再替换原处;期间这几块被改过 → 原文不动(多一份,不丢);
//  · 原页 ⌘Z 撤回这一步时,子页面若和刚建时一字不差就进回收站;再 ⌘⇧Z 重做 → 子页面按原内容建回来。
// 纯 md:子页面就是一篇普通笔记,原处就是一行双链,旧版本 / Obsidian 打开照常。
import { Fragment, type Node as PMNode } from '@milkdown/kit/prose/model'
import { NodeSelection, Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { closeHistory } from '@milkdown/kit/prose/history'
import { $prose } from '@milkdown/kit/utils'
import { FOLD_HEAD_RE, readCalloutToken } from '@amadeus-shared/calloutToken'
import { sectionEnd } from './headingFold'
import { carryFolds } from './foldCarry'
import { movedMarkdown } from './blockLinks'
import { normAnchor, type MovedAnchors } from '@amadeus-shared/movedAnchors'
import { trailingBlockId } from '@amadeus-shared/pdfLink'
import { registerMessages, translate } from '../../i18n'

registerMessages({
  'turnpage.menu': { zh: '页面', en: 'Page' },
  'turnpage.done': { zh: '已转成页面「{name}」', en: 'Turned into page “{name}”' },
  'turnpage.open': { zh: '打开', en: 'Open' },
  'turnpage.failed': { zh: '没能转成页面，原文没动', en: 'Couldn’t turn this into a page — nothing was changed' },
  'turnpage.keptSource': { zh: '已建好页面「{name}」，但这几块期间被改过，原文先留着', en: 'Created page “{name}”, but these blocks changed meanwhile, so they were kept here too' },
  'turnpage.childKept': { zh: '子页面「{name}」已改过，留下了', en: 'The subpage “{name}” was edited, so it was kept' },
  'turnpage.unavailable': { zh: '这里不能转成页面', en: 'This can’t be turned into a page here' },
  'turnpage.linksFailed': { zh: '{n} 篇笔记里指向这几块的链接没改成：{names}', en: 'Links in {n} notes still point to the old spot: {names}' },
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

/** 单个块 → 方案。pos = 块的起点。 */
function planNode(state: EditorState, node: PMNode, pos: number): TurnPagePlan | null {
  const name = node.type.name
  if (CONTAINER.has(name) || LIST.has(name)) return null
  const $pos = state.doc.resolve(pos)
  for (let d = $pos.depth; d > 0; d--) if (/^table/.test($pos.node(d).type.name)) return null
  if (name === 'heading') {
    // 标题 = 整节(到下一个同级或更高的标题为止);标题本身变页名,不进正文。
    const end = sectionEnd(state.doc, pos) ?? pos + node.nodeSize
    return { kind: 'heading', from: pos, to: end, title: lineText(node), body: state.doc.slice(pos + node.nodeSize, end).content }
  }
  if (name === 'list_item') {
    const kids: PMNode[] = []
    node.forEach((c, _o, i) => { if (i > 0) kids.push(c) })
    return { kind: 'listItem', from: pos, to: pos + node.nodeSize, title: lineText(node.firstChild), body: Fragment.fromArray(kids), inList: { attrs: { ...node.attrs } } }
  }
  if (isFold(node)) {
    const kids: PMNode[] = []
    node.forEach((c, _o, i) => { if (i > 0) kids.push(c) })
    return { kind: 'fold', from: pos, to: pos + node.nodeSize, title: calloutTitle(node), body: Fragment.fromArray(kids) }
  }
  if (name === 'blockquote') {
    // 标注 / 引用:整块原样进正文;页名取标注标题,没有就取第一行。
    const head = calloutTitle(node) || lineText(node.child(Math.min(1, node.childCount - 1)))
    return { kind: 'callout', from: pos, to: pos + node.nodeSize, title: [...head].slice(0, 40).join(''), body: Fragment.from(node) }
  }
  if (name === 'paragraph' && !EMBED_ONLY.test(node.textContent) && node.textContent.trim()) {
    // 一段话转页面 = 用它当页名新开一页,正文空(同 Notion)。
    return { kind: 'para', from: pos, to: pos + node.nodeSize, title: lineText(node), body: Fragment.empty }
  }
  // 表格、代码、图片、嵌入……:页名用缺省名,整块进正文。
  return { kind: 'block', from: pos, to: pos + node.nodeSize, title: '', body: Fragment.from(node) }
}

/**
 * 算出这一次要搬什么。range = 跨块选区覆盖到的整块区间(blockLayer.topRangeOf,两端同父);没有就看选区本身:
 * NodeSelection 转那个节点,文字光标转光标所在的块(在列表项里 = 那一项,在引用 / 折叠里 = 整只)。
 */
export function planTurnIntoPage(state: EditorState, range: { from: number; to: number } | null): TurnPagePlan | null {
  if (range && range.to > range.from) {
    const $f = state.doc.resolve(range.from)
    const parent = $f.parent
    const nodes: Array<{ node: PMNode; pos: number }> = []
    state.doc.nodesBetween(range.from, range.to, (n, p) => {
      if (p >= range.from && p + n.nodeSize <= range.to && state.doc.resolve(p).parent === parent) nodes.push({ node: n, pos: p })
      return false
    })
    if (!nodes.length) return null
    if (nodes.length === 1) return planNode(state, nodes[0].node, nodes[0].pos)
    for (let d = $f.depth; d > 0; d--) if (/^table/.test($f.node(d).type.name)) return null
    if (nodes.some((x) => CONTAINER.has(x.node.type.name))) return null
    const from = nodes[0].pos
    const to = nodes[nodes.length - 1].pos + nodes[nodes.length - 1].node.nodeSize
    const first = nodes[0].node
    if (LIST.has(parent.type.name)) {
      // 列表里的几项:搬成子页面里的一只列表,原处留一项链接(属性跟第一项)。
      const list = parent.type.create(parent.attrs, Fragment.fromArray(nodes.map((x) => x.node)))
      return { kind: 'multi', from, to, title: [...lineText(first.firstChild)].slice(0, 40).join(''), body: Fragment.from(list), inList: { attrs: { ...first.attrs } } }
    }
    const rest = nodes.slice(1).map((x) => x.node)
    if (first.type.name === 'heading') return { kind: 'multi', from, to, title: lineText(first), body: Fragment.fromArray(rest) }
    if (isFold(first)) {
      const kids: PMNode[] = []
      first.forEach((c, _o, i) => { if (i > 0) kids.push(c) })
      return { kind: 'multi', from, to, title: calloutTitle(first), body: Fragment.fromArray([...kids, ...rest]) }
    }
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

// ── 撤销联动 ─────────────────────────────────────────────────────────────────────
// 记最近一次转换(每个编辑器一份):撤销把文档撤回到转换前那一刻 → 子页面没被改过就进回收站;
// 重做回到转换后那一刻 → 子页面不在了就按原内容建回来。只在历史事务(undo / redo)后比一次整篇,平时零开销。

export interface TurnRecord {
  before: PMNode
  after: PMNode
  /** 子页面路径与刚建时写进去的全文。 */
  child: string
  written: string
  state: 'done' | 'undone'
  /** 别处被改指新页的那几篇(撤销时只改回这几篇)。 */
  links: string[]
  /** 宿主给的两件事(读盘 / 删 / 建都在宿主那边,这里不碰存储)。 */
  onUndo: (rec: TurnRecord) => void
  onRedo: (rec: TurnRecord) => void
}

const records = new WeakMap<EditorView, TurnRecord>()
const histKey = new PluginKey<number>('turnPageHistory')

export function rememberTurn(view: EditorView, rec: TurnRecord): void {
  records.set(view, rec)
}

/** 盯历史事务的小插件(放进编辑器的插件表)。 */
export const turnPageUndoPlugin = $prose(() => new Plugin<number>({
  key: histKey,
  state: {
    init: () => 0,
    // prosemirror-history 的 undo / redo 事务带 'history$' 元数据
    apply: (tr, v) => (tr.getMeta('history$') ? v + 1 : v),
  },
  view: () => ({
    update(view, prev) {
      if (histKey.getState(view.state) === histKey.getState(prev)) return
      const rec = records.get(view)
      if (!rec) return
      if (rec.state === 'done' && view.state.doc.eq(rec.before)) { rec.state = 'undone'; rec.onUndo(rec) }
      else if (rec.state === 'undone' && view.state.doc.eq(rec.after)) { rec.state = 'done'; rec.onRedo(rec) }
    },
  }),
}))

/** 换上页面行的那一笔事务(折叠锚随内容离开,选中新节点)。返回换上去的节点起点;做不成 null。 */
export function replaceWithPageLink(view: EditorView, plan: TurnPagePlan, linkName: string): number | null {
  const node = pageLinkNode(view.state, linkName, plan)
  if (!node) return null
  const tr = view.state.tr.replaceWith(plan.from, plan.to, node)
  carryFolds(view.state, tr, { from: plan.from, to: plan.to, drop: true })
  try {
    tr.setSelection(NodeSelection.create(tr.doc, plan.from))
  } catch { /* 选不中就保持映射后的选区 */ }
  // 自成一步撤销:⌘Z 恰好撤回到转换前那一刻(撤销联动靠这一刻的文档比对)。
  view.dispatch(closeHistory(tr).scrollIntoView())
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
  trash: (path: string) => Promise<void>
  rebirth: (path: string, text: string) => Promise<void>
  notify: (text: string, action?: { label: string; run: () => void }) => void
  open: (path: string) => void
  /** 原处换完之后(宿主排保存、拉平派生)。 */
  changed: () => void
  /** 别处指向搬走锚的链接改指新页 / 改回来(读写在宿主那边,turnPageLinks.ts)。 */
  retarget: (child: string, moved: MovedAnchors) => Promise<{ rewritten: string[]; failed: string[] }>
  restore: (child: string, files: string[], titleAnchor: string) => Promise<unknown>
}

const baseOf = (p: string): string => (p.split('/').pop() ?? p).replace(/\.md$/i, '')
const sameText = (a: string, b: string): boolean => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n')

/** 走一遍:序列化 → 建子页面(带内容)→ 核对原处没变 → 换成页面行 → 记撤销。返回是否换成了。 */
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
  const name = cleanPageTitle(plan.title, plan.kind === 'multi' ? 40 : 60) || translate('amadeus.default.note')
  let child: string
  try {
    child = await d.createChild(name, written)
  } catch {
    d.notify(translate('turnpage.failed'))
    return false
  }
  const linkName = baseOf(child)
  // 建子页面这段时间(出生排队、刷新结构)原页被改过 → 旧区间不再指向那几块:只建、不删(内容多一份,绝不丢)。
  if (view.isDestroyed || plan.to > view.state.doc.content.size || !view.state.doc.slice(plan.from, plan.to).content.eq(content0)) {
    d.notify(translate('turnpage.keptSource', { name: linkName }), { label: translate('turnpage.open'), run: () => d.open(child) })
    return false
  }
  const before = view.state.doc
  if (replaceWithPageLink(view, plan, linkName) == null) {
    d.notify(translate('turnpage.keptSource', { name: linkName }), { label: translate('turnpage.open'), run: () => d.open(child) })
    return false
  }
  d.changed()
  // 撤销 / 重做 / 改链接都是一串异步读写:排成一条队,一件做完才做下一件 —— 改链接还没写完就 ⌘Z,改回时会漏掉没写完的那几篇;
  // 撤销的「进回收站」还没落定就 ⌘⇧Z,重做会以为子页面还在、不建回来。
  let ops: Promise<void> = Promise.resolve()
  const enqueue = (fn: () => Promise<void>): void => { ops = ops.then(fn).catch(() => {}) }
  const relink = async (rec: TurnRecord): Promise<void> => {
    const { rewritten, failed } = await d.retarget(rec.child, anchors.moved)
    rec.links = rewritten
    if (failed.length) {
      d.notify(translate('turnpage.linksFailed', { n: String(failed.length), names: failed.slice(0, 3).map(baseOf).join('、') + (failed.length > 3 ? '…' : '') }))
    }
  }
  const rec: TurnRecord = {
    before,
    after: view.state.doc,
    child,
    written,
    state: 'done',
    links: [],
    onUndo: (rec) => enqueue(async () => {
      // 先把别处的链接改回原页(子页面还在页表里才解析得到),再决定子页面去留。
      const files = rec.links
      rec.links = []
      if (files.length) await d.restore(rec.child, files, anchors.titleAnchor).catch(() => {})
      const cur = await d.readText(rec.child).catch(() => null)
      if (cur == null) return
      if (sameText(cur, rec.written)) await d.trash(rec.child).catch(() => {})
      else d.notify(translate('turnpage.childKept', { name: baseOf(rec.child) }))
    }),
    onRedo: (rec) => enqueue(async () => {
      const cur = await d.readText(rec.child).catch(() => null)
      if (cur == null) await d.rebirth(rec.child, rec.written).catch(() => {})
      await relink(rec)
    }),
  }
  rememberTurn(view, rec)
  enqueue(() => relink(rec))
  d.notify(translate('turnpage.done', { name: linkName }), { label: translate('turnpage.open'), run: () => d.open(child) })
  return true
}

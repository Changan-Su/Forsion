/** v4 统一编辑器的块交互层(2026-08-13,用户拍板「每行=可拖动块,逻辑对齐 AFFiNE/Notion」):
 *  hover ⠿/＋ 浮动把手(逐节点粒度,列表项单独可拖)+ HTML5 拖拽重排(精确落点+指示线)+
 *  把手菜单(转换/复制/删除,由 UnifiedPage 渲染)+ 块选中(点把手/Esc 二段,NodeSelection)。
 *
 *  地基分工(2026-08-13 分栏 spike 后二版):
 *  - hover 命中/定位/拖起 = **自写**(原用 @milkdown/plugin-block,但它的 pointermove 命中永远取
 *    `编辑器水平中线` 的 x —— 对分栏(amadeusColumnRow)结构性列盲:中线落在列缝/邻列,把手命中
 *    整行(C3 spike 实测)。自写版按真指针坐标命中,爬升规则保留其「首子归外壳」,加一条:
 *    **cell 内首子不归壳**(列内逐块粒度);定位改绝对定位÷zoomOf,顺带根治浮动把手 zoom 漂移)。
 *  - dragstart 序列化照抄 plugin-block:serializeForClipboard + view.dragging={slice,move}。
 *  - 精确落点 = dropTargets.ts(改自 prosemirror-drop-indicator):dragover 逐块上下边沿找最近落点(嵌套边沿
 *    自带缩进 x),handleDrop 用精确落点替换 PM 默认 dropPoint(默认那个会诡异重嵌套);同文档移动=删+插一个事务。
 *    左右页边(view.dom 之外)与按帧自动滚动后的重判也走它(页面编辑手感方案 2026-11-17,见 handlePlugin)。
 *  - AFFiNE 行为基准:块内打字藏把手 / callout(blockquote)整只一个把手 / 表格内部不出把手 /
 *    Esc 两段(文字 → 块选中 → 回文字)。多选/框选归 Phase B。 */
import { CALLOUT_HEAD_RE } from '../../../../shared/amadeus/calloutToken'
import { $prose } from '@milkdown/kit/utils'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import { findParent } from '@milkdown/kit/prose'
import { keydownHandler, keymap } from '@milkdown/kit/prose/keymap'
import { AllSelection, NodeSelection, TextSelection, Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { closeHistory } from '@milkdown/kit/prose/history'
import type { EditorState, Transaction } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import type { EditorView } from '@milkdown/kit/prose/view'
import { Fragment } from '@milkdown/kit/prose/model'
import type { Node as ProseNode, ResolvedPos } from '@milkdown/kit/prose/model'
import { clearDragSource, createDropTargets, dragToken, liveDragSource, performDrop, recordDragSource } from './dropTargets'
import { calloutOf, unfoldCalloutsForInsert } from '../blocks/markdown/callout'
import { zoomOf, dropRetarget, dropHide, createsFixedContainingBlock, landOffset, releasePoint, reducedMotion, LAND_MS } from '@lcl/engine'
import { runEndOf } from './canvasEdit'
import { tabIndent, tabOutdent, type TabFoldHooks } from '../blocks/markdown/tabIndent'
import { blockDragViews, imageDragParagraph, visualBlockElement } from '../blocks/markdown/imageDrag'
import { executeMoveBelowRow, executeMoveIntoCell, executePair, mintCardCopies } from './columns'
import { foldStateAt, foldedSectionAfter, isHiddenAt, sectionEnd, toggleFoldAt } from './headingFold'
import { carryFolds, unfoldNewlyHidden, withFoldedSections } from './foldCarry'
import { isListFolded, listFoldStateAt, toggleListFoldAt } from './listFold'
import { keyboardPlugins } from './keyboard'
import { installColumnResize } from './columnResize'
import { installTableHover } from './tableHover'
import { openBlockPicker } from '../blocks/markdown/blockPicker'
import { isCoarsePointer } from '../../touch'
import { numberedMarkerAt, installNumberedMarkerLongPress } from './listNumbering'
import { registerMessages, subscribeLocale, translate } from '../../i18n'
import { REF_MIME } from '../../components/chatDragRef'
import { hasDbRowDrag } from '../lib/dbRowDrag'

registerMessages({
  'blocklayer.dragHandle': { zh: '点击打开菜单，按住拖动', en: 'Click for menu, hold to drag' },
  'blocklayer.addBelow': { zh: '在下方插入块（按住 Alt 点击插到上方）', en: 'Add block below (Alt-click to add above)' },
  'blocklayer.cardGrab': { zh: '选中所在卡片，按住拖动整卡', en: 'Select card, hold to drag it' },
  'blocklayer.expandChildren': { zh: '展开子项', en: 'Expand children' },
  'blocklayer.foldChildren': { zh: '折叠子项', en: 'Collapse children' },
  'blocklayer.expandSection': { zh: '展开小节', en: 'Expand section' },
  'blocklayer.foldSection': { zh: '折叠小节', en: 'Collapse section' },
  'blocklayer.phParagraph': { zh: "输入 '/' 唤起命令", en: "Type '/' for commands" },
  'blocklayer.phHeading': { zh: '标题 {n}', en: 'Heading {n}' },
})

/** ＋ 的落点:插什么、插在哪、空段落的光标在哪(B-19 / B-19b)。
 *  列表项 → 同级新项(待办项新项不带勾);列表整体(首项归外壳)→ 按它的首项算;其余 → 块前 / 块后一个段落。 */
export function plusInsert(state: EditorState, node: ProseNode, pos: number, above: boolean): { at: number; node: ProseNode; caret: number } | null {
  const { schema } = state
  const para = schema.nodes.paragraph
  if (!para) return null
  const emptyPara = para.create()
  let itemPos: number | null = null
  if (node.type.name === 'list_item') itemPos = pos
  else if (/_list$/.test(node.type.name) && node.firstChild?.type.name === 'list_item') itemPos = pos + 1
  const item = itemPos == null ? null : state.doc.nodeAt(itemPos)
  if (item && itemPos != null) {
    const attrs = { ...item.attrs, ...(item.attrs.checked != null ? { checked: false } : {}) }
    const li = item.type.createAndFill(attrs, emptyPara)
    if (li) {
      const at = above ? itemPos : itemPos + item.nodeSize
      return { at, node: li, caret: at + 2 } // li 开 + 段开
    }
  }
  const at = above ? pos : pos + node.nodeSize
  return { at, node: emptyPara, caret: at + 1 } // 段开
}

export interface BlockLayerHooks {
  /** 点 ⠿ → 由宿主(UnifiedPage)在该坐标弹块菜单;此刻 NodeSelection 已在(mousedown 设的)。
   *  keyboard:键盘打开的(聚焦 ⠿ 按 Enter / 空格 = detail 为 0 的 click)→ 宿主把焦点送进菜单(B-10)。 */
  onMenu: (at: { x: number; y: number; keyboard?: boolean; focus?: 'turnInto' }) => void
  /** **整块**删掉了这些内容(块选中 Delete/Backspace)。宿主据此问「引用块牵着的磁盘文件也删吗」。
   *  剪切不发(搬家不是删除),逐字符编辑更不经过这里 —— 判据是结构性的,不靠启发式。
   *  调用时机在 dispatch **之后**:宿主要读删完的文档算「同一篇里还有没有别处引用」。 */
  onBlocksDeleted?: (content: Fragment) => void
  /** 画布层级 tree(2026-08-31,文档模式卡片拖拽用):算「族段」(卡 + 紧随其后的后代卡)与摘爹
   *  判据。tree 的真源在 fm(不在 doc 里),交互层只读 —— 不给 = 单卡粒度、永不摘爹。 */
  canvasTree?: () => Record<string, unknown>
  /** 文档模式把带爹的卡搬走之后**摘爹**(tree 写不进 PM 事务,回宿主走 fm 管线)。
   *  调用时机在搬动 dispatch 之后;复制(Alt 拖)不发 —— 原卡没动,副本当场铸新锚(见下)。 */
  onCardDetach?: (anchors: string[]) => void
  /** Alt 拖复制卡时,副本**当场铸的新锚**(Codex 08-31 high):宿主必须把它们收进 ownedCards ——
   *  否则首次派生把新锚写进盘后,归属判据(stored ⊆ owned)fail-closed,本会话画布派生整体冻结。 */
  onCardsMinted?: (anchors: string[]) => void
}

export interface BlockLayer {
  plugins: MilkdownPlugin[]
  /** 菜单动作要驱动编辑器:交互层捕获的 EditorView(未挂载 = null)。 */
  getView: () => EditorView | null
  /** 跨块选区覆盖到的顶层块边界(整节点对齐、两端同父);⠿ 菜单的整批动作与拖拽共用这一份判定。 */
  topRangeOf: (view: EditorView) => { from: number; to: number } | null
  /** 复制块(⠿ 菜单「复制块」与 Mod-D 同一份,B-12):跨块选区 / 块选中 / 光标所在块。没东西可复制返回 false。 */
  duplicate: (view: EditorView) => boolean
  /** 缩进 / 提升一档,与 Tab / Shift-Tab 同一条阶梯(含列表折叠钩子)。移动端胶囊用(G2-06:软键盘没有 Tab)。 */
  indent: (view: EditorView, dir: 1 | -1) => boolean
  /** 文字光标所在的块(按 Esc 选中的那个单位:引用 / 折叠整只、列表项、顶层块);⌘⌥ 键位转换用。 */
  caretBlock: (view: EditorView) => number | null
}

/** 元素的**累计视觉缩放**(CSS zoom × 全部祖先的 transform scale)。`rect` 是视口 px、`offsetWidth`
 *  是未缩放的局部 px(端级 zoom×浮层坐标那条老账),两者相除就把两种缩放一并量到。宽为 0 时无从量,
 *  回落 zoomOf(老口径)。
 *  ponytail:只对**轴对齐等比缩放**成立(画布卡片就是这一种)。旋转/倾斜/scaleX≠scaleY 下
 *  bounding box 宽度不是 x/y 的统一因子 —— 真要支持那些,换 `new DOMMatrix(cs.transform)` 逐层
 *  累乘。另:offsetWidth 取整,分数布局宽会带亚像素误差,故与 zoomOf 差得极小时按 zoomOf 算,
 *  保证「无 transform 时严格退化成老行为」(Codex 评审 P2)。 */
/** 落点 key 里认元素用(dropRetarget 只认字符串):同一个块元素恒拿同一个编号。 */
const dropIds = new WeakMap<Element, number>()
let dropSeq = 0
const dropIdOf = (el: Element): number => {
  let id = dropIds.get(el)
  if (id === undefined) dropIds.set(el, (id = ++dropSeq))
  return id
}

function visualScale(el: HTMLElement): number {
  const w = el.offsetWidth
  if (w <= 0) return zoomOf(el)
  const z = zoomOf(el)
  const k = el.getBoundingClientRect().width / w
  return Math.abs(k - z) < 0.01 ? z : k
}

/** 包含块的**padding box** 原点(视口 px):写进 style 的坐标是相对它算的,先减掉。
 *  - `position: absolute` → offsetParent(最近的定位祖先,编辑器里是 .milkdown);
 *  - `position: fixed` → 最近的 createsFixedContainingBlock 祖先,没有则视口({0,0})。
 *    判定用 LCL 那唯一一份,别在这里再抄:这里原来自己抄了一份还把 container-type 算进去,
 *    `.wb-view` 一加 container-type,落点线整条偏出一个 View 左上角(2.13.8 beta3,仪器 unified-page D3)。
 *  边框要单独减:包含块是 padding box,而 rect 给的是 border box(卡片带 1px 描边就差 1px)。 */
function overlayOrigin(el: HTMLElement): { x: number; y: number } {
  const originOf = (host: HTMLElement): { x: number; y: number } => {
    const r = host.getBoundingClientRect()
    const cs = getComputedStyle(host)
    return { x: r.left + (Number.parseFloat(cs.borderLeftWidth) || 0), y: r.top + (Number.parseFloat(cs.borderTopWidth) || 0) }
  }
  if (getComputedStyle(el).position === 'absolute') {
    // ⚠️ offsetParent 在元素(或祖先)`display:none` 时是 **null** —— 这些浮层的 CSS 初值恰好就是
    //    display:none,首次定位时问它必然拿 null,回落 {0,0} = 整体偏一个容器位(实测 336×244)。
    //    所以自己往上找:非 static 的祖先,或任何能当包含块的祖先(transform 系同样接管 absolute)。
    let cb = el.offsetParent as HTMLElement | null
    for (let p = el.parentElement; !cb && p; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (cs.position !== 'static' || createsFixedContainingBlock(cs)) cb = p
    }
    return cb ? originOf(cb) : { x: 0, y: 0 }
  }
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (createsFixedContainingBlock(getComputedStyle(p))) return originOf(p)
  }
  return { x: 0, y: 0 }
}

/** Tables and ordinary callouts remain whole units; toggle bodies expose child handles. */
const pickableNode = ($pos: ResolvedPos, node: ProseNode | null): boolean => {
  if (!node) return false
  const name = node.type.name
  if (name === 'amadeusColumnRow' || name === 'amadeusColumnCell') return false
  if (findParent((n) => n.type.name === 'table' || (n.type.name === 'blockquote' && calloutOf(n)?.type !== 'fold'))($pos)) return false
  return true
}

export interface ActiveBlock {
  node: ProseNode
  pos: number // 节点前位置(NodeSelection 落点)
  el: HTMLElement
}

/** hover 命中(取代 plugin-block 的列盲中线版):按**真指针坐标** posAtCoords,爬升规则沿用
 *  「首子归外壳」,但 cell 内首子不归壳(列内保持逐块粒度)。异常一律 null(与上游同,try 包裹)。 */
function pickBlockAt(view: EditorView, coords: { x: number; y: number }): ActiveBlock | null {
  try {
    // Native caret hit-testing can resolve a display widget to hidden source or the
    // following paragraph. Resolve its owning paragraph before applying block rules.
    const target = document.elementFromPoint(coords.x, coords.y)
    const media = target?.closest('.wiki-inline-img-wrap, .unified-embed, .math-rendered--block')
    const paragraph = media?.closest('p')
    const inside = paragraph && paragraph.closest('.ProseMirror') === view.dom
      ? view.posAtDOM(paragraph, 0) - 1
      : view.posAtCoords({ left: coords.x, top: coords.y })?.inside
    if (inside == null || inside < 0) return null
    let $pos = view.state.doc.resolve(inside)
    let node = view.state.doc.nodeAt(inside)
    let el = view.nodeDOM(inside)
    const climb = (needLookup: boolean): void => {
      const checkDepth =
        $pos.depth >= 1 &&
        $pos.index($pos.depth) === 0 &&
        // cell / 画布卡内首子不归壳(卡:2026-08-31,单行卡的行此前永远抓成整卡,行块拖不出去;
        // 整卡入口 = 悬停卡 padding / Esc 阶梯 / 右键卡缘,把手粒度与 cell 对齐成逐行)。
        !['amadeusColumnCell', 'amadeusCanvasCard'].includes($pos.node($pos.depth).type.name)
      if (!(needLookup || checkDepth)) return
      if ($pos.depth < 1) return // 无处可爬(命中骨架顶到 doc):放弃,外层判 pickable 后回 null
      const anc = $pos.before($pos.depth)
      node = view.state.doc.nodeAt(anc)
      el = view.nodeDOM(anc)
      $pos = view.state.doc.resolve(anc)
      if (!pickableNode($pos, node)) climb(true)
    }
    climb(!pickableNode($pos, node))
    if (!node || !pickableNode($pos, node) || !(el instanceof HTMLElement)) return null
    // 卡片头/尾**真空带** = 抓整卡(2026-08-31)。首子改行级把手后,指针落在卡内、但在首子之上 /
    // 末子之下的空当(层级框卡的 --amx-frame-pad、卡内末尾留白)时归整卡 —— caretPositionFromPoint
    // 会把这些点吸进最近的行,此前是「首子归外壳」顺带救的,现在显式按几何判。
    // ⚠️ 只认真空区:行与行之间的缝仍归最近的行;自由卡「零装饰无缝」几乎没有真空带,整卡的
    // 主入口是把手栏的抓卡钮(cardGrab,见 handlePlugin)—— 头带取定义宽(如 12px)试过,会吃掉
    // 紧凑单行的行中心,坐标切分是零和的,别再走那条路。
    if ($pos.depth >= 1 && $pos.node($pos.depth).type.name === 'amadeusCanvasCard') {
      const cardPos = $pos.before($pos.depth)
      const cardEl = view.nodeDOM(cardPos)
      if (cardEl instanceof HTMLElement) {
        const first = cardEl.firstElementChild?.getBoundingClientRect()
        const last = cardEl.lastElementChild?.getBoundingClientRect()
        if ((first && coords.y < first.top) || (last && coords.y > last.bottom)) {
          const cardNode = view.state.doc.nodeAt(cardPos)
          if (cardNode) return { node: cardNode, pos: cardPos, el: cardEl }
        }
      }
    }
    return { node, pos: $pos.pos, el }
  } catch {
    return null
  }
}

/** Esc(文字态)的目标块:最深的可选中祖先;夹层段落(列表项/引用里的 paragraph)升级到外壳
 *  (与把手的「首子归外壳」同一手感);blockquote 祖先恒整只(callout 规则)。 */
function escTargetPos(state: EditorState): number | null {
  const { $from } = state.selection
  for (let d = $from.depth; d >= 1; d--) {
    const node = $from.node(d)
    if (node.type.name === 'blockquote') return $from.before(d)
  }
  for (let d = $from.depth; d >= 1; d--) {
    const node = $from.node(d)
    if (!NodeSelection.isSelectable(node)) continue
    if (node.type.name === 'paragraph' && d > 1) continue // 夹层段落 → 继续升
    return $from.before(d)
  }
  return null
}

/** 最近的可滚动祖先(编辑器自身不滚,滚的是 .amx-pane 一类外层)。 */
function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

export function createBlockLayer(hooks: BlockLayerHooks): BlockLayer {
  let viewRef: EditorView | null = null
  let activeRef: ActiveBlock | null = null
  // 普通 TextSelection 与空白框选/把手选子树共用 PM 选区，只在手势来源上区分呈现。
  // 不把模式挂 DOM:焦点、回灌等事务会重算装饰，模式必须随编辑器状态一起迁移/清除。
  const blockSelectionKey = new PluginKey<boolean>('amx-block-selection-mode')

  // ── 分栏配对态(拖到块左右缘 ≤28px):竖直指示线 + 捕获期 drop 单点路由(Codex B5:
  // pair 命中即 preventDefault+stopPropagation,横向落点/PM 默认 drop 都不再跑,一次 drop 只消费一次)。
  let pairRef: { targetPos: number; side: 'left' | 'right' } | null = null
  let vline: HTMLDivElement | null = null
  const ensureVline = (view: EditorView): HTMLDivElement => {
    if (vline && vline.isConnected) return vline
    vline = document.createElement('div')
    vline.className = 'unified-drop-vline'
    vline.style.display = 'none'
    ;(view.dom.parentElement ?? document.body).appendChild(vline)
    return vline
  }
  const showVline = (view: EditorView, el: HTMLElement, side: 'left' | 'right'): void => {
    const dom = ensureVline(view)
    const z = visualScale(view.dom)
    const o = overlayOrigin(dom)
    const r = el.getBoundingClientRect()
    const x = (side === 'left' ? r.left - 6 : r.right + 3) - o.x
    dropRetarget(dom, `${dropIdOf(el)}:${side}`, { axis: 'v' }) // 换落点原地淡出淡入(LCL 落点提示)
    dom.style.display = 'block'
    dom.style.height = `${r.height / z}px`
    dom.style.transform = `translate(${Math.round(x / z)}px, ${Math.round((r.top - o.y) / z)}px)`
  }
  const hideVline = (): void => dropHide(vline)
  const EDGE = 28
  /** 左页边「拼左栏区」的起点 = 块左缘往外,越过 ⠿ 左沿再 6px(页面编辑手感方案第 1 条,照 Notion 分道:
   *  ⠿ 那一道和它右边都是换位,越过 ⠿ 才拼左栏;正文里不再有左侧拼栏带)。= 把手栏实际伸出量 + 6,
   *  dragstart 时按当时的把手栏量(折叠钮 / 抓卡钮在时栏更宽,⠿ 更靠左);没量到用 56。 */
  let pairLaneW = 56
  /** 页边判定期间(指针在 view.dom 左 / 右之外,判定坐标钳进了正文):onDrag 据此不认列表子项、不进分栏格。 */
  let marginEval: 'left' | 'right' | null = null
  /** ⠿ 左边没地方拼左栏(窄 pane 左页边只有 48px < 把手栏 + 6,或悬浮目录盖住那块):退回旧的
   *  正文左缘 EDGE 带拼左栏,不让「拼左栏」整个够不着。拖动中随 pane 改宽 / 目录展开跟着变,
   *  一次 dragover 里的多次判定只量一次(见 leftPairInner / handlePlugin 的 leftPairRoom)。 */
  let pairLeftInner = false
  let pairLeftInnerAt = -Infinity
  let measureLeftRoom: (() => number) | null = null
  const leftPairInner = (): boolean => {
    const now = performance.now()
    if (now - pairLeftInnerAt > 40) {
      pairLeftInner = (measureLeftRoom?.() ?? Infinity) < 16
      pairLeftInnerAt = now
    }
    return pairLeftInner
  }
  /** pos 处的块在分栏行的第二列及以后:它的 ⠿ 落在列缝里,左边没有「越过 ⠿」的地方 → 左缘 EDGE 带照旧
   *  (在深处两列之间插一列只有这条路;照 Notion 分道只改顶层与首列)。 */
  const inLaterCell = (view: EditorView, pos: number): boolean => {
    const $p = view.state.doc.resolve(pos)
    for (let d = $p.depth; d >= 1; d--) if ($p.node(d).type.name === 'amadeusColumnCell') return $p.index(d - 1) > 0
    return false
  }

  // ── 分栏行下方落点(第5振):指针越过行底 → 落点=行后顶层,整宽横线。与 pairRef 同一套
  // 捕获期 drop 单点路由;横线复用 .unified-drop-line 样式(关掉入场动画,拖拽逐 tick 重定位不重播)。
  // 存行 **DOM 元素**而非裸 pos(Codex 第5振评审 P2:悬停期若有外部回灌事务,缓存 pos 可能
  // 巧合指到别的行,类型校验照过但落点错) —— drop 时对仍连接的元素现场 posAtDOM。
  /** 拖拽=复制的判据,与 PM 自身 drop 路径逐字对齐(prosemirror-view dragCopyModifier:
   *  mac=Alt、其余=Ctrl)。必须同源:否则「默认落点 Alt 复制、拖成列 Alt 却是移动」两套手感。 */
  const dragCopies = (e: DragEvent): boolean => (/Mac/i.test(navigator.platform) ? e.altKey : e.ctrlKey)

  /** 跨块选区覆盖到的**顶层块**边界(整节点对齐);不是跨块选区返回 null。
   *  与 UnifiedPage 的 ⠿ 菜单共用同一份判定(经 BlockLayer.topRangeOf 暴露),别再抄第二份。 */
  const topRangeOf = (view: EditorView): { from: number; to: number } | null => {
    const sel = view.state.selection
    if (!(sel instanceof TextSelection) || sel.empty || sel.$from.sameParent(sel.$to)) return null
    const top = ($p: ResolvedPos): number => {
      let d = $p.depth
      while (d >= 1 && !['doc', 'amadeusColumnCell'].includes($p.node(d - 1).type.name)) d--
      return d
    }
    const df = top(sel.$from)
    const dt = top(sel.$to)
    if (df < 1 || dt < 1) return null
    // ⚠️ 两端必须同一个父容器:一端在分栏 cell 内、一端在 doc 顶层时,doc.slice 得到的是
    //    openStart=2 的**开片**,直接拿 .content 去 insert 会把整只 amadeusColumnRow 切开搬走,
    //    还会复制出 anchor 重复的 cell(fixAnchor 只补空锚、不查重)→ layout 与锚一对多。
    //    这种跨界选区是框选的常规产物(topBlockEls 故意把 cell 直接子也列进去),必须挡住。
    if (sel.$from.node(df - 1) !== sel.$to.node(dt - 1)) return null
    return { from: sel.$from.before(df), to: sel.$to.after(dt) }
  }

  /** 抓取点所在段落的「tab 缩进子树」范围:段落 + 紧随其后、缩进更深的连续段落。
   *  (2026-08-19 用户实报,AFFiNE/Notion 同款:带子块的块,选中/拖动都是整体。)
   *  只认 doc 顶层与分栏 cell(与 topRangeOf 的容器名单一致;卡内抓取维持单块,闭合锚轮再扩);
   *  列表/引用等结构块自带整体性,不在此列。单段(无更深后继)返回 null。 */
  const indentSubtreeOf = (view: EditorView, pos: number, node: ProseNode): { from: number; to: number } | null => {
    if (node.type.name !== 'paragraph') return null
    const $p = view.state.doc.resolve(pos)
    const parent = $p.parent
    if (!['doc', 'amadeusColumnCell'].includes(parent.type.name)) return null
    const base = Number(node.attrs.indent ?? 0)
    const idx = $p.index()
    let end = pos + node.nodeSize
    let kids = 0
    for (let i = idx + 1; i < parent.childCount; i++) {
      const sib = parent.child(i)
      if (sib.type.name !== 'paragraph' || Number(sib.attrs.indent ?? 0) <= base) break
      end += sib.nodeSize
      kids++
    }
    return kids ? { from: pos, to: end } : null
  }

  /** 折起的标题正在整节拖(B-04,beginBlockDrag 换成了盖住整节的块选区):标题的原位置;否则 null。 */
  let foldDragHead: number | null = null
  /** 本层(beginBlockDrag)起的这次拖动的切片对象 = 它的身份(dropTargets 的 DragSource.token):window 捕获期那道
   *  来源闸只管它。别的拖动(PM 自己起的、外部拖入)不归那道闸,哪怕 dataset.dragging 残留成 'true'。 */
  let blockDragSlice: object | null = null
  /** 整批拖落下的善后:区间里的折叠锚跟着内容走(否则删除点上的邻居标题会「继承」折叠),
   *  折叠标题整节拖的选区还原成新位置上标题的块选中。 */
  const settleFoldedDrag = (state: EditorState, tr: Transaction, range: { from: number; to: number }, insertAt: number, copy: boolean): void => {
    carryFolds(state, tr, { from: range.from, to: range.to, newStart: insertAt, copy })
    unfoldNewlyHidden(state, tr, { from: range.from, to: range.to, newStart: insertAt })
    if (foldDragHead === range.from && tr.doc.nodeAt(insertAt)?.type.name === 'heading') {
      tr.setSelection(NodeSelection.create(tr.doc, insertAt))
      foldDragHead = null
    }
  }
  /** 跨块选区的整批拖:落点按「指针在目标块中线上/下」定前/后,删+插一个事务。
   *  为什么不交给 PM/落点插件:TextSelection.content() 是 openStart/openEnd=1 的**开片**,
   *  drop 时 replaceRange 会把它并进落点块 —— 实测只搬走第一块,后面几块留在原地(M2 首红)。
   *  这里按整节点边界切一个**闭片**,再自己删+插,整批语义才成立。
   *  顺带兑现「落回原处 = no-op」:落点落在自己范围内直接放弃,不产生空事务/空撤销步。 */
  /** 拖到末块之下 = 搬到文档末尾(顶层)。单块(NodeSelection,含整卡)与跨块选区(缩进子树/
   *  框选)都收;已在末尾 = no-op 不造空撤销步。 */
  const executeMoveToTail = (view: EditorView, copy: boolean): boolean => {
    const { state } = view
    const end = state.doc.content.size
    const range = topRangeOf(view)
    if (range) {
      if (!copy && range.to === end) return true
      let content = state.doc.slice(range.from, range.to).content
      if (copy) {
        // 跨块选区可能盖到整卡(topRangeOf 对卡内选区爬升到卡边界):复制必须当场铸新锚+报宿主,
        // 绝不留给 normalizer(理由与漏报后果见 mintCardCopies 顶注,C89 系仪器)。
        const r = mintCardCopies(state.doc, content)
        content = r.content
        if (r.minted.length) hooks.onCardsMinted?.(r.minted)
      }
      let tr = state.tr
      if (!copy) tr = tr.delete(range.from, range.to)
      const insertAt = tr.mapping.map(end)
      tr = tr.insert(insertAt, content)
      settleFoldedDrag(state, tr, range, insertAt, copy)
      tr.setMeta('amxColumns', true)
      view.dispatch(tr.scrollIntoView())
      return true
    }
    const sel = state.selection
    if (!(sel instanceof NodeSelection)) return false
    if (!copy && sel.to === end) return true
    const dragged = sel.node
    const moved = dragged.type.name === 'list_item' ? sel.$from.parent.type.create(sel.$from.parent.attrs, dragged) : dragged
    let tr = state.tr
    if (!copy) tr = tr.delete(sel.from, sel.to)
    tr = tr.insert(tr.mapping.map(end), moved)
    tr.setMeta('amxColumns', true)
    view.dispatch(tr.scrollIntoView())
    return true
  }

  const executeMoveBlocks = (view: EditorView, e: DragEvent, copy: boolean): boolean => {
    const range = topRangeOf(view)
    if (!range) return false
    const hit = topBlockAtY(view, e.clientY)
    if (!hit) return false
    const r = hit.el.getBoundingClientRect()
    const at = e.clientY > r.top + r.height / 2 ? hit.pos + hit.node.nodeSize : hit.pos
    if (at >= range.from && at <= range.to) return true // 落回自己身上:吞掉,什么都不做
    let content = view.state.doc.slice(range.from, range.to).content
    if (copy) {
      // 同 executeMoveToTail:选区盖到整卡时,副本落在原卡**之前**是常态(画布模式 clientY 扫描
      // 与 doc 序无关)—— 靠 normalizer 事后换锚会劫走原卡锚(C89a 修前红),必须当场铸+报宿主。
      const r2 = mintCardCopies(view.state.doc, content)
      content = r2.content
      if (r2.minted.length) hooks.onCardsMinted?.(r2.minted)
    }
    unfoldOver(view, at) // 折叠标题下缘 = 隐藏小节之内:先展开,否则整批块一落下就看不见
    let tr = view.state.tr
    if (!copy) tr = tr.delete(range.from, range.to)
    const insertAt = tr.mapping.map(at)
    tr = tr.insert(insertAt, content)
    settleFoldedDrag(view.state, tr, range, insertAt, copy)
    tr.setMeta('amxColumns', true)
    view.dispatch(tr.scrollIntoView())
    return true
  }

  /** 拖到列表项右缘 → 放进它当子项(AFFiNE edge==='right' 的 md 可表示形态)。
   *  落点位置 = 目标项内容末尾;它已经有子列表就并进去,没有就新建一层同类列表。 */
  const executeMoveIntoList = (view: EditorView, targetPos: number, copy: boolean): boolean => {
    const { state } = view
    const sel = state.selection
    if (!(sel instanceof NodeSelection)) return false
    const target = state.doc.nodeAt(targetPos)
    if (!target || target.type.name !== 'list_item') return false
    if (targetPos >= sel.from && targetPos < sel.to) return false // 落到自己身上
    const listItem = state.schema.nodes.list_item
    const bullet = state.schema.nodes.bullet_list
    if (!listItem || !bullet) return false
    const dragged = sel.node
    if (dragged.type.name === 'amadeusColumnRow' || dragged.type.name === 'amadeusColumnCell') return false
    const item = dragged.type.name === 'list_item' ? dragged : listItem.createAndFill(null, dragged)
    if (!item) return false
    const last = target.child(target.childCount - 1)
    const hasNested = target.childCount > 1 && /_list$/.test(last.type.name)
    let tr = state.tr
    if (!copy) tr = tr.delete(sel.from, sel.to)
    const tPos = tr.mapping.map(targetPos)
    const tNode = tr.doc.nodeAt(tPos)
    if (!tNode || tNode.type.name !== 'list_item') return false
    const at = hasNested ? tPos + tNode.nodeSize - 2 : tPos + tNode.nodeSize - 1
    tr = tr.insert(at, hasNested ? item : (last.type.name.endsWith('_list') ? last.type : bullet).create(null, item))
    // 选中落下的那一项再滚:删源之后选区留在源处,直接 scrollIntoView 会把视图拽回起拖的地方
    // (贴边自动滚了很远再松手时一跳几百 px)。
    try {
      tr.setSelection(NodeSelection.create(tr.doc, hasNested ? at : at + 1))
    } catch { /* 选不中就保持原选区 */ }
    tr.setMeta('amxColumns', true)
    view.dispatch(tr.scrollIntoView())
    return true
  }

  /** 这台编辑器此刻在不在画布模式(`.amx-canvas` 挂在 pane 级 .unified-body 上)。 */
  const inCanvas = (view: EditorView): boolean => !!view.dom.closest('.unified-body')?.classList.contains('amx-canvas')

  /** 一个父节点的子块里,按指针纵坐标定的插入位置(上半 = 该块之前,下半 = 该块之后)。 */
  const dropPosAmong = (view: EditorView, parent: ProseNode, start: number, e: DragEvent): number => {
    let off = start
    for (let i = 0; i < parent.childCount; i++) {
      const child = parent.child(i)
      const dom = view.nodeDOM(off)
      const r = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null
      if (r && e.clientY <= r.bottom) return e.clientY > r.top + r.height / 2 ? off + child.nodeSize : off
      off += child.nodeSize
    }
    return off
  }

  /** 主卡(自然流)里的落点。**只数非卡子节点**,兜底恒是卡片区起点 —— 见下面那条不变式。 */
  const dropPosInMain = (view: EditorView, e: DragEvent): number => {
    const doc = view.state.doc
    const card = view.state.schema.nodes.amadeusCanvasCard
    let at = 0
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i)
      if (child.type === card) return at // 卡片区起点:再往后就是「卡与卡之间」,禁区
      const dom = view.nodeDOM(at)
      const r = dom instanceof HTMLElement ? dom.getBoundingClientRect() : null
      if (r && e.clientY <= r.bottom) return e.clientY > r.top + r.height / 2 ? at + child.nodeSize : at
      at += child.nodeSize
    }
    return at
  }

  /** 画布模式的落点路由(2026-08-18,用户实报)。
   *
   *  ⚠️ **不变式:画布模式下,块拖拽绝不允许在「卡与卡之间」的 doc 顶层插入。** 那会打断尾部连续
   *  卡片区 → canvasNormalizer 立刻把断点之前的卡**全部就地拆壳**,锚以 `<!-- a k1 -->` 的字面形态
   *  显形在正文里、cards 同时掉枚。两段都是实测的:
   *   · 落点插件在画布模式下算出来的位置**与指针无关** —— 卡片是绝对定位,view.dom 的子元素矩形
   *     彼此重叠、DOM 序 ≠ 视觉序,它那套「逐块扫上下边沿」失去前提。瞄准另一张卡的正文/顶边/底边,
   *     三次落点完全一样(都掉进主卡)。
   *   · 顶层插在两张卡之间 → 前一张卡当场拆壳、锚显形。
   *  所以这一层在画布模式下**全接管**:指针压在哪张卡上就落进那张卡,否则落进主卡自然流(位置钳在
   *  卡片区之前)。两条路都产生不了禁区里的位置。 */
  const executeDropInCanvas = (view: EditorView, e: DragEvent, copy: boolean): boolean => {
    const sel = view.state.selection
    if (!(sel instanceof NodeSelection)) return false
    const card = view.state.schema.nodes.amadeusCanvasCard
    if (!card) return false
    // ⚠️ 舞台空白区不归这里:那是 canvasStage 的 onStageDrop(普通块「拖出成卡」/ 已有卡「搬到
    //    落点」)。判据必须是「落点在编辑器 DOM 之内」,而且必须排在下面的卡片吞判**之前** ——
    //    2026-08-18 用户实报「⠿ 拖卡没反应」的根因之一就是这两句次序反了:凡卡片拖拽一律被吞,
    //    连拖到空白重新摆位也被吃掉(还顺手清了 view.dragging,舞台的 drop 根本收不到)。
    const t = e.target as HTMLElement | null
    if (!t || !view.dom.contains(t)) return false
    // 卡拖进**编辑器区域**(主卡/别的卡)= 卡内出现卡锚,重开时 fold 的「末卡之后不许还有别的锚」
    // 当场拒折,**整篇画布消失** —— 这条毁档防线只吞「落点在编辑器里」的卡拖拽(no-op 远好过毁档)。
    if (sel.node.type === card) return true
    const el = t.closest?.('.amx-ucard') as HTMLElement | null
    let at: number
    if (el) {
      let pos: number
      try {
        pos = view.posAtDOM(el, 0) - 1
      } catch {
        return false
      }
      const node = view.state.doc.nodeAt(pos)
      if (node?.type !== card) return false
      at = dropPosAmong(view, node, pos + 1, e)
    } else {
      at = dropPosInMain(view, e)
    }
    if (at >= sel.from && at <= sel.to) return true // 落回自己身上:吞掉,不产生空事务
    let tr = view.state.tr
    if (!copy) tr = tr.delete(sel.from, sel.to)
    tr = tr.insert(tr.mapping.map(at), sel.node)
    tr.setMeta('amxColumns', true)
    view.dispatch(tr.scrollIntoView())
    return true
  }

  // ── 文档模式的卡片拖拽(2026-08-31,用户实报「文档模式拖不动卡」)。─────────────────────
  //  病根 = 「精确落点 × 完整性闸」的叠加:精确落点插件按「最近块边」取落点,而文档模式相邻卡缝
  //  只有几 px,最近边几乎总在**卡内** —— 卡进卡 = canvasIntegrityGuard 整笔拒(嵌套卡锚进卡辖域
  //  = 重开整篇拒折的毁档防线),于是指示线照画、松手被吞:线在撒谎,纯卡文档里整卡处处不可落。
  //  画布模式有 executeDropInCanvas 全接管,文档模式此前没有对应物 —— 这一支就是它:
  //   · 拖动单位 = 卡的**族段**(卡 + 紧随其后的后代卡;runEndOf 与画层级框/orderUnder 同一把尺)。
  //     只搬卡自己会把父段劈成两半:后代还认爹、却落在父段之外,「排序始终在父 Card 内」当场破
  //     (canvasStage.orderUnder 的 Codex 08-20 告诫,同一条)。
  //   · 落点 = 顶层**单元**(族段 / 普通块)的前/后缝,按指针 y 对单元中线取边。永不产出
  //     「劈开别人族段」或「卡进卡」的位置;指示线与落点出自同一函数 = 线说真话。
  //   · 搬走带爹的卡 = **摘爹**(hooks.onCardDetach,tree 真源在 fm、交互层写不了):文档模式把卡
  //     拖离父段就是「移出去」,留着旧关系 = 缩进框错位的潜在不变式漏洞。父是主卡哨兵 `m:` /
  //     悬空值不摘(那条关系在文档模式不可见,别动);Alt 复制不摘(原卡没动,副本由 normalizer
  //     换新锚,新锚无 tree 条目 = 自由卡)。
  interface CardDocDrop { at: number; lineEl: HTMLElement; edge: 'top' | 'bottom'; expandFold?: number }

  /** doc 顶层的全部卡(锚/顶层序号/位置)。idx 是**顶层子节点序号**(runEndOf 的口径,非数组下标)。 */
  const cardItemsOf = (view: EditorView): Array<{ anchor: string; idx: number; pos: number; size: number }> => {
    const card = view.state.schema.nodes.amadeusCanvasCard
    const items: Array<{ anchor: string; idx: number; pos: number; size: number }> = []
    if (!card) return items
    view.state.doc.forEach((node, offset, index) => {
      if (node.type === card) items.push({ anchor: String(node.attrs.anchor), idx: index, pos: offset, size: node.nodeSize })
    })
    return items
  }

  /** 文档模式卡拖拽的落点(dragover 画线与 drop 执行共用 —— 两边必须同源,线才诚实)。
   *  顶层按「单元」扫:卡的族段合并成一个单元,普通块各自一单元;指针所在单元按中线取前/后缝。 */
  const resolveCardDocDrop = (view: EditorView, e: DragEvent): CardDocDrop | null => {
    const doc = view.state.doc
    const card = view.state.schema.nodes.amadeusCanvasCard
    if (!card) return null
    const tree = hooks.canvasTree?.() ?? {}
    const items = cardItemsOf(view)
    const runHead = new Map<number, number>() // 族段首卡的 items 下标 → 段尾(不含)
    for (let i = 0; i < items.length;) {
      const end = runEndOf(items, i, tree)
      runHead.set(i, end)
      i = end
    }
    const elAt = (p: number): HTMLElement | null => {
      const d = view.nodeDOM(p)
      return d instanceof HTMLElement ? d : null
    }
    const units: Array<{ from: number; to: number; firstEl: HTMLElement | null; lastEl: HTMLElement | null; foldPos?: number }> = []
    let pos = 0
    let itemIdx = 0
    let skipUntil = -1 // 折叠小节的隐藏区:整段并进标题单元,区内子节点(含卡)不再各自成单元
    for (let i = 0; i < doc.childCount; i++) {
      const child = doc.child(i)
      if (pos < skipUntil) {
        if (child.type === card) itemIdx++
        pos += child.nodeSize
        continue
      }
      if (child.type === card) {
        const end = runHead.get(itemIdx) // 段内非首卡拿不到 = 已并入前一单元,跳过
        if (end != null) {
          const last = items[end - 1]
          units.push({ from: pos, to: last.pos + last.size, firstEl: elAt(pos), lastEl: elAt(last.pos) })
        }
        itemIdx++
      } else {
        // 折叠标题 = 标题 + 隐藏小节一个单元(Codex 08-31 medium):各自独立对待的话,标题下缘的
        // 落点恰好落进 display:none 的小节里 —— 线画在明处、卡掉进暗处「当场消失」。
        // ⚠️ 只挪到 foldedSectionAfter 还不够:小节的结构边界是「下一枚同级标题」,卡不像
        //    键盘层插的同级标题那样自己终结小节 —— 落在 after 位下次重算隐藏区照样把卡吞回暗处。
        //    所以下缘落卡 = **先展开该标题再插**(Notion 收起态 toggle 的同款语义;expandFold
        //    由 executeCardDropInDoc 消费);隐藏区里的块一概不可当落点。
        let to = pos + child.nodeSize
        let foldPos: number | undefined
        if (child.type.name === 'heading' && foldStateAt(view, pos) === 'folded') {
          const after = foldedSectionAfter(view.state, pos)
          if (after != null) {
            to = after
            skipUntil = after
            foldPos = pos
          }
        }
        units.push({ from: pos, to, firstEl: elAt(pos), lastEl: elAt(pos), foldPos })
      }
      pos += child.nodeSize
    }
    let lastSeen: CardDocDrop | null = null
    for (let ui = 0; ui < units.length; ui++) {
      const u = units[ui]
      if (!u.firstEl || !u.lastEl) continue // 元素刚被换掉:跳过这一单元
      const top = u.firstEl.getBoundingClientRect().top
      const bottom = u.lastEl.getBoundingClientRect().bottom
      lastSeen = { at: u.to, lineEl: u.lastEl, edge: 'bottom', expandFold: u.foldPos }
      if (e.clientY > bottom) continue
      // ⚠️ 上缘与「前一单元的下缘」是同一个结构位置(顶层节点连续):前一单元是折叠标题时,
      //    这里也得带上它的 expandFold —— 否则从缝隙上半/下一标题上半落卡,插进的还是小节
      //    结构之内,重算隐藏区照样吞卡(Codex 二轮 medium)。位置在自己小节之外的普通上缘,
      //    positional 前驱不是折叠单元,expandFold 自然是 undefined。
      const before = ui > 0 ? units[ui - 1] : null
      return e.clientY <= (top + bottom) / 2
        ? { at: u.from, lineEl: u.firstEl, edge: 'top', expandFold: before && before.foldPos != null && before.to === u.from ? before.foldPos : undefined }
        : lastSeen
    }
    return lastSeen // 指针在末单元之下 = 插到文末
  }

  /** 完整落点计划:落点 + 被拖族段范围 + 是否落回自己(no-op)。非卡拖拽 → null。 */
  const planCardDocDrop = (view: EditorView, e: DragEvent): { drop: CardDocDrop; range: { from: number; to: number }; self: boolean } | null => {
    const sel = view.state.selection
    const card = view.state.schema.nodes.amadeusCanvasCard
    if (!card || !(sel instanceof NodeSelection) || sel.node.type !== card) return null
    const drop = resolveCardDocDrop(view, e)
    if (!drop) return null
    const tree = hooks.canvasTree?.() ?? {}
    const items = cardItemsOf(view)
    const di = items.findIndex((it) => it.pos === sel.from)
    if (di < 0) return null
    const last = items[runEndOf(items, di, tree) - 1]
    const range = { from: sel.from, to: last.pos + last.size }
    return { drop, range, self: drop.at >= range.from && drop.at <= range.to }
  }

  const executeCardDropInDoc = (view: EditorView, e: DragEvent, copy: boolean): boolean => {
    const sel = view.state.selection
    const card = view.state.schema.nodes.amadeusCanvasCard
    if (!card || !(sel instanceof NodeSelection) || sel.node.type !== card) return false
    const plan = planCardDocDrop(view, e)
    if (!plan || plan.self) return true // 吞掉:no-op 远好过退回默认路径塞进非法位再被闸拒
    let content = view.state.doc.slice(plan.range.from, plan.range.to).content
    if (copy) {
      // Alt 复制:副本**此刻就铸新锚**+报宿主(理由与漏报后果见 mintCardCopies 顶注,Codex 08-31
      // high ×2)。原卡锚永不动;副本不带 tree 条目 = 自由卡(既定口径)。
      const r = mintCardCopies(view.state.doc, content)
      content = r.content
      if (r.minted.length) hooks.onCardsMinted?.(r.minted)
    }
    // 折叠标题下缘的落点在小节结构之内 —— 先展开再插,否则卡进了 display:none(见 resolver 注释)。
    // toggleFoldAt 只动会话态 deco,不产生 doc step,at 不用重算。
    if (plan.drop.expandFold != null && foldStateAt(view, plan.drop.expandFold) === 'folded') toggleFoldAt(view, plan.drop.expandFold)
    let tr = view.state.tr
    if (!copy) tr = tr.delete(plan.range.from, plan.range.to)
    tr = tr.insert(tr.mapping.map(plan.drop.at), content)
    tr.setMeta('amxColumns', true)
    view.dispatch(tr.scrollIntoView())
    if (!copy) {
      const anchor = String(sel.node.attrs.anchor)
      const tree = hooks.canvasTree?.() ?? {}
      const parent = tree[anchor]
      // 只摘「父是在场卡锚」的关系:主卡哨兵/悬空父在文档模式本就不可见,别动(canvasEdit.depthOf 同口径)。
      if (typeof parent === 'string' && cardItemsOf(view).some((it) => it.anchor === parent)) hooks.onCardDetach?.([anchor])
    }
    return true
  }

  /** OS 文件拖入时的落点(与块拖拽两套指示互斥:文件那条只画线、不参与块路由)。 */
  // ⚠️ 浮层几何的两个补偿量(2026-08-15 PM-under-transform spike 实测后加,仪器 unified-scale.check.cjs):
  //    编辑器将来住在画布卡片里 = `transform: scale(k)` 的子树,而这层原来只除 zoomOf。
  //    ① zoomOf 读的是 currentCSSZoom,**transform 不进那个量** → 视口 rect ÷ 1 再被同一个 transform
  //       缩放一次 = k² 级偏差(实测 k=2 时把手偏 94px);
  //    ② 祖先一有 transform,`position: fixed` 的包含块就从视口变成那个祖先 → 直接写视口 px 整体
  //       偏一个卡片位(实测 k=1 也偏 245px)。
  //    两者都退化成老行为(无 transform 时 ①=zoomOf、②={0,0}),所以普通笔记路径零变化。
  /** 命中的顶层块(块位 + 画线的元素 + 指针在下半)。drop 时核对 nodeDOM(pos) 仍是 el 再解析,理由同 belowRef。 */
  let fileDropRef: { pos: number; el: HTMLElement; lower: boolean } | null = null
  let childRef: { targetPos: number; el: HTMLElement } | null = null
  let belowRef: { rowEl: HTMLElement } | null = null
  /** 分栏行内的落点(见 planCellDrop)。存 DOM 元素而非裸 pos:drop 时现场解析,理由同 belowRef。 */
  let cellDropRef: { cellEl: HTMLElement; lineEl: HTMLElement; pos: number; edge: 'top' | 'bottom'; tail: boolean; self: boolean } | null = null
  let quoteDrop = false
  /** 末块之下 = 顶层文末落点(2026-08-19 闭合锚:末块是卡时这里成了合法且常用的落点,
   *  此前无人认领 → 拖到末卡之下静默没反应)。 */
  let tailRef = false
  let hline: HTMLDivElement | null = null
  const ensureHline = (view: EditorView): HTMLDivElement => {
    if (hline && hline.isConnected) return hline
    hline = document.createElement('div')
    hline.className = 'unified-drop-line'
    hline.style.display = 'none'
    hline.style.animation = 'none'
    ;(view.dom.parentElement ?? document.body).appendChild(hline)
    return hline
  }
  const showHline = (view: EditorView, rowEl: HTMLElement, indent = 0, edge: 'bottom' | 'top' = 'bottom'): void => {
    const dom = ensureHline(view)
    const z = visualScale(view.dom)
    const o = overlayOrigin(dom)
    const r = rowEl.getBoundingClientRect()
    const y = edge === 'top' ? r.top - 6 : r.bottom + 6 // top:卡拖拽的「插到单元之前」画在上缘
    dropRetarget(dom, `${dropIdOf(rowEl)}:${edge}:${indent}`)
    dom.style.display = 'block'
    dom.style.width = `${Math.max(0, r.width - indent) / z}px`
    dom.style.transform = `translate(${Math.round((r.left + indent - o.x) / z)}px, ${Math.round((y - o.y) / z)}px)`
  }
  const hideHline = (): void => dropHide(hline)
  /** 这个块能不能当「拖到左右缘成列」的配对目标 —— **判据必须与 executePair 逐字同源**:
   *  行只允许顶级,所以目标要么在 doc 顶层,要么在顶级行的 cell 里。列表第 2 项起、卡内块都不满足,
   *  而竖线只看 EDGE 距离 —— 不同源就会「竖线明晃晃地在、松手零反应」(dropGuard 之后更明显)。 */
  const pairable = (view: EditorView, pos: number): boolean => {
    const $t = view.state.doc.resolve(pos)
    if ($t.depth === 0) return view.state.doc.nodeAt(pos)?.type.name !== 'amadeusCanvasCard' // 卡进 cell 被完整性闸整笔拒
    for (let d = $t.depth; d >= 1; d--) if ($t.node(d).type.name === 'amadeusColumnRow') return d === 1
    return false
  }

  /** 元素在画面上真有盒子(折叠小节里的块是 display:none,rect 全 0 —— 拿它当落点 = 零宽的
   *  不可见线 + 块掉进隐藏区,「线画在明处、块掉进暗处」那条老账的同款)。 */
  const boxed = (el: unknown): el is HTMLElement => el instanceof HTMLElement && el.getClientRects().length > 0

  /** 引用/callout 内按可见正文块的上下边沿定落点。库按线段端点距离只取八个候选，
   *  宽表格的单元格边沿会挤掉目标折叠标题；这里只看指针所在容器，特殊块与多块同规。 */
  const planQuoteDrop = (view: EditorView, event: DragEvent): { at: number; lineEl: HTMLElement; edge: 'top' | 'bottom'; self: boolean } | null => {
    if (inCanvas(view)) return null
    const sel = view.state.selection
    const range = sel instanceof NodeSelection ? { from: sel.from, to: sel.to } : topRangeOf(view)
    if (!range) return null
    const el = event.target instanceof Element ? event.target.closest('blockquote') : null
    if (!(el instanceof HTMLElement) || !view.dom.contains(el)) return null
    let pos: number
    try { pos = view.posAtDOM(el, 0) - 1 } catch { return null }
    const node = view.state.doc.nodeAt(pos)
    if (node?.type.name !== 'blockquote' || view.nodeDOM(pos) !== el) return null
    // 卡片与分栏骨架有自己的完整性契约，不能嵌入引用。
    const content = view.state.doc.slice(range.from, range.to).content
    let forbidden = false
    content.descendants((n) => { if (['amadeusCanvasCard', 'amadeusColumnRow', 'amadeusColumnCell'].includes(n.type.name)) forbidden = true })
    if (forbidden) return null
    const head = !!node.firstChild?.isTextblock && CALLOUT_HEAD_RE.test(node.firstChild.textContent)
    const titleEl = view.nodeDOM(pos + 1)
    if (head && boxed(titleEl)) {
      const r = titleEl.getBoundingClientRect()
      if (event.clientY < r.top + r.height / 2) return null
    }
    let best: { at: number; lineEl: HTMLElement; edge: 'top' | 'bottom'; distance: number } | null = null
    node.forEach((child, offset) => {
      const at = pos + 1 + offset
      const lineEl = view.nodeDOM(at)
      if (!boxed(lineEl)) return
      const r = lineEl.getBoundingClientRect()
      const edge = event.clientY < r.top + r.height / 2 ? 'top' : 'bottom'
      const distance = Math.abs(event.clientY - (edge === 'top' ? r.top : r.bottom))
      if (!best || distance < best.distance) best = { at: edge === 'top' ? at : at + child.nodeSize, lineEl, edge, distance }
    })
    if (!best) return null
    const target = best as { at: number; lineEl: HTMLElement; edge: 'top' | 'bottom'; distance: number }
    return { ...target, self: target.at >= range.from && target.at <= range.to }
  }

  const executeQuoteDrop = (view: EditorView, event: DragEvent, copy: boolean): boolean => {
    const plan = planQuoteDrop(view, event)
    if (!plan) return false
    if (plan.self) return true
    const { state } = view
    const sel = state.selection
    const range = sel instanceof NodeSelection ? { from: sel.from, to: sel.to } : topRangeOf(view)
    if (!range) return false
    const content = sel instanceof NodeSelection && sel.node.type.name === 'list_item'
      ? Fragment.from(sel.$from.parent.type.create(sel.$from.parent.attrs, sel.node))
      : state.doc.slice(range.from, range.to).content
    const tr = copy ? state.tr : state.tr.delete(range.from, range.to)
    const at = tr.mapping.map(plan.at)
    const $at = tr.doc.resolve(at)
    if ($at.parent.type.name !== 'blockquote' || !$at.parent.canReplace($at.index(), $at.index(), content)) return false
    tr.insert(at, content)
    settleFoldedDrag(state, tr, range, at, copy)
    unfoldCalloutsForInsert(tr, at, at + content.size)
    tr.setSelection(content.childCount === 1 && NodeSelection.isSelectable(content.firstChild!)
      ? NodeSelection.create(tr.doc, at)
      : TextSelection.between(tr.doc.resolve(at), tr.doc.resolve(at + content.size)))
    tr.setMeta('amxColumns', true).setMeta('uiEvent', 'drop')
    view.dispatch(tr.scrollIntoView())
    view.focus()
    return true
  }

  /** 纵坐标 y 落在哪个**顶层块**上(看不见的折叠块不算)。块位从 doc 正着数,DOM 只拿来量矩形 ——
   *  别从 DOM 反推(`posAtDOM(el, 0) - 1`):有 contentDOM 的块 posAtDOM 给内容起点,减 1 恰是块前位;
   *  hr 这类叶子块给的就是块前位,再减 1 要么落进上一块里解析成 null(松手零反应),要么落到相邻的
   *  上一条 hr 上(错一格)。
   *  y 不在任何块的矩形里(块与块之间的外边距、1px 高的 hr 两侧)→ 取**纵向最近**的那块,不回 null:
   *  拖拽事件的 clientY 是整数(Chromium 截断),块矩形却常在小数像素上(上方标题框撑高 41px、行高 33.15px 之类
   *  都会让下面整页错开零点几像素)—— 1px 高的 hr 占 [266.375, 267.375] 时,指针压在它上面报的是 266,严格包含
   *  判不中;块缝里同理。回 null 的调用方只能沿用上一次的落点:线停在上一块、文件落到上一块之后(线在撒谎)。
   *  缝里取最近的块,调用方再按上 / 下半定前后 —— 缝上方那块的「之后」与下方那块的「之前」是同一个位置,不会错格。 */
  const topBlockAtY = (view: EditorView, y: number): { pos: number; node: ProseNode; el: HTMLElement } | null => {
    const doc = view.state.doc
    let best: { pos: number; node: ProseNode; el: HTMLElement } | null = null
    let bestD = Infinity
    for (let i = 0, pos = 0; i < doc.childCount; pos += doc.child(i).nodeSize, i++) {
      const el = view.nodeDOM(pos)
      if (!boxed(el)) continue
      const r = el.getBoundingClientRect()
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
      if (d === 0) return { pos, node: doc.child(i), el }
      if (d < bestD) {
        bestD = d
        best = { pos, node: doc.child(i), el }
      }
    }
    return best
  }

  /** 分栏行内的落点:指针落在某列的横向范围里 → 落点就在**那一列**内(直接子块之间的缝,末块
   *  之下 = 列末)。为什么不交给落点插件:①它把 cell 的上下沿(行内位置)也当候选,那里放不下块;
   *  ②它按「到线段两端点」的距离排序,窄列的短线端点更近 —— 指针在这一列下方却被另一列抢走;
   *  ③它只问最近 8 个候选,另一列若有一串短块会把本列的候选整个挤出去 = 不出线也不落。
   *  dragover 画线与 drop 执行共用这一份判定(线说真话)。三种情况交回插件/原路:
   *  列缝(不归任何列)、指针在容器块里面(列表 / callout / 表格:插件能落进容器,嵌套边沿也更细)、
   *  配对区(那是「成新列」):块右缘 ≤EDGE;左缘 ≤EDGE 只在非首列、或这次拖动 ⠿ 左边没地方时
   *  (首列与顶层照 Notion 分道,左缘以内是换位,拼左栏在左页边越过 ⠿)。与 onDrag 的竖线判据同源。 */
  interface CellDrop { cellEl: HTMLElement; lineEl: HTMLElement; pos: number; edge: 'top' | 'bottom'; tail: boolean; self: boolean }
  const planCellDrop = (view: EditorView, e: DragEvent): CellDrop | null => {
    const sel = view.state.selection
    const copy = dragCopies(e)
    /** 落回自身 = 不出线、drop 吞成 no-op(与落点插件的 isDraggingToItself 同义)。 */
    const selfAt = (at: number): boolean => !copy && sel instanceof NodeSelection && at >= sel.from && at <= sel.to
    for (const rowEl of view.dom.querySelectorAll<HTMLElement>(':scope > .amx-ucolrow')) {
      const rr = rowEl.getBoundingClientRect()
      if (e.clientY < rr.top || e.clientY > rr.bottom || e.clientX < rr.left || e.clientX > rr.right) continue
      let ci = -1
      for (const cellEl of Array.from(rowEl.children)) {
        if (!boxed(cellEl) || !('amxColcell' in cellEl.dataset)) continue
        ci++
        const cr = cellEl.getBoundingClientRect()
        if (e.clientX < cr.left || e.clientX > cr.right) continue
        try {
          const cellPos = view.posAtDOM(cellEl, 0) - 1
          const cell = view.state.doc.nodeAt(cellPos)
          if (cell?.type.name !== 'amadeusColumnCell') return null
          let pos = cellPos + 1
          let lastEl: HTMLElement | null = null
          for (let i = 0; i < cell.childCount; i++) {
            const child = cell.child(i)
            const el = view.nodeDOM(pos)
            if (boxed(el)) {
              const r = el.getBoundingClientRect()
              if (e.clientY <= r.bottom) {
                if (e.clientY >= r.top) {
                  // 容器块里面交回插件(评审二:pickBlockAt 从 callout/表格内部一路爬到外壳,拿「命中
                  // 更深节点」当判据永远不成立 —— 列内拖不进 callout,列表的线还忽整只忽逐项地跳)。
                  // 文本块与原子块(段落、标题、代码块、图片段、分割线)整块接管:高块中段的死区在这类块上。
                  if (!child.isTextblock && !child.isAtom) return null
                  // 配对区量的元素与 onDrag 的竖线同一个(居中图片段量图本身,不是整段 <p>)
                  const vr = visualBlockElement(el).getBoundingClientRect()
                  if (((ci > 0 || leftPairInner()) && e.clientX <= vr.left + EDGE) || e.clientX >= vr.right - EDGE) return null // 配对区
                }
                const before = e.clientY <= r.top + r.height / 2
                const at = before ? pos : pos + child.nodeSize
                return { cellEl, lineEl: el, pos, edge: before ? 'top' : 'bottom', tail: false, self: selfAt(at) }
              }
              lastEl = el
            }
            pos += child.nodeSize
          }
          if (!lastEl) return null // 整列都不可见(折叠):不接管
          // 末块之下 = 列末(不是「末个**可见**块之后」:那个位置可能在折叠小节内部,块插进去当场
          // 从画面消失 —— 隐藏区的落点由 drop 侧先展开再插,见 foldedHeadingOver)。
          return { cellEl, lineEl: lastEl, pos: cellPos, edge: 'bottom', tail: true, self: selfAt(cellPos + cell.nodeSize - 1) }
        } catch {
          return null // 元素刚被换掉
        }
      }
      return null
    }
    return null
  }

  /** 把 CellDrop 在 drop 那一刻解析成插入位(元素断连/刚被换掉 → null,吞掉:没线不落)。 */
  const cellDropPos = (view: EditorView, ref: { cellEl: HTMLElement; lineEl: HTMLElement; pos: number; edge: 'top' | 'bottom'; tail: boolean }): number | null => {
    if (!ref.cellEl.isConnected || !ref.lineEl.isConnected) return null
    try {
      if (ref.tail) {
        const cellPos = view.posAtDOM(ref.cellEl, 0) - 1
        const cell = view.state.doc.nodeAt(cellPos)
        return cell?.type.name === 'amadeusColumnCell' ? cellPos + cell.nodeSize - 1 : null
      }
      // 块位用 planCellDrop 算好的 pos,只拿 DOM 核对它还是画线的那个块。别用 posAtDOM(lineEl,0)-1 反推:
      // 有内容的块 posAtDOM 给内容起点(减 1 恰是块前位),hr 这类叶子块没有 contentDOM,给的就是块前位,
      // 再减 1 就错位 —— 线画在 hr 上缘、松手零反应(评审二 P1)。
      const node = view.state.doc.nodeAt(ref.pos)
      if (!node || view.nodeDOM(ref.pos) !== ref.lineEl) return null
      const to = ref.edge === 'top' ? ref.pos : ref.pos + node.nodeSize
      return view.state.doc.resolve(to).parent.type.name === 'amadeusColumnCell' ? to : null
    } catch {
      return null
    }
  }

  /** 落点落在某枚**折叠标题**的隐藏小节里 → 返回那枚标题的位置。不先展开的话块插进 display:none
   *  的区段 = 画面上当场消失(与 resolveCardDocDrop 的 expandFold 同规;toggleFoldAt 只动会话态
   *  装饰、不产生 doc step,所以展开后落点不用重算)。 */
  const foldedHeadingOver = (view: EditorView, at: number): number | null => {
    try {
      const $at = view.state.doc.resolve(at)
      const parent = $at.parent
      let pos = $at.start()
      for (let i = 0; i < parent.childCount && pos < at; i++) {
        const child = parent.child(i)
        if (child.type.name === 'heading' && foldStateAt(view, pos) === 'folded') {
          const end = foldedSectionAfter(view.state, pos)
          if (end != null && at > pos && at <= end) return pos
        }
        pos += child.nodeSize
      }
    } catch { /* 位置刚失效 */ }
    return null
  }
  /** 展开盖住 at 的全部折叠标题:外层展开后内层仍折着,逐层来;同一枚再次出现 = 没展开成,别空转。 */
  const unfoldOver = (view: EditorView, at: number): void => {
    for (let f = foldedHeadingOver(view, at), last = -1; f != null && f !== last; last = f, f = foldedHeadingOver(view, at)) toggleFoldAt(view, f)
  }
  // 落点插件(prosemirror-drop-indicator)那条横线。显隐原本全归库自己:它只在 view.dom 的
  // drop/dragleave/dragend 上排一次 30ms 延时隐藏,期间任一 dragover(含指针静止时 OS 周期补发的)
  // 都会把这次隐藏作废。三处叠加 = 松手后横线残留、横竖线同现(2026-09-22 录屏):配对/行下/文末
  // 由捕获期路由消费 drop 并 stopPropagation,库收不到;dragend 发在 gutter 的 ⠿ 上,不在 view.dom。
  // 所以提到这里:库每轮判定后同步收敛(settlePmLine),各收尾口直接藏。
  let pmLine: HTMLDivElement | null = null
  const hidePmLine = (): void => dropHide(pmLine)
  let pmShown = false
  let pmSettling = false
  /** onDrag 首次被问到时挂一个微任务:本轮 dragover 的库判定跑完仍没 onShow(接管分支 / 无合法
   *  目标 / 落回自身)→ 当场藏,不等那个会被作废的 30ms。 */
  const settlePmLine = (): void => {
    if (pmSettling) return
    pmSettling = true
    pmShown = false
    queueMicrotask(() => {
      pmSettling = false
      if (!pmShown) hidePmLine()
    })
  }

  // ── 浮动把手(⠿ + ＋):命中/定位/拖起全自写(见文件头:plugin-block 的中线命中对分栏列盲)。──
  const handlePlugin = $prose(() => {
    return new Plugin({
      key: new PluginKey('UNIFIED_BLOCK_HANDLE'),
      view: (editorView) => {
        viewRef = editorView
        blockDragViews.add(editorView)
        const container = editorView.dom.parentElement ?? document.body // .milkdown(position:relative,见 CSS)
        // hover 追踪挂 pane 级 .unified-body:把手悬在 .milkdown 左缘**之外**(实测 rect 整个在容器
        // 左侧),挂 container 的话指针一穿越容器边界 mouseleave 就藏把手——真机「一移过去就消失」。
        const root = (container.closest('.unified-body') as HTMLElement | null) ?? container
        /** 画布模式的落点指示:目标卡描边(单选,传 null = 清掉)。 */
        const markDropCard = (el: HTMLElement | null): void => {
          for (const c of root.querySelectorAll('.amx-ucard.amx-droptarget')) c.classList.remove('amx-droptarget')
          el?.classList.add('amx-droptarget')
        }
        const content = document.createElement('div')
        content.className = 'unified-gutter'
        content.dataset.show = 'false'

        const hide = (): void => {
          content.dataset.show = 'false'
          activeRef = null
        }
        const show = (a: ActiveBlock): void => {
          if (!editorView.editable) return // 只读文档不给把手(AFFiNE 同):看得见拖不动比没有更糟
          activeRef = a
          syncFold(a)
          cardGrab.style.display = cardHostOf(a) ? '' : 'none' // 卡内块才出「抓整卡」钮
          // 绝对定位(布局 px):视口 rect ÷ 累计视觉缩放反补偿,把手压到块首行行高中点(AFFiNE 手感)。
          // `.milkdown` 在画布模式是 position:static 且宽度为 0；拿它量 visualScale 会退化成
          // 仅 CSS zoom、漏掉 stage-inner 的 transform scale。PM 根始终有实体宽度，能同时量到两级缩放。
          const z = visualScale(editorView.dom)
          // 画布模式会把 `.milkdown` 改成 position:static，让 stage-inner 成为真正的 absolute
          // containing block；用 container.rect 当原点会把舞台 pan 整段重复算进 left/top，缩放后
          // 偏移还会继续放大。始终从把手自己的真实包含块取原点，文档/画布两种布局都成立。
          const o = overlayOrigin(content)
          const geometryEl = visualBlockElement(a.el)
          const r = geometryEl.getBoundingClientRect()
          // list_item 的边框盒从正文左缘开始，已包含当前 ul/ol 的 marker gutter；直接拿 r.left
          // 会让顶层 bullet 的把手比普通段落右移整整 1.4em。把手横轴改锚到当前列表容器左缘：
          // 只去掉“本层标记槽”，嵌套列表的父级左移量仍在，因此真正层级/Tab 缩进不会被抹平。
          const list = a.el.tagName === 'LI' && /^(UL|OL)$/.test(a.el.parentElement?.tagName ?? '')
            ? a.el.parentElement
            : null
          const anchorLeft = list?.getBoundingClientRect().left ?? r.left
          const cs = getComputedStyle(geometryEl)
          const lh = Number.parseFloat(cs.lineHeight) || 24
          const pt = Number.parseFloat(cs.paddingTop) || 0
          const lineOffset = pt + Math.max(0, (lh - 24) / 2)
          const blockH = r.height / z
          const grownH = Math.max(24, blockH - 16)
          // 长块 hover 时抓手会从 24px 拉到“块高 - 16px”。它原本仍以首行 24px 槽的中心为轴
          // 向上下同时生长，于是多行块/图片越高，顶部越跑到块外（截图里的长灰条即此）。补一个
          // 向下位移，让拉长后的上下沿恒落在块内各 8px；短块仍保持 0 位移。
          const growY = grownH > 24 ? grownH / 2 - 4 - lineOffset : 0
          content.dataset.show = 'true'
          content.style.setProperty('--amx-block-h', `${blockH}px`) // hover 拉长用(见 styles.css)
          content.style.setProperty('--amx-block-grow-y', `${growY}px`)
          const w = content.offsetWidth || 52
          content.style.top = `${(r.top - o.y) / z + lineOffset}px`
          let left = (anchorLeft - o.x) / z - w - 8
          // 窄屏触屏(评审 P-14):手机内距只有 24px(用户拍板,不动),把手栏整个落在屏幕左外 —— ⠿ 可见宽度 0,
          // 手指点到的是「＋」,转换 / 复制 / 删除 / 移动块全都做不到。触屏上「＋」让位给胶囊(CSS 藏掉)、
          // 折叠钮排到 ⠿ 前面,这里再把 ⠿ 自己夹进屏内(视口 x ≥ 2);宁可折叠钮出屏,也不藏 ⠿。
          if (isCoarsePointer()) left = Math.max(left, (2 - o.x) / z - drag.offsetLeft)
          content.style.left = `${left}px`
        }

        const drag = document.createElement('button')
        drag.type = 'button'
        drag.className = 'drag-handle'
        drag.textContent = '⠿'
        drag.draggable = true
        drag.title = translate('blocklayer.dragHandle')
        // 可达名:按钮文字是字形 ⠿,不设 aria-label 读屏就念符号本身(P-10);与 title 同串,切语言在下面一起刷。
        drag.setAttribute('aria-label', drag.title)
        drag.addEventListener('click', (e) => {
          e.stopPropagation()
          const r = drag.getBoundingClientRect()
          // 键盘激活(Enter / 空格)没有 mousedown,块还没被选上:这里补选,菜单才有目标。
          // 已有整块选区且包住了悬停的块(Esc 选中整张卡后再开 ⠿)→ 保留它,菜单作用于整卡(「收回文档」等);
          // 否则键盘激活会把选区缩回悬停的段落(C56,合并后实测)。
          if (e.detail === 0 && viewRef && activeRef) {
            const sel = viewRef.state.selection
            const covers = sel instanceof NodeSelection && sel.from <= activeRef.pos && activeRef.pos + activeRef.node.nodeSize <= sel.to
            if (!covers) selectDragUnit(viewRef, activeRef)
          }
          hooks.onMenu({ x: r.left, y: r.bottom + 4, keyboard: e.detail === 0 })
          // 焦点收回编辑器:mousedown 的浏览器默认行为把焦点给了 ⠿ 这个 <button>,不收回的话
          // 菜单一开,键盘就整片失效(块选着却 Cmd+C/Delete 无反应)。菜单是浮层,不吃焦点也照用。
          // ⚠️ 触屏上不收:focus 会弹安卓软键盘,把这个向上弹的浮层从手指底下顶走(见 touch.ts
          //    顶注与 check:menutap);手机上本来也没有快捷键可按。
          if (!isCoarsePointer()) viewRef?.focus()
        })
        // mousedown = 选中所在块;三个拖拽事件都挂 gutter 整体(plugin-block 同款:真实拖动
        // 从 ⠿ 冒泡上来,仪器合成事件也直接打在 gutter 上)。
        content.addEventListener('mousedown', () => {
          if (viewRef && activeRef) selectDragUnit(viewRef, activeRef)
        })
        /** 这次拖走的单位 → 落成选区(⠿ 按下、图片本体起拖共用,别抄第二份)。 */
        const selectDragUnit = (view: EditorView, a: ActiveBlock): void => {
          // 已有跨块选区且本块就在里面 → 保留它(整批拖走,AFFiNE 同);否则收敛成这一块。
          // ⚠️ 比的是**内容边界**不是节点边界:文字选区永远落在节点内部([pos+1, pos+size-1]),
          //    拿节点前位去比会恒不成立,多选一按下就被收敛成单块(M2 首红即此)。
          // ⚠️ 必须真跨块(与 dragstart 的 multi 同一判据):单块被选满(整段全选 / 选中的图片 /
          //    一次没落成的 drop 留下的选区)不是多选,留着它 dragstart 什么都不序列化 —— 浏览器裸拖
          //    空数据(macOS 绿色 +),不出线、松手无事(2026-09-22 录屏第二拖)。
          const cur = view.state.selection
          const cStart = a.pos + 1
          const cEnd = a.pos + a.node.nodeSize - 1
          if (cur instanceof TextSelection && !cur.empty && !cur.$from.sameParent(cur.$to) && cur.from <= cStart && cur.to >= cEnd) {
            view.focus()
            return
          }
          // tab 缩进子树 = 整体单元:抓的段落带着更深缩进的后继段时,按下即收成跨块选区 ——
          // 拖拽/联合高亮/块菜单/Delete 全走既有多块机器,一处收敛零新路径。
          const sub = indentSubtreeOf(view, a.pos, a.node)
          if (sub) {
            const doc = view.state.doc
            view.dispatch(view.state.tr
              .setSelection(TextSelection.between(doc.resolve(sub.from + 1), doc.resolve(sub.to - 1)))
              .setMeta(blockSelectionKey, true))
            view.focus()
            return
          }
          if (!NodeSelection.isSelectable(a.node)) return
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, a.pos)))
          view.focus()
        }
        // 按下把手(还没开拖)= 在块上盖一层外扩 4px 的圆角高亮(AFFiNE 的 hover-rect)。
        // 走独立浮层而不是给节点加 class:多块选中时它要能盖住整个选区的并集矩形。
        let hoverRect: HTMLDivElement | null = null
        const showHoverRect = (): void => {
          const view = viewRef
          const a = activeRef
          if (!view || !a) return
          if (!hoverRect || !hoverRect.isConnected) {
            hoverRect = document.createElement('div')
            hoverRect.className = 'unified-press-rect'
            ;(view.dom.parentElement ?? document.body).appendChild(hoverRect)
          }
          const z = visualScale(view.dom)
          const o = overlayOrigin(hoverRect)
          const r = visualBlockElement(a.el).getBoundingClientRect()
          const range = topRangeOf(view)
          let box = { left: r.left - o.x, top: r.top - o.y, right: r.right - o.x, bottom: r.bottom - o.y }
          if (range) {
            // 多块选中:并集矩形(把手按下时拖走的是整批,高亮也该是整批)
            for (const el of Array.from(view.dom.children) as HTMLElement[]) {
              if (!el.classList.contains('amx-block-selected')) continue
              const b = el.getBoundingClientRect()
              box = { left: Math.min(box.left, b.left - o.x), top: Math.min(box.top, b.top - o.y), right: Math.max(box.right, b.right - o.x), bottom: Math.max(box.bottom, b.bottom - o.y) }
            }
          }
          Object.assign(hoverRect.style, {
            display: 'block',
            transform: `translate(${Math.round((box.left - 4) / z)}px, ${Math.round((box.top - 4) / z)}px)`,
            width: `${(box.right - box.left + 8) / z}px`,
            height: `${(box.bottom - box.top + 8) / z}px`,
          })
        }
        const hideHoverRect = (): void => {
          if (hoverRect) hoverRect.style.display = 'none'
        }
        content.addEventListener('mousedown', showHoverRect)
        window.addEventListener('mouseup', hideHoverRect)

        /** 拖起那一下指针在被拖块(多块 = 并集)里的位置:松手时 releasePoint(drop, 它) = 拖影左上角 = 落位起点。 */
        let dragGrabPt: { x: number; y: number } | null = null
        /** 拖影(页面编辑手感方案第 3 条):块的副本,去掉选中底色、字 52% 正文色、不加阴影;外面包一层
         *  左 / 上透明补白(= 指针在块外那一截),setDragImage(包装, 指针在包装里的位置) —— 偏移恒为正、拖影
         *  与原文对齐,拿起来不跳。原来是 setDragImage(块本身, 0, 0):块左上角钉在指针上(⠿ 在块左 30–60px,
         *  一拿起来就往右下跳),还把选中灰底一起拍进去。副本放进 .milkdown(吃得到正文排版),视口外,下一帧摘掉。
         *  祖先给 fixed 当包含块(画布舞台的 transform)时副本会跟着缩放、位置不可靠:返回 null,调用方退回旧拖影。 */
        const makeDragGhost = (view: EditorView, els: HTMLElement[], e: DragEvent): { node: HTMLElement; x: number; y: number } | null => {
          const host = view.dom.parentElement
          if (!host || !els.length) return null
          for (let p: HTMLElement | null = host; p; p = p.parentElement) if (createsFixedContainingBlock(getComputedStyle(p))) return null
          const z = visualScale(view.dom)
          const rects = els.map((el) => el.getBoundingClientRect())
          const left = Math.min(...rects.map((r) => r.left))
          const top = Math.min(...rects.map((r) => r.top))
          const right = Math.max(...rects.map((r) => r.right))
          const bottom = Math.max(...rects.map((r) => r.bottom))
          if (!(right > left && bottom > top)) return null
          const gx = e.clientX - left
          const gy = e.clientY - top
          const padL = Math.max(0, -gx)
          const padT = Math.max(0, -gy)
          const wrap = document.createElement('div')
          wrap.className = 'unified-drag-ghost'
          wrap.style.padding = `${padT / z}px 0 0 ${padL / z}px`
          const page = document.createElement('div')
          page.className = `${view.dom.className} unified-drag-ghost-page` // .ProseMirror 等:副本按正文排版画
          page.style.width = `${(right - left) / z}px`
          page.style.height = `${(bottom - top) / z}px`
          els.forEach((el, i) => {
            const c = el.cloneNode(true) as HTMLElement
            for (const n of [c, ...Array.from(c.querySelectorAll<HTMLElement>('*'))]) {
              n.classList.remove('ProseMirror-selectednode', 'amx-block-selected', 'amx-rendered-selected')
              n.removeAttribute('id')
              n.removeAttribute('data-range-selected')
            }
            // 会重新加载 / 克隆出来是空白的东西,在副本挂进文档**之前**换成同尺寸的淡底块(嵌入 iframe / webview
            // 克隆一份挂上去 = 再起一次导航)。尺寸从原件量:没挂上的副本 offsetWidth 恒为 0。
            const MEDIA = 'iframe, webview, video, canvas, object, embed'
            const orig = Array.from(el.querySelectorAll<HTMLElement>(MEDIA))
            Array.from(c.querySelectorAll<HTMLElement>(MEDIA)).forEach((m, k) => {
              const ph = document.createElement('div')
              ph.className = 'unified-drag-ghost-media'
              const src = orig[k]
              ph.style.width = `${(src ? src.getBoundingClientRect().width : 0) / z}px`
              ph.style.height = `${(src ? src.getBoundingClientRect().height : 0) / z}px`
              m.replaceWith(ph)
            })
            c.classList.add('unified-drag-ghost-blk')
            const r = rects[i]
            Object.assign(c.style, { position: 'absolute', margin: '0', left: `${(r.left - left) / z}px`, top: `${(r.top - top) / z}px`, width: `${r.width / z}px` })
            page.appendChild(c)
          })
          wrap.appendChild(page)
          host.appendChild(wrap)
          // 浏览器在 dragstart 处理完时才拍拖影:下一帧再摘(rAF 不来 —— 窗口在后台 —— 也有个兜底)。
          const drop = (): void => wrap.remove()
          requestAnimationFrame(drop)
          setTimeout(drop, 1000)
          return { node: wrap, x: gx + padL, y: gy + padT }
        }

        // dragstart 序列化照抄 plugin-block:slice 进 DataTransfer + view.dragging={slice,move}。
        // ⠿ 与图片本体两个起拖口共用;dragImage 空 = 用浏览器自己的拖影(图片本体起拖时就是那张图)。
        const beginBlockDrag = (view: EditorView, event: DragEvent, dragImage: HTMLElement | null): void => {
          view.dom.dataset.dragging = 'true'
          // 左页边拼左栏区按这次的把手栏量(见 pairLaneW)。
          pairLaneW = ((content.offsetWidth || 52) + 8) * visualScale(view.dom) + 6
          measureLeftRoom = leftPairRoom
          pairLeftInnerAt = -Infinity
          hideHoverRect() // 拖动期间不叠按压高亮(原位只淡到 0.58,见 styles.css)
          let sel = view.state.selection
          // 拖折起的标题 = 标题 + 藏着的小节一个整体,且**折着拖**(B-04:此前先展开,正文在指针下方跳动,
          // 落下后只带走标题一行)。把选区换成盖住整节的块选区 → 走跨块整批拖的既有路径(executeMoveBlocks /
          // executeMoveToTail 用 carryFolds 把折叠带到新位置);落下 / 取消后选区还原成标题的块选中(foldDragHead)。
          // 选区若盖不齐整节(小节以非文字块收尾之类),退回旧做法:先展开再拖标题本身。
          foldDragHead = null
          if (sel instanceof NodeSelection && foldStateAt(view, sel.from) === 'folded') {
            const head = sel.from
            const end = foldedSectionAfter(view.state, head)
            const doc = view.state.doc
            if (end != null) {
              view.dispatch(view.state.tr
                .setSelection(TextSelection.between(doc.resolve(head + 1), doc.resolve(end - 1)))
                .setMeta(blockSelectionKey, true))
              const r = topRangeOf(view)
              if (r && r.from === head && r.to === end) foldDragHead = head
              else view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, head)))
            }
            if (foldDragHead == null) toggleFoldAt(view, head)
            sel = view.state.selection
          }
          if (sel instanceof NodeSelection && listFoldStateAt(view, sel.from) === 'folded') toggleListFoldAt(view, sel.from)
          const multi = sel instanceof TextSelection && !sel.empty && !sel.$from.sameParent(sel.$to)
          if (event.dataTransfer && (sel instanceof NodeSelection || multi)) {
            const slice = sel.content()
            event.dataTransfer.effectAllowed = 'copyMove'
            const { dom, text } = (view as unknown as {
              serializeForClipboard: (s: unknown) => { dom: HTMLElement; text: string }
            }).serializeForClipboard(slice)
            event.dataTransfer.clearData()
            event.dataTransfer.setData('text/html', dom.innerHTML)
            event.dataTransfer.setData('text/plain', text)
            // 拖的是哪几块(拖影 = 它们的副本;松手落位按它们的左上角算抓的位置)。
            const els = multi
              ? (Array.from(view.dom.children) as HTMLElement[]).filter((el) => el.classList.contains('amx-block-selected'))
              : [dragImage ?? (view.nodeDOM(sel.from) as HTMLElement | null)].filter((el): el is HTMLElement => el instanceof HTMLElement)
            const ghost = dragImage ? makeDragGhost(view, els, event) : null
            if (ghost) event.dataTransfer.setDragImage(ghost.node, ghost.x, ghost.y)
            else if (dragImage) event.dataTransfer.setDragImage(dragImage, 0, 0)
            const top = els.length ? els.map((el) => el.getBoundingClientRect()).reduce((m, r) => ({ x: Math.min(m.x, r.left), y: Math.min(m.y, r.top) }), { x: Infinity, y: Infinity }) : null
            dragGrabPt = top ? { x: event.clientX - top.x, y: event.clientY - top.y } : null
            const dragging = { slice, move: true } as NonNullable<EditorView['dragging']>
            view.dragging = dragging
            // 来源区间随事务映射(dropTargets 的 DragSource):松手时按它取现内容、删现位置;途中被删 / 换类型 = 作废。
            // 跨块选区取整块边界(与落点执行同一份 topRangeOf);两端不在同一容器(topRangeOf 为 null)本来就没有路由接,记空。
            const range = multi ? topRangeOf(view) : null
            blockDragSlice = slice
            recordDragSource(view, slice, multi ? (range && { kind: 'range', ...range }) : { kind: 'node', from: sel.from, to: sel.to })
          }
        }
        content.addEventListener('dragstart', (event) => {
          if (viewRef) beginBlockDrag(viewRef, event, activeRef?.el ?? null)
        })
        // 图片本体起拖(imageDrag.ts 开的门):拖动单位按 ⠿ 同一套规则定 —— 在图片中心取 pickBlockAt
        // (缩进子树整棵、列表首项归外壳、callout 整只、盖住它的跨块选区整批),再走同一套序列化。
        // 只按图片所在段落拖会把缩进子段 / 同批选区留在原地(Codex 评审 09-22)。
        // stopPropagation:PM 自己的 dragstart 在 view.dom 冒泡期,会按当前选区另起一份 view.dragging。
        // dragend 挂在来源上:落点执行会删掉原段落重建,已脱离文档的节点上发的 dragend 冒泡不到这里。
        const onImageDragStart = (e: DragEvent): void => {
          const view = viewRef
          if (!view || !(e.target instanceof Node) || !view.dom.contains(e.target)) return
          if (!(e.target as HTMLElement).closest?.('.wiki-inline-img-wrap')) return
          const p = imageDragParagraph(e.target)
          let pos = -1
          try {
            if (p) pos = view.posAtDOM(p, 0) - 1 // 段落有 contentDOM,posAtDOM 给内容起点,减 1 = 段前位
          } catch { /* 元素刚被换掉 */ }
          const wr = p?.querySelector(':scope > .wiki-inline-img-wrap')?.getBoundingClientRect()
          const a = wr ? pickBlockAt(view, { x: wr.left + wr.width / 2, y: wr.top + wr.height / 2 }) : null
          if (!p || !e.dataTransfer || view.nodeDOM(pos) !== p || !a || pos < a.pos || pos >= a.pos + a.node.nodeSize) {
            e.preventDefault() // 行内图片 / 把手上 / 解析不出段落:不起拖(原生图片拖拽会把 URL 当文字丢进来)
            return
          }
          e.stopPropagation()
          selectDragUnit(view, a)
          beginBlockDrag(view, e, null)
          e.target.addEventListener('dragend', endBlockDrag, { once: true })
        }
        root.addEventListener('dragstart', onImageDragStart, true)
        const endBlockDrag = (): void => {
          const view = viewRef
          // 折叠标题整节拖(B-04)被取消:选区还原成标题的块选中(落下的那条已在执行里还原并清掉)。
          if (view && foldDragHead != null) {
            const r = topRangeOf(view)
            if (r && r.from === foldDragHead && view.state.doc.nodeAt(foldDragHead)?.type.name === 'heading') {
              view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, foldDragHead)))
            }
            foldDragHead = null
          }
          hideHoverRect()
          dragPt = null
          dragGrabPt = null
          stopAutoScroll()
          marginActive = false
          marginMulti = false
          markDropCard(null) // Esc 取消若没触发 root 的 dragleave,画布目标卡的描边会留到下一次拖拽(Codex 评审)
          pairRef = null
          belowRef = null
          cellDropRef = null
          childRef = null
          tailRef = false
          quoteDrop = false
          hideVline()
          hideHline()
          hidePmLine()
          if (view) {
            view.dom.dataset.dragging = 'false'
            view.dragging = null
            clearDragSource(view)
          }
          blockDragSlice = null
        }
        content.addEventListener('dragend', endBlockDrag)

        // 标题小节折叠钮(AFFiNE 对齐,2026-08-14):active 块是「小节非空的标题」才显示;
        // 三态与常驻展开 widget 由 headingFold.ts 单源提供。
        const fold = document.createElement('button')
        fold.type = 'button'
        fold.className = 'block-add block-fold'
        fold.textContent = '▾'
        fold.style.display = 'none'
        // 同一个钮服务两种折叠:先问标题小节,没有再问列表子项(headingFold / listFold 两套锚各管各的)。
        // ⚠️ 列表**首项**的把手按「首子归外壳」锚在整只列表上(P7 既定口径,拖拽要的就是这个),
        //    所以折叠钮要往里探一格:列表节点 → 它的第一个 list_item。否则首项永远折不起来。
        const listFoldPos = (a: ActiveBlock): number | null => {
          const view = viewRef
          if (!view) return null
          if (listFoldStateAt(view, a.pos)) return a.pos
          if (/_list$/.test(a.node.type.name) && listFoldStateAt(view, a.pos + 1)) return a.pos + 1
          return null
        }
        /** 标题折叠锚。⚠️ 与列表同一条「首子归外壳」规矩:hover 卡/分栏格的**首块**时把手锚在
         *  外壳上(a.pos = 卡的前位),折叠钮要往里探一格才够得着那个标题 —— 否则卡内第一个标题
         *  永远不出钮(2026-08-20 探针实测:卡内 H2 有钮、卡内首行 H1 没钮,就是这一格之差)。
         *  探一格对文本块无害:段落 +1 落进 inline,headingSiteAt 判不出标题,自然返回 null。 */
        const headFoldPos = (a: ActiveBlock): number | null => {
          const view = viewRef
          if (!view) return null
          if (foldStateAt(view, a.pos)) return a.pos
          // ⚠️ `childCount > 0` 不能省(Codex 2026-08-20):分割线是**非文本块的叶子**、nodeSize=1,
          //    只挡 isTextblock 的话 a.pos+1 落到的是它**后面那个块**的前位 —— 下一块恰是可折叠
          //    标题时,折叠钮会长在分割线的把手上,点下去折的是别人的小节。
          if (!a.node.isTextblock && a.node.childCount > 0 && foldStateAt(view, a.pos + 1)) return a.pos + 1
          return null
        }
        const foldKindOf = (a: ActiveBlock | null): 'heading' | 'list' | null => {
          const view = viewRef
          if (!view || !a) return null
          if (headFoldPos(a) != null) return 'heading'
          if (listFoldPos(a) != null) return 'list'
          return null
        }
        const syncFold = (a: ActiveBlock | null): void => {
          const view = viewRef
          const kind = foldKindOf(a)
          const lp = a ? listFoldPos(a) : null
          const hp = a ? headFoldPos(a) : null
          const fs = !view || !a || !kind ? null : kind === 'heading' ? (hp == null ? null : foldStateAt(view, hp)) : lp == null ? null : listFoldStateAt(view, lp)
          fold.style.display = fs ? '' : 'none'
          fold.textContent = fs === 'folded' ? '▸' : '▾'
          // 四个字面键(别拼 key):i18nCoverage 的 C 断言只认字面量,动态拼出来的键漏了也不会红。
          fold.title =
            kind === 'list'
              ? fs === 'folded' ? translate('blocklayer.expandChildren') : translate('blocklayer.foldChildren')
              : fs === 'folded' ? translate('blocklayer.expandSection') : translate('blocklayer.foldSection')
          // 读屏:名称别念字形 ▾/▸,展开态走 aria-expanded(P-10,同 callout chevron 的写法)。
          fold.setAttribute('aria-label', fold.title)
          fold.setAttribute('aria-expanded', String(fs !== 'folded'))
        }
        fold.addEventListener('click', (e) => {
          e.stopPropagation()
          const view = viewRef
          const a = activeRef
          if (!view || !a) return
          const lp2 = foldKindOf(a) === 'list' ? listFoldPos(a) : null
          if (lp2 != null) toggleListFoldAt(view, lp2)
          else {
            const hp2 = headFoldPos(a)
            if (hp2 == null) return
            toggleFoldAt(view, hp2)
          }
          syncFold(a)
        })

        const add = document.createElement('button')
        add.type = 'button'
        add.className = 'block-add'
        add.textContent = '＋'
        add.title = translate('blocklayer.addBelow')
        add.setAttribute('aria-label', add.title)
        // ＋:插入空段落并打开独立查询的块选择器，不把机器输入写进笔记。Alt 点 = 插到上方。
        // 列表项上点(B-19b)插的是同级新项 —— 此前往列表中间塞了个段落,列表被劈成两段、有序列表从 1 重新编号。
        add.addEventListener('click', (e) => {
          e.stopPropagation()
          const view = viewRef
          const a = activeRef
          if (!view || !a) return
          const plan = plusInsert(view.state, a.node, a.pos, e.altKey)
          if (!plan) return
          view.focus()
          let tr = closeHistory(view.state.tr).insert(plan.at, plan.node)
          tr = tr.setSelection(TextSelection.create(tr.doc, plan.caret)).scrollIntoView()
          view.dispatch(openBlockPicker(tr, plan.caret))
          hide()
        })

        // 卡片抓手(2026-08-31):悬停块在某张画布卡**里**时,把手栏多出这一颗「抓整卡」。
        // 首子改行级把手后,自由卡(零装饰无缝)失去了可发现的整卡鼠标入口 —— 头/尾真空带只有
        // 几 px,定义宽的头带又会吃掉紧凑单行的行中心(坐标切分是零和的)。与折叠钮同一先例:
        // 按上下文出现的 gutter 钮。点击 = 选中整卡开菜单;拖动 = 整卡拖拽(mousedown 把
        // NodeSelection 与 activeRef 都换成卡,dragstart 序列化/按压框/拖影全部顺着既有链路走)。
        const cardGrab = document.createElement('button')
        cardGrab.type = 'button'
        // ⚠️ 类名不能带 drag-handle:既有仪器/辅助函数全按「gutter 里唯一一颗 .drag-handle」取钮,
        //    共用类名 = querySelector 抓到这颗隐藏钮,拖拽起手全体失灵(unified-page/C2 双红实测)。
        cardGrab.className = 'card-grab'
        cardGrab.textContent = '❏'
        cardGrab.draggable = true
        cardGrab.title = translate('blocklayer.cardGrab')
        cardGrab.setAttribute('aria-label', cardGrab.title)
        cardGrab.style.display = 'none'
        /** 悬停块所在的卡(自身就是卡 → null,主把手已经是它)。 */
        const cardHostOf = (a: ActiveBlock | null): ActiveBlock | null => {
          const view = viewRef
          if (!view || !a || a.node.type.name === 'amadeusCanvasCard') return null
          try {
            const $p = view.state.doc.resolve(a.pos)
            for (let d = $p.depth; d >= 1; d--) {
              if ($p.node(d).type.name !== 'amadeusCanvasCard') continue
              const pos = $p.before(d)
              const node = view.state.doc.nodeAt(pos)
              const el = view.nodeDOM(pos)
              return node && el instanceof HTMLElement ? { node, pos, el } : null
            }
          } catch { /* 块刚被换掉 */ }
          return null
        }
        cardGrab.addEventListener('mousedown', (e) => {
          const view = viewRef
          const host = cardHostOf(activeRef)
          if (!view || !host) return // 没有宿主卡(不该可见):放行给 content 走行级老路
          // 不给 content 的 mousedown 把选区收回行级;按压框改由这里画(它也被 stopPropagation 挡了)。
          e.stopPropagation()
          activeRef = host // 拖影 / 按压框 / update 失效守卫全按卡走
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, host.pos)))
          view.focus()
          showHoverRect()
        })
        cardGrab.addEventListener('click', (e) => {
          e.stopPropagation()
          if (!activeRef) return
          const r = cardGrab.getBoundingClientRect()
          hooks.onMenu({ x: r.left, y: r.bottom + 4, keyboard: e.detail === 0 })
          if (!isCoarsePointer()) viewRef?.focus()
        })

        content.append(cardGrab, drag, add, fold)

        // ── 空白处框选多块(AFFiNE:dragStart 命中 root/note 本身才起框,块正文上按下走文字选区)。──
        // 选区语义仍是原生跨块 TextSelection —— 框选只是换一种「圈定范围」的手势,圈完之后的
        // 删除/复制/拖拽全部沿用原生那条路(与整块淡底同一个模型,不另造块选区对象)。
        let marquee: HTMLDivElement | null = null
        let mqFrom: { x: number; y: number } | null = null
        /** 块矩形**内**不在任何一行上的留白(列表缩进区、空段落):先原样交给浏览器与 PM —— 点击落光标、
         *  Shift+点击扩选、点待办方框都靠原生 mousedown;真拖动起来(>4px)才转成框选。
         *  行尾右侧的留白不走这条路,整个算按在字上(见 contentAt)。 */
        let mqPending: { x: number; y: number } | null = null
        /** 顶层块的 DOM(分栏行下探到 cell 的直接子,列内逐块可框)。 */
        const topBlockEls = (): HTMLElement[] => {
          const out: HTMLElement[] = []
          for (const el of Array.from(editorView.dom.children) as HTMLElement[]) {
            if (el.classList.contains('amx-ucolrow')) {
              for (const cell of Array.from(el.querySelectorAll('.amx-ucolcell')) as HTMLElement[])
                out.push(...(Array.from(cell.children) as HTMLElement[]))
            } else out.push(el)
          }
          return out
        }
        // 段落盒宽通常铺满正文列;文字右侧看着是空白,不能按整只 p 的 rect 把框选挡掉。
        // 只在真实字形/已渲染 widget 上交给原生拖字或组件;隐藏的双链源码没有 rect。
        // 一行字的命中带 = **整条行高**,从行首一直到块的右缘(2026-10-13 用户实报「跨行选字选不准,一选就整块」,
        // scripts/selection-display.check 第 7-10 条):
        //  · 字形盒比行高矮(正文 27px 行高里只有 18px):只认字形盒的话,按在两行之间那条缝里算「块内留白」,
        //    一拖就成了框选 —— 折行的段落里每行有近五分之一的高度是这样;
        //  · 行尾右侧的留白**一律按文字选**(用户 2026-10-13 定;先前留过「1.5 个字高以外仍起框选」,否了)。
        // 框选的起点只剩:块与块之间的缝、正文两侧的页边、行首左边的缩进区、空段落。
        const contentAt = (el: HTMLElement, x: number, y: number): boolean => {
          const box = el.getBoundingClientRect()
          if (x < box.left || x > box.right || y < box.top || y > box.bottom) return false
          if (el.matches('hr, table, pre, .amx-ucard')) return true
          const inside = (r: DOMRect): boolean => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2
          for (const widget of el.querySelectorAll<HTMLElement>('.unified-embed, .wiki-inline-img-wrap, .wikilink, img, video, iframe, canvas')) {
            if (inside(widget.getBoundingClientRect())) return true
          }
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.length) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            const rects = range.getClientRects()
            if (!rects.length) continue
            // 行高是未缩放的局部 px,矩形是视口坐标(已含界面缩放)—— 先乘回去再比。读不出数(normal)就只留 2px。
            const host = node.parentElement
            const lineHeight = host ? parseFloat(getComputedStyle(host).lineHeight) * zoomOf(host) : NaN
            for (const r of rects) {
              const lead = Math.max(2, (lineHeight - r.height) / 2 || 0)
              if (x >= r.left - 2 && y >= r.top - lead && y <= r.bottom + lead) return true // 右界 = 上面的块矩形
            }
          }
          return false
        }
        const onMqDown = (e: PointerEvent): void => {
          // 上一次按下没等到 mouseup(触摸滚走了 / 起了拖放):别把它的那次同步留到这一次的松手上。
          window.removeEventListener('mouseup', syncNativeClick)
          if (e.button !== 0) return
          // ⚠️ 画布模式整片让路给舞台自己的框选(canvasStage)。root 是 `.unified-body` —— 舞台是它的
          //    后代,所以这个处理器会**吃到画布上的每一次按下**:两个框选同时起(屏幕上真的两个框),
          //    而且 onMqUp 收尾时会 `editorView.focus()` 把焦点从舞台抢走 —— 现象是画布上选中形状后
          //    按 Delete 毫无反应(键盘事件全去了 PM)。实测抓到的,别把这一行删了。
          if (root.classList.contains('amx-canvas')) return
          const t = e.target as HTMLElement | null
          if (!t || t.closest('.unified-gutter') || t.closest('.amx-embed') || t.closest('button, input, textarea, a')) return
          if (!editorView.editable) return
          // 触摸点按、点在字上:手势整个归原生(没有框选的事),但「点完即落定」照样要补,见 syncNativeClick。
          if (e.pointerType === 'touch') return armNativeClickSync()
          const blocks = topBlockEls()
          if (blocks.some((el) => contentAt(el, e.clientX, e.clientY))) return armNativeClickSync()
          // 待办方框是 li 的 ::before(左侧槽),按事件 target 认:整段交给原生点按(taskList 的 handleClick
          // 挂在 PM 的 mouseup 上,吞掉 mousedown 它就是哑巴 —— P-01)。
          const task = t.closest('li[data-item-type="task"]')
          if (task && e.clientX - task.getBoundingClientRect().left <= 2) return
          const inBlock = blocks.some((el) => {
            const r = el.getBoundingClientRect()
            return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
          })
          if (inBlock) {
            // ⚠️ 不 preventDefault(P-01):pointerdown 上一拦,浏览器就不再派发兼容 mousedown,PM 收不到按下 ——
            //    短行右侧点击光标落到段首、Shift+点击塌成光标、三击选不中、方框点不动,全是这一处。
            mqPending = { x: e.clientX, y: e.clientY }
            window.addEventListener('pointermove', onPendingMove)
            window.addEventListener('pointerup', onPendingUp, { once: true })
            return
          }
          e.preventDefault() // 块外空白(块间缝/两侧余白)手势由框选接管,不让浏览器同时起原生文字拖选。
          beginMarquee(e.clientX, e.clientY)
        }
        const beginMarquee = (x: number, y: number): void => {
          mqFrom = { x, y }
          marquee = document.createElement('div')
          marquee.className = 'amx-marquee'
          document.body.appendChild(marquee)
          document.body.classList.add('amx-marquee-active')
          window.addEventListener('pointermove', onMqMove)
          window.addEventListener('pointerup', onMqUp as EventListener, { once: true })
        }
        const endPending = (): void => {
          mqPending = null
          window.removeEventListener('pointermove', onPendingMove)
          window.removeEventListener('pointerup', onPendingUp)
        }
        /** 没拖起来就松手 = 一次原生点按。PM 对普通点按不自己设选区,等浏览器**异步**派发的 selectionchange
         *  (实测晚 mouseup 一帧左右)才把 DOM 选区读进状态 —— 这一拍里紧跟的按键/状态读取仍按旧光标办:
         *  点完立刻 Tab 缩进到了首块、立刻回车在文首连插空段、源码态判定读到旧块。P-01 之前这里由 onMqUp
         *  同步 dispatch,放行原生按下后这个「点完即落定」的契约要补回来:等 PM 的 mouseup(挂在 document、
         *  冒泡期)处理完,在 window 冒泡期让 PM 当场把 DOM 选区读进来。⚠️ 不能用捕获期/微任务(先于 PM 的
         *  mouseup)也不能用 setTimeout(赌不过下一个输入事件);拖起来的那支归 holdNativeDrag,不走这里。
         *  触摸点按与点在字上的也走这里(2026-10-10 补:这两支以前按下就返回,契约只对「鼠标点在块内留白」成立。
         *  聚焦那一拍主线程要忙 —— 1500 段的笔记实测 ≈ 250ms —— 这段时间里按下的回车 / 退格排在迟到的
         *  selectionchange 前面,落在旧光标处)。钉子:taskbox.check ②b / ②c / 触屏点正文。 */
        const armNativeClickSync = (): void => window.addEventListener('mouseup', syncNativeClick, { once: true })
        const onPendingUp = (): void => {
          endPending()
          armNativeClickSync()
        }
        const syncNativeClick = (): void => {
          if (editorView.isDestroyed) return
          // domObserver.flush() 是 PM 内部接口:它自己在 compositionstart 与 onSelectionChange 里调的就是这一句,
          // 这里只是抢在迟到的 selectionchange 之前调;DOM 选区与已知的一致时是空操作,重复调用无害。
          ;(editorView as unknown as { domObserver?: { flush?: () => void } }).domObserver?.flush?.()
        }
        const onPendingMove = (e: PointerEvent): void => {
          const from = mqPending
          if (!from || (Math.abs(e.clientX - from.x) <= 4 && Math.abs(e.clientY - from.y) <= 4)) return
          endPending()
          // 从块内留白拖起 = 框选(selection-display.check 钉住的设计,拖在起点块内也算)。
          // 原生拖选此时已经起步,由 holdNativeDrag 接管到松手。
          beginMarquee(from.x, from.y)
          nativeHeld = true
          window.addEventListener('dragstart', holdNativeDrag, true)
          window.addEventListener('selectionchange', holdNativeDrag, true)
          onMqMove(e)
        }
        /** 原生 mousedown 已放行,浏览器把这次按住后的移动当原生拖选/拖拽继续处理(实测 contenteditable 里
         *  user-select:none 与取消 mousemove 都拦不住):
         *  · 单块框选设的 NodeSelection 让 PM 给该块挂 draggable → 下一次移动起 HTML5 拖拽 + pointercancel,
         *    框选当场断掉 —— 取消 dragstart;
         *  · 原生选区照样扩,PM 读 selectionchange 就把框选设的选区盖掉 —— 框选期间不让它到达 PM
         *    (窗口捕获期先于 PM 挂在 document 上的监听),松手后见 releaseNativeHold。 */
        let nativeHeld = false
        const holdNativeDrag = (e: Event): void => {
          if (e.type === 'dragstart') e.preventDefault()
          else e.stopImmediatePropagation()
        }
        /** 松手:先把 PM 状态里的框选选区写回 DOM(盖掉原生拖出来的那段),再放开 selectionchange。
         *  PM 在按住拖动时会把写 DOM 选区推迟到 mouseup 之后(chrome 的 delayedSelectionSync),所以放开
         *  要等 mouseup 处理完的下一拍,否则迟到的 selectionchange 会把原生选区读回来。 */
        const releaseNativeHold = (): void => {
          if (!nativeHeld) return
          nativeHeld = false
          window.removeEventListener('dragstart', holdNativeDrag, true)
          let finished = false
          const done = (): void => {
            if (finished) return
            finished = true
            window.removeEventListener('mouseup', later, true)
            clearTimeout(fallback)
            // focus() 走 PM 的 selectionToDOM:DOM 选区与状态不等价就按状态重写 —— 原生拖出来的那段被盖掉。
            const view = viewRef
            if (view && !view.isDestroyed) view.focus()
            // 期间又起了一次块内框选:挡板归那一次,由它自己松手时再放。
            if (!nativeHeld) window.removeEventListener('selectionchange', holdNativeDrag, true)
          }
          const later = (): void => { setTimeout(done, 0) }
          const fallback = setTimeout(done, 300) // 没有 mouseup(pointercancel 等)也要放开
          window.addEventListener('mouseup', later, { capture: true, once: true })
        }
        const onMqMove = (e: PointerEvent): void => {
          if (!marquee || !mqFrom) return
          const x = Math.min(mqFrom.x, e.clientX), y = Math.min(mqFrom.y, e.clientY)
          const w = Math.abs(e.clientX - mqFrom.x), h = Math.abs(e.clientY - mqFrom.y)
          const z = zoomOf(marquee) // 指针坐标是视口像素,写进样式的长度还要被界面缩放再放大一遍
          Object.assign(marquee.style, { left: `${x / z}px`, top: `${y / z}px`, width: `${w / z}px`, height: `${h / z}px` })
          const hit: number[] = []
          const hitEls: HTMLElement[] = []
          for (const el of topBlockEls()) {
            const r = el.getBoundingClientRect()
            if (r.bottom < y || r.top > y + h || r.right < x || r.left > x + w) continue
            try {
              hit.push(editorView.posAtDOM(el, 0))
              hitEls.push(el)
            } catch { /* 元素刚被换掉:跳过 */ }
          }
          if (!hit.length) return
          const doc = editorView.state.doc
          if (hitEls.length === 1) {
            // 单块框选也必须是整块选区;TextSelection 只选光内容,Delete 会留下空段壳。
            const el = hitEls[0]
            try {
              const index = Array.prototype.indexOf.call(el.parentNode?.childNodes, el)
              const at = editorView.posAtDOM(el.parentNode!, index)
              const node = doc.nodeAt(at)
              if (node && NodeSelection.isSelectable(node)) {
                const sel = NodeSelection.create(doc, at)
                if (!sel.eq(editorView.state.selection)) editorView.dispatch(editorView.state.tr.setSelection(sel))
                return
              }
            } catch { /* 元素刚被换掉:继续走文字范围兜底 */ }
          }
          const a = Math.min(...hit)
          const bEl = hitEls[hitEls.length - 1]
          if (!bEl) return
          let b = a
          try {
            const p = editorView.posAtDOM(bEl, 0)
            const node = editorView.state.doc.nodeAt(p - 1)
            b = node ? p + node.content.size : p
          } catch { /* 同上 */ }
          const sel = TextSelection.between(doc.resolve(Math.min(a, doc.content.size)), doc.resolve(Math.min(b, doc.content.size)))
          if (!sel.eq(editorView.state.selection) || !blockSelectionKey.getState(editorView.state)) {
            editorView.dispatch(editorView.state.tr.setSelection(sel).setMeta(blockSelectionKey, true))
          }
        }
        const onMqUp = (e?: PointerEvent): void => {
          window.removeEventListener('pointermove', onMqMove)
          releaseNativeHold()
          const moved = !!(e && mqFrom && (Math.abs(e.clientX - mqFrom.x) > 4 || Math.abs(e.clientY - mqFrom.y) > 4))
          const start = mqFrom
          marquee?.remove()
          marquee = null
          mqFrom = null
          document.body.classList.remove('amx-marquee-active')
          // 框选收尾必须把焦点收回编辑器:框选是在**空白**上按下的,焦点还留在 body ——
          // 选中一片块之后 Delete / Cmd+C / Cmd+X 全部没反应(键盘事件压根到不了 PM),
          // 用户实报的「必须通过菜单」就是这条。2026-08-20 探针实测 activeElement=BODY。
          if (moved) {
            editorView.focus()
            return
          }
          // 没拖动 = 一次「点空白」:AFFiNE 把光标送到该 y 上最近块的行首/行尾(按点在正文列哪一侧),
          // 而不是什么都不做。拖动过的那次是框选,已经在 onMqMove 里设过选区了。
          if (!start || !e) return
          // ⚠️ 用 posAtCoords(x 钳进编辑区)而不是 DOM 遍历:同一 y 上可能压着零高度的 widget,
          //    按 DOM 挑「第一个 y 命中的元素」会挑错(实测落进一个空块)。钳 x 这一手与 hover
          //    的余白重试同源(见 onMouseMove)。
          const box = editorView.dom.getBoundingClientRect()
          const cx = Math.min(Math.max(e.clientX, box.left + 8), box.right - 8)
          let got = editorView.posAtCoords({ left: cx, top: e.clientY })
          // 按在块与块之间的缝里:posAtCoords 落在两块**之间**(父节点是 doc)。挑离指针最近的块(按二维距离 ——
          // 分栏里同一 y 上左右各有块),把坐标钳进它再取一次。不补的话这一下什么都不做、连焦点都不给;
          // 「宽松正文」(缺省开)把段距拉到 0.7em、标题上方 2.1em 之后,点空白多半落在缝里
          // (editor-ai B4c:点正文后 Cmd+Z 打到了 body 上;钉子 taskbox.check ⑥)。
          if (got && !editorView.state.doc.resolve(got.pos).parent.isTextblock) {
            let near: DOMRect | null = null
            let best = Infinity
            for (const el of topBlockEls()) {
              const r = el.getBoundingClientRect()
              const d = Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom))
              if (d < best) { best = d; near = r }
            }
            if (near) got = editorView.posAtCoords({ left: Math.min(Math.max(e.clientX, near.left + 1), near.right - 1), top: Math.min(Math.max(e.clientY, near.top + 1), near.bottom - 1) })
          }
          if (!got) return
          const $p = editorView.state.doc.resolve(got.pos)
          if (!$p.parent.isTextblock) return
          const at = e.clientX < box.left + box.width / 2 ? $p.start() : $p.end()
          editorView.dispatch(editorView.state.tr.setSelection(TextSelection.near(editorView.state.doc.resolve(at))))
          editorView.focus()
        }
        root.addEventListener('pointerdown', onMqDown)

        container.appendChild(content)

        // hover 命中:真指针坐标,**按帧合并**(页面编辑手感方案第 4 条:原 80ms 节流 + 后沿,划得快时
        // 39–54% 的帧把手指着别的块、最长落后 242ms);一帧里只做最后一次 move 的命中,停住时也不会
        // 停在倒数第二格。命中失败**不藏**(块间空隙抖动),离开容器/滚动/打字才藏。
        // 指针在编辑区**左右余白**(pane 内、view.dom 盒外)但与某行同水平线:把 x 钳到编辑区
        // 边缘重试(AFFiNE 同款,余白 hover 也出把手 —— 真机第5振追加项)。
        let movePt: { x: number; y: number } | null = null
        let moveRaf = 0
        /** 指针最后在 pane 里的位置(滚完补命中用,第 8 条);离开 pane 清掉。 */
        let lastPointer: { x: number; y: number } | null = null
        const onMouseMove = (e: MouseEvent): void => {
          lastPointer = { x: e.clientX, y: e.clientY }
          // 指针在把手上 = 正要去抓它,不换目标。非首列块的把手画在块左侧 w+8,压在前一列上方:
          // 这里再按坐标 pickBlockAt,PM 的 posAtCoords 会按几何落进前一列的块,把手当场跳走 ——
          // 右栏块的 ⠿ 永远够不着(2026-09-22 探针:块 → 列缝(row,不重锚)→ 把手,中间没有裸露带)。
          if (content.contains(e.target as Node)) {
            movePt = null
            return
          }
          // 把手栏收着(打字 / 滚动后)时,第一次移动当场命中:否则同一刻的点击(移过去就点 ＋ / ⠿)
          // 落在还没显出来的把手栏上,打空(check:menus B19c)。显出来以后才按帧合并。
          if (content.dataset.show !== 'true') {
            if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0 }
            movePt = null
            handleMove(e.clientX, e.clientY)
            return
          }
          movePt = { x: e.clientX, y: e.clientY }
          if (moveRaf) return
          moveRaf = requestAnimationFrame(() => {
            moveRaf = 0
            const p = movePt
            movePt = null
            if (p) handleMove(p.x, p.y)
          })
        }
        const handleMove = (clientX: number, clientY: number): void => {
          const e = { clientX, clientY }
          if (editorView.dom.dataset.dragging === 'true') return
          let a = pickBlockAt(editorView, { x: e.clientX, y: e.clientY })
          if (!a) {
            const r = editorView.dom.getBoundingClientRect()
            if (e.clientY >= r.top && e.clientY <= r.bottom && (e.clientX < r.left + 8 || e.clientX > r.right - 8)) {
              const cx = Math.min(Math.max(e.clientX, r.left + 8), r.right - 8)
              a = pickBlockAt(editorView, { x: cx, y: e.clientY })
            }
          }
          if (a) show(a)
        }
        root.addEventListener('mousemove', onMouseMove, { passive: true })
        const onLeave = (e: MouseEvent): void => {
          // 移出 pane 才算离开;移到把手/编辑器任意处不算(都还在 root 里)。
          const to = e.relatedTarget as HTMLElement | null
          if (to && (content.contains(to) || root.contains(to))) return
          lastPointer = null
          movePt = null
          hide()
        }
        root.addEventListener('mouseleave', onLeave)
        // 单按修饰键不算打字:Alt+点 ＋(插到上方)、Alt / Ctrl 拖(复制)都要先按住修饰键,把手栏不能因此收起。
        const MODIFIER_KEYS = new Set(['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'])
        const onKeyDown = (e: KeyboardEvent): void => {
          if (MODIFIER_KEYS.has(e.key)) return
          if (editorView.dom.dataset.dragging !== 'true') hide()
        }
        editorView.dom.addEventListener('keydown', onKeyDown)

        // 右键 → 块菜单,只在「已经是块」的地方接管(评审 G4-08 / B-09):右键落在已选中的块上(点 ⠿ 选中的
        // NodeSelection、框选 / 缩进子树的整块选区),或落在非文字的块件上(图片 / 嵌入卡 / 分割线这类
        // contenteditable=false 的东西 —— 那里没有文字可剪可查,系统菜单给不了什么),才出 ⠿ 同一份菜单
        // (v3 BlockHost onCtxMenu 的手感保留);**文字上的右键交给系统菜单**(剪切 / 复制 / 粘贴 / 拼写建议 / 查询,
        // Electron 主进程的 editContextMenu)—— 此前一律把文字选区换成整块、吞掉原生菜单,拖选了几个字想复制
        // 却只能拿到块菜单。把手上的右键见 gutter 那条。
        const onCtxMenu = (e: MouseEvent): void => {
          const view = viewRef
          if (!view) return
          const numbered = numberedMarkerAt(view, e)
          if (numbered != null) {
            e.preventDefault()
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, numbered)))
            if (!isCoarsePointer()) view.focus()
            hooks.onMenu({ x: e.clientX, y: e.clientY })
            return
          }
          // 只读实例(分享页/收件箱/Muse 预览)不接管右键:原生菜单(复制/查词)照旧,编辑块菜单
          // 不出现 —— 与 show() 不给把手同一口径(B-02:此前菜单里的「删除/转换」真的会改文档)。
          if (!view.editable) return
          const sel = view.state.selection
          const range = sel instanceof NodeSelection
            ? { from: sel.from, to: sel.to }
            : blockSelectionKey.getState(view.state) ? topRangeOf(view) : null
          let onSelected = false
          if (range) {
            const selDom = sel instanceof NodeSelection ? view.nodeDOM(sel.from) : null
            const at = view.posAtCoords({ left: e.clientX, top: e.clientY })
            onSelected = (selDom instanceof Node && e.target instanceof Node && selDom.contains(e.target))
              || (!!at && at.pos >= range.from && at.pos <= range.to)
          }
          if (!onSelected) {
            const t = e.target instanceof Element ? e.target : null
            const island = t?.closest('[contenteditable="false"]')
            const nonText = !!t && ((!!island && island !== view.dom && view.dom.contains(island)) || /^(IMG|VIDEO|AUDIO|HR|CANVAS|IFRAME)$/.test(t.tagName))
            // 表格单元格里、没拖选文字:系统菜单只剩「粘贴」,增删行列又得锚在指针下那一格 → 整表块菜单
            // (表格区,K-10;Obsidian 表格右键同样给行列操作)。选了字照旧交给系统菜单(复制)。
            const cellEl = view.state.selection.empty ? t?.closest('td, th') : null
            let tablePos: number | null = null
            if (cellEl && view.dom.contains(cellEl)) {
              const $c = view.state.doc.resolve(view.posAtDOM(cellEl, 0))
              for (let d = $c.depth; d > 0; d--) if ($c.node(d).type.spec.tableRole === 'table') { tablePos = $c.before(d); break }
            }
            if (!nonText && tablePos == null) return
            const pos = tablePos ?? pickBlockAt(view, { x: e.clientX, y: e.clientY })?.pos
            const node = pos == null ? null : view.state.doc.nodeAt(pos)
            if (pos == null || !node || !NodeSelection.isSelectable(node)) return
            view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)))
          }
          e.preventDefault()
          view.focus()
          hooks.onMenu({ x: e.clientX, y: e.clientY })
        }
        editorView.dom.addEventListener('contextmenu', onCtxMenu)
        const removeNumberLongPress = installNumberedMarkerLongPress(editorView, (pos, x, y) => {
          editorView.dispatch(editorView.state.tr.setSelection(NodeSelection.create(editorView.state.doc, pos)))
          hooks.onMenu({ x, y })
        })
        // 把手区域(⠿ / ＋ / 折叠钮)上的右键 = 这一块的块菜单:右键的 mousedown 已经走 selectDragUnit 把块选好了。
        content.addEventListener('contextmenu', (e) => {
          const view = viewRef
          if (!view || !view.editable || !activeRef) return
          e.preventDefault()
          if (!isCoarsePointer()) view.focus()
          hooks.onMenu({ x: e.clientX, y: e.clientY })
        })

        // 滚动即藏(定位只在 pointermove 时算,滚动中把手会原地漂着不动);滚动停下 120ms 后按指针最后的
        // 位置补一次命中(第 8 条:原来要再动一下鼠标把手才回来)。指针已不在这个 pane 上就不补。
        let scrollIdle: ReturnType<typeof setTimeout> | null = null
        const onScroll = (): void => {
          if (editorView.dom.dataset.dragging === 'true') return
          hide()
          if (scrollIdle) clearTimeout(scrollIdle)
          scrollIdle = setTimeout(() => {
            scrollIdle = null
            const p = lastPointer
            if (!p || editorView.dom.dataset.dragging === 'true') return
            const under = document.elementFromPoint(p.x, p.y)
            if (!under || !root.contains(under) || content.contains(under)) return
            handleMove(p.x, p.y)
          }, 120)
        }
        window.addEventListener('scroll', onScroll, { capture: true, passive: true })

        // ── 拖拽中的页边落点、按帧自动滚动、松手落位(页面编辑手感方案 2026-11-17 第 1、2、6 条)。─────────
        /** 最后一次 dragover 的指针(按帧重判时拿它造一份判定用的事件)。t = 收到的时刻:系统不再补发
         *  (指针出了窗口)就停滚。 */
        let dragPt: { x: number; y: number; t: number; types: string[]; alt: boolean; ctrl: boolean } | null = null
        const blockDragging = (): boolean => editorView.dom.dataset.dragging === 'true' && !!editorView.dragging
        /** 这次 ⠿ 拖动的来源还活着、而且选区正是它(映射到此刻的位置)。落点路由(页边、root 捕获期的 execute* 全家、
         *  落点插件的 performDrop、画布舞台)全按选区取被拖的块、按现文档取内容,所以这一条成立 = 每条路由搬的都是现内容、
         *  删的都是现位置。来源被删 / 换了类型 / 选区被别的事务挪走 → null,整次拖动作废(dragover 起就不出线、不接落点,
         *  松手什么都不做)。块选区被整块替换而退化的那种,落点插件的 appendTransaction 已经放回来源上了。 */
        const settledDragSource = (view: EditorView): ReturnType<typeof liveDragSource> => {
          const src = liveDragSource(view.state, dragToken(view))
          if (!src) return null
          const sel = view.state.selection
          if (src.kind === 'node') return sel instanceof NodeSelection && sel.from === src.from && sel.to === src.to ? src : null
          const r = topRangeOf(view)
          return r && r.from === src.from && r.to === src.to ? src : null
        }
        /** 本层起的这次拖动、来源已作废(或选区不再是它;没记到来源 —— 比如拖动途中整份 state 被换掉 —— 也算)。 */
        const deadBlockDrag = (view: EditorView): boolean =>
          !!blockDragSlice && dragToken(view) === blockDragSlice && !settledDragSource(view)
        /** 这个 dragover 已由页边接管:root 捕获期那条路由跳过它(页边在 .unified-body 里的那 48px 两边都收得到)。 */
        const marginHandled = new WeakSet<object>()
        /** 页边路由上一轮画过线 / 设过落点:指针离开页边、又不在 pane 里时由这里收拾。 */
        let marginActive = false
        /** 页边的多块拖拽(跨块选区):执行走 executeMoveBlocks(只看纵坐标)。 */
        let marginMulti = false
        /** 编辑器所在的那块可滚 pane(内容短、此刻滚不动也算):页边的范围。没有可滚祖先(嵌在别的宿主里)
         *  就只认 .unified-body 的父元素 —— 宿主之外是别人的地盘(相邻面板、工具栏),不当页边抢。 */
        const paneOf = (): HTMLElement => {
          for (let p = editorView.dom.parentElement; p; p = p.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p
          }
          // 父元素可能是 display: contents 的包装(矩形全 0),往上取第一个真有盒子的
          for (let p = root.parentElement; p; p = p.parentElement) if (p.getBoundingClientRect().width > 0) return p
          return root
        }
        /** ⠿ 左边还剩多宽能拼左栏:越过 ⠿ 的那一点到 pane 左沿(悬浮目录挡着就到目录右沿)。 */
        const leftPairRoom = (): number => {
          const vl = editorView.dom.getBoundingClientRect().left
          const pr = paneOf().getBoundingClientRect()
          let bound = Math.max(pr.left, 0)
          for (const toc of document.querySelectorAll<HTMLElement>('.lcl-ftoc, .lcl-ftoc-panel')) { // 刻度条 + 展开的面板
            const r = toc.getBoundingClientRect()
            if (r.width > 0 && r.right <= vl && r.left >= bound - 1 && r.bottom > pr.top && r.top < pr.bottom) bound = Math.max(bound, r.right)
          }
          return vl - pairLaneW - bound
        }
        /** 指针在本编辑器的左 / 右页边:在 pane 里、不在 view.dom 里、不在悬浮目录上、不在别的编辑器身上、
         *  不在吸顶 / 固定的界面上(工具栏、浮层按钮),纵向在正文顶到文末续写区之间。 */
        const marginSideOf = (e: { clientX: number; clientY: number; target: EventTarget | null }): 'left' | 'right' | null => {
          const t = e.target
          if (!(t instanceof Element) || editorView.dom.contains(t)) return null
          const pane = paneOf()
          if (!pane.contains(t) || t.closest('.lcl-ftoc, .lcl-ftoc-panel, .lcl-ftoc-mount-layer')) return null
          const body = t.closest('.unified-body')
          if (body && body !== root) return null
          for (let p: Element | null = t; p && p !== pane; p = p.parentElement) {
            const pos = getComputedStyle(p).position
            if (pos === 'sticky' || pos === 'fixed') return null
          }
          const vr = editorView.dom.getBoundingClientRect()
          const tail = root.querySelector('.page-tail') ?? root.parentElement?.querySelector(':scope > .page-tail')
          const bottom = Math.max(vr.bottom, root.getBoundingClientRect().bottom, tail ? tail.getBoundingClientRect().bottom : -Infinity)
          if (e.clientY < vr.top - 8 || e.clientY > bottom) return null
          if (e.clientX < vr.left) return 'left'
          if (e.clientX > vr.right) return 'right'
          return null
        }
        const resetDropState = (): void => {
          pairRef = null
          belowRef = null
          cellDropRef = null
          childRef = null
          tailRef = false
          quoteDrop = false
          marginMulti = false
          marginActive = false
          hideVline()
          hideHline()
          hidePmLine()
          markDropCard(null)
        }
        /** 页边落点(第 1 条):左页边 ⠿ 那一道换位、越过 ⠿ 拼左栏;右页边可拼就拼右栏、否则换位;
         *  在末块之下 = 文末。换位按钳进正文的坐标走与正文同一套精确落点。返回 false = 不归页边管
         *  (画布模式、卡片拖拽、文件 / 链接拖入照旧)。 */
        const onMarginDragOver = (e: DragEvent, side: 'left' | 'right'): boolean => {
          const view = editorView
          if (inCanvas(view)) return false
          const sel = view.state.selection
          if (sel instanceof NodeSelection && sel.node.type === view.state.schema.nodes.amadeusCanvasCard) return false
          const multi = !(sel instanceof NodeSelection) && !!topRangeOf(view)
          if (!(sel instanceof NodeSelection) && !multi) return false
          marginHandled.add(e)
          marginActive = true
          pairRef = null
          belowRef = null
          cellDropRef = null
          childRef = null
          quoteDrop = false
          tailRef = false
          marginMulti = false
          const lastEl = view.dom.lastElementChild
          if (boxed(lastEl) && e.clientY > lastEl.getBoundingClientRect().bottom + 2) {
            tailRef = true
            hideVline()
            hidePmLine()
            showHline(view, lastEl)
            e.preventDefault()
            return true
          }
          if (multi) {
            hideVline()
            hidePmLine()
            const hit = topBlockAtY(view, e.clientY)
            if (!hit) {
              hideHline()
              return true
            }
            const r = hit.el.getBoundingClientRect()
            marginMulti = true
            showHline(view, hit.el, 0, e.clientY > r.top + r.height / 2 ? 'bottom' : 'top')
            e.preventDefault()
            return true
          }
          hideHline()
          const vr = view.dom.getBoundingClientRect()
          marginEval = side
          let pos: number | null = null
          try {
            // 页边不限最近 8 个候选:高分栏行中段最近的全是列内位置(页边不进格,全被否),只看 8 个就没线。
            pos = dropTargets.evaluate(view, [side === 'left' ? vr.left + 1 : vr.right - 1, e.clientY], e, Infinity)
          } finally {
            marginEval = null
          }
          if (pairRef || pos != null) e.preventDefault()
          return true
        }

        // 松手落位(第 6 条):拖的是哪几个节点、松手处拖影的左上角,在 window 捕获期(先于各条落点路由)记下;
        // 下一帧(落点事务已同步派发、新位置还没画)找到它们的新 DOM,从松手处滑进去。节点按**对象身份**找:
        // 挪动 = 同一批节点对象搬家(复制时新旧两处都是它,取离松手处近的那个)。
        let landPending: { nodes: ProseNode[]; from: { x: number; y: number }; doc: ProseNode } | null = null
        const armLanding = (e: DragEvent): void => {
          landPending = null
          const view = editorView
          // 复制拖拽不播:副本与原件共用节点对象(画布卡还会换新锚),按身份找元素可能挑中原件。
          if (!dragGrabPt || inCanvas(view) || dragCopies(e)) return
          const sel = view.state.selection
          if (sel instanceof NodeSelection && sel.node.type === view.state.schema.nodes.amadeusCanvasCard) return
          const nodes: ProseNode[] = []
          if (sel instanceof NodeSelection) nodes.push(sel.node)
          else {
            const r = topRangeOf(view)
            if (r) view.state.doc.slice(r.from, r.to).content.forEach((n) => { nodes.push(n) })
          }
          if (!nodes.length) return
          landPending = { nodes, from: releasePoint(e, dragGrabPt), doc: view.state.doc }
          requestAnimationFrame(runLanding)
        }
        const runLanding = (): void => {
          const lp = landPending
          landPending = null
          const view = editorView
          if (!lp || view.isDestroyed || view.state.doc === lp.doc || reducedMotion()) return // 没落成(取消 / 落回原处)
          const els: HTMLElement[] = []
          for (const n of lp.nodes) {
            let best: HTMLElement | null = null
            let bestD = Infinity
            view.state.doc.descendants((child, pos) => {
              if (child !== n) return true
              const el = view.nodeDOM(pos)
              if (boxed(el)) {
                const r = el.getBoundingClientRect()
                const d = Math.abs(r.top - lp.from.y) + Math.abs(r.left - lp.from.x)
                if (d < bestD) {
                  bestD = d
                  best = el
                }
              }
              return false
            })
            if (best) els.push(best)
          }
          if (!els.length) return
          els.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          const to = els[0].getBoundingClientRect()
          const { dx, dy } = landOffset(lp.from, { x: to.left, y: to.top }, visualScale(view.dom))
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
          // 用 Web Animations,不写内联样式:PM 会把节点 DOM 上的属性改动当成外部改动重画(LCL land() 走的是内联
          // transition)。时长 / 曲线 / 阴影与 land() 同一套(LAND_MS 160ms、--lcl-drop-ease)。
          const ease = getComputedStyle(view.dom).getPropertyValue('--lcl-drop-ease').trim() || 'cubic-bezier(.2,.8,.2,1)'
          els.forEach((el, i) => {
            const frames: Keyframe[] = i === 0
              ? [{ transform: `translate(${dx}px, ${dy}px)`, boxShadow: 'var(--card-shadow)' }, { transform: 'none', boxShadow: 'none' }]
              : [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }]
            el.animate(frames, { duration: LAND_MS, easing: ease })
          })
        }

        /** 按帧自动滚动(第 2 条):指针在滚动容器上 / 下 56px 边带里,速度 0 → 900px/s 按贴边深度平方增长,
         *  与 dragover 来得多勤无关(原来每次 dragover 推 14px:指针一停就是 20Hz 一跳)。滚了就按指针最后的
         *  位置原地重判一次落点。减少动态效果不影响速度(这不是装饰动画)。 */
        const AUTO_BAND = 56
        const AUTO_MAX = 900
        let scrollRaf = 0
        let scrollT = 0
        let scrollAcc = 0
        const stopAutoScroll = (): void => {
          if (scrollRaf) cancelAnimationFrame(scrollRaf)
          scrollRaf = 0
          scrollAcc = 0
        }
        /** 内容在指针下滚过去了:按指针最后的位置把 dragover 路由原地再走一遍(页边 → root 捕获期 → 正文精确落点),
         *  线和松手都跟着新位置走。判定用的事件是造的:preventDefault 空转(放不放得下由系统照常补发的真 dragover 定)。 */
        const reevaluateDrop = (): void => {
          const p = dragPt
          if (!p || !blockDragging() || deadBlockDrag(editorView)) return
          const target = document.elementFromPoint(p.x, p.y)
          const fake = {
            type: 'dragover', clientX: p.x, clientY: p.y, target, altKey: p.alt, ctrlKey: p.ctrl, metaKey: false, shiftKey: false,
            dataTransfer: { types: p.types }, preventDefault: () => {}, stopPropagation: () => {},
          } as unknown as DragEvent
          const side = marginSideOf(fake)
          if (side && onMarginDragOver(fake, side)) return
          if (target && root.contains(target)) onRootDragOver(fake)
          if (target && editorView.dom.contains(target)) dropTargets.evaluate(editorView, [p.x, p.y], fake)
        }
        const autoScrollTick = (t: number): void => {
          scrollRaf = 0
          const p = dragPt
          if (!p || !blockDragging() || t - p.t > 400) {
            scrollAcc = 0
            return
          }
          const dt = Math.min(0.05, Math.max(0, (t - scrollT) / 1000))
          scrollT = t
          const sc = scrollParentOf(editorView.dom)
          if (!sc) return
          const r = sc.getBoundingClientRect()
          const depth = p.x < r.left || p.x > r.right ? 0
            : p.y < r.top + AUTO_BAND ? -Math.min(1, (r.top + AUTO_BAND - p.y) / AUTO_BAND)
              : p.y > r.bottom - AUTO_BAND ? Math.min(1, (p.y - (r.bottom - AUTO_BAND)) / AUTO_BAND) : 0
          if (!depth) {
            scrollAcc = 0
            return
          }
          scrollAcc += Math.sign(depth) * AUTO_MAX * depth * depth * dt
          const step = Math.trunc(scrollAcc)
          if (step) {
            scrollAcc -= step
            const before = sc.scrollTop
            sc.scrollTop = before + step
            if (sc.scrollTop !== before) reevaluateDrop()
            else scrollAcc = 0 // 已经到头
          }
          scrollRaf = requestAnimationFrame(autoScrollTick)
        }
        // window 捕获期:记指针、起自动滚动、接管页边(页边在 view.dom 之外,落点插件收不到;
        // 大半还在 .unified-body 之外,root 也收不到)。
        /** 来源作废后的收尾:线、落点、自动滚动全收,这次拖动不再归任何路由(dragend 照常走 endBlockDrag)。 */
        const dropDeadDrag = (): void => {
          dragPt = null
          stopAutoScroll()
          resetDropState()
        }
        const onWindowDragOver = (e: DragEvent): void => {
          if (!blockDragging()) return
          // 来源作废(途中被删 / 换了类型):window 捕获期就截住 —— 后面的页边 / root / 落点插件 / 舞台都收不到,
          // 不出线;没有谁 preventDefault,浏览器也就不发 drop。
          if (deadBlockDrag(editorView)) {
            dropDeadDrag()
            e.stopPropagation()
            return
          }
          dragPt = { x: e.clientX, y: e.clientY, t: performance.now(), types: e.dataTransfer ? Array.from(e.dataTransfer.types) : [], alt: e.altKey, ctrl: e.ctrlKey }
          if (!scrollRaf) {
            scrollT = performance.now()
            scrollRaf = requestAnimationFrame(autoScrollTick)
          }
          const side = marginSideOf(e)
          if (side && onMarginDragOver(e, side)) return
          // 路由从页边换到别处(正文 / 文末续写区 / 侧栏 / 别的面板):页边画的线和落点先收掉,接手的路由
          // (root 捕获期 / 落点插件,都在 window 捕获期之后)自己再画;不收会两根线同在。
          if (marginActive) resetDropState()
        }
        window.addEventListener('dragover', onWindowDragOver, true)
        /** 指针拖出窗口:之后不会再有 dragover,线、落点和自动滚动当场收掉(别等 400ms 超时)。 */
        const onWindowDragLeave = (e: DragEvent): void => {
          if (!blockDragging()) return
          const de = document.documentElement
          if (e.clientX > 0 && e.clientY > 0 && e.clientX < de.clientWidth && e.clientY < de.clientHeight) return
          dragPt = null
          stopAutoScroll()
          if (marginActive) resetDropState()
        }
        window.addEventListener('dragleave', onWindowDragLeave, true)
        const onWindowDrop = (e: DragEvent): void => {
          if (!blockDragging()) return
          const view = editorView
          // 一道闸管全部落点路由(window 捕获期最先跑):来源还活着、选区正是它 → 照常;否则整次作废 ——
          // 吞掉 drop(preventDefault:contenteditable 不许浏览器自己插;stopPropagation:root 捕获期的 execute* /
          // 落点插件 / 画布舞台都不再接),线全收,不播落位。
          if (deadBlockDrag(view)) {
            e.preventDefault()
            e.stopPropagation()
            dropDeadDrag()
            view.dom.dataset.dragging = 'false'
            view.dragging = null
            clearDragSource(view)
            return
          }
          const src = settledDragSource(view)
          if (src?.kind === 'range' && foldDragHead != null) foldDragHead = src.from // 起拖时记的位置 → 映射后的
          armLanding(e)
          const side = marginSideOf(e)
          // 页边松手:按松手这一刻重判(不吃上一次 dragover 的旧状态),再执行。
          if (!side || !onMarginDragOver(e, side)) return
          const copy = dragCopies(e)
          const sel = view.state.selection
          let done = false
          if (tailRef) done = executeMoveToTail(view, copy)
          else if (pairRef) done = executePair(view, pairRef.targetPos, pairRef.side, copy)
          else if (marginMulti) done = executeMoveBlocks(view, e, copy)
          else if (sel instanceof NodeSelection && view.dragging) {
            const vr = view.dom.getBoundingClientRect()
            marginEval = side
            let at: number | null = null
            try {
              at = dropTargets.targetAt(view, [side === 'left' ? vr.left + 1 : vr.right - 1, e.clientY], e, Infinity)
            } finally {
              marginEval = null
            }
            // performDrop 按映射后的来源取现内容(闸刚核过,它不会作废;万一作废也什么都不做)。
            if (at != null) done = performDrop(view, at, !copy)
          }
          resetDropState()
          if (done) {
            e.preventDefault()
            e.stopPropagation()
            view.dom.dataset.dragging = 'false'
            view.dragging = null
          }
        }
        window.addEventListener('drop', onWindowDrop, true)

        // 行下方检测(第5振):挂 **root 捕获期**——真机指针在行底以下时多半悬在 .page-tail /
        // pane 空白区(view.dom 的兄弟/祖先),dropIndicator 只监听 view.dom 根本收不到;且这里
        // 不 preventDefault 的话浏览器压根不发 drop(HTML5 DnD 规则),横线冻屏、松手无事发生。
        const onRootDragOver = (e: DragEvent): void => {
          if (marginHandled.has(e)) return // 页边已接管(onMarginDragOver)
          const view = viewRef
          const types = e.dataTransfer ? Array.from(e.dataTransfer.types) : []
          // OS 文件拖入:内容插入仍归 fileDropGuard/importToPage 那条链,但落点得**看得见**——
          // 画一条横线,并在 drop 时把光标先送到线所在处,否则文件恒插在原光标位置、线在撒谎。
          // 侧栏树行拖入(REF_MIME,评审 G4-05)同理:`[[链接]]` 由宿主经本 leaf 的 mdRef 插在光标处。
          // 画布模式的树行拖入归舞台(canvasStage 落卡),这里不插手。
          if (types.includes('Files') || (types.includes(REF_MIME) && !!view && !inCanvas(view))) {
            if (!view) return
            const hit = topBlockAtY(view, e.clientY)
            if (!hit) return
            const r = hit.el.getBoundingClientRect()
            fileDropRef = { pos: hit.pos, el: hit.el, lower: e.clientY > r.top + r.height / 2 }
            showHline(view, hit.el)
            return
          }
          if (!view || view.dom.dataset.dragging !== 'true') return
          if (quoteDrop) hideHline()
          quoteDrop = false
          // 文档模式的卡片拖拽:整支自管(见 executeCardDropInDoc 顶注)。精确落点/尾巴/分栏配对
          // 全让路;指示线画在将要执行的顶层缝上(与 drop 同一个 plan 函数 = 线说真话)。
          // 落回自己族段 = 不画线不 preventDefault(真机上浏览器给「不可放」光标,drop 不会发)。
          {
            const selNow = view.state.selection
            if (!inCanvas(view) && selNow instanceof NodeSelection && selNow.node.type === view.state.schema.nodes.amadeusCanvasCard) {
              tailRef = false
              pairRef = null
              childRef = null
              belowRef = null
              cellDropRef = null
              hideVline()
              const plan = planCardDocDrop(view, e)
              if (plan && !plan.self) {
                showHline(view, plan.drop.lineEl, 0, plan.drop.edge)
                e.preventDefault()
              } else hideHline()
              return
            }
          }
          const quotePlan = planQuoteDrop(view, e)
          if (quotePlan) {
            quoteDrop = true
            pairRef = null
            childRef = null
            belowRef = null
            cellDropRef = null
            tailRef = false
            hideVline()
            hidePmLine()
            if (quotePlan.self) hideHline()
            else showHline(view, quotePlan.lineEl, 0, quotePlan.edge)
            e.preventDefault()
            return
          }
          // 末块之下(NodeSelection 与跨块选区都收;画布模式不适用,卡是绝对定位):
          tailRef = false
          cellDropRef = null
          if (!inCanvas(view)) {
            const selNow = view.state.selection
            const blocksDrag = selNow instanceof NodeSelection || !!topRangeOf(view)
            // ⚠️ 末块可能是折叠小节里的块(display:none,rect 全 0)—— 不挡的话 `clientY > 0 + 2`
            //    恒真,整个编辑器区域都变成「拖到文末」,线还是零宽的(评审 2026-09-22)。
            const lastEl = view.dom.lastElementChild
            if (blocksDrag && boxed(lastEl)) {
              const lr = lastEl.getBoundingClientRect()
              const vr = view.dom.getBoundingClientRect()
              if (e.clientY > lr.bottom + 2 && e.clientX >= vr.left && e.clientX <= vr.right) {
                tailRef = true
                pairRef = null
                childRef = null
                belowRef = null
                hideVline()
                showHline(view, lastEl)
                e.preventDefault()
                return
              }
            }
          }
          if (!(view.state.selection instanceof NodeSelection)) return
          // 画布模式:落点指示换成「目标卡描边」。那条横线在这里必然撒谎(卡是绝对定位,画线用的
          // 块矩形彼此重叠),而落点由 executeDropInCanvas 全接管 —— 见它的不变式注释。
          if (inCanvas(view)) {
            markDropCard((e.target as HTMLElement | null)?.closest?.('.amx-ucard') as HTMLElement | null)
            belowRef = null
            hideHline()
            e.preventDefault()
            return
          }
          // 分栏行内:落点归指针所在的那一列(见 planCellDrop)。落回自身 = 不出线,drop 吞成 no-op。
          // ⚠️ 三个让路态都要在这里清干净:指针不动时落点插件因坐标未变**不再调 onDrag**,而 onDrag
          //    是 pairRef/childRef 的唯一清点 —— 不清的话「画的是列内、执行的却是塞进列表项」
          //    (drop 路由 cr/pr 排在 ctr 之前),库那条旧线也会与本层的线同时在屏。
          const ct = planCellDrop(view, e)
          if (ct) {
            cellDropRef = { cellEl: ct.cellEl, lineEl: ct.lineEl, pos: ct.pos, edge: ct.edge, tail: ct.tail, self: ct.self }
            belowRef = null
            pairRef = null
            childRef = null
            hideVline()
            hidePmLine()
            if (ct.self) hideHline()
            else showHline(view, ct.lineEl, 0, ct.edge)
            e.preventDefault()
            return
          }
          let belowRow: HTMLElement | null = null
          for (const el of view.dom.querySelectorAll(':scope > .amx-ucolrow')) {
            const r = el.getBoundingClientRect()
            if (e.clientX < r.left || e.clientX > r.right || e.clientY <= r.bottom + 2) continue
            const next = el.nextElementSibling
            if (next && e.clientY >= next.getBoundingClientRect().top - 2) continue
            belowRow = el as HTMLElement
          }
          if (belowRow) {
            try {
              const rowPos = view.posAtDOM(belowRow, 0) - 1
              const rowNode = view.state.doc.nodeAt(rowPos)
              if (rowNode?.type.name === 'amadeusColumnRow') {
                belowRef = { rowEl: belowRow }
                showHline(view, belowRow)
                e.preventDefault()
                return
              }
            } catch {
              // posAtDOM 失效(行刚被改掉):放行默认落点
            }
          }
          belowRef = null
          hideHline()
        }
        root.addEventListener('dragover', onRootDragOver, true)
        // 拖离 pane(去别的面板/窗口):清横线与配对态,别让指示残留到 dragend(Codex P2)。
        const onRootDragLeave = (e: DragEvent): void => {
          const to = e.relatedTarget as HTMLElement | null
          if (to && root.contains(to)) return
          belowRef = null
          cellDropRef = null
          fileDropRef = null
          childRef = null
          pairRef = null
          quoteDrop = false
          hideVline()
          hideHline()
          hidePmLine()
          markDropCard(null)
        }
        root.addEventListener('dragleave', onRootDragLeave, true)

        // 分栏配对/行下方 drop:捕获期单点路由(挂 root:行下方的 drop 落在 view.dom 之外;
        // 先于 PM/落点插件;失败放行默认落点,绝不半路拦截)。
        const onDropCapture = (e: DragEvent): void => {
          const view = viewRef
          const pr = pairRef
          const br = belowRef
          const ctr = cellDropRef
          const cr = childRef
          const fd = fileDropRef
          const tl = tailRef
          const qd = quoteDrop
          pairRef = null
          belowRef = null
          cellDropRef = null
          childRef = null
          fileDropRef = null
          tailRef = false
          quoteDrop = false
          hideVline()
          hideHline()
          hidePmLine()
          markDropCard(null)
          if (!view) return
          if (hasDbRowDrag(e.dataTransfer)) return // 拖的是嵌入表里的一行,归看板 / 表格接;正文有跨段选区时,往下走会把选中的段落当成拖动来源
          // OS 文件:只把光标送到落点(内容插入归 importToPage 那条链),不 preventDefault。
          // 文件恒插在命中块**之后**(线画在它下沿;UnifiedPage.saveFiles 插在选区所在顶层块之后):
          // 有内容的块 = 光标进块首/块尾;原子块(hr)里没有光标位 = 选中它本身,saveFiles 按选区末端插在它后面。
          if (fd) {
            try {
              const node = view.nodeDOM(fd.pos) === fd.el ? view.state.doc.nodeAt(fd.pos) : null
              if (node) {
                unfoldOver(view, fd.pos + node.nodeSize) // 命中折叠标题:它的下缘在隐藏小节里,先展开
                const doc = view.state.doc
                // 下半区 = 块尾:偏置必须朝回(-1)。块尾那个位置在容器(列表 / callout / 表格)里没有文本位,
                // 默认 +1 偏置会往前找到**下一块**的开头,saveFiles 按选区所在顶层块插在它后面 —— 线画在这块下沿,
                // 文件却落到下一块之后(评审 G4-03)。朝回找落在本块最后一个文本位,插入点就是线所在处。
                view.dispatch(view.state.tr.setSelection(node.isAtom
                  ? NodeSelection.create(doc, fd.pos)
                  : TextSelection.near(doc.resolve(fd.lower ? fd.pos + 1 + node.content.size : fd.pos + 1), fd.lower ? -1 : 1)))
              }
            } catch { /* 位置已失效 */ }
            return
          }
          // 行下方:对仍连接的行元素**现场**重解析 pos(悬停期事务把缓存 pos 弄脏的话,
          // 旧 pos 可能指到别的行;元素断连/解析失败=放行默认落点)。
          const copy = dragCopies(e)
          // 画布模式的落点全归 executeDropInCanvas(不变式见其顶注);文档模式的**卡片**拖拽全归
          // executeCardDropInDoc(非卡拖拽它返回 false,照旧走下面的普通路由)。
          let done = inCanvas(view)
            ? executeDropInCanvas(view, e, copy)
            : executeCardDropInDoc(view, e, copy)
          if (!done) {
            if (tl) {
              done = executeMoveToTail(view, copy)
            } else if (qd) {
              done = executeQuoteDrop(view, e, copy)
            } else if (topRangeOf(view)) {
              done = executeMoveBlocks(view, e, copy)
            } else if (cr) {
              done = executeMoveIntoList(view, cr.targetPos, copy)
            } else if (br) {
              try {
                if (br.rowEl.isConnected) done = executeMoveBelowRow(view, view.posAtDOM(br.rowEl, 0) - 1, copy)
              } catch {
                done = false
              }
            } else if (ctr) {
              const at = cellDropPos(view, ctr)
              if (at != null) {
                // 先展开,否则块插进隐藏区 = 当场看不见(嵌套逐层,见 unfoldOver)。
                // 落回自身是 no-op,不动折叠态(评审二 P3)。
                if (!ctr.self) unfoldOver(view, at)
                done = executeMoveIntoCell(view, at, copy)
              }
            } else if (pr) {
              done = executePair(view, pr.targetPos, pr.side, copy)
            }
          }
          if (done) {
            e.preventDefault()
            e.stopPropagation()
            view.dom.dataset.dragging = 'false'
            view.dragging = null
          }
        }
        root.addEventListener('drop', onDropCapture, true)

        const columnResize = installColumnResize(editorView, container, root, overlayOrigin)
        // 表格悬停层(Notion 对齐第 3 条):加号条 / 右下角 / 行列把手,定位与把手栏同一套几何。
        const tableHover = installTableHover(editorView, container, root, { origin: overlayOrigin, scale: () => visualScale(editorView.dom) })

        // 三颗常驻钮的 title 只在建 DOM 时写过一次 —— 切语言不重建编辑器,不订阅就永远停在旧语言。
        // (fold.title 每次 syncFold 重算、空块 placeholder 随 decorations 重算,都不用管。)
        const offLocale = subscribeLocale(() => {
          drag.title = translate('blocklayer.dragHandle')
          add.title = translate('blocklayer.addBelow')
          cardGrab.title = translate('blocklayer.cardGrab')
          for (const b of [drag, add, cardGrab]) b.setAttribute('aria-label', b.title)
        })

        return {
          // 锚点块被删/被整节点替换 → 把手立刻失效(否则它还指着一个已经不在的 pos,
          // 接下来的拖拽/菜单会作用到错的地方)。
          // ⚠️ activeRef.pos 是**事务前**的旧位置:跨块删除让文档变短时它会越界,`nodeAt` 越界抛
          //    RangeError —— 异常从 updatePluginViews 逃出 keydown 处理链,PM 来不及 preventDefault,
          //    浏览器在已更新的 DOM 上再跑一次原生退格/Delete:段落被原生合并并写出
          //    `<span style="color:">`、或多吃一个字(评审 2026-09-27 B-16b,P0)。所以越界/解析失败
          //    一律按「锚点块已不在」处理 = hide(),本函数绝不许抛。仪器:check:dragdel。
          update: (v) => {
            columnResize.update()
            tableHover.update()
            const a = activeRef
            if (!a) return
            let same = false
            try {
              same = a.pos <= v.state.doc.content.size && v.state.doc.nodeAt(a.pos) === a.node
            } catch { /* 位置已失效 → 视同锚点块不在 */ }
            if (!same) hide()
          },
          destroy: () => {
            window.removeEventListener('mouseup', hideHoverRect)
            hoverRect?.remove()
            hoverRect = null
            if (moveRaf) cancelAnimationFrame(moveRaf)
            if (scrollIdle) clearTimeout(scrollIdle)
            stopAutoScroll()
            onMqUp()
            root.removeEventListener('pointerdown', onMqDown)
            root.removeEventListener('mousemove', onMouseMove)
            editorView.dom.removeEventListener('keydown', onKeyDown)
            editorView.dom.removeEventListener('contextmenu', onCtxMenu)
            removeNumberLongPress()
            root.removeEventListener('dragover', onRootDragOver, true)
            root.removeEventListener('dragleave', onRootDragLeave, true)
            root.removeEventListener('drop', onDropCapture, true)
            root.removeEventListener('dragstart', onImageDragStart, true)
            blockDragViews.delete(editorView)
            root.removeEventListener('mouseleave', onLeave)
            offLocale()
            columnResize.destroy()
            tableHover.destroy()
            window.removeEventListener('scroll', onScroll, { capture: true })
            window.removeEventListener('dragover', onWindowDragOver, true)
            window.removeEventListener('drop', onWindowDrop, true)
            window.removeEventListener('dragleave', onWindowDragLeave, true)
            content.remove()
            vline?.remove()
            vline = null
            hline?.remove()
            hline = null
            pmLine?.remove()
            pmLine = null
            pairRef = null
            belowRef = null
            cellDropRef = null
            quoteDrop = false
            activeRef = null
            if (viewRef === editorView) viewRef = null
          },
        }
      },
    })
  })

  // ── 落点指示线 + 精确落点 drop(prosemirror-drop-indicator)。────────────────────
  // 自绘指示线(不用 @milkdown/plugin-cursor 的 DOM 件):要做 zoomOf 反补偿——
  // position:fixed 元素在 CSS zoom 祖先里,视口 px 直接写 translate 会按 zoom 放大(镜像老坑)。
  /** 一条缝只画一根线、画在缝的中线(页面编辑手感方案第 5 条 ①):同一个落点 pos 在库里有两条候选
   *  (上块下沿 / 下块上沿),指针一过缝中线就换一条,线上下跳一个缝宽。落点不变,只改画线的 y。
   *  并排的(分栏格)、看不见的(折叠小节)不是上下相邻 → 不改,照候选线画。 */
  const gapLine = (view: EditorView, pos: number): { x1: number; x2: number; y: number } | null => {
    try {
      const $p = view.state.doc.resolve(pos)
      const before = $p.nodeBefore
      const after = $p.nodeAfter
      if (!before || !after) return null
      const a = view.nodeDOM(pos - before.nodeSize)
      const b = view.nodeDOM(pos)
      if (!boxed(a) || !boxed(b)) return null
      const ra = a.getBoundingClientRect()
      const rb = b.getBoundingClientRect()
      if (rb.top < ra.bottom - 1) return null
      return { x1: Math.min(ra.left, rb.left), x2: Math.max(ra.right, rb.right), y: (ra.bottom + rb.top) / 2 }
    } catch {
      return null
    }
  }
  const ensurePmLine = (view: EditorView): HTMLDivElement => {
      if (pmLine && pmLine.isConnected) return pmLine
      const dom = document.createElement('div')
      dom.className = 'unified-drop-line'
      dom.style.display = 'none'
      // ⚠️ 与 ensureHline 同款:关掉入场动画。`amx-dropline-in` 的 from 里写了 `transform: scaleX(.3)`,
      //    而这条线的位置**全靠内联 transform** —— 动画期间(100ms)CSS 动画压过内联样式,线会跳到
      //    容器原点再弹回来(2026-08-15 spike 探针实锤:量到的 transform 与代码写的对不上)。
      dom.style.animation = 'none'
      ;(view.dom.parentElement ?? document.body).appendChild(dom)
      pmLine = dom
      return dom
    }
  const dropTargets = createDropTargets({
    isCopy: dragCopies,
    onDrag: ({ view, event, pos, point }) => {
      settlePmLine()
      // OS 文件拖入不归本层(fileDropGuard/importToPage 链路),不出指示线不抢 drop。
      const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : []
      if (types.includes('Files')) return false
      // 画布模式:这条线在这里必然撒谎(卡片绝对定位 → 画线依据的块矩形彼此重叠、DOM 序 ≠ 视觉序),
      // 而落点已由 onDropCapture 的 executeDropInCanvas 全接管。指示改成目标卡描边。
      if (inCanvas(view)) {
        hideVline()
        return false
      }
      // 只接管「从 ⠿ 拖起的整块」(Codex P1):PM 文字选区拖拽/浏览器链接与 HTML 拖入
      // 走 PM 默认落点 —— 精确落点插件会把行内文字硬插到块边界,还 preventDefault 抢默认 drop。
      if (!view.dragging) return false
      if (!(view.state.selection instanceof NodeSelection)) return false
      // 文档模式的卡片拖拽整支归 onRootDragOver / executeCardDropInDoc 自管(2026-08-31):
      // 「最近块边」对卡是撒谎源(相邻卡缝几 px,最近边常在卡内 → 完整性闸整笔拒),
      // 这里全让路,线由那边画在合法顶层缝上。
      if (view.state.selection.node.type === view.state.schema.nodes.amadeusCanvasCard) return false
      // 行下方 / 末块之下的落点归 root 级捕获期 dragover 检测(handlePlugin 的 onRootDragOver:指针
      // 多半在 view.dom **之外**的 pane 空白区,本插件只挂 view.dom 收不到)——命中期本层全让路。
      // tailRef / cellDropRef 同理:指针在 view.dom 之内时两边都会出线,drop 却被捕获期路由吞掉。
      if (belowRef || tailRef || cellDropRef || quoteDrop) {
        pairRef = null
        childRef = null // ⚠️ 漏清它 = 画的是「落到行后」、执行的却是「塞进列表项当子项」(drop 路由 cr 在 br 之前)
        hideVline()
        return false
      }
      // 分栏配对检测:指针在左页边越过 ⠿、或贴目标块右缘 → 竖线换横线,drop 由捕获期路由消费(pair 期横线不出)。
      // 命中块按判定坐标 point 取(页边时已钳进正文),左右判据按指针真坐标 event.clientX。
      const sel = view.state.selection
      const a = pickBlockAt(view, { x: point[0], y: point[1] })
      // 列表项右缘(缩进量以内)→ 变成「放进它当子项」,指示线左端缩进 24px 画在该项下缘。页边不认(页边只换位 / 拼栏)。
      if (!marginEval && a && a.node.type.name === 'list_item' && !(a.pos >= sel.from && a.pos < sel.to)) {
        const r = a.el.getBoundingClientRect()
        if (event.clientX > r.left + 24 && event.clientY > r.top + r.height / 2) {
          childRef = { targetPos: a.pos, el: a.el }
          pairRef = null
          hideVline()
          showHline(view, a.el, 24)
          return false
        }
      }
      childRef = null
      if (a && !(a.pos >= sel.from && a.pos < sel.to) && pairable(view, a.pos)) {
        const r = visualBlockElement(a.el).getBoundingClientRect()
        // 左:只在左页边、越过 ⠿ 才算(正文里的左缘带取消 —— 从 ⠿ 往右挪进正文、贴着左边往下挪都误拼过,
        // BlockNote #2000 同病同改法);右:右缘 EDGE 带照旧,右页边也算。
        // 左阈值按块自己的左缘(居中的图片段:visual 元素是图本身,别拿图的左缘量,那样整条 ⠿ 道都成了拼栏区)。
        const laneEdge = Math.min(r.left, a.el.getBoundingClientRect().left) - pairLaneW
        // 非首列的分栏块、或 ⠿ 左边没地方(pairLeftInner):左缘 EDGE 带照旧拼左栏(见 inLaterCell / pairLeftInner)。
        const narrow = leftPairInner()
        const innerLeft = !marginEval && (narrow || inLaterCell(view, a.pos)) && event.clientX <= r.left + EDGE
        const side = (marginEval === 'left' && !narrow && event.clientX < laneEdge) || innerLeft ? 'left'
          : event.clientX >= r.right - EDGE ? 'right' : null
        if (side) {
          pairRef = { targetPos: a.pos, side }
          showVline(view, visualBlockElement(a.el), side)
          return false
        }
      }
      pairRef = null
      hideVline()
      // 分栏行的直接子位置(cell 之间 / 行首行尾 = cell 的上下沿)只能放 cell。接受它 = 线画在列底,
      // replaceRangeWith 却把块挪到行外:短列下方松手恰是被拖块原位 → 删了又插回(录屏第一拖),
      // 列之间还会被 Fitter 包成一枚新 cell。拒掉,库自动取下一个候选(列内末块下沿)。
      const $t = view.state.doc.resolve(pos)
      if ($t.parent.type.name === 'amadeusColumnRow') return false
      // 列内位置只在指针横向落在**该列**时才算。库按「到线段两端点」的 Manhattan 距离排序,窄列的短线
      // 端点离指针更近:指针在右列下方,左列末块下沿照样抢到(线画在左列、块进左列)。列缝不归任何列。
      for (let d = $t.depth; d >= 1; d--) {
        if ($t.node(d).type.name !== 'amadeusColumnCell') continue
        if (marginEval) return false // 页边只换位到行上下(钳进来的坐标总落在首 / 末列,不代表指针想进那一列)
        const cellEl = view.nodeDOM($t.before(d))
        if (cellEl instanceof HTMLElement) {
          const r = cellEl.getBoundingClientRect()
          if (event.clientX < r.left || event.clientX > r.right) return false
        }
        break
      }
      return true
    },
    onShow: ({ view, line, pos }) => {
      pmShown = true
      const el = ensurePmLine(view)
      // 与 showHline 同一套补偿(见那两个 helper 的注释):累计视觉缩放 + fixed 包含块原点。
      const z = visualScale(view.dom)
      const o = overlayOrigin(el)
      const gap = gapLine(view, pos)
      const x1 = ((gap?.x1 ?? line.p1.x) - o.x) / z
      const x2 = ((gap?.x2 ?? line.p2.x) - o.x) / z
      const y = ((gap?.y ?? line.p1.y) - o.y) / z
      dropRetarget(el, `pm:${pos}`)
      el.style.display = 'block'
      el.style.width = `${Math.max(0, x2 - x1)}px`
      el.style.transform = `translate(${Math.round(x1)}px, ${Math.round(y - 1.5)}px)`
    },
    onHide: hidePmLine,
  })
  const dropIndicator = $prose(() => dropTargets.createPlugin())
  // 没线就不落:⠿ 起的块拖拽,落点插件没给出目标(= 没画线)时 PM 会退回默认 dropPoint 按指针猜一个
  // 位置 —— 2026-09-22 探针:短列深处无线松手,图片进了另一列。只拦 gutter 起的块拖拽
  // (dataset.dragging),PM 自己的文字拖拽 / 外部拖入照旧;排在 dropIndicator 之后,它接了就轮不到这里。
  const dropGuard = $prose(() => new Plugin({
    key: new PluginKey('UNIFIED_DROP_GUARD'),
    // dataset 万一残留 'true'(dragend 没收到),view.dragging 也在才算 ⠿ 拖拽 —— 否则外部文本拖入被静默吞掉。
    props: { handleDrop: (view) => view.dom.dataset.dragging === 'true' && !!view.dragging },
  }))

  // ── 卡缝插入口(2026-08-19 用户拍板「悬停卡缝出 + 行」,AFFiNE 同款)。──────────────────
  // 闭合锚让「两卡之间的顶层正文」成为合法位置,但两卡相邻时中间没有可点击的光标位 ——
  // 文档模式下,指针悬进相邻两张卡的缝隙带即浮现一条细插入线(中央 ＋),点击 = 在缝隙处插入
  // 空段并落光标。只认「卡↔卡」相邻对:卡↔正文之间本来就有光标位,文首/文末各有标题回车与
  // page-tail 兜底。画布模式不出(卡是绝对定位,缝隙无意义)。
  const gapInsert = $prose(() => {
    let line: HTMLDivElement | null = null
    // ⚠️ 记「缝下那张卡的锚」,不记裸数字位置(Codex 08-19:悬停后键盘编辑再点击,旧 pos 已经
    // 漂进卡内/越界)。点击时按锚现场重解析;update 钩子在 doc 变更后直接藏线。
    let beforeAnchor: string | null = null
    const hide = (): void => { if (line) line.style.display = 'none' }
    return new Plugin({
      key: new PluginKey('AMX_GAP_INSERT'),
      view: (view) => {
        const ensure = (): HTMLDivElement => {
          if (line && line.isConnected) return line
          line = document.createElement('div')
          line.className = 'amx-gap-insert'
          line.innerHTML = '<span>＋</span>'
          line.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation() })
          line.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopPropagation()
            if (!beforeAnchor) return
            let pos = -1
            view.state.doc.forEach((n, off) => {
              if (pos < 0 && n.type.name === 'amadeusCanvasCard' && String(n.attrs.anchor) === beforeAnchor) pos = off
            })
            const para = view.state.schema.nodes.paragraph
            if (pos < 0 || !para) { hide(); return }
            let tr = view.state.tr.insert(pos, para.create())
            tr = tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView()
            view.dispatch(tr)
            view.focus()
            hide()
          })
          ;(view.dom.parentElement ?? document.body).appendChild(line)
          return line
        }
        const onMove = (e: MouseEvent): void => {
          if (inCanvas(view) || view.dragging) { hide(); return }
          const card = view.state.schema.nodes.amadeusCanvasCard
          if (!card) { hide(); return }
          const doc = view.state.doc
          let off = 0
          let prevEl: HTMLElement | null = null
          let hit: { top: number; bottom: number; left: number; right: number; anchor: string } | null = null
          for (let i = 0; i < doc.childCount && !hit; i++) {
            const n = doc.child(i)
            if (n.type === card) {
              const el = view.nodeDOM(off)
              if (el instanceof HTMLElement) {
                // 层级框内部不给插入口(2026-08-20):框是「段首画上沿、段末画下沿」合出来的,
                // 往段中插一个段落 = 把段切断,框当场从中间裂开。要在父子之间加正文,先把子卡
                // 拖出这一段。判据 = 本卡是框成员但不是段首 → 它上面那道缝在框里。
                if (el.classList.contains('amx-card-f0') && !el.classList.contains('amx-card-f0-top')) {
                  prevEl = el
                  off += n.nodeSize
                  continue
                }
                if (prevEl) {
                  const a = prevEl.getBoundingClientRect()
                  const b = el.getBoundingClientRect()
                  // 缝隙带各向卡内借 3px:文档模式相邻卡几乎零间距,不借就没有可悬停的命中面
                  if (e.clientY >= a.bottom - 3 && e.clientY <= b.top + 3
                    && e.clientX >= Math.min(a.left, b.left) && e.clientX <= Math.max(a.right, b.right)) {
                    hit = { top: a.bottom, bottom: b.top, left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), anchor: String(n.attrs.anchor) }
                  }
                }
                prevEl = el
              } else prevEl = null
            } else prevEl = null
            off += n.nodeSize
          }
          if (!hit) { hide(); return }
          const el2 = ensure()
          const z = visualScale(view.dom)
          const o = overlayOrigin(el2)
          const midY = (hit.top + hit.bottom) / 2
          el2.style.display = 'flex'
          el2.style.width = `${(hit.right - hit.left) / z}px`
          el2.style.transform = `translate(${Math.round((hit.left - o.x) / z)}px, ${Math.round((midY - o.y) / z - 9)}px)`
          beforeAnchor = hit.anchor
        }
        const root = view.dom.parentElement ?? view.dom
        root.addEventListener('mousemove', onMove)
        root.addEventListener('mouseleave', hide)
        return {
          update: (v, prev) => {
            if (!v.state.doc.eq(prev.doc)) hide() // 文档变了:线的几何依据已过期,藏掉等下次悬停重算
          },
          destroy: () => {
            root.removeEventListener('mousemove', onMove)
            root.removeEventListener('mouseleave', hide)
            line?.remove()
            line = null
          },
        }
      },
    })
  })

  // ── Tab 缩进层:分支阶梯全在 blocks/markdown/tabIndent.ts(v3 块世界共用同一份,免得两边
  //    漂移);这里只补 v4 才有的列表折叠钩子。段落分支已改纯缩进档(paragraphIndent.ts),
  //    不再有「并入前列表」,标题折叠钩子(hiddenAt/unfold)随之退役。
  const tabFoldHooks: TabFoldHooks = {
    // sink 的落点是前一兄弟 li 的子列表:兄弟列表折叠着(listFold)先展开(评审 P1)。
    listFoldedAt: (state, itemPos) => isListFolded(state, itemPos),
    unfoldList: (view, itemPos) => toggleListFoldAt(view, itemPos),
  }
  const tabKeymap = $prose(() =>
    keymap({
      Tab: (state, dispatch, view) => tabIndent(state, dispatch, view, tabFoldHooks),
      'Shift-Tab': (state, dispatch) => tabOutdent(state, dispatch),
    }),
  )

  // ── 空块提示(AFFiNE 对齐)。─────────────────────────────────────────────────
  // 光标所在的空文本块给一行灰提示:正文提示斜杠菜单、标题提示自己的级别。样式早就写好了
  // (styles.css 的 `.is-empty::before { content: attr(data-placeholder) }`),只是**从来没人挂**
  // 这两个属性 —— 新用户于是完全不知道有 '/' 这回事。
  // 引用/callout 内不提示(AFFiNE 同款:引用块的 placeholder 恒空);代码块不提示(里面全是字面)。
  const placeholderDeco = $prose(() =>
    new Plugin({
      props: {
        decorations: (state) => {
          const sel = state.selection
          if (!sel.empty) return null
          const $f = sel.$from
          const node = $f.parent
          if (!node.isTextblock || node.content.size > 0) return null
          for (let d = $f.depth; d >= 1; d--) if ($f.node(d).type.name === 'blockquote') return null
          const text =
            node.type.name === 'paragraph' ? translate('blocklayer.phParagraph')
            : node.type.name === 'heading' ? translate('blocklayer.phHeading', { n: node.attrs.level ?? 1 })
            : null
          if (!text) return null
          return DecorationSet.create(state.doc, [
            Decoration.node($f.before(), $f.after(), { class: 'is-empty', 'data-placeholder': text }),
          ])
        },
      },
    }),
  )

  // ── 键盘搬块 Mod-Alt-↑/↓(AFFiNE 另绑 Mod-Shift-↑/↓,两套都收)。────────────────
  // 与前/后一个**同级兄弟**互换位置。v3 块世界靠 keys.moveDir 走 store 换序,统一实例里
  // ArrowUp/Down 分支整条 `if (unified) return false` 让给原生 —— 于是键盘搬块在 v4 页面上直接消失了
  // (只剩鼠标拖 ⠿)。
  // 搬运单位按选区类型分三路(B-03:此前一律拿 $from.depth 推算,块选中时 depth=0 直接放行给原生
  // Mod-Shift-↑ = 扩选到文首,接着退格就删光上面所有块;跨块选区只搬首块;⠿ 选中列表项连整只列表搬):
  //  · 块选中(Esc / 点 ⠿,NodeSelection)→ 就是这个节点(列表项 = 单项);所在容器不收换位(引用 / callout
  //    里的段)时爬到可换位的祖先,与光标态同一粒度;
  //  · 跨块选区(拖选跨段 / 框选 / 把手子树)→ 两端共同容器里被盖到的整批兄弟;
  //  · 光标 / 块内选区 → 最内层可与兄弟换位的祖先:顶层块、列内块,或列表里的**单个列表项**(AFFiNE 是项级,
  //    爬到顶层会把整只列表搬走)。引用 / callout 不在名单里 → 整只搬,与把手粒度一致。
  // 搬完原样重建选区(块选中仍块选中、框选仍框选、光标块内偏移不变);命中后一律吞键 —— 到头了也不把
  // 这颗键还给原生的扩选。
  const MOVE_CONTAINERS = ['doc', 'amadeusColumnCell', 'bullet_list', 'ordered_list']
  const climbMovable = ($p: ResolvedPos): number => {
    let d = $p.depth
    while (d >= 1 && !MOVE_CONTAINERS.includes($p.node(d - 1).type.name)) d--
    return d
  }
  /** 键盘搬块的单位 = 同一容器里的一段整块兄弟 [from, to);null = 选区不在可搬的地方(交回原路)。 */
  const moveUnitOf = (state: EditorState): { from: number; to: number } | null => {
    const sel = state.selection
    if (sel instanceof NodeSelection) {
      if (!sel.node.isBlock) return null // 行内原子(图片 / 公式)不归块搬
      if (MOVE_CONTAINERS.includes(sel.$from.parent.type.name)) return { from: sel.from, to: sel.to }
      const d = climbMovable(sel.$from)
      return d < 1 ? null : { from: sel.$from.before(d), to: sel.$from.after(d) }
    }
    const { $from, $to } = sel
    if (!$from.sameParent($to)) {
      let c = $from.sharedDepth($to.pos)
      while (c > 0 && !MOVE_CONTAINERS.includes($from.node(c).type.name)) c--
      return { from: $from.before(c + 1), to: $to.after(c + 1) }
    }
    const d = climbMovable($from)
    return d < 1 ? null : { from: $from.before(d), to: $from.after(d) }
  }
  const moveBlock = (dir: -1 | 1) => (state: EditorState, dispatch?: (tr: Transaction) => void): boolean => {
    const unit = moveUnitOf(state)
    if (!unit) return false
    const { from } = unit
    // 折起来的标题连同藏着的小节是一个整体(B-04):只搬标题一行 = 正文留在原地、折叠态丢失。
    const to = withFoldedSections(state, unit.from, unit.to)
    const $f = state.doc.resolve(from)
    const parent = $f.parent
    const i0 = $f.index()
    const i1 = state.doc.resolve(to).index() - 1
    // 邻居 [nFrom, nTo)。md 的小节是**结构**(到下一个同级或更高级标题为止),所以折起的小节换位时
    // 按小节对小节换,否则换过去的正文会被并进别人的小节(或把别人的正文并进来)、当场藏起来:
    //  · 本单位是折起的标题 lv 级:下移越过后面那枚标题的整节;上移越过前面最近一枚 ≤ lv 级标题起的那段
    //    (找不到 = 前面是无标题的前言,只能逐块越过 —— 被并进来的前言由下面的 unfoldNewlyHidden 展开);
    //  · 其余单位逐块换,前一个兄弟藏在别的折叠小节里时越过那整节(连同它的标题)。
    // 兜底:凡是搬完才被藏起来的块,盖住它的折叠一律展开(unfoldNewlyHidden)—— 块绝不凭空消失。
    const first = parent.child(i0)
    const lv = to > unit.to && first.type.name === 'heading' ? Number(first.attrs.level) || 1 : null
    let nFrom: number
    let nTo: number
    if (dir < 0) {
      if (i0 === 0) return true // 到头了:吞键,不让原生 Mod-Shift-↑ 扩选到文首
      nTo = from
      nFrom = from - parent.child(i0 - 1).nodeSize
      let sect: number | null = null
      if (lv != null) {
        for (let i = i0 - 1, p = from; i >= 0; i--) {
          const n = parent.child(i)
          p -= n.nodeSize
          if (n.type.name === 'heading' && (Number(n.attrs.level) || 1) <= lv) { sect = p; break }
        }
      }
      if (sect != null) nFrom = sect
      else for (let f = isHiddenAt(state, nFrom + 1); f != null && f < nFrom; f = isHiddenAt(state, nFrom + 1)) nFrom = f
    } else {
      if (i1 + 1 >= parent.childCount) return true
      nFrom = to
      const next = parent.child(i1 + 1)
      nTo = to + next.nodeSize
      // 普通单位撞上折起的标题:只跟标题换位(落进它的小节,由 unfoldNewlyHidden 展开)—— 越过整节也一样
      // 会并进那一节(小节到下一个同级标题才结束),不如少挪一点。
      if (lv != null && next.type.name === 'heading') nTo = sectionEnd(state.doc, nFrom) ?? nTo
    }
    if (!dispatch) return true
    const size = to - from
    const content = state.doc.slice(from, to).content
    // 上移:落到邻居之前(该位置在删除点之前,不受删除影响);下移:落到邻居之后(删掉本段后左移 size)。
    const at = dir < 0 ? nFrom : nTo - size
    const tr = state.tr.delete(from, to).insert(at, content)
    const shift = at - from
    carryFolds(state, tr, { from, to, newStart: at })
    unfoldNewlyHidden(state, tr, { from, to, newStart: at })
    const sel = state.selection
    if (sel instanceof NodeSelection) tr.setSelection(NodeSelection.create(tr.doc, sel.from + shift))
    else tr.setSelection(TextSelection.create(tr.doc, sel.anchor + shift, sel.head + shift))
    if (blockSelectionKey.getState(state)) tr.setMeta(blockSelectionKey, true) // 框选搬完仍按整块呈现
    dispatch(tr.scrollIntoView())
    return true
  }
  const moveBlockKeymap = $prose(() =>
    keymap({
      'Mod-Alt-ArrowUp': moveBlock(-1),
      'Mod-Alt-ArrowDown': moveBlock(1),
      'Mod-Shift-ArrowUp': moveBlock(-1),
      'Mod-Shift-ArrowDown': moveBlock(1),
    }),
  )

  // ── 复制块 Mod-D(B-12:v3 块世界有这颗键,v4 迁移时漏了)。────────────────────────
  // ⠿ 菜单「复制块」与键盘共用这一份(UnifiedPage 经 BlockLayer.duplicate 调)。四种选区一个口径:
  //  · 跨块选区(拖选跨段 / 框选 / 把手子树)→ 按 topRangeOf 的整块边界整批复制到范围之后;
  //  · 块选中(Esc / 点 ⠿,NodeSelection)→ 复制该节点(列表项就在本列表里复制一项);
  //  · 光标 / 块内选区 → 复制光标所在的块,单位与键盘搬块一致(顶层块 / 列内块 / 列表里的单项;
  //    引用 / callout 整只),另加卡内逐块(与把手在卡内的逐行粒度一致)。
  // 画布卡的副本**当场铸新锚**并报宿主(理由见 mintCardCopies 顶注:原样复制 = 两个同锚卡,下次打开
  // 整个 canvas 键作废;漏报 ownedCards = 派生冻结),单卡再错开 40px,免得在画布上与原卡完全重叠。
  // 副本插在原块之后,选区跟到副本上(Notion 同):连按一路往下复制,屏幕上也看得到新块在哪。
  const duplicateBlocks = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView): boolean => {
    const sel = state.selection
    const range = view ? topRangeOf(view) : null
    if (range) {
      if (!dispatch) return true
      const end = withFoldedSections(state, range.from, range.to) // 折起的标题连小节一起复制(B-04)
      const { content, minted } = mintCardCopies(state.doc, state.doc.slice(range.from, end).content)
      if (minted.length) hooks.onCardsMinted?.(minted)
      const shift = end - range.from
      const tr = state.tr.insert(end, content)
      carryFolds(state, tr, { from: range.from, to: end, newStart: end, copy: true })
      unfoldNewlyHidden(state, tr, { from: range.from, to: end, newStart: end })
      tr.setSelection(TextSelection.create(tr.doc, sel.anchor + shift, sel.head + shift))
      if (blockSelectionKey.getState(state)) tr.setMeta(blockSelectionKey, true) // 框选副本仍按整块呈现
      dispatch(tr.scrollIntoView())
      return true
    }
    if (sel instanceof NodeSelection) {
      if (!sel.node.isBlock) return false // 行内原子(图片 / 公式)不归块复制
      if (!dispatch) return true
      // 折起的标题(B-04):副本 = 标题 + 藏着的小节,同样折着;选区落到副本标题上。
      const end = withFoldedSections(state, sel.from, sel.to)
      if (end > sel.to) {
        const tr = state.tr.insert(end, state.doc.slice(sel.from, end).content)
        carryFolds(state, tr, { from: sel.from, to: end, newStart: end, copy: true })
        unfoldNewlyHidden(state, tr, { from: sel.from, to: end, newStart: end })
        tr.setSelection(NodeSelection.create(tr.doc, end))
        dispatch(tr.scrollIntoView())
        return true
      }
      let copy = sel.node
      if (copy.type.name === 'amadeusCanvasCard') {
        const { content, minted } = mintCardCopies(state.doc, Fragment.from(copy))
        const c = content.firstChild ?? copy
        copy = c.type.create({ ...c.attrs, x: Number(c.attrs.x) + 40, y: Number(c.attrs.y) + 40 }, c.content, c.marks)
        if (minted.length) hooks.onCardsMinted?.(minted)
      }
      const tr = state.tr.insert(sel.to, copy)
      tr.setSelection(NodeSelection.create(tr.doc, sel.to))
      dispatch(tr.scrollIntoView())
      return true
    }
    if (!(sel instanceof TextSelection) || !sel.$from.sameParent(sel.$to)) return false
    const { $from } = sel
    let d = $from.depth
    while (d >= 1 && !['doc', 'amadeusColumnCell', 'amadeusCanvasCard', 'bullet_list', 'ordered_list'].includes($from.node(d - 1).type.name)) d--
    if (d < 1) return false
    const from = $from.before(d)
    const to = withFoldedSections(state, from, $from.after(d)) // 光标在折起的标题里:连小节一起(B-04)
    if (!state.doc.nodeAt(from)) return false
    if (!dispatch) return true
    const shift = to - from
    const tr = state.tr.insert(to, state.doc.slice(from, to).content)
    carryFolds(state, tr, { from, to, newStart: to, copy: true })
    unfoldNewlyHidden(state, tr, { from, to, newStart: to })
    tr.setSelection(TextSelection.create(tr.doc, sel.anchor + shift, sel.head + shift))
    dispatch(tr.scrollIntoView())
    return true
  }
  const duplicateKeymap = $prose(() => keymap({ 'Mod-d': duplicateBlocks }))

  // ── Mod+A 分级全选(AFFiNE/Notion 对齐)。──────────────────────────────────────
  // 一级=光标所在文本块的内容;二级=它所属的顶层块(列表整只 / 引用整只 / 列内那一块);
  // 三级=整篇。PM 原生只有「整篇」一级 —— 整页一实例之后,那一下会把别的段落一起吞掉,
  // 用户想全选本段却得到全文(块世界里每块一实例时不存在这个问题)。
  // 跨块选区的 Delete/Backspace = 删整块范围(2026-08-19,配合缩进子树/框选的「整体操作」):
  // TextSelection.between 的默认删除按文字语义走,会留一个合并后的**空段壳** —— 块级多选的
  // 语义是「删这些块」,不是「删这段文字」。整节点边界一刀,不留渣。
  const blockRangeDelete = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView, cut = false): boolean => {
    const range = view ? topRangeOf(view) : null
    if (!range) return false
    // 两道闸(Codex 08-19 high:卡内 AAA→BBB 的普通跨段选删曾被升级成整卡删除):
    // ① 范围须覆盖 ≥2 个同层块 —— 卡内跨段选区被 topRangeOf 提升成「整张卡」= 1 个块,交还 PM
    //   (Cmd+A 二级的整卡内容选同理:删内容不删卡);
    // ② 选区须顶满整块内容跨度(把手子树/框选=between(from+1,to-1) 恰好顶满);部分选择交还
    //   PM 做文字删除。
    const $f = state.doc.resolve(range.from)
    const $t = state.doc.resolve(range.to)
    if ($t.index() - $f.index() < 2) return false
    const sel = state.selection
    if (sel.from > range.from + 1 || sel.to < range.to - 1) return false
    if (!dispatch) return true
    const removed = state.doc.slice(range.from, range.to).content
    dispatch(state.tr.delete(range.from, range.to).scrollIntoView())
    if (!cut) hooks.onBlocksDeleted?.(removed)
    return true
  }

  /** 块选中(NodeSelection)按 Delete/Backspace:PM base 的 deleteSelection 逐字对齐,只多发一次
   *  onBlocksDeleted —— 文件引用块最常见的删法就是「点 ⠿ 选中 → Delete」。 */
  const nodeSelDelete = (state: EditorState, dispatch?: (tr: Transaction) => void): boolean => {
    const sel = state.selection
    if (!(sel instanceof NodeSelection)) return false
    if (!dispatch) return true
    const removed = Fragment.from(sel.node)
    dispatch(state.tr.deleteSelection().scrollIntoView())
    hooks.onBlocksDeleted?.(removed)
    return true
  }
  const blockDel = (state: EditorState, dispatch?: (tr: Transaction) => void, view?: EditorView): boolean =>
    blockRangeDelete(state, dispatch, view) || nodeSelDelete(state, dispatch)
  const blockDeleteKeymap = $prose(() => keymap({ Backspace: blockDel, Delete: blockDel }))

  // 跨块选区的**剪切**同理:PM 自带的 cut = 复制 + deleteSelection(文字语义)= 留一个空段壳。
  // 这里只在 blockRangeDelete 认账(≥2 个同层块、且顶满整块跨度)时接管,序列化照抄 dragstart
  // 那份 serializeForClipboard;其余一律交回 PM。复制(copy)不用管 —— 它本来就没有删除那一步。
  const blockCutPlugin = $prose(() => new Plugin({
    props: {
      handleDOMEvents: {
        cut: (view, event) => {
          const e = event as ClipboardEvent
          if (!e.clipboardData || !blockRangeDelete(view.state, undefined, view, true)) return false
          const { dom, text } = (view as unknown as {
            serializeForClipboard: (s: unknown) => { dom: HTMLElement; text: string }
          }).serializeForClipboard(view.state.selection.content())
          e.preventDefault()
          e.clipboardData.clearData()
          e.clipboardData.setData('text/html', dom.innerHTML)
          e.clipboardData.setData('text/plain', text)
          blockRangeDelete(view.state, view.dispatch.bind(view), view, true)
          return true
        },
      },
    },
  }))

  const selectAllKeymap = $prose(() =>
    keymap({
      'Mod-a': (state, dispatch) => {
        const { $from } = state.selection
        const covers = (a: number, b: number): boolean => state.selection.from <= a && state.selection.to >= b
        const tiers: Array<[number, number]> = []
        if ($from.parent.isTextblock) tiers.push([$from.start(), $from.end()])
        let d = $from.depth
        while (d >= 1 && !['doc', 'amadeusColumnCell'].includes($from.node(d - 1).type.name)) d--
        if (d >= 1) tiers.push([$from.start(d), $from.end(d)])
        for (const [a, b] of tiers) {
          if (covers(a, b)) continue // 这一级已经全在选区里 → 升到下一级
          dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, a, b)))
          return true
        }
        dispatch?.(state.tr.setSelection(new AllSelection(state.doc)))
        return true
      },
    }),
  )

  // ── 跨块文字选区只按实际字符呈现;空白框选/把手子树才整块着色。──────────────
  // 两者都是 PM TextSelection,复制/删除继续读原选区。已渲染的结构块(列表/表/图片/双链等)
  // 本身没有连续可着色的文字表面,普通跨块选区碰到它时仍给整块淡底。
  const selectedRanges = (state: EditorState): Array<[number, number, boolean]> => {
    const sel = state.selection
    if (!(sel instanceof TextSelection) || sel.empty) return []
    const blockMode = !!blockSelectionKey.getState(state)
    // 单块内编辑嵌入源码/列表文字仍按字符选;渲染块整体反馈只用于跨块文字选区。
    if (!blockMode && sel.$from.sameParent(sel.$to)) return []
    const hits: Array<[number, number, boolean]> = []
    const rendered = (node: ProseNode): boolean => {
      if (['bullet_list', 'ordered_list', 'table', 'blockquote', 'horizontal_rule', 'code_block', 'amadeusCanvasCard'].includes(node.type.name)) return true
      if (node.type.name !== 'paragraph') return false
      const text = node.textContent.trim()
      return /^!?\[\[[^\]\n]+\]\]$/.test(text) || node.childCount === 1 && node.firstChild?.type.name === 'image'
    }
    const collect = (node: ProseNode, contentStart: number): void => {
      node.forEach((child, offset) => {
        const from = contentStart + offset
        const to = from + child.nodeSize
        if (to <= sel.from || from >= sel.to) return // 只碰到边界点的块不算被选中
        if (child.type.name === 'amadeusColumnRow') {
          child.forEach((cell, off2) => collect(cell, from + 1 + off2 + 1))
          return
        }
        if (blockMode || rendered(child)) hits.push([from, to, blockMode])
      })
    }
    collect(state.doc, 0)
    return hits
  }
  // 块选中连片(2026-12-08 方案 A):相邻的选中块连成一片 —— 每块标出它在连续段里的位置
  // (data-selrun = solo / first / mid / last,CSS 按它只给整片的外角留圆角),非首块再带上它和上一块之间
  // 实测的缝(--amx-sel-gap,CSS 用 ::after 把缝填平)。段距随块型 / 主题 / 折叠而变(p 10.5、h2 上 42、
  // 表格下 26…),按固定值伸会叠色或留缝,所以量。量 DOM 只在 DOM 与这份 doc 对得上时做(纯选区变化);
  // doc 变了(整块搬动后仍按块选呈现)先不带缝,DOM 更新后下一帧补一次(见下面 view.update)。
  let selDecoView: EditorView | null = null
  // 已画到 DOM 上的那份 doc。decorations() 在视图换 state 之后、重绘 DOM 之前就被调,view.state 已是新的,
  // 所以「DOM 对得上」不能拿 view.state.doc 比,要拿插件 view.update(DOM 画完才回调)记下的这份比。
  let selDecoDomDoc: ProseNode | null = null
  const selRunAttrs = (state: EditorState, hits: Array<[number, number, boolean]>): Array<Record<string, string>> => {
    const domOk = !!selDecoView && selDecoDomDoc === state.doc
    let prevBottom: number | null = null
    return hits.map(([f], i) => {
      const joinPrev = i > 0 && hits[i - 1][1] === f
      const joinNext = i < hits.length - 1 && hits[i + 1][0] === hits[i][1]
      const run = joinPrev ? (joinNext ? 'mid' : 'last') : (joinNext ? 'first' : 'solo')
      const attrs: Record<string, string> = { 'data-selrun': run }
      if (!domOk) return attrs
      const el = selDecoView!.nodeDOM(f)
      if (!(el instanceof HTMLElement)) { prevBottom = null; return attrs }
      const r = el.getBoundingClientRect()
      if (r.height === 0) return attrs // 折叠藏起来的块:不量,缝按上一块可见的算
      if (joinPrev && prevBottom != null) {
        const gap = Math.max(0, (r.top - prevBottom) / (zoomOf(el) || 1))
        attrs.style = `--amx-sel-gap: ${Math.round(gap * 100) / 100}px`
      }
      prevBottom = r.bottom
      return attrs
    })
  }
  const blockSelDeco = $prose(() =>
    new Plugin({
      key: blockSelectionKey,
      view: (v) => {
        selDecoView = v
        selDecoDomDoc = v.state.doc
        return {
          update: (view, prev) => {
            selDecoDomDoc = view.state.doc
            if (prev.doc === view.state.doc || !blockSelectionKey.getState(view.state)) return
            requestAnimationFrame(() => {
              if (view.isDestroyed || !blockSelectionKey.getState(view.state)) return
              view.dispatch(view.state.tr.setMeta(blockSelectionKey, true).setMeta('addToHistory', false))
            })
          },
          destroy: () => { if (selDecoView === v) { selDecoView = null; selDecoDomDoc = null } },
        }
      },
      state: {
        init: () => false,
        apply: (tr, blockMode, oldState) => {
          if (tr.getMeta(blockSelectionKey) === true) return true
          if (tr.docChanged || tr.selectionSet && !tr.selection.eq(oldState.selection)) return false
          return blockMode
        },
      },
      props: {
        decorations: (state) => {
          const hits = selectedRanges(state)
          if (!hits.length) return null
          const runs = selRunAttrs(state, hits)
          return DecorationSet.create(state.doc, hits.map(([f, t, block], i) =>
            Decoration.node(f, t, { class: block ? 'amx-block-selected' : 'amx-rendered-selected', ...runs[i] })))
        },
        // 只有真正的整块手势才压掉原生文字高亮;普通跨块拖字必须看见真实端点。
        attributes: (state): Record<string, string> =>
          blockSelectionKey.getState(state) && selectedRanges(state).length ? { 'data-blocksel': 'true' } : {},
      },
    }),
  )

  // ── 块选中键盘层:Esc 两段(AFFiNE):文字 → 选中所在块;再 Esc → 回块内文字光标。──────
  const escKeymap = $prose(() =>
    keymap({
      Escape: (state, dispatch) => {
        const sel = state.selection
        if (sel instanceof NodeSelection) {
          const inside = TextSelection.near(state.doc.resolve(sel.from + 1))
          dispatch?.(state.tr.setSelection(inside))
          return true
        }
        if (sel instanceof TextSelection) {
          const at = escTargetPos(state)
          if (at == null) return false
          dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, at)))
          return true
        }
        return false
      },
    }),
  )

  // ── 块选中态的键盘(评审 K-17)。Esc / ⠿ / 框选进了块模式之后,此前只有 Esc 两段式:Shift+↓ 扩出来的是文字选区,
  //    Shift+点击只延伸字符。这里按**顶层块**(doc / 分栏 cell 的直接子,与 topRangeOf 同一容器口径)扩选:
  //    锚块不动、头块一格一格走,单块回到 NodeSelection,多块 = 整块文字范围 + blockSelectionKey(与框选同一表示,
  //    删除 / 复制 / 拖动 / 块菜单全走既有多块机器)。折叠标题藏起来的块跳过(随折叠标题整体进出)。
  //    另:Mod-Alt-/ 打开块菜单并把焦点放在「转换为」第一项(Cmd+/ 被左侧栏占着)。
  //    Mod-] / Mod-[ 不绑:与 Tab / Shift-Tab 重复,且会吃掉页面前进 / 后退。
  const TOP_CONTAINERS = ['doc', 'amadeusColumnCell']
  const inBlockMode = (state: EditorState): boolean => {
    const sel = state.selection
    if (sel instanceof NodeSelection) return sel.node.isBlock
    return sel instanceof TextSelection && !sel.empty && !!blockSelectionKey.getState(state)
  }
  /** pos 落在(或正好起于)哪个顶层块。 */
  const topBlockOf = (doc: ProseNode, pos: number): { from: number; to: number } | null => {
    const $p = doc.resolve(pos)
    if (TOP_CONTAINERS.includes($p.parent.type.name)) {
      const n = $p.nodeAfter
      return n ? { from: pos, to: pos + n.nodeSize } : null
    }
    let d = $p.depth
    while (d >= 1 && !TOP_CONTAINERS.includes($p.node(d - 1).type.name)) d--
    return d >= 1 ? { from: $p.before(d), to: $p.after(d) } : null
  }
  const anchorHeadBlocks = (state: EditorState): { a: { from: number; to: number }; h: { from: number; to: number } } | null => {
    const sel = state.selection
    const doc = state.doc
    const a = topBlockOf(doc, sel instanceof NodeSelection ? sel.from : sel.anchor)
    const h = sel instanceof NodeSelection ? a : topBlockOf(doc, sel.head)
    if (!a || !h || doc.resolve(a.from).parent !== doc.resolve(h.from).parent) return null
    return { a, h }
  }
  /** 锚块到头块(含)整块选中:同一块 → NodeSelection;多块 → 整块文字范围(方向随头块)。 */
  const selectBlockSpan = (state: EditorState, a: { from: number; to: number }, h: { from: number; to: number }): Transaction => {
    const doc = state.doc
    const one = a.from === h.from ? doc.nodeAt(a.from) : null
    if (one && NodeSelection.isSelectable(one)) return state.tr.setSelection(NodeSelection.create(doc, a.from))
    const down = h.from >= a.from
    const $a = doc.resolve(down ? a.from + 1 : a.to - 1)
    const $h = doc.resolve(down ? h.to - 1 : h.from + 1)
    return state.tr.setSelection(TextSelection.between($a, $h)).setMeta(blockSelectionKey, true)
  }
  const extendBlocks = (dir: -1 | 1) => (state: EditorState, dispatch?: (tr: Transaction) => void): boolean => {
    if (!inBlockMode(state)) return false
    const ah = anchorHeadBlocks(state)
    if (!ah) return false
    const $h = state.doc.resolve(ah.h.from)
    const parent = $h.parent
    let i = $h.index() + dir
    let at = dir > 0 ? ah.h.to : ah.h.from
    // 折叠标题藏起来的块跳过
    while (i >= 0 && i < parent.childCount) {
      const size = parent.child(i).nodeSize
      const from = dir > 0 ? at : at - size
      if (isHiddenAt(state, from + 1) == null) {
        dispatch?.(selectBlockSpan(state, ah.a, { from, to: from + size }).scrollIntoView())
        return true
      }
      at = dir > 0 ? at + size : at - size
      i += dir
    }
    return true // 到头了:吞键,不退回文字扩选(那会把块模式悄悄换成字符选区)
  }
  const blockKbKeymap = $prose(() =>
    new Plugin({
      props: {
        handleKeyDown: keydownHandler({
          'Shift-ArrowDown': extendBlocks(1),
          'Shift-ArrowUp': extendBlocks(-1),
          'Mod-Alt-/': (state, dispatch, view) => {
            if (!view || !view.editable || !dispatch) return false
            // 菜单动作作用于块选区(与点 ⠿ 同):文字光标先按 Esc 的单位选中所在块。
            if (!inBlockMode(state)) {
              const at = escTargetPos(state)
              if (at == null) return false
              dispatch(state.tr.setSelection(NodeSelection.create(state.doc, at)))
            }
            const st = view.state
            const dom = st.selection instanceof NodeSelection ? view.nodeDOM(st.selection.from) : null
            const r = dom instanceof HTMLElement ? dom.getBoundingClientRect() : view.coordsAtPos(st.selection.from)
            hooks.onMenu({ x: r.left, y: r.bottom + 4, keyboard: true, focus: 'turnInto' })
            return true
          },
        }),
        handleDOMEvents: {
          // Shift+点击:块模式下按顶层块延伸到点中的那块(文字选区照旧由浏览器延伸字符)。
          mousedown: (view, e) => {
            if (!e.shiftKey || e.button !== 0 || !view.editable || !inBlockMode(view.state)) return false
            const hit = view.posAtCoords({ left: e.clientX, top: e.clientY })
            const ah = anchorHeadBlocks(view.state)
            const target = hit ? topBlockOf(view.state.doc, hit.pos) : null
            if (!ah || !target || view.state.doc.resolve(target.from).parent !== view.state.doc.resolve(ah.a.from).parent) return false
            e.preventDefault()
            view.dispatch(selectBlockSpan(view.state, ah.a, target))
            view.focus()
            return true
          },
        },
      },
    }),
  )

  return {
    plugins: [blockKbKeymap, handlePlugin, dropIndicator, dropGuard, gapInsert, blockSelDeco, placeholderDeco, escKeymap, tabKeymap, selectAllKeymap, blockDeleteKeymap, blockCutPlugin, moveBlockKeymap, duplicateKeymap, keyboardPlugins].flat(),
    getView: () => viewRef,
    topRangeOf,
    duplicate: (view) => duplicateBlocks(view.state, view.dispatch.bind(view), view),
    indent: (view, dir) => (dir > 0 ? tabIndent(view.state, view.dispatch.bind(view), view, tabFoldHooks) : tabOutdent(view.state, view.dispatch.bind(view))),
    caretBlock: (view) => escTargetPos(view.state),
  }
}

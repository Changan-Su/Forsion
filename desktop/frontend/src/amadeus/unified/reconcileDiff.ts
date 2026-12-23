/** 外部回灌 → 同实例最小差异事务(评审 2026-09-27 波次 0b:K-05 / D-08)。
 *
 * UnifiedPage 的回灌把盘上新正文 parse 成 `next`,再在**同一个 PM 实例**上把 `cur` 改成它。原先是「顶层子节点
 * 首尾收缩后的单区间」整段 replaceWith,两处毛病叠起来(D-08):
 *  ① 解析出的标题 `id=''`,活文档里的由 syncHeadingIdPlugin 按文字回填 —— 逐节点 eq 对所有标题都判不等,
 *     只要有两个带字的标题,第一个到最后一个之间就整片替换(折叠丢、选区清空、DOM 重建);
 *  ② 即使只改了一处,光标所在的大列表 / 表格 / 引用 / 同一段也是整块换新,光标被 PM 映射甩到块尾。
 * 现做法:顶层块按「宽松相等」(忽略回填类属性)做 LCS 对齐 → 每个不同的区间内再按字符级找首尾差异
 * (Fragment.findDiffStart / findDiffEnd 的宽松版)→ 多段最小替换,自后向前在一个事务里做完。
 * 选区与折叠(headingFold / listFold 的锚都是随 mapping 走的位置)由 PM 映射自然保住;只有光标落在被替换
 * 的区间**里面**时才按原偏移夹回去,不让它被甩到区间一端。
 *
 * K-05(用户拍板 #7):回灌是别人的改动,事务**不进撤销栈**。PM history 会把本地已有的撤销步骤按这次替换的
 * mapping rebase,不清栈 —— Cmd+Z 只撤自己的字(同 MarkdownBlock / canvasStage 的外部同步口径)。
 */
import type { Slice, Node as ProseNode, Fragment } from '@milkdown/kit/prose/model'
import { TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { Transform } from '@milkdown/kit/prose/transform'

/** 解析时恒为缺省、由插件在活文档里回填的属性:比对时视为相等(否则「没改过的标题」也永远判成变了)。 */
const DERIVED_ATTRS: Record<string, readonly string[]> = { heading: ['id'] }

/** a、b 的节点标记(类型 + 属性 + mark)是否相同 —— 回填类属性按 a 的值算,即忽略。 */
function sameMarkupLoose(a: ProseNode, b: ProseNode): boolean {
  if (a.type !== b.type) return false
  const skip = DERIVED_ATTRS[a.type.name]
  if (!skip) return a.sameMarkup(b)
  const attrs: Record<string, unknown> = { ...b.attrs }
  for (const k of skip) attrs[k] = a.attrs[k]
  return a.hasMarkup(b.type, attrs, b.marks)
}

/** 整棵子树宽松相等(sameMarkupLoose 逐层 + 文本相同)。 */
export function sameNodeLoose(a: ProseNode, b: ProseNode): boolean {
  if (a === b) return true
  if (!sameMarkupLoose(a, b)) return false
  if (a.isText) return a.text === b.text
  if (a.childCount !== b.childCount) return false
  for (let i = 0; i < a.childCount; i++) if (!sameNodeLoose(a.child(i), b.child(i))) return false
  return true
}

/** Fragment.findDiffStart 的宽松版(prosemirror-model/src/diff.ts 同构,只把 sameMarkup 换成 sameMarkupLoose)。 */
function diffStart(a: Fragment, b: Fragment, pos: number): number | null {
  for (let i = 0; ; i++) {
    if (i === a.childCount || i === b.childCount) return a.childCount === b.childCount ? null : pos
    const ca = a.child(i)
    const cb = b.child(i)
    if (ca === cb) { pos += ca.nodeSize; continue }
    if (!sameMarkupLoose(ca, cb)) return pos
    if (ca.isText && ca.text !== cb.text) {
      const ta = ca.text ?? ''
      const tb = cb.text ?? ''
      for (let j = 0; ta[j] === tb[j]; j++) pos++
      return pos
    }
    if (ca.content.size || cb.content.size) {
      const inner = diffStart(ca.content, cb.content, pos + 1)
      if (inner != null) return inner
    }
    pos += ca.nodeSize
  }
}

/** Fragment.findDiffEnd 的宽松版。posA / posB = 两段各自的末尾位置。 */
function diffEnd(a: Fragment, b: Fragment, posA: number, posB: number): { a: number; b: number } | null {
  for (let iA = a.childCount, iB = b.childCount; ;) {
    if (iA === 0 || iB === 0) return iA === iB ? null : { a: posA, b: posB }
    const ca = a.child(--iA)
    const cb = b.child(--iB)
    const size = ca.nodeSize
    if (ca === cb) { posA -= size; posB -= size; continue }
    if (!sameMarkupLoose(ca, cb)) return { a: posA, b: posB }
    if (ca.isText && ca.text !== cb.text) {
      const ta = ca.text ?? ''
      const tb = cb.text ?? ''
      let same = 0
      const min = Math.min(ta.length, tb.length)
      while (same < min && ta[ta.length - same - 1] === tb[tb.length - same - 1]) { same++; posA--; posB-- }
      return { a: posA, b: posB }
    }
    if (ca.content.size || cb.content.size) {
      const inner = diffEnd(ca.content, cb.content, posA - 1, posB - 1)
      if (inner) return inner
    }
    posA -= size
    posB -= size
  }
}

/** LCS 表的规模上限(中段块数之积):超了就把整个中段当一个区间(仍会在里面做字符级收缩)。 */
const LCS_MAX_CELLS = 250_000

/** 不同区间 [curFrom, curTo) × [nextFrom, nextTo)(子节点下标)。 */
type Gap = [number, number, number, number]

/** 顶层对齐:返回按文档序排列的「不同区间」[curFrom, curTo) × [nextFrom, nextTo)(子节点下标)。 */
function topLevelGaps(cur: ProseNode, next: ProseNode): Gap[] {
  const m = cur.childCount
  const n = next.childCount
  let pre = 0
  while (pre < m && pre < n && sameNodeLoose(cur.child(pre), next.child(pre))) pre++
  let suf = 0
  while (suf < m - pre && suf < n - pre && sameNodeLoose(cur.child(m - 1 - suf), next.child(n - 1 - suf))) suf++
  const a0 = pre, a1 = m - suf, b0 = pre, b1 = n - suf
  const la = a1 - a0, lb = b1 - b0
  if (la === 0 && lb === 0) return []
  if (la === 0 || lb === 0 || la * lb > LCS_MAX_CELLS) return [[a0, a1, b0, b1]]
  // 经典 LCS(自后向前填表,再自前向后取对齐)。
  const w = lb + 1
  const dp = new Uint32Array((la + 1) * w)
  for (let i = la - 1; i >= 0; i--) {
    for (let j = lb - 1; j >= 0; j--) {
      dp[i * w + j] = sameNodeLoose(cur.child(a0 + i), next.child(b0 + j))
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1])
    }
  }
  const gaps: Gap[] = []
  let i = 0, j = 0, gi = 0, gj = 0
  while (i < la && j < lb) {
    if (sameNodeLoose(cur.child(a0 + i), next.child(b0 + j)) && dp[i * w + j] === dp[(i + 1) * w + j + 1] + 1) {
      if (gi < i || gj < j) gaps.push([a0 + gi, a0 + i, b0 + gj, b0 + j])
      i++; j++; gi = i; gj = j
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++
    else j++
  }
  if (gi < la || gj < lb) gaps.push([a0 + gi, a1, b0 + gj, b1])
  return gaps
}

const childStart = (node: ProseNode, index: number): number => {
  let pos = 0
  for (let i = 0; i < index; i++) pos += node.child(i).nodeSize
  return pos
}

interface Step { from: number; to: number; slice: Slice }

/** 一段子节点里的最小替换步。curBase / nextBase = 两边父节点内容的起始坐标(顶层 = 0)。 */
function childSteps(cur: ProseNode, next: ProseNode, root: ProseNode, curBase: number, nextBase: number): Step[] {
  const steps: Step[] = []
  const gridParent = isGrid(cur)
  for (const [ca, cb, na, nb] of topLevelGaps(cur, next).flatMap((gap) => (gridParent ? splitAtSameRows(cur, next, gap) : splitAtTables(cur, next, gap)))) {
    // 分栏行 / 列 / 画布卡这类隔离容器:两边逐个对得上就进到各自里面分别比,替换区间不许跨过容器边界。
    // 开口切片跨过列边界时,PM 会「补结构」多塞出一列。
    if (cb - ca === nb - na && isolatingPairs(cur, next, ca, cb, na)) {
      for (let k = 0; k < cb - ca; k++) {
        steps.push(...childSteps(cur.child(ca + k), next.child(na + k), root,
          curBase + childStart(cur, ca + k) + 1, nextBase + childStart(next, na + k) + 1))
      }
      continue
    }
    const curFrom = curBase + childStart(cur, ca)
    const nextFrom = nextBase + childStart(next, na)
    // 表格的行 / 行里的单元格对不上数(增删行列):整行、整格地换。开口切片会让 PM 补出多余的格,或把一张表断成两张。
    if (gridParent) {
      steps.push({ from: curFrom, to: curBase + childStart(cur, cb), slice: root.slice(nextFrom, nextBase + childStart(next, nb)) })
      continue
    }
    const curFrag = cur.content.cut(curFrom - curBase, childStart(cur, cb))
    const nextFrag = next.content.cut(nextFrom - nextBase, childStart(next, nb))
    const start = diffStart(curFrag, nextFrag, curFrom)
    if (start == null) continue // 宽松相等(只差回填属性):不动
    const end = diffEnd(curFrag, nextFrag, curFrom + curFrag.size, nextFrom + nextFrag.size)
    let endA = end ? end.a : curFrom + curFrag.size
    let endB = end ? end.b : nextFrom + nextFrag.size
    // 区间内 next 与 cur 的坐标差(前面的区间可能已改变长度;区间内的共同前缀两边等长)。
    const delta = nextFrom - curFrom
    // 首尾收缩重叠(重复字符:「aa」→「aaa」)时按 prosemirror-view 的口径把较短那侧推到 start,两侧长度差不变。
    if (endA < start) { endB += start - endA; endA = start }
    if (endB - delta < start) { endA += start - (endB - delta); endB = start + delta }
    steps.push({ from: start, to: endA, slice: root.slice(start + delta, endB) })
  }
  return steps
}

/** 表格或表格行:子节点只能整个增删,替换区间不许开口在里面。 */
const isGrid = (node: ProseNode): boolean => node.type.spec.tableRole === 'table' || node.type.spec.tableRole === 'row'

/** 区间里两边表格数相同时,在每对表格处切开:表前表后的段落另成区间,表格单独成对,才能进到行和格里比。
 *  否则表格旁边的段落一起改了,区间就从段落跨进单元格。 */
function splitAtTables(cur: ProseNode, next: ProseNode, gap: Gap): Gap[] {
  const [ca, cb, na, nb] = gap
  const tables = (node: ProseNode, from: number, to: number): number[] => {
    const at: number[] = []
    for (let i = from; i < to; i++) if (node.child(i).type.spec.tableRole === 'table') at.push(i)
    return at
  }
  const a = tables(cur, ca, cb)
  const b = tables(next, na, nb)
  if (!a.length || a.length !== b.length) return [gap]
  const out: Gap[] = []
  let i = ca, j = na
  const push = (i1: number, j1: number): void => { if (i < i1 || j < j1) out.push([i, i1, j, j1]) }
  a.forEach((ta, k) => {
    push(ta, b[k])
    out.push([ta, ta + 1, b[k], b[k] + 1])
    i = ta + 1
    j = b[k] + 1
  })
  push(cb, nb)
  return out
}

/** 增删了行的区间:从两头起,首格文字相同、且至少有一个不空的格没变的行单独成对,剩下的整行换。
 *  配对只决定替换区间和光标落点;结果是否等于 next 由 stepsReach 校验,不等就整块替换。 */
function splitAtSameRows(cur: ProseNode, next: ProseNode, gap: Gap): Gap[] {
  const [ca, cb, na, nb] = gap
  if (cur.type.spec.tableRole !== 'table' || cb - ca === nb - na) return [gap]
  const same = (i: number, j: number): boolean => {
    const a = cur.child(i), b = next.child(j)
    if (a.type !== b.type || a.firstChild?.textContent !== b.firstChild?.textContent) return false
    for (let k = 0; k < Math.min(a.childCount, b.childCount); k++) {
      const text = a.child(k).textContent
      if (text && text === b.child(k).textContent) return true
    }
    return false
  }
  let i0 = ca, j0 = na, i1 = cb, j1 = nb
  const head: Gap[] = [], tail: Gap[] = []
  while (i0 < i1 && j0 < j1 && same(i0, j0)) { head.push([i0, i0 + 1, j0, j0 + 1]); i0++; j0++ }
  while (i0 < i1 && j0 < j1 && same(i1 - 1, j1 - 1)) { i1--; j1--; tail.unshift([i1, i1 + 1, j1, j1 + 1]) }
  return [...head, ...(i0 < i1 || j0 < j1 ? [[i0, i1, j0, j1] as Gap] : []), ...tail]
}

function isolatingPairs(cur: ProseNode, next: ProseNode, ca: number, cb: number, na: number): boolean {
  for (let k = 0; k < cb - ca; k++) {
    const a = cur.child(ca + k)
    if (!(a.type.spec.isolating || isGrid(a)) || a.isTextblock || a.isLeaf || !sameMarkupLoose(a, next.child(na + k))) return false
  }
  return true
}

/** 这组步真的把 cur 变成 next 吗。开口切片放不下时 PM 会自己补结构,算出来的步不等于落地的结果。 */
function stepsReach(cur: ProseNode, next: ProseNode, steps: Step[]): boolean {
  const tr = new Transform(cur)
  try {
    for (let k = steps.length - 1; k >= 0; k--) tr.replace(steps[k].from, steps[k].to, steps[k].slice)
  } catch { return false }
  return sameNodeLoose(tr.doc, next)
}

/** 算出把 cur 变成 next 的最小替换步(按文档序)。完全相同 = 空数组。
 *  结果必须恒等于 next:编辑器吃进去的结构与盘上不一致,下一次保存就会把错的那份写回去。最小步到不了 next 时,
 *  退回整块替换(顶层块边界上的闭合切片,不需要补结构)。 */
export function reconcileSteps(cur: ProseNode, next: ProseNode): Step[] {
  const steps = childSteps(cur, next, next, 0, 0)
  if (!steps.length || stepsReach(cur, next, steps)) return steps
  return topLevelGaps(cur, next).map(([ca, cb, na, nb]) => ({
    from: childStart(cur, ca), to: childStart(cur, cb), slice: next.slice(childStart(next, na), childStart(next, nb)),
  }))
}

/** 回灌的一处改动(评审 G3-03):新文档里的区间 [from, to) + 被换掉的旧片段(只在内存,绝不落盘)。 */
export interface ReconcileChange {
  from: number
  to: number
  old: Slice
  /** 同一处在回灌**前**文档里的区间(= 被换掉的那段)。 */
  oldFrom: number
  oldTo: number
}

/** 回灌事务:cur → next 的多段最小替换;无差异 = null。已设 addToHistory:false(K-05)。
 *  传 `changes` 时顺带交出每一处改动(G3-03 的「Tangu 修改了 N 处」):新区间 + 旧片段,按文档序。 */
export function reconcileTr(state: EditorState, next: ProseNode, changes?: ReconcileChange[]): Transaction | null {
  const steps = reconcileSteps(state.doc, next)
  if (!steps.length) return null
  const sel = state.selection
  const tr = state.tr
  // 自后向前:前面区间的位置不受后面替换影响,步里的 from/to 始终是 cur 的坐标。
  for (let k = steps.length - 1; k >= 0; k--) {
    const s = steps[k]
    tr.replace(s.from, s.to, s.slice)
  }
  if (changes) {
    for (const s of steps) {
      // 新区间 = 旧区间两端过整条映射:起点左结合、终点右结合(纯插入时 from===to,右结合才落到插入内容之后)。
      // 不拿 slice.size 推终点:replace 放不下原样片段时会自己补结构,实际插入长度未必等于它。
      changes.push({ from: tr.mapping.map(s.from, -1), to: tr.mapping.map(s.to, 1), old: state.doc.slice(s.from, s.to), oldFrom: s.from, oldTo: s.to })
    }
  }
  // 光标落在某个被替换区间的**里面**:PM 映射会把它甩到区间一端 —— 按原偏移夹回新内容里(D-08 建议②)。
  if (sel instanceof TextSelection) {
    const clampIn = (pos: number): number | null => {
      for (const s of steps) {
        if (pos > s.from && pos < s.to) {
          const from = tr.mapping.map(s.from, -1)
          return Math.min(from + (pos - s.from), from + s.slice.size, tr.doc.content.size)
        }
      }
      return null
    }
    const head = clampIn(sel.head)
    const anchor = clampIn(sel.anchor)
    if (head != null || anchor != null) {
      const h = head ?? tr.mapping.map(sel.head)
      const a = anchor ?? tr.mapping.map(sel.anchor)
      try {
        tr.setSelection(TextSelection.between(tr.doc.resolve(a), tr.doc.resolve(h)))
      } catch { /* 夹不进合法文字位就交给 PM 的映射结果 */ }
    }
  }
  return tr.setMeta('addToHistory', false)
}

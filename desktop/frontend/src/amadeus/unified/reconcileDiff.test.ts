// 回灌最小差异事务(评审 D-08 / K-05)。用一个与 Milkdown 同形的小 schema(标题带 id 属性、列表 / 引用可嵌套)
// 直接驱动纯函数:光标、折叠锚这类「位置」要随 mapping 活下来,前提是被替换的区间足够小。
import { describe, it, expect } from 'vitest'
import { Schema, type Node as PMNode } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { history, undo } from '@milkdown/kit/prose/history'
import { tableNodes } from '@milkdown/kit/prose/tables'
import { reconcileSteps, reconcileTr, sameNodeLoose, type ReconcileChange } from './reconcileDiff'

// 与 preset-gfm 同形:表头行单独一种节点,表体至少一行,格里恒为一段。
const tn = tableNodes({ tableGroup: 'block', cellContent: 'paragraph', cellAttributes: {} })

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    heading: { group: 'block', content: 'inline*', attrs: { level: { default: 1 }, id: { default: '' } } },
    blockquote: { group: 'block', content: 'block+' },
    bullet_list: { group: 'block', content: 'list_item+' },
    list_item: { content: 'paragraph block*' },
    columnRow: { group: 'block', content: 'columnCell+', isolating: true, defining: true },
    columnCell: { content: 'block+', isolating: true, defining: true, attrs: { anchor: { default: null } } },
    table: { ...tn.table, content: 'table_header_row table_row+' },
    table_header_row: { ...tn.table_row, content: '(table_header)*' },
    table_row: { ...tn.table_row, content: '(table_cell)*' },
    table_header: tn.table_header,
    table_cell: tn.table_cell,
    text: { group: 'inline' },
  },
})
const t = (s: string) => schema.text(s)
const p = (s: string) => schema.node('paragraph', null, s ? [t(s)] : [])
const h = (s: string, id = '') => schema.node('heading', { level: 2, id }, [t(s)])
const li = (s: string) => schema.node('list_item', null, [p(s)])
const ul = (...items: string[]) => schema.node('bullet_list', null, items.map(li))
const bq = (...ps: string[]) => schema.node('blockquote', null, ps.map(p))
const cell = (anchor: string, ...blocks: PMNode[]) => schema.node('columnCell', { anchor }, blocks)
const row = (...cells: PMNode[]) => schema.node('columnRow', null, cells)
/** 每个参数一行,格用 | 分开;第一行是表头。 */
const table = (...lines: string[]) => schema.node('table', null, lines.map((line, i) =>
  schema.node(i ? 'table_row' : 'table_header_row', null, line.split('|').map((c) => schema.node(i ? 'table_cell' : 'table_header', null, [p(c)])))))
const doc = (...blocks: PMNode[]) => schema.node('doc', null, blocks)

/** 光标放到 doc 里第一处 text 之后。 */
function at(d: PMNode, text: string): number {
  let found = -1
  d.descendants((n, pos) => {
    if (found >= 0) return false
    if (n.isText && n.text!.includes(text)) found = pos + n.text!.indexOf(text) + text.length
    return true
  })
  if (found < 0) throw new Error(`no ${text}`)
  return found
}
function stateAt(d: PMNode, text: string): EditorState {
  const st = EditorState.create({ doc: d, plugins: [history()] })
  return st.apply(st.tr.setSelection(TextSelection.create(st.doc, at(d, text))))
}
function apply(st: EditorState, next: PMNode): EditorState {
  const tr = reconcileTr(st, next)
  return tr ? st.apply(tr) : st
}
const caret = (st: EditorState) => ({ text: st.selection.$from.parent.textContent, off: st.selection.$from.parentOffset })

describe('reconcileTr:结果恒等于 next', () => {
  const cases: Array<[string, PMNode, PMNode]> = [
    ['单段改字', doc(p('alpha beta')), doc(p('ALPHA beta'))],
    ['插入一段', doc(p('a'), p('c')), doc(p('a'), p('b'), p('c'))],
    ['删掉一段', doc(p('a'), p('b'), p('c')), doc(p('a'), p('c'))],
    ['重复字符的重叠收缩', doc(p('aa')), doc(p('aaa'))],
    ['重复字符的重叠收缩(删)', doc(p('aaa')), doc(p('aa'))],
    ['两处不相邻', doc(p('one'), p('two'), p('three'), p('four')), doc(p('ONE'), p('two'), p('three'), p('FOUR'))],
    ['块类型变了', doc(p('x'), p('y')), doc(h('x'), p('y'))],
    ['清空', doc(p('a'), p('b')), doc(p(''))],
    ['列表项增删', doc(ul('a', 'b', 'c')), doc(ul('a', 'c', 'd'))],
    ['引用里改段', doc(bq('q1', 'q2', 'q3')), doc(bq('q1 x', 'q2', 'q3'))],
    ['块从右列挪到左列', doc(p('前'), row(cell('a', p('图'), p('左')), cell('b', p('挪我'), p(''), p('右'))), p('后')),
      doc(p('前'), row(cell('a', p('图'), p('左'), p('挪我')), cell('b', p(''), p('右'))), p('后'))],
    ['空段从左列挪到右列', doc(row(cell('a', p('图'), p(''), p('左')), cell('b', p(''), p('右')))),
      doc(row(cell('a', p('图'), p('左')), cell('b', p(''), p(''), p('右'))))],
    ['右列拆成两列', doc(row(cell('a', p('一')), cell('b', p('二'), p('三')))), doc(row(cell('a', p('一')), cell('b', p('二')), cell('c', p('三'))))],
    ['分栏解散成顶层段', doc(row(cell('a', p('一')), cell('b', p('二'))), p('后')), doc(p('一'), p('二'), p('后'))],
    ['顶层块拖进列里', doc(row(cell('a', p('一')), cell('b', p('二'))), p('三')), doc(row(cell('a', p('一')), cell('b', p('二'), p('三'))), p(''))],
    ['段落在列表项之间挪', doc(ul('a', 'b'), p('x')), doc(schema.node('bullet_list', null, [schema.node('list_item', null, [p('a'), p('b')]), li('c')]), p('x'))],
    ['整体重排', doc(p('a'), p('b'), p('c')), doc(p('c'), p('b'), p('a'))],
  ]
  for (const [name, a, b] of cases) {
    it(name, () => {
      const st = EditorState.create({ doc: a })
      const out = apply(st, b)
      expect(sameNodeLoose(out.doc, b)).toBe(true)
    })
  }
})

it('随机在两列与顶层之间挪块 200 次:每一次结果都恒等于 next', () => {
  let x = 7
  const rnd = (n: number): number => { x = (x * 48271) % 2147483647; return x % n }
  let parts = [['前'], ['图', '', '左'], ['', '右一', '', '右二'], ['后', '尾']]
  const build = (v: string[][]): PMNode => doc(...v[0].map(p), row(cell('a', ...v[1].map(p)), cell('b', ...v[2].map(p))), ...v[3].map(p))
  let st = EditorState.create({ doc: build(parts) })
  for (let i = 0; i < 200; i++) {
    const v = parts.map((g) => [...g])
    const from = rnd(4)
    if (v[from].length < 2) continue
    const [moved] = v[from].splice(rnd(v[from].length), 1)
    const to = rnd(4)
    v[to].splice(rnd(v[to].length + 1), 0, moved)
    parts = v
    st = apply(st, build(parts))
    expect(sameNodeLoose(st.doc, build(parts))).toBe(true)
  }
})

describe('D-08:光标 / 折叠锚不被甩走', () => {
  it('大列表:光标在第 10 项,外部改第 1 项 → 光标原地', () => {
    const items = Array.from({ length: 12 }, (_, i) => `item${i + 1} text`)
    const st = stateAt(doc(h('Outline', 'outline'), ul(...items)), 'item10 te')
    const next = doc(h('Outline'), ul(...items.map((x, i) => (i === 0 ? `${x} CHANGED` : x))))
    const out = apply(st, next)
    expect(caret(out)).toEqual({ text: 'item10 text', off: 9 })
  })

  it('标题 id 只差回填值(解析出来是空串)→ 视为相同,零步', () => {
    const cur = doc(h('A', 'a'), p('x'), h('B', 'b'))
    expect(reconcileSteps(cur, doc(h('A'), p('x'), h('B')))).toEqual([])
  })

  it('带标题的文档只改一处:替换区间只覆盖那几个字,标题前的位置不动', () => {
    const cur = doc(h('文档', 'wd'), p('段落5 原文'), h('小节10', 'x10'), p('段落20 原文内容'), h('小节25', 'x25'), p('段落40'))
    const next = doc(h('文档'), p('段落5 AGENT'), h('小节10'), p('段落20 原文内容'), h('小节25'), p('段落40'))
    const steps = reconcileSteps(cur, next)
    expect(steps).toHaveLength(1)
    expect(steps[0].to - steps[0].from).toBe(2) // 「原文」两个字
    const st = stateAt(cur, '段落20 原文')
    expect(caret(apply(st, next))).toEqual({ text: '段落20 原文内容', off: 7 })
  })

  it('同一段里光标前的字被改 → 光标跟着字走,不甩到段尾', () => {
    const st = stateAt(doc(p('alpha beta gamma delta')), 'gamma')
    const out = apply(st, doc(p('ALPHA-EXT beta gamma delta')))
    expect(caret(out)).toEqual({ text: 'ALPHA-EXT beta gamma delta', off: 20 })
  })

  it('两处不相邻的改动 → 两处都替换,中间那段光标不动', () => {
    const st = stateAt(doc(p('one'), p('two here'), p('three')), 'two')
    const next = doc(p('ONE'), p('two here'), p('THREE'))
    expect(reconcileSteps(st.doc, next)).toHaveLength(2)
    const out = apply(st, next)
    expect(caret(out)).toEqual({ text: 'two here', off: 3 })
  })

  it('光标落在被替换区间里 → 按原偏移夹回(不被甩到区间一端)', () => {
    const st = stateAt(doc(p('head'), p('abcdefgh'), p('tail')), 'abcd')
    const out = apply(st, doc(p('head'), h('abcdefgh'), p('tail'))) // 段 → 标题:整块替换
    expect(caret(out)).toEqual({ text: 'abcdefgh', off: 4 })
  })

  it('光标在左列,外部只改右列 → 光标原地(分栏不整行换新)', () => {
    const st = stateAt(doc(row(cell('a', p('left text')), cell('b', p('one'), p('two')))), 'left te')
    const out = apply(st, doc(row(cell('a', p('left text')), cell('b', p('two'), p('one'), p('x')))))
    expect(caret(out)).toEqual({ text: 'left text', off: 7 })
  })

  it('位于未改区间的位置(折叠锚)随 mapping 活下来', () => {
    const cur = doc(h('A', 'a'), p('a1'), h('B', 'b'), p('b1'), p('tail'))
    const st = EditorState.create({ doc: cur })
    let posB = -1
    cur.forEach((n, off) => { if (n.textContent === 'B') posB = off })
    const tr = reconcileTr(st, doc(h('A'), p('a1'), h('B'), p('b1'), p('tail CHANGED')))!
    const mapped = tr.mapping.mapResult(posB)
    expect(mapped.deleted).toBe(false)
    expect(tr.doc.nodeAt(mapped.pos)?.textContent).toBe('B')
  })
})

describe('表格:外部改了一半的格 / 增删行列', () => {
  const A = ['水果|味道|产季', '苹果|脆甜|空', '香蕉|软糯香浓|空', '橙子|酸甜|空']
  const B = ['鸟名|颜色|食物', '空一|空二|空', '麻雀|褐色|草籽', '翠鸟|蓝绿|小鱼小虾']
  const cases: Array<{ name: string; cur: PMNode; next: PMNode; at: string; off: number }> = [
    { name: '改一行两格', cur: doc(table(...A), p('尾')), next: doc(table(A[0], '苹果|脆甜;适合做派|九月', A[2], A[3]), p('尾')), at: '软糯', off: 2 },
    { name: '改每行、加一行、删掉表后那段', cur: doc(p('头'), table(...A), p('紧跟的一段'), h('节')),
      next: doc(p('头'), table(A[0], '苹果|脆甜;适合做派|九月', '香蕉|软糯香浓;怕冷|全年', '橙子|酸甜|冬天', '柿子|涩|十月'), h('节')), at: '头', off: 1 },
    { name: '表格和前后段落一起改', cur: doc(p('头'), table(...A), p('尾')), next: doc(p('新头'), p('多一段'), table(...A.slice(0, 3), '橙子|酸甜|冬天'), p('新尾')), at: '软糯', off: 2 },
    { name: '删一行、改下一行第 2 格', cur: doc(table(...B), p('尾')), next: doc(table(B[0], '麻雀|灰褐色|草籽', B[3]), p('尾')), at: '小鱼', off: 2 },
    { name: '插一行、改上一行', cur: doc(table(...B), p('尾')), next: doc(table(B[0], B[1], '麻雀|灰|虫', '喜鹊|黑白|杂食', B[3]), p('尾')), at: '小鱼', off: 2 },
    { name: '加一列', cur: doc(table(...A), p('尾')), next: doc(table(...A.map((l, i) => `${l}|注${i}`)), p('尾')), at: '软糯', off: 2 },
    { name: '删一列', cur: doc(table(...A), p('尾')), next: doc(table(...A.map((l) => l.split('|').filter((_, i) => i !== 0).join('|'))), p('尾')), at: '软糯', off: 2 },
  ]
  for (const c of cases) it(`${c.name}:结果等于外部那版,没改的格里光标原地`, () => {
    const st = stateAt(c.cur, c.at)
    const before = caret(st)
    const out = apply(st, c.next)
    expect(sameNodeLoose(out.doc, c.next)).toBe(true)
    const after = caret(out)
    expect(after.off).toBe(c.off)
    expect(after.text).toBe(before.text)
  })

  it('光标所在的行别的格改了、表里又加了行 → 光标留在自己那格', () => {
    const next = doc(table(A[0], '苹果|脆甜;适合做派|九月', '香蕉|软糯香浓;怕冷|全年', '橙子|酸甜|冬天', '柿子|涩|十月'))
    const out = apply(stateAt(doc(table(...A)), '软糯'), next)
    expect(sameNodeLoose(out.doc, next)).toBe(true)
    expect(caret(out)).toEqual({ text: '软糯香浓;怕冷', off: 2 })
  })

  it('首格是空的行:前面插了一行、自己又改了别的格 → 光标留在自己那格', () => {
    const next = doc(table('甲|乙|丙', '新|新二|新三', '|留着|改过'))
    const out = apply(stateAt(doc(table('甲|乙|丙', '|留着|原来')), '留'), next)
    expect(sameNodeLoose(out.doc, next)).toBe(true)
    expect(caret(out)).toEqual({ text: '留着', off: 1 })
  })

  it('撤回回灌的每一处(整行、整格切片)→ 回到回灌前的表', () => {
    const cur = doc(table(...B), p('尾'))
    const changes: ReconcileChange[] = []
    const tr = reconcileTr(EditorState.create({ doc: cur }), doc(table('鸟名|颜色|食物|备注', '麻雀|灰褐色|草籽|注一', '翠鸟|蓝绿|小鱼小虾|注二'), p('尾')), changes)!
    const back = EditorState.create({ doc: tr.doc }).tr
    for (const c of [...changes].reverse()) back.replace(c.from, c.to, c.old)
    expect(sameNodeLoose(back.doc, cur)).toBe(true)
  })

  it('随机改格、增删行列、改表旁段落 400 次:每一次结果都恒等于 next', () => {
    let seed = 7
    const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    const word = (): string => ['', '甲', '乙乙', '丙', '甲乙'][rnd(5)]
    const make = (rows: string[][], before: string[], after: string[]): PMNode =>
      doc(...before.map((x) => p(x)), table(...rows.map((r) => r.join('|'))), ...after.map((x) => p(x)))
    for (let n = 0; n < 400; n++) {
      const cols = 1 + rnd(4)
      const rows = Array.from({ length: 2 + rnd(4) }, () => Array.from({ length: cols }, word))
      const next = rows.map((r) => [...r])
      for (let k = rnd(4); k > 0; k--) next[rnd(next.length)][rnd(cols)] = word()
      if (rnd(2)) next.splice(1 + rnd(next.length), 0, Array.from({ length: cols }, word))
      if (rnd(2) && next.length > 2) next.splice(1 + rnd(next.length - 1), 1)
      if (rnd(4) === 0) { const at = rnd(cols + 1); for (const r of next) r.splice(at, 0, word()) }
      const cur = make(rows, ['头'], ['尾', word()])
      const want = make(next, rnd(2) ? ['头'] : [word(), '头'], rnd(2) ? ['尾'] : [word()])
      expect(sameNodeLoose(apply(EditorState.create({ doc: cur }), want).doc, want)).toBe(true)
    }
  })

  it('只改一个格的几个字 → 替换区间只有那几个字', () => {
    const steps = reconcileSteps(doc(table(...A)), doc(table(A[0], '苹果|很甜|空', A[2], A[3])))
    expect(steps.map((s) => s.to - s.from)).toEqual([1])
  })
})

describe('K-05:回灌不进撤销栈', () => {
  it('本地打字 → 外部改另一段 → undo 只撤本地,外部那段留着', () => {
    let st = stateAt(doc(p('甲段。'), p('乙段。')), '甲段。')
    st = st.apply(st.tr.insertText('本地'))
    st = apply(st, doc(p('甲段。本地'), p('乙段。外部改动')))
    let undone: EditorState | null = null
    undo(st, (tr) => { undone = st.apply(tr) })
    expect(undone).not.toBeNull()
    expect(undone!.doc.textContent).toBe('甲段。乙段。外部改动')
  })

  it('没有本地编辑 → 回灌后 undo 无事可做', () => {
    const st = apply(stateAt(doc(p('甲段。'), p('乙段。')), '甲段。'), doc(p('甲段。'), p('乙段。外部改动')))
    expect(undo(st)).toBe(false)
  })
})

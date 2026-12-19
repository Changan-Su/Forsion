import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseUIDraft, validateUIDocument, type UIDocument } from './intelligentUi.js'
import { applyUISteps, compileExpr, documentEnv, evaluate, uiDocumentIssues, uiRecords, uiTableRows, uiText, type UIValue } from './intelligentUiExpr.js'
// 画廊:手写的 v2 文档,一份三用 —— 这里当校验器单测,技能里的例子照它写,desktop 的回放台架拿它截图。
const gallery: Record<string, UIDocument> = JSON.parse(readFileSync(new URL('../../../desktop/scripts/fixtures/intelligent-ui-gallery.json', import.meta.url), 'utf8'))
const loan = () => structuredClone(gallery.loan) as unknown as Record<string, any>

const run = (src: string, names: Record<string, UIValue> = {}, inputs: Record<string, string | number> = {}): UIValue => {
  const env = documentEnv({ inputs: Object.keys(inputs).map(id => ({ id, kind: 'number', label: id, initial: 0, min: 0, max: 1, step: 1 })), state: Object.entries(names).map(([id, initial]) => ({ id, initial })), derived: [] }, inputs, new Map(Object.entries(names)), 'zh')
  const c = env.cell(src)
  if (!c.ok) throw new Error(c.error)
  return c.value
}

describe('Intelligent UI v2 gallery', () => {
  it('every gallery document validates and shows no failed value at its initial values', () => {
    for (const [name, doc] of Object.entries(gallery)) {
      // layers 是给回放台架截分层结构图的 v1 文档,要报了能力才收
      const parsed = validateUIDocument(doc, { layers: true })
      expect(parsed.version, name).toBe(name === 'layers' ? 1 : 2)
      expect(uiDocumentIssues(parsed, 'zh'), name).toEqual([])
      expect(uiDocumentIssues(parsed, 'en'), name).toEqual([])
    }
  })
  it('computes the mortgage the plan page shows, and follows the inputs', () => {
    const doc = validateUIDocument(gallery.loan)
    const env = (inputs: Record<string, number>) => documentEnv(doc, inputs, new Map(), 'zh')
    const a = env({ loan: 120, rate: 3.2, years: 30 })
    expect(a.text("format(pay, 'number', 0)")).toBe('5,190')
    expect(a.text("format(interest, 'wan', 1)")).toBe('66.8 万')
    const rows = uiTableRows(a.cell((doc.blocks[3] as { rows: string }).rows).ok ? (a.cell((doc.blocks[3] as { rows: string }).rows) as { value: UIValue }).value : null, 2)
    expect(rows.map(r => r[1])).toEqual(['107.1 万', '91.9 万', '74.1 万', '53.2 万', '28.7 万', '0.0 万'])
    const b = env({ loan: 100, rate: 3, years: 25 })
    expect(b.text("format(pay, 'number', 0)")).toBe('4,742')
    expect(b.slots('每月 {{format(pay, \'number\', 0)}} 元，{{ nope }}')).toEqual({ markdown: '每月 \uE0000\uE001 元，\uE0001\uE001', values: ['4,742', '—'] })
    expect(documentEnv(doc, { loan: 120, rate: 3.2, years: 30 }, new Map(), 'en').text("format(interest, 'wan', 1)")).toBe('668.3K')
  })
  it('runs the flashcard buttons as ordered, all-or-nothing state changes', () => {
    const doc = validateUIDocument(gallery.vocab)
    let vars = new Map((doc.state || []).map(s => [s.id, s.initial]))
    const know = doc.blocks.flatMap(b => b.kind === 'actions' ? b.items : []).find(a => a.id === 'know')!
    if (know.kind !== 'set') throw new Error('expected a set action')
    vars = applyUISteps(doc, know.steps, {}, vars, 'zh')
    vars = applyUISteps(doc, know.steps, {}, vars, 'zh')
    expect(vars.get('known')).toEqual(['abate', 'aberrant'])
    expect(vars.get('i')).toBe(2)
    const env = documentEnv(doc, {}, vars, 'zh')
    expect(env.text('w.word')).toBe('abscond')
    // 背完以后 w 是 null:再点会在第一步失败,整组不落地
    const done = new Map(vars).set('i', 10)
    expect(() => applyUISteps(doc, know.steps, {}, done, 'zh')).toThrow()
  })
  it('streams a v2 document block by block without committing a partial one', () => {
    const full = JSON.stringify(gallery.loan)
    let count = 0
    for (let i = 1; i <= full.length; i++) {
      const parsed = parseUIDraft(full.slice(0, i))
      if (!parsed) continue
      expect(parsed.blocks.length).toBeGreaterThanOrEqual(count)
      count = parsed.blocks.length
    }
    expect(count).toBe(gallery.loan.blocks.length)
  })
})

describe('Intelligent UI skill examples', () => {
  it('every JSON example in the skill validates, and the v2 example is the gallery card', () => {
    const skill = readFileSync(new URL('../../skills/intelligent-ui/SKILL.md', import.meta.url), 'utf8')
    const examples = [...skill.matchAll(/```json\n([\s\S]*?)\n```/g)].map(m => JSON.parse(m[1]))
    expect(examples.length).toBeGreaterThanOrEqual(2)
    // 数据视图的示例(#1088)要 data 开关,与报了 intelligent-ui-data.v1 的客户端同口径
    for (const doc of examples) expect(uiDocumentIssues(validateUIDocument(doc, { data: true }), 'zh')).toEqual([])
    expect(examples).toContainEqual(gallery.loan)
  })
})

describe('Intelligent UI v2 validation', () => {
  it('reads version 2 only where the client renders it', () => {
    expect(() => validateUIDocument(gallery.loan, { maxVersion: 1 })).toThrow('version 1 only')
  })
  it('names unknown functions, names and inputs, and wrong argument counts, so the model can correct them', () => {
    const cases: [string, string][] = [['foo(1)', 'unknown function foo()'], ['pay2 + 1', 'unknown name pay2'], ['$nope', 'unknown name nope'], ['round()', 'round() takes 1-2 arguments'], ['format', 'is a function']]
    for (const [src, message] of cases) {
      const doc = loan(); doc.blocks[2].items[0].value = src
      expect(() => validateUIDocument(doc), src).toThrow(message)
    }
  })
  it('lets derived values read only earlier names, keeps names unique and off keywords', () => {
    let doc = loan(); doc.derived[0].expr = 'pay * 2'
    expect(() => validateUIDocument(doc)).toThrow('unknown name pay')
    doc = loan(); doc.state = [{ id: 'and', initial: 1 }]
    expect(() => validateUIDocument(doc)).toThrow('"and" is a keyword')
    doc = loan(); doc.state = [{ id: 'loan', initial: 1 }]
    expect(() => validateUIDocument(doc)).toThrow('"loan" is already declared')
    doc = loan(); doc.derived[1].id = 'p'
    expect(() => validateUIDocument(doc)).toThrow('"p" is already declared')
  })
  it('reads $name and name alike, and lets a value share a function name (live 10-20 habits)', () => {
    const doc = loan()
    doc.derived = [{ id: 'months', expr: '$years * 12' }, { id: 'monthly_rate', expr: '$rate / 1200' }, { id: 'payment', expr: 'payment($monthly_rate, $months, $loan * 10000)' }]
    doc.blocks = [doc.blocks[1], { id: 's', kind: 'stats', items: [{ label: '月供', value: "format($payment, 'number', 0)" }, { label: '月数', value: 'months' }] }]
    const parsed = validateUIDocument(doc)
    expect(documentEnv(parsed, { loan: 120, rate: 3.2, years: 30 }, new Map(), 'zh').text("format(payment, 'number', 0)")).toBe('5,190')
  })
  it('takes a plain JSON value as an expression, and {{ }} text as a stats value (live 10-20 habits)', () => {
    const doc = structuredClone(gallery.vocab) as unknown as Record<string, any>
    doc.blocks[5].items[2].steps = [{ set: 'i', to: 0 }, { set: 'known', to: [] }]
    doc.blocks[4].items[0].value = '{{count(known)}} 个'
    const parsed = validateUIDocument(doc)
    const restart = parsed.blocks.flatMap(b => b.kind === 'actions' ? b.items : []).find(a => a.id === 'restart')!
    expect(restart.kind === 'set' && restart.steps).toEqual([{ set: 'i', to: '0' }, { set: 'known', to: '[]' }])
    expect(documentEnv(parsed, {}, new Map((parsed.state || []).map(s => [s.id, s.initial])), 'zh').text('{{count(known)}} 个')).toBe('0 个')
    expect(uiDocumentIssues(parsed)).toEqual([])
  })
  it('points long data in an expression to state', () => {
    const doc = loan(); doc.derived[0].expr = `[${Array.from({ length: 60 }, (_, i) => `'w${i}'`).join(',')}]`
    expect(() => validateUIDocument(doc)).toThrow("put data such as word lists, steps or rows in a state value's initial")
  })
  it('keeps controls always visible, also against expression conditions', () => {
    const doc = loan(); doc.blocks[1].when = { expr: 'true' }
    expect(() => validateUIDocument(doc)).toThrow('controls must remain visible')
  })
  it('reads a version 1 document with version 2 parts as version 2 only where 2 is allowed', () => {
    const doc = loan(); doc.version = 1
    expect(validateUIDocument(doc).version).toBe(2)
    expect(() => validateUIDocument(doc, { maxVersion: 1 })).toThrow('unknown block kind "stats"')
    delete doc.state; delete doc.derived; doc.blocks = [doc.blocks[1], { id: 's', kind: 'stats', items: [{ label: 'x', value: '$loan' }] }]
    expect(validateUIDocument(doc).version).toBe(2)
    expect(() => validateUIDocument(doc, { maxVersion: 1 })).toThrow('unknown block kind "stats"')
  })
  it('bounds expression size, loop nesting and set-step targets', () => {
    let doc = loan(); doc.derived[3].expr = 'payment(r, n, p)' + ' + 0'.repeat(80)
    expect(() => validateUIDocument(doc)).toThrow('longer than 300 characters')
    doc = loan(); doc.blocks[3].rows = "each([1], 'a', each([1], 'b', each([1], 'c', c)))"
    expect(() => validateUIDocument(doc)).toThrow('nest at most 2')
    doc = loan(); doc.blocks[5].items.push({ id: 'x', kind: 'set', label: 'x', steps: [{ set: 'pay', to: '1' }] })
    expect(() => validateUIDocument(doc)).toThrow('expected a state name')
  })
})

describe('Intelligent UI v2 expressions', () => {
  it('follows the usual precedence and short-circuits', () => {
    expect(run('1 + 2 * 3 - 4 / 2')).toBe(5)
    expect(run('-2 * 3 + 10 % 4')).toBe(-4)
    expect(run('1 < 2 and not (3 > 4) or false')).toBe(true)
    expect(run('false and x.y', { x: 1 })).toBe(false)
    expect(run("1 > 2 ? 'a' : 2 > 1 ? 'b' : 'c'")).toBe('b')
  })
  it('turns numbers into text without float noise and compares them with a tolerance', () => {
    expect(run("'第 ' + (0.1 + 0.2) + ' 年'")).toBe('第 0.3 年')
    expect(run('0.1 + 0.2 == 0.3')).toBe(true)
    expect(run('includes([[1, 2]], [1, 2])')).toBe(true)
    expect(run("join(range(0.1, 0.5, 0.1), '/')")).toBe('0.1/0.2/0.3/0.4/0.5')
    expect(uiText([1.5, 'a', null])).toBe('1.5, a, ')
  })
  it('maps, filters and sorts lists with a named item', () => {
    const items = [{ n: 'b', v: 2 }, { n: 'a', v: 3 }, { n: 'c', v: 1 }]
    expect(run("each(filter(items, 'x', x.v > 1), 'x', x.n)", { items })).toEqual(['b', 'a'])
    expect(run("each(sortBy(items, 'x', x.n), 'x', x.v)", { items })).toEqual([3, 2, 1])
    expect(run("each(range(1, 3), 'i', each(range(1, i), 'j', i * j))")).toEqual([[1], [2, 4], [3, 6, 9]])
  })
  it('formats by interface language', () => {
    expect(run("format(1234567.891, 'number', 1)")).toBe('1,234,567.9')
    expect(run("format(0.256, 'percent')")).toBe('25.6%')
    expect(run("format(12000000, 'compact')")).toBe('1200万')
    expect(run("format(668000, 'wan', 1)")).toBe('66.8 万')
  })
  it('only reads own fields: no prototype, constructor or inherited methods', () => {
    for (const src of ['o.constructor', "o['__proto__']", 'o.toString', 'o.hasOwnProperty', "'abc'.length", 'l.length', 'l.map']) {
      const doc = { inputs: [], state: [{ id: 'o', initial: { a: 1 } }, { id: 'l', initial: [1] }], derived: [] }
      const c = documentEnv(doc, {}, new Map<string, UIValue>([['o', { a: 1 }], ['l', [1]]]), 'en').cell(src)
      expect(c.ok, src).toBe(false)
    }
    expect(() => compileExpr('{constructor: 1}', { inputs: new Set(), names: new Set() })).toThrow('invalid key')
  })
  it('stops runaway values: text and list caps, and a step budget per render', () => {
    expect(() => run('s + s', { s: 'x'.repeat(6000) })).toThrow('longer than 10000')
    expect(() => run('range(1, 500)')).toThrow('longer than 200')
    expect(() => run("each(range(1, 200), 'a', each(range(1, 200), 'b', a * b))")).toThrow(/longer than 200|too much computation/)
    expect(() => run('1 / 0')).toThrow('not a finite number')
    expect(() => run('[1][3]')).toThrow('outside the list')
  })
  it('reports values that fail at the initial values next to a successful render', () => {
    const doc = loan(); doc.derived[3].expr = 'payment(r, 0, p)'
    expect(uiDocumentIssues(validateUIDocument(doc))).toEqual(['derived pay: payment needs a positive number of periods'])
    const table = loan(); table.blocks[3].rows = "[[1, 2, 3]]"
    expect(uiDocumentIssues(validateUIDocument(table))).toEqual(['balance.rows: row 1 has 3 cells for 2 columns'])
  })
  it('review 10-20: shared children cannot blow up comparison, saving or the step budget', () => {
    const derived = Array.from({ length: 32 }, (_, i) => ({ id: `a${i}`, expr: i ? `[a${i - 1}, a${i - 1}]` : '[0]' }))
    const env = documentEnv({ inputs: [], state: [], derived }, {}, new Map(), 'en')
    const c = env.cell('a31 == a31')
    expect(c.ok).toBe(false)
    expect(!c.ok && c.error).toMatch(/value too large|too much computation/)
    const doc = { inputs: [], state: [{ id: 's', initial: 'x'.repeat(1000) }], derived: [] }
    const grow = [{ set: 's', to: "each(range(1, 200), 'x', s)" }]
    let vars = new Map<string, UIValue>([['s', 'x'.repeat(1000)]])
    expect(() => { for (let i = 0; i < 3; i++) vars = applyUISteps(doc, grow, {}, vars, 'en') }).toThrow('value too large')
  })
  it('review 10-20: no forged slots, no infinite numbers, quoted }} in a slot, $keyword names', () => {
    const env = documentEnv({ inputs: [{ id: 'true', kind: 'number', label: 't', initial: 5, min: 0, max: 9, step: 1 }], state: [], derived: [] }, { true: 5 }, new Map(), 'en')
    expect(env.slots('\uE0000\uE001 {{42}}')).toEqual({ markdown: '0 \uE0000\uE001', values: ['42'] })
    expect(env.slots("{{'a}}b'}}").values).toEqual(['a}}b'])
    expect(env.cell('1e999').ok).toBe(false)
    expect(env.cell('round(1e308, 6)').ok).toBe(false)
    expect(env.text('$true + 1')).toBe('6')
    expect(env.text('true')).toBe('true')
  })
  it('review 10-20: a checklist condition alone makes a version 1 document read as version 2', () => {
    const doc = { version: 1, id: 'c', title: 'c', inputs: [], resources: [], blocks: [{ id: 'l', kind: 'checklist', items: [{ id: 'a', label: 'a', when: { expr: 'true' } }] }] }
    expect(validateUIDocument(doc).version).toBe(2)
  })
  it('evaluates a compiled tree directly', () => {
    const node = compileExpr('$a * 2', { inputs: new Set(['a']), names: new Set() })
    expect(evaluate(node, { name: () => 21, locale: 'en', budget: { steps: 0 } })).toBe(42)
  })
})

// live 10-20 iuiparity:模型把「月预算」「12 周计划」写成写死的表 —— 列是 {id,label}、行是格子文字(带 {{ }}),
// 被拒两次就退回纯文字(该出 13 → 8)。两种写法都收,行也可按列 id 写成对象。
describe('written-out tables', () => {
  const doc = {
    version: 2, id: 'budget', title: 'Budget', resources: [],
    inputs: [{ id: 'salary', kind: 'number', label: 'Salary', initial: 15000, min: 0, max: 100000, step: 500 }],
    derived: [{ id: 'left', expr: 'salary - 4000 - 5000' }],
    blocks: [{ id: 'c', kind: 'controls', inputIds: ['salary'] }, { id: 't', kind: 'table', columns: [{ id: 'item', label: '项目' }, { id: 'amount', label: '金额' }], rows: [['储蓄', 5000], ['日常', '{{format(left)}} 元'], { item: '房租', amount: '' }] }],
  }
  it('takes {id,label} columns and rows of cell text, computing {{ }} cells', () => {
    const v = validateUIDocument(doc, { maxVersion: 2 })
    const t = v.blocks[1] as Extract<UIDocument['blocks'][number], { kind: 'table' }>
    expect(t.columns).toEqual(['项目', '金额'])
    expect(t.rows).toEqual([['储蓄', '5000'], ['日常', '{{format(left)}} 元'], ['房租', '']])
    expect(documentEnv(v, { salary: 15000 }, new Map(), 'zh').text('{{format(left)}} 元')).toBe('6,000 元')
    expect(uiDocumentIssues(v, 'zh')).toEqual([])
  })
  it('names the row whose cell count is off and a bad {{ }} cell', () => {
    expect(() => validateUIDocument({ ...doc, blocks: [doc.blocks[0], { ...doc.blocks[1], rows: [['a']] }] }, { maxVersion: 2 })).toThrow('blocks[1].rows[0]: 1 cells for 2 columns')
    expect(() => validateUIDocument({ ...doc, blocks: [doc.blocks[0], { ...doc.blocks[1], rows: [['a', '{{nope}}']] }] }, { maxVersion: 2 })).toThrow(/rows\[0\]\[1\].*nope/)
  })
})

// live 10-20 intelligentplan:随人数变的量写进了清单条目文字,渲染层原样显示一串大括号。v2 的条目文字照算,坏表达式在校验时报。
describe('checklist labels with {{ }}', () => {
  const doc = {
    version: 2, id: 'shop', title: 'Shop', resources: [],
    inputs: [{ id: 'people', kind: 'number', label: 'People', initial: 4, min: 2, max: 8, step: 1 }],
    derived: [{ id: 'scale', expr: 'people / 4' }],
    blocks: [{ id: 'c', kind: 'controls', inputIds: ['people'] }, { id: 'l', kind: 'checklist', items: [{ id: 'rice', label: '大米 {{format(300 * scale, \'number\', 0)}} 克' }] }],
  }
  it('reads a v1 document that computes its labels as v2 and checks the expressions', () => {
    const { version: _v, derived: _d, ...v1 } = doc
    expect(validateUIDocument({ ...v1, version: 1, blocks: [doc.blocks[0], { id: 'l', kind: 'checklist', items: [{ id: 'rice', label: '{{1 + 1}} kg' }] }] }, { maxVersion: 2 }).version).toBe(2)
    expect(() => validateUIDocument({ ...doc, blocks: [doc.blocks[0], { id: 'l', kind: 'checklist', items: [{ id: 'rice', label: '{{nope}}' }] }] }, { maxVersion: 2 })).toThrow(/items\[0\]\.label.*nope/)
    expect(uiDocumentIssues(validateUIDocument(doc, { maxVersion: 2 }), 'zh')).toEqual([])
  })
  it('does not report a row an input condition hides at the initial values', () => {
    const hidden = { ...doc, inputs: [doc.inputs[0], { id: 'n', kind: 'number', label: 'N', initial: 0, min: 0, max: 5, step: 1 }],
      blocks: [{ id: 'c', kind: 'controls', inputIds: ['people', 'n'] }, { id: 'l', kind: 'checklist', items: [{ id: 'p', label: 'Per person {{10 / n}}', when: { input: 'n', equals: 1 } }] }] }
    expect(uiDocumentIssues(validateUIDocument(hidden, { maxVersion: 2 }), 'zh')).toEqual([])
  })
})

// 小组件第 3 步:原生卡读得到自己的记录(data.db 的行)。之前记一笔写进 data.db,卡看不见,账本哪里都是空的。
// 宿主绑定优先,声明是退路:传了行(哪怕空列表)就读行;没传(普通对话卡、旧聊天记录、引擎的初值检查)声明了读自己的,没声明读空列表。
describe('records in a widget document', () => {
  const ledger = {
    version: 2, id: 'ledger', title: 'Ledger', inputs: [], resources: [],
    derived: [{ id: 'total', expr: 'sum(each(records,\'r\',r.amount))' }],
    blocks: [
      { id: 'sum', kind: 'stats', items: [{ label: 'Total', value: "format(total, 'number', 0)" }, { label: 'Entries', value: '{{count(records)}}' }] },
      { id: 'list', kind: 'table', columns: ['Item', 'Amount'], rows: "each(records,'r',[r.item,r.amount])" },
      { id: 'big', kind: 'text', markdown: 'Big ones: {{count(filter(records,\'r\',r.amount > 30))}}', when: { expr: 'count(records) > 0' } },
    ],
  }
  const rows = [{ id: 'r_1', cells: { item: '午饭', amount: 38 } }, { id: 'r_2', cells: { item: 'tea', amount: 12 } }]
  it('reads bound records in derived values, stats, table rows, text and when', () => {
    const doc = validateUIDocument(ledger)
    const env = documentEnv(doc, {}, new Map(), 'zh', rows)
    expect(env.text("format(total, 'number', 0)")).toBe('50')
    expect(env.text('{{count(records)}}')).toBe('2')
    const table = env.cell("each(records,'r',[r.item,r.amount])")
    expect(table.ok && uiTableRows(table.value, 2)).toEqual([['午饭', '38'], ['tea', '12']])
    expect(env.text('{{count(filter(records,\'r\',r.amount > 30))}}')).toBe('1')
    expect(env.cell('records[0].id')).toEqual({ ok: true, value: 'r_1' })
  })
  it('undeclared and unbound reads as an empty list, also at the engine\'s initial-value check', () => {
    const doc = validateUIDocument(ledger)
    expect(documentEnv(doc, {}, new Map(), 'en').text('{{count(records)}}')).toBe('0')
    expect(uiDocumentIssues(doc)).toEqual([])
    expect(uiDocumentIssues(validateUIDocument({ ...ledger, derived: [...ledger.derived, { id: 'first', expr: 'records[0].amount' }] }))).toEqual(['derived first: index 0 is outside the list (0 items)'])
  })
  it('an old card that declares records still validates and reads its own value when unbound; bound rows win', () => {
    const old = { ...ledger, state: [{ id: 'records', initial: [{ id: 'a', item: 'old', amount: 5 }] }, { id: 'n', initial: 0 }] }
    const doc = validateUIDocument(old)
    const vars = new Map((doc.state || []).map(s => [s.id, s.initial]))
    expect(documentEnv(doc, {}, vars, 'zh').text("format(total, 'number', 0)")).toBe('5')
    expect(uiDocumentIssues(doc)).toEqual([])
    expect(documentEnv(doc, {}, vars, 'zh', rows).text("format(total, 'number', 0)")).toBe('50')
    expect(documentEnv(doc, {}, vars, 'zh', []).text('{{count(records)}}')).toBe('0') // 绑定的空列表也是绑定
    // derived / v2 input 叫 records 也照旧收
    const asDerived = validateUIDocument({ ...ledger, derived: [{ id: 'records', expr: "[{amount: 7}]" }, ...ledger.derived] })
    expect(documentEnv(asDerived, {}, new Map(), 'zh').text('{{total}}')).toBe('7')
    expect(documentEnv(asDerived, {}, new Map(), 'zh', rows).text('{{total}}')).toBe('50')
    const asInput = validateUIDocument({ ...ledger, derived: [], inputs: [{ id: 'records', kind: 'number', label: 'n', initial: 1, min: 0, max: 5, step: 1 }], blocks: [{ id: 'c', kind: 'controls', inputIds: ['records'] }, { id: 't', kind: 'text', markdown: '{{records}}' }] })
    expect(documentEnv(asInput, { records: 3 }, new Map(), 'zh').text('{{records}}')).toBe('3')
    // 前面的 derived 读 records、后面又声明 derived records:绕成圈时报错,不爆栈
    const loop = validateUIDocument({ ...ledger, derived: [{ id: 'a', expr: 'count(records)' }, { id: 'records', expr: '[a]' }], blocks: [{ id: 't', kind: 'text', markdown: '{{a}}' }] })
    expect(documentEnv(loop, {}, new Map(), 'zh').cell('a')).toMatchObject({ ok: false, error: expect.stringMatching(/depends on itself/) })
    expect(documentEnv(loop, {}, new Map(), 'zh', rows).cell('a')).toEqual({ ok: true, value: 2 })
  })
  it('buttons: a declared records state can be set; bound, records keeps reading the rows; steps read records', () => {
    const doc = { ...ledger, state: [{ id: 'records', initial: [] }, { id: 'n', initial: 0 }] }
    const setRecords = validateUIDocument({ ...doc, blocks: [...doc.blocks, { id: 'a', kind: 'actions', items: [{ id: 'b', label: 'B', kind: 'set', steps: [{ append: 'records', value: '{amount: 9}' }] }] }] })
    const append = (setRecords.blocks.at(-1) as { items: { steps: [] }[] }).items[0].steps
    const unbound = applyUISteps(setRecords, append, {}, new Map<string, UIValue>([['records', []], ['n', 0]]), 'zh')
    expect(documentEnv(setRecords, {}, unbound, 'zh').text('{{total}}')).toBe('9')
    const bound = applyUISteps(setRecords, append, {}, new Map<string, UIValue>([['records', []], ['n', 0]]), 'zh', rows)
    expect(documentEnv(setRecords, {}, bound, 'zh', rows).text('{{total}}')).toBe('50') // 写进了 state,读的仍是行
    expect(() => validateUIDocument({ ...ledger, blocks: [...ledger.blocks, { id: 'a', kind: 'actions', items: [{ id: 'b', label: 'B', kind: 'set', steps: [{ set: 'records', to: '[]' }] }] }] })).toThrow(/expected a state name/) // 没声明就不是 state
    const counted = validateUIDocument({ ...doc, blocks: [...doc.blocks, { id: 'a', kind: 'actions', items: [{ id: 'b', label: 'B', kind: 'set', steps: [{ set: 'n', to: 'count(records)' }] }] }] })
    const steps = (counted.blocks.at(-1) as { items: { steps: [] }[] }).items[0].steps
    expect(applyUISteps(counted, steps, {}, new Map<string, UIValue>([['records', []], ['n', 0]]), 'zh', rows).get('n')).toBe(2)
    expect(applyUISteps(counted, steps, {}, new Map<string, UIValue>([['records', []], ['n', 0]]), 'zh').get('n')).toBe(0)
  })
  it('builds {id, field: value} from rows: the row id wins, unsafe keys and odd values are left out', () => {
    expect(uiRecords([{ id: 'r_1', cells: JSON.parse('{"id":"x","__proto__":{"a":1},"amount":3,"tags":["a"],"nested":{"a":1},"bad":[1],"none":null}') }]))
      .toEqual([{ id: 'r_1', amount: 3, tags: ['a'], none: null }])
    const env = documentEnv(validateUIDocument(ledger), {}, new Map(), 'en', rows)
    expect(env.name('records')).toBe(env.name('records')) // 一次渲染同一份
    // 直接读字段不过 sized():和 state 一样截断,1 MB 的备注显示 160 遍也撑不爆渲染层(Codex 11-03)
    const [big] = uiRecords([{ id: 'r', cells: { note: 'x'.repeat(1_000_000), tags: Array(500).fill('t'.repeat(2000)), ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, i])) } }]) as Record<string, any>[]
    expect([big.note.length, big.tags.length, big.tags[0].length, Object.keys(big).length]).toEqual([1000, 200, 1000, 33])
  })
})

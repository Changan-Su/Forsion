import { describe, expect, it } from 'vitest'
import { addFill, checkAnswers, fillCols, fillsOf, formColumns, formFields, keepOf, mergeResponses, needsClientIntake, pinFields, pruneWhen, publicForm, shownIds, withFields, withKeep, type FormResponse } from './formView'
import { zonedMinuteStamp } from './stamp'
import { removeOption, renameOption } from './options'
import { parseDb, serializeDb, type DbFile, type DbView, type DbViewForm } from './schema'

const db = (form: Partial<DbViewForm> = {}): DbFile => ({
  version: 2, name: '反馈',
  columns: [
    { id: 'freq', name: '你一周用几次?', type: 'select', options: ['偶尔', '经常'] }, { id: 'why', name: '为什么用得少?', type: 'text' },
    { id: 'from', name: '从哪里知道的', type: 'select', options: ['朋友', '其他'] }, { id: 'feat', name: '常用功能', type: 'multiselect', options: ['笔记', '其他'] },
    { id: 'more', name: '补充', type: 'text' },
  ],
  rows: [{ id: 'r', cells: { freq: '偶尔', from: '其他' } }],
  views: [{ id: 'all', name: '全部', type: 'table', order: ['freq', 'why', 'from', 'feat', 'more'] }, { id: 'f', name: '问卷', type: 'form', form: { fields: ['freq', 'why', 'from', 'feat', 'more'], fills: {}, when: {}, ...form } }],
})
const view = (d: DbFile): DbView => d.views!.find((v) => v.id === 'f')!
const pub = (d: DbFile) => publicForm(d, view(d))
const check = (d: DbFile, answers: Record<string, unknown>) => checkAnswers(pub(d).questions, answers)
const filled = (d = db()): DbFile => addFill(d, 'f', 'from', '其他', { id: 'x1', name: '从哪里知道的（补充）' })
const when = { why: { col: 'freq', in: ['偶尔'] } }

describe('选中后填空', () => {
  it('加上以后:右边多一列文字,各视图里也挨着,问卷不多出一道题', () => {
    const d = filled()
    expect(d.columns.map((c) => c.id)).toEqual(['freq', 'why', 'from', 'x1', 'feat', 'more'])
    expect(d.views![0].order).toEqual(['freq', 'why', 'from', 'x1', 'feat', 'more'])
    expect(formFields(d.columns, view(d)).map((c) => c.id)).toEqual(['freq', 'why', 'from', 'feat', 'more'])
    expect(view(d).hidden).toContain('x1')
    expect([...fillCols(view(d))]).toEqual(['x1'])
    expect(pub(d).questions[2].fill).toEqual([{ option: '其他', id: 'x1', required: true }])
    expect(filled(d).columns).toHaveLength(6)
  })
  it('关掉再打开,用回原来那一列', () => {
    const d = filled(), off = { ...d, views: d.views!.map((v) => (v.id === 'f' ? { ...v, form: { ...v.form, fills: {} } } : v)) }
    const again = addFill(off, 'f', 'from', '其他', { id: 'x2', name: '从哪里知道的（补充）' })
    expect(again.columns).toBe(off.columns)
    expect(view(again).form!.fills).toEqual({ from: { 其他: { col: 'x1' } } })
  })
  const off = (d: DbFile): DbFile => ({ ...d, views: d.views!.map((v) => (v.id === 'f' ? { ...v, form: { ...v.form, fills: {} } } : v)) })
  const row = (id: string, cells: Record<string, string>) => (d: DbFile): DbFile => ({ ...d, rows: [...d.rows, { id, cells }] })
  it('旧列里有字的行都选了这一项,才还给它', () => {
    const d = off(row('r2', { from: '其他', x1: '播客' })(filled())), col = { id: 'x2', name: '从哪里知道的（补充）' }
    expect(view(addFill(d, 'f', 'from', '朋友', col)).form!.fills).toEqual({ from: { 朋友: { col: 'x2' } } })
    expect(view(addFill(d, 'f', 'from', '其他', col)).form!.fills).toEqual({ from: { 其他: { col: 'x1' } } })
    // 那一行后来改选了别的:字已经对不上
    const moved = { ...d, rows: d.rows.map((r) => (r.id === 'r2' ? { ...r, cells: { ...r.cells, from: '朋友' } } : r)) }
    expect(view(addFill(moved, 'f', 'from', '其他', col)).form!.fills).toEqual({ from: { 其他: { col: 'x2' } } })
  })
  it('别的问卷正拿那一列当题目:不接着用,没有题目清单的老问卷也算', () => {
    const d = off(filled()), old = { ...d, views: [...d.views!, { id: 'g', name: '老问卷', type: 'form' as const }] }
    expect(view(addFill(old, 'f', 'from', '其他', { id: 'x2', name: '从哪里知道的（补充）' })).form!.fills).toEqual({ from: { 其他: { col: 'x2' } } })
  })
  it('再来一次不改绑、不改回必填、不多建列;编号被占了、选项没了就不动', () => {
    const d = filled(), loose = { ...d, views: d.views!.map((v) => (v.id === 'f' ? { ...v, form: { ...v.form, fills: { from: { 其他: { col: 'x1', optional: true } } } } } : v)) }
    expect(addFill(loose, 'f', 'from', '其他', { id: 'x9', name: '另起一列' })).toBe(loose)
    expect(addFill(d, 'f', 'from', '朋友', { id: 'why', name: '另起一列' })).toBe(d)
    expect(addFill(d, 'f', 'from', '没有这项', { id: 'x9', name: '另起一列' })).toBe(d)
  })
  it('选项列表里有重复的:填空只算一次', () => {
    const d = filled(), twice = { ...d, columns: d.columns.map((c) => (c.id === 'from' ? { ...c, options: ['其他', '朋友', '其他'] } : c)) }
    expect(fillsOf(twice.columns, view(twice), twice.columns[2])).toHaveLength(1)
  })
  it('选了它才收字、才必填;改选别的就不收', () => {
    const d = filled()
    expect(check(d, { from: '其他' })).toEqual({ ok: false, problems: { x1: 'required' } })
    expect(check(d, { from: '其他', x1: ' 播客 ' })).toEqual({ ok: true, cells: { from: '其他', x1: '播客' } })
    expect(check(d, { from: '朋友', x1: '播客' })).toEqual({ ok: true, cells: { from: '朋友' } })
    const loose = { ...d, views: d.views!.map((v) => (v.id === 'f' ? { ...v, form: { ...v.form, fills: { from: { 其他: { col: 'x1', optional: true } } } } } : v)) }
    expect(check(loose, { from: '其他' })).toEqual({ ok: true, cells: { from: '其他' } })
  })
  it('多选里也一样;那一列被删了或换了类型就只剩选项', () => {
    const d = addFill(db(), 'f', 'feat', '其他', { id: 'x3', name: '常用功能（补充）' })
    expect(check(d, { feat: ['笔记', '其他'], x3: '画图' })).toEqual({ ok: true, cells: { feat: ['笔记', '其他'], x3: '画图' } })
    expect(pub({ ...d, columns: d.columns.filter((c) => c.id !== 'x3') }).questions[3].fill).toBeUndefined()
  })
})

describe('满足条件才出现', () => {
  it('没出现的题不收、不拦;出现了照常必填', () => {
    const d = db({ when, required: ['why'] })
    expect(pub(d).questions[1].when).toEqual({ id: 'freq', in: ['偶尔'] })
    expect(check(d, { freq: '经常', why: '写过又改选' })).toEqual({ ok: true, cells: { freq: '经常' } })
    expect(check(d, { freq: '偶尔' })).toEqual({ ok: false, problems: { why: 'required' } })
    expect(check(d, {})).toEqual({ ok: true, cells: {} })
  })
  it('一层套一层:前面那题没出现,后面的也不出现', () => {
    const list = [{ id: 'a' }, { id: 'b', when: { id: 'a', in: ['1'] } }, { id: 'c', when: { id: 'b', in: ['2'] } }]
    expect([...shownIds(list, { a: '1', b: ['2', '3'] })]).toEqual(['a', 'b', 'c'])
    expect([...shownIds(list, { a: '0', b: '2' })]).toEqual(['a'])
  })
  it('看的题排到后面、移出问卷、不再是选择题:条件不算,一直显示', () => {
    const late = db({ when, fields: ['why', 'freq'] })
    expect(pub(late).questions[0].when).toBeUndefined()
    expect(pruneWhen(late.columns, view(late))).toMatchObject({ dropped: ['why'], view: { form: { when: {} } } })
    const d = db({ when }), out = withFields(d.columns, view(d), ['why', 'from'])
    expect(pruneWhen(d.columns, out).dropped).toEqual(['why'])
    expect(pruneWhen(d.columns, view(d))).toEqual({ view: view(d), dropped: [] })
    const text = { ...d, columns: d.columns.map((c) => (c.id === 'freq' ? { ...c, type: 'text' } : c)) }
    expect(pub(text).questions[1].when).toBeUndefined()
  })
  it('改选项名、删选项,填空和条件跟着走', () => {
    const d = renameOption(renameOption(filled(db({ when })), 'freq', '偶尔', '很少'), 'from', '其他', '别的')
    expect(view(d).form).toMatchObject({ when: { why: { col: 'freq', in: ['很少'] } }, fills: { from: { 别的: { col: 'x1' } } } })
    const gone = removeOption(removeOption(d, 'freq', '很少'), 'from', '别的')
    expect([view(gone).form!.when, view(gone).form!.fills]).toEqual([{}, {}])
  })
})

describe('老客户端和存盘', () => {
  it('存一次再读,填空和条件都在', () => {
    const r = parseDb(serializeDb(filled(db({ when }))))
    expect(r.ok && view(r.data).form).toMatchObject({ when, fills: { from: { 其他: { col: 'x1' } } } })
  })
  it('只认得题目清单的客户端存过一次:用留下的补回来;自己清空的不补', () => {
    const d = filled(db({ when })), keep = JSON.parse(JSON.stringify(keepOf(pinFields(d.columns, view(d)))))
    const { fills: _f, when: _w, ...lost } = view(d).form!
    expect(withKeep({ ...view(d), form: lost }, keep).form).toMatchObject({ when, fills: { from: { 其他: { col: 'x1' } } } })
    expect(withKeep({ ...view(d), form: { ...lost, fills: {}, when: {} } }, keep).form).toMatchObject({ fills: {}, when: {} })
  })
  it('写死题目清单时不替用户写成 {}:键缺着,以后读到留下的那份还补得回来', () => {
    const d = filled(db({ when })), keep = keepOf(view(d)), { fills: _f, when: _w, ...lost } = view(d).form!
    const pinned = pinFields(d.columns, { ...view(d), form: lost })
    expect(Object.keys(pinned.form!)).not.toContain('fills')
    expect(Object.keys(pinned.form!)).not.toContain('when')
    expect(withKeep(pinned, keep).form).toMatchObject({ when, fills: { from: { 其他: { col: 'x1' } } } })
  })
  it('装着填写人名字的那列:不当题目、不当填空,也不拿来复用', () => {
    const d = db({ submitterCol: 'more', defaults: { more: '甲' }, fills: { from: { 其他: { col: 'more' } } } })
    expect(JSON.stringify(pub(d))).not.toMatch(/甲|"more"/)
    expect(formColumns(d).map((c) => c.id)).not.toContain('more')
    const hidden = { ...d, views: d.views!.map((v) => (v.id === 'f' ? { ...v, form: { ...v.form, fields: ['freq', 'from'], fills: {} } } : v)) }
    expect([...fillCols(view(addFill(hidden, 'f', 'from', '其他', { id: 'x1', name: '补充' })))]).toEqual(['x1'])
  })
  it('没用到填空和条件的问卷,指纹不变', () => {
    expect(pub(db()).rev).toBe(publicForm(db({ fills: undefined, when: undefined }), view(db({ fills: undefined, when: undefined }))).rev)
    expect(pub(db({ when })).rev).not.toBe(pub(db()).rev)
  })
  it('改名以前交的答案晚到:进表时用现在的名字', () => {
    const item: FormResponse = { id: 'a1', token: 't', viewId: 'f', seq: 1, cells: { freq: '偶尔', feat: ['笔记', '其他'] }, submittedAt: '2026-01-02T03:04:00Z' }
    const names = { time: '提交时间', submitter: '提交人' }
    const d = renameOption(renameOption(renameOption(db(), 'freq', '偶尔', '较少'), 'freq', '较少', '很少'), 'feat', '其他', '笔记')
    expect(mergeResponses(d, [item], names).rows.at(-1)!.cells).toMatchObject({ freq: '很少', feat: ['笔记'] })
    // 旧名字又加回来当成新的一项:不换
    const back = { ...d, columns: d.columns.map((c) => (c.id === 'freq' ? { ...c, options: [...c.options!, '偶尔'] } : c)) }
    expect(mergeResponses(back, [item], names).rows.at(-1)!.cells.freq).toBe('偶尔')
  })
})

describe('服务端替主人并进表', () => {
  it('提交时间按主人的时区写,跨日和零点也对', () => {
    expect(zonedMinuteStamp(new Date('2026-01-02T16:05:00Z'), 'Asia/Shanghai')).toBe('2026-01-03T00:05')
    expect(zonedMinuteStamp(new Date('2026-07-02T03:04:00Z'), 'America/New_York')).toBe('2026-07-01T23:04')
    expect(() => zonedMinuteStamp(new Date(), 'Mars/Base')).toThrow()
    const item: FormResponse = { id: 'a1', token: 't', viewId: 'f', seq: 1, cells: { more: '好' }, submittedAt: '2026-01-02T16:05:00Z' }
    const d = mergeResponses(db(), [item], { time: '提交时间', submitter: '提交人' }, { at: (x) => zonedMinuteStamp(x, 'Asia/Shanghai') })
    expect(d.rows.at(-1)!.cells.form_time).toBe('2026-01-03T00:05')
  })
  it('有自动编号、插件列,或者行来自笔记的表留给客户端', () => {
    const add = (type: string): DbFile => ({ ...db(), columns: [...db().columns, { id: 'z', name: 'Z', type }] })
    expect(needsClientIntake(db())).toBe(false)
    expect(['created', 'updated', 'rowlink', 'formula'].map((t) => needsClientIntake(add(t)))).toEqual([false, false, false, false])
    expect(['autonumber', 'my-plugin-type'].map((t) => needsClientIntake(add(t)))).toEqual([true, true])
    expect(needsClientIntake({ ...db(), source: { folder: '' } })).toBe(true)
  })
})

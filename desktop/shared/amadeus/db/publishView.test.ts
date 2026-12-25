import { describe, expect, it } from 'vitest'
import { parseDb, serializeDb, type DbFile, type DbView } from './schema'
import { DEFAULT_OPTION_COLORS, embeddedView, projectView, publishKindOf, viewGuard } from './publishView'

/** 每处不该出去的东西各放一个标记串;整份输出里一个都不能出现。 */
const SECRET = /SECRET_[A-Z]+/
const base = (view: Partial<DbView>, extra: Partial<DbFile> = {}): DbFile => ({
  version: 2, name: '报名',
  columns: [
    { id: 'name', name: '姓名', type: 'text' },
    { id: 'slot', name: '场次', type: 'select', options: ['上午', '下午', 'SECRET_OPTION'], optionLabels: { SECRET_OPTION: 'SECRET_LABEL' } },
    { id: 'n', name: '人数', type: 'number' },
    { id: 'note', name: 'SECRET_COLUMN', type: 'text' },
    { id: 'when', name: '日期', type: 'calendarDate' },
    { id: 'f', name: '翻倍', type: 'formula', formula: '{人数} * 2' },
    { id: 'link', name: '客户', type: 'rowlink', refDb: 'SECRET_TABLE.db', refFilter: [{ colId: 'x', op: 'eq', value: 'SECRET_REF' }] },
    { id: 'att', name: '附件', type: 'file' },
    { id: 'plug', name: '插件列', type: 'someplugin' },
  ],
  rows: [
    { id: 'a', body: 'SECRET_BODY', cells: { name: '陈可', slot: '上午', n: 2, note: 'SECRET_CELL', when: '2026-01-10', link: 'SECRET_ROWID', att: ['.amadeus/a.png'], plug: 'SECRET_PLUGIN' } },
    { id: 'b', cells: { name: '林夏', slot: '下午', n: 1, note: 'ok', when: '2026-01-11' } },
    { id: 'c', cells: { name: 'SECRET_ROW', slot: '上午', n: 9, note: 'SECRET_CELL', att: ['SECRET_FILE.png'] } },
  ],
  views: [{ id: 'v', name: '全部', type: 'table', hidden: ['note'], filters: [{ colId: 'name', op: 'ne', value: 'SECRET_ROW' }], ...view }],
  ...extra,
})
const run = (db: DbFile) => {
  const r = projectView(db, db.views![0], '活动/报名.db', new Date(2026, 0, 10))
  if (!r.ok) throw new Error(r.reason)
  return { ...r, text: JSON.stringify(r.db) }
}

describe('projectView', () => {
  it('隐藏列、筛掉的行、行正文、筛选值、关联目标都不出去', () => {
    const db = base({ hidden: ['note', 'slot'] })
    const { db: out, files, text } = run(db)
    expect(text).not.toMatch(SECRET)
    expect(out.rows.map((r) => r.id)).toEqual(['a', 'b'])
    expect(out.columns.map((c) => c.id)).toEqual(['name', 'n', 'when', 'f', 'link', 'att', 'plug'])
    expect(files).toEqual(['.amadeus/a.png'])
    expect(parseDb(serializeDb(out)).ok).toBe(true)
  })
  it('公式按整行算好发结果,不发算式', () => {
    const db = base({ hidden: ['note', 'n', 'slot'] })
    const { db: out, text } = run(db)
    expect(out.rows[0].cells.f).toBe(4)
    expect(text).not.toContain('* 2')
  })
  it('问卷填写人的名字在哪种视图里都不发,按它筛选和藏分组照旧算', () => {
    const who = (view: Partial<DbView>, formula?: string): string => {
      const db = base({ hidden: ['note', 'slot'], filters: undefined, ...view }, { rows: [{ id: 'a', cells: { name: '甲', by: 'SECRET_WHO', form_user: 'SECRET_WHO' } }, { id: 'b', cells: { name: '乙', by: '别人' } }] })
      db.columns = [{ id: 'by', name: 'SECRET_BY', type: 'text' }, ...db.columns, { id: 'form_user', name: 'SECRET_BY', type: 'text' }]
      if (formula) db.columns.find((c) => c.id === 'f')!.formula = formula
      db.views!.push({ id: 'q', name: '问卷', type: 'form', form: { submitterCol: 'by' } })
      const { db: out, text } = run(db)
      expect(text).not.toMatch(/SECRET_(WHO|BY)/)
      return out.rows.map((r) => r.id).join('')
    }
    for (const type of ['table', 'list', 'gallery', 'calendar', 'gantt']) expect(who({ type, groupBy: 'by' })).toBe('ab')
    expect(() => who({ type: 'chart', groupBy: 'by' })).toThrow('submitter')
    expect(who({ filters: [{ colId: 'f', op: 'contains', value: 'SECRET_WHO' }] }, '{SECRET_BY}')).toBe('a')
    expect(who({ filters: [{ colId: 'by', op: 'eq', value: '别人' }] })).toBe('b')
    expect(who({ groupBy: 'by', groupHidden: ['value:"SECRET_WHO"'] })).toBe('b')
  })
  it('表单一行不发,哪怕是嵌在公开笔记里', () => {
    const { db: out, text } = run(base({ type: 'form' }))
    expect(out.rows).toEqual([]); expect(out.columns).toEqual([]); expect(text).not.toMatch(SECRET)
  })
  it('没听说过的筛选方式:一行都不发;列已删的旧条件照应用的规矩忽略', () => {
    expect(run(base({ hidden: ['note', 'slot'], filters: [{ colId: 'name', op: 'sounds-like', value: 'x' }] })).db.rows).toEqual([])
    expect(run(base({ filters: [{ colId: 'gone', op: 'eq', value: 'x' }] })).db.rows).toHaveLength(3)
  })
  it('不认识的视图、合并视图、笔记视图、按引用列筛选:不能发布', () => {
    const block = (db: DbFile) => publishKindOf(db, db.views![0])
    expect(block(base({ type: 'timeline9' }))).toEqual({ block: 'unknown-view' })
    expect(block(base({ type: 'combined' }))).toEqual({ block: 'combined' })
    expect(block(base({}, { source: { folder: 'x' } }))).toEqual({ block: 'note-view' })
    const db = base({ filters: [{ colId: 'lk', op: 'eq', value: 1 }] })
    db.columns.push({ id: 'lk', name: '引用', type: 'lookup' })
    expect(block(db)).toEqual({ block: 'lookup-filter' })
    expect(projectView(db, db.views![0], 'x.db').ok).toBe(false)
  })
  it('看板按隐藏的列分组:这一列看得到,自动挑的列写回配置', () => {
    const { db: out } = run(base({ type: 'kanban', hidden: ['note', 'slot'] }))
    expect(out.views![0].groupBy).toBe('slot')
    expect(out.columns.some((c) => c.id === 'slot')).toBe(true)
  })
  it('图表只发分组和数值列', () => {
    const { db: out, text } = run(base({ type: 'chart', groupBy: 'n', agg: 'count', hidden: ['note'] }))
    expect(out.columns.map((c) => c.id)).toEqual(['n'])
    expect(text).not.toContain('陈可')
  })
  it('隐藏的分组:组里的行和组名都不发', () => {
    const { db: out, text } = run(base({ groupBy: 'slot', groupHidden: ['value:"下午"', 'value:"SECRET_OPTION"'], groupOrder: ['value:"SECRET_OPTION"', 'value:"上午"'] }))
    expect(out.rows.map((r) => r.id)).toEqual(['a'])
    expect(text).not.toMatch(SECRET); expect(text).not.toContain('下午')
  })
  it('层级树留着上级关系,指向没露面的行时去掉', () => {
    const db = base({ treeCol: 'up', hidden: ['note', 'slot'] })
    db.columns.push({ id: 'up', name: '上级', type: 'rowlink', refDb: '活动/报名.db' })
    db.rows[0].cells.up = 'c'; db.rows[1].cells.up = 'a'
    const { db: out, text } = run(db)
    expect(out.rows.map((r) => r.cells.up)).toEqual([undefined, 'a'])
    expect(out.views![0].treeCol).toBe('up'); expect(text).not.toMatch(SECRET)
  })
  it('按插件列筛选或藏分组:算不准,不能发布', () => {
    const plug = base({ filters: [{ colId: 'plug', op: 'gt', value: 3 }] })
    expect(projectView(plug, plug.views![0], 'x.db').ok).toBe(false)
    const grouped = base({ groupBy: 'plug', groupHidden: ['value:5'] })
    expect(projectView(grouped, grouped.views![0], 'x.db').ok).toBe(false)
  })
  it('没用到的选项名不发,留下的选项颜色不变', () => {
    const db = base({ filters: [{ colId: 'slot', op: 'eq', value: '下午' }] })
    const slot = run(db).db.columns.find((c) => c.id === 'slot')!
    expect(slot.options).toEqual(['下午'])
    expect(slot.optionColors).toEqual({ 下午: DEFAULT_OPTION_COLORS[1] })
  })
  it('看板的空泳道照样有名字', () => {
    const db = base({ type: 'kanban', groupBy: 'slot', filters: [{ colId: 'slot', op: 'eq', value: '下午' }] })
    expect(run(db).db.columns.find((c) => c.id === 'slot')!.options).toContain('上午')
  })
  it('手动排过的分组顺序里,筛掉的取值不带', () => {
    const db = base({ groupBy: 'name', groupOrder: ['value:"SECRET_ROW"', 'value:"陈可"'] })
    expect(run(db).db.views![0].groupOrder).toEqual(['value:"陈可"'])
  })
  it('列换过类型留下的旧值:界面上看不到,也不发', () => {
    const db = base({}, {})
    db.rows[0].cells.n = 'SECRET_TEXT'; db.rows[0].cells.slot = ['上午', 'SECRET_SECOND']
    const { text, db: out } = run(db)
    expect(text).not.toMatch(SECRET); expect(out.rows[0].cells.slot).toBe('上午')
  })
  it('viewGuard:藏列、改筛选会变;列宽、键的顺序不影响', () => {
    const a = base({}), g = (d: DbFile) => viewGuard(d, d.views![0])
    expect(g(base({ widths: { name: 90 } }))).toBe(g(a))
    expect(g(base({ hidden: ['note', 'n'] }))).not.toBe(g(a))
    expect(g(base({ filters: [] }))).not.toBe(g(a))
    expect(g((parseDb(serializeDb(a)) as { data: DbFile }).data)).toBe(g(a))
  })
  it('按隐藏列折叠:折叠配置不带', () => {
    expect(run(base({ fold: { by: ['note'] }, hidden: ['note', 'slot'] })).db.views![0].fold).toBeUndefined()
    expect(run(base({ fold: { by: ['name'] }, hidden: ['note', 'slot'] })).db.views![0].fold).toEqual({ by: ['name'] })
  })
  it('嵌入的视图段对不上 = 没有', () => {
    const db = base({})
    expect(embeddedView(db, null)?.id).toBe('v')
    expect(embeddedView(db, '全部')?.id).toBe('v')
    expect(embeddedView(db, '删掉的')).toBeNull()
  })
})

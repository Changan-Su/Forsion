/** What amadeus_create_table and amadeus_change_table write, read by the app: the schema strips keys it does not know, so nothing may be missing afterwards. */
import { describe, expect, it } from 'vitest'
import { dbFileSchema, parseDb, serializeDb } from '@amadeus-shared/db/schema'
import { designTable, sameTable } from '../../../../../../tangu-agent/src/services/tableDesign'
import { planSetup, type SetupContext } from '../../../../../../tangu-agent/src/services/tableSetup'

let n = 0
const make = () => designTable({
  name: '活动报名问卷',
  columns: [
    { name: '称呼', type: 'text' }, { name: '场次', type: 'select', options: ['读书会', '其他'] }, { name: '人数', type: 'number' }, { name: '日期', type: 'date' }, { name: '到', type: 'date' },
    { name: '同意', type: 'checkbox' }, { name: '兴趣', type: 'multiselect', options: ['书', '影'] }, { name: '主页', type: 'url' }, { name: '书目', type: 'link', links_to: '书.db', multiple: true },
    { name: '编号', type: 'autonumber' }, { name: '创建', type: 'created' }, { name: '修改', type: 'updated' },
  ],
  views: [
    { type: 'table', group_by: '场次', filters: [{ column: '人数', op: 'between', value: [1, 9] }], match: 'or', sort: [{ column: '人数', dir: 'desc' }], hidden: ['主页'] },
    { type: 'list' }, { type: 'board', group_by: '场次' }, { type: 'calendar', date_column: '日期' }, { type: 'gallery' }, { type: 'gantt', date_column: '日期', end_column: '到' }, { type: 'chart', group_by: '场次', sum: '人数' },
    { type: 'form', form: { title: '报名', intro: '周五前', submit_text: '交', questions: [{ column: '称呼', required: true }, { column: '场次', label: '哪一场？', ask_more: [{ option: '其他', column: '其他活动' }] }, { column: '人数', show_if: { column: '场次', any_of: ['读书会'] } }] } },
  ],
}, { newId: () => `id${++n}`, tableId: 'tbl', locale: 'zh', linked: new Map([['书.db', { rel: '书.db', db: { version: 2, name: '书', columns: [], rows: [] } }]]) })

describe('a table made by the agent', () => {
  it('keeps every key through the schema, and counts as untouched after the app saved it', () => {
    const db = make()
    expect(dbFileSchema.parse(db)).toEqual(db)
    const read = parseDb(`${JSON.stringify(db, null, 2)}\n`)
    expect(read.ok).toBe(true)
    if (read.ok) expect(sameTable(JSON.parse(serializeDb(read.data)), JSON.parse(JSON.stringify(db)))).toBe(true)
  })
})

describe('a table changed by the agent', () => {
  it('keeps every key through the schema', () => {
    const none = { get: () => ({ state: 'none' as const }) } as unknown as SetupContext['facts']['publish']
    const { db, lines } = planSetup(make(), [
      { op: 'add_column', name: '备注', type: 'select', options: ['素', '荤'], after: '称呼' }, { op: 'set_question', column: '备注', label: '忌口？', required: true, after: '称呼' },
      { op: 'edit_column', column: '人数', name: '几位', precision: 0, unit_suffix: ' 人' }, { op: 'edit_column', column: '几位', type: 'text' }, { op: 'delete_column', column: '主页' },
      { op: 'edit_options', column: '场次', rename: { 读书会: '共读' }, add: ['散步'], order: ['散步', '共读', '其他'] }, { op: 'move_column', column: '编号', after: '称呼' },
      { op: 'add_view', type: 'gantt', name: '排期', date_column: '日期', end_column: '到' }, { op: 'edit_form', title: '活动', intro: null, submit_text: '好' },
      { op: 'set_question', column: '几位', show_if: null }, { op: 'set_question', column: '场次', ask_more: [] }, { op: 'remove_question', column: '称呼' },
    ], { newId: (k) => `new${k}`, locale: 'zh', linked: new Map(), links: new Map(), self: '活动报名问卷.db', facts: { publish: none, uses: { get: () => ({ uses: [], complete: true }) } as unknown as SetupContext['facts']['uses'] } })
    expect(lines).toHaveLength(14)
    expect(dbFileSchema.parse(db)).toEqual(JSON.parse(JSON.stringify(db)))
    const read = parseDb(`${JSON.stringify(db, null, 2)}\n`)
    expect(read.ok && sameTable(JSON.parse(serializeDb(read.data)), JSON.parse(JSON.stringify(db)))).toBe(true)
  })
})

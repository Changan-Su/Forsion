/** What amadeus_create_table writes, read by the app: the schema strips keys it does not know, so nothing may be missing afterwards. */
import { describe, expect, it } from 'vitest'
import { dbFileSchema, parseDb, serializeDb } from '@amadeus-shared/db/schema'
import { designTable, sameTable } from '../../../../../../tangu-agent/src/services/tableDesign'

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

import { describe, expect, it } from 'vitest'
import { optionNow } from './formEdits'
import { mergeResponses } from './formView'
import { removeOption, renameOption } from './options'
import type { CellValue, DbFile } from './schema'

const NAMES = { time: '提交时间', submitter: '提交人' }
const table = (): DbFile => ({
  version: 2, name: '反馈',
  columns: [
    { id: 'name', name: '姓名', type: 'text' }, { id: 'from', name: '来源', type: 'select', options: ['朋友', '网上', '其他'] },
    { id: 'feat', name: '功能', type: 'multiselect', options: ['笔记', '日历', '画布'] }, { id: 'age', name: '年龄', type: 'number' }, { id: 'ok', name: '同意', type: 'checkbox' },
  ],
  rows: [{ id: 'mine', cells: { name: '主人的行' } }],
  views: [{ id: 'f', name: '问卷', type: 'form', form: { fields: ['name', 'from', 'feat', 'age', 'ok'], fills: {}, when: {} } }],
})
const col = (d: DbFile, id: string) => d.columns.find((c) => c.id === id)!
/** 把一份答案并进表,回那一行。 */
const merge = (d: DbFile, cells: Record<string, CellValue>): DbFile =>
  mergeResponses(d, [{ id: 'a', token: 't', viewId: 'f', seq: 1, cells, submittedAt: '2026-12-27T00:00:00Z' }], NAMES)
const row = (d: DbFile) => d.rows.find((r) => r.id === 'fr_a')?.cells

describe('选项现在叫什么', () => {
  it('和并表时换名字的口径一样:改名、改两次、并成一项、旧名字又加回来、删掉', () => {
    const once = renameOption(table(), 'from', '朋友', '熟人')
    const cases = [
      table(), once, renameOption(once, 'from', '熟人', '亲友'), renameOption(table(), 'feat', '笔记', '日历'), removeOption(table(), 'from', '朋友'),
      { ...once, columns: once.columns.map((c) => (c.id === 'from' ? { ...c, options: [...c.options!, '朋友'] } : c)) },
    ]
    for (const d of cases) {
      const cells = { name: '朋友', from: '朋友', feat: ['笔记', '日历'] }
      const { name, from, feat } = row(merge(d, cells))!
      expect({ name: optionNow(col(d, 'name'), cells.name), from: optionNow(col(d, 'from'), cells.from), feat: optionNow(col(d, 'feat'), cells.feat) }).toEqual({ name, from, feat })
    }
    expect(optionNow(col(cases[2], 'from'), '朋友')).toBe('亲友')
  })
})

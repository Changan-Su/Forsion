import { describe, expect, it } from 'vitest'
import lookup from 'pinyinlite/index_full.js'
import { defaultSlashCategory } from './slashNavigation'
import { rankSlashItems } from './slashSearch'

const sheets = { label: 'Better Sheets', hint: '', kw: 'xlsx excel 表格 工作簿 better sheets', category: 'plugin' as const }
const drawing = { category: 'basic' as const, label: '画板', hint: 'Excalidraw', kw: 'drawing draw excalidraw 画板 huaban 手绘 白板 bb whiteboard 草图 sketch 流程图' }
const table = { category: 'basic' as const, label: '表格', hint: '⊞', kw: 'table 表格 biaoge grid 网格' }
const background = { category: 'basic' as const, label: '蓝色背景', hint: '', kw: 'bluebackground blue-background 蓝色背景' }
const card = { category: 'basic' as const, label: '卡片', hint: 'Canvas', kw: 'card canvas 画布' }
const columns = { category: 'basic' as const, label: '分栏', hint: '⫿', kw: 'column split 分栏 分列 fenlan 并排' }
const items = [sheets, background, card, columns, drawing, table]
const search = (q: string) => rankSlashItems(items, q, lookup)

describe('slash command search', () => {
  it('prefers visible Excalidraw over the hidden excel prefix across categories', () => {
    for (const query of ['ex', 'exc', 'EXCA', 'excal', 'excal..', 'excalidraw']) {
      const matches = search(query)
      expect(matches[0]).toBe(drawing)
      expect(defaultSlashCategory(matches, query)).toBe('basic')
    }
    expect(search('exc')).toContain(sheets)
    for (const query of ['exce', 'excel', 'xlsx', 'better sheets']) {
      expect(search(query)[0]).toBe(sheets)
      expect(defaultSlashCategory(search(query), query)).toBe('plugin')
    }
  })

  it('matches Chinese aliases, initials and unfinished syllables before loose subsequences', () => {
    for (const query of ['白板', 'baiban', 'BB', 'baib', '白ban', 'shouhui', 'liuchengtu', 'lct', 'hb']) {
      expect(search(query)[0]).toBe(drawing)
    }
    expect(search('bb')).toContain(columns)
    expect(search('bb')).toContain(background)
    expect(search('表格')[0]).toBe(table)
    expect(search('gongzuobu')[0]).toBe(sheets)
    expect(search('bg')[0]).toBe(table)
    expect(search('bg').filter((item) => item === table)).toHaveLength(1)
  })

  it('uses current labels, including plugin text without manually supplied spellings', () => {
    const plugin = { ...sheets, label: '项目周报', kw: '' }
    const list = [plugin, { ...table, label: '无序列表', kw: 'list' }]
    expect(rankSlashItems(list, 'xmzb', lookup)).toEqual([plugin])
    expect(rankSlashItems(list, 'wuxuliebiao', lookup)).toEqual([list[1]])
    expect(rankSlashItems(list, 'xmzb')).toEqual([])
  })

  it('retains English prefixes, fuzzy matches and explicit spellings without the dictionary', () => {
    const text = { label: '文本', hint: '', kw: 'text paragraph 正文' }
    expect(rankSlashItems([text], 'txt')).toEqual([text])
    expect(rankSlashItems(items, 'exc')[0]).toBe(drawing)
    expect(rankSlashItems(items, 'bb')[0]).toBe(drawing)
    expect(rankSlashItems(items, 'huaban')[0]).toBe(drawing)
    expect(search('')).toEqual(items)
    expect(search('nonesuch')).toEqual([])
  })
})

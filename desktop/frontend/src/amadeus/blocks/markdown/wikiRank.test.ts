import { describe, expect, it } from 'vitest'
import { pickWikiResults, type Cand } from './wikiRank'

const page = (base: string): Cand => ({ path: `${base}.md`, base, file: false })
const file = (base: string): Cand => ({ path: base, base, file: true })

// 用户实报的现场:笔记远多于 8 条,附件/数据库排在候选池尾部。
const MANY_PAGES = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'].map(page)
const FILES = [file('打卡.db'), file('风景.png'), file('手册.pdf')]

describe('pickWikiResults', () => {
  it('空查询也给文件留名额(否则附件/数据库永远被页面挤掉)', () => {
    const out = pickWikiResults([...MANY_PAGES, ...FILES], '')
    expect(out).toHaveLength(8)
    expect(out.filter((c) => c.file)).toHaveLength(2)
    expect(out.filter((c) => !c.file)).toHaveLength(6) // 名额从队尾挤,页面仍占多数
  })

  it('名额是保底不是配额:文件本来就排得进去时不额外占位', () => {
    const out = pickWikiResults([...MANY_PAGES, ...FILES], '打卡')
    expect(out[0].base).toBe('打卡.db')
    expect(out.filter((c) => c.file)).toHaveLength(1) // 只有一个文件匹配,不硬凑两条
  })

  it('没有文件候选时行为与从前一致', () => {
    const out = pickWikiResults(MANY_PAGES, '')
    expect(out.map((c) => c.base)).toEqual(['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'])
  })

  it('文件少于名额时有多少给多少', () => {
    const out = pickWikiResults([...MANY_PAGES, file('唯一.png')], '')
    expect(out.filter((c) => c.file).map((c) => c.base)).toEqual(['唯一.png'])
    expect(out).toHaveLength(8)
  })

  it('不匹配的候选照旧被过滤掉', () => {
    expect(pickWikiResults([...MANY_PAGES, ...FILES], 'zzz')).toEqual([])
  })

  it('别名候选(L-13):空查询不列;有查询时按别名命中', () => {
    const alias: Cand = { path: 'Alpha.md', base: '甲方', file: false, alias: '甲方' }
    const pages = [page('Alpha'), page('Beta')]
    expect(pickWikiResults([...pages, alias], '').map((c) => c.base)).toEqual(['Alpha', 'Beta'])
    expect(pickWikiResults([...pages, alias], '甲方')[0]).toBe(alias)
  })

  it('还没建的笔记(12-04):空查询不列;有查询时排在真笔记后面,整名一致才放最前', () => {
    const ghost: Cand = { path: 'Forsion', base: 'Forsion', file: false, ghost: true }
    const pages = [page('Forsaken'), page('Beta')]
    expect(pickWikiResults([...pages, ghost], '').map((c) => c.base)).toEqual(['Forsaken', 'Beta'])
    expect(pickWikiResults([...pages, ghost], 'fors').map((c) => c.base)).toEqual(['Forsaken', 'Forsion'])
    expect(pickWikiResults([...pages, ghost], 'forsion')[0]).toBe(ghost)
  })

  it('整名一致的还没建的笔记,让给同名的别名:回车插 [[Project|Atlas]] 而不是断链', () => {
    const ghost: Cand = { path: 'Atlas', base: 'Atlas', file: false, ghost: true }
    const alias: Cand = { path: 'Project.md', base: 'Atlas', file: false, alias: 'Atlas' }
    const got = pickWikiResults([page('Project'), alias, ghost], 'atlas')
    expect(got[0]).toBe(alias)
    expect(got).toContain(ghost)
  })
})

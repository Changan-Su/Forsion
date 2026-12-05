/** 全库「还没建的笔记」双链名(linkIndex.unresolvedLinkNames;`[[` 补全的「未创建」候选,Obsidian 同款)。
 *  口径要与 resolvePageName 一致:这里判「解析不到」的,点下去也必定解析不到;反之亦然。 */
import { describe, expect, it } from 'vitest'
import { unresolvedLinkNames } from './linkIndex'
import { resolvePageName } from './links'

const pages = ['甲笔记.md', '资料/乙笔记.md', 'Inbox/Daily.md']
const entry = (path: string, links: string[]) => ({ path, links })

describe('unresolvedLinkNames', () => {
  it('列出没有对应笔记的名字;解析得到的(含不同目录的同名、大小写不同)不列', () => {
    const out = unresolvedLinkNames([
      entry('甲笔记.md', ['乙笔记', 'Forsion', 'daily', '资料/乙笔记']),
      entry('资料/乙笔记.md', ['甲笔记', 'forsion', '新想法']),
    ], pages)
    expect(out.map((x) => x.name)).toEqual(['Forsion', '新想法'])
    expect(out[0]).toEqual({ name: 'Forsion', count: 2, from: ['甲笔记.md', '资料/乙笔记.md'] })
  })

  it('带路径的按整路径比:路径不对就是没建(同名笔记在别处也不算)', () => {
    const out = unresolvedLinkNames([entry('甲笔记.md', ['别处/乙笔记', '/资料/乙笔记', '资料/乙笔记.md'])], pages)
    expect(out.map((x) => x.name)).toEqual(['别处/乙笔记'])
    expect(resolvePageName('别处/乙笔记', pages, '甲笔记.md')).toBeNull()
    expect(resolvePageName('/资料/乙笔记', pages, '甲笔记.md')).toBe('资料/乙笔记.md')
  })

  it('带协议的(外链、应用引用)不算;按被链篇数排,from 最多 3 篇', () => {
    const many = ['a.md', 'b.md', 'c.md', 'd.md'].map((p) => entry(p, ['常用']))
    const out = unresolvedLinkNames([...many, entry('e.md', ['https://x.com/a', 'app://com.apple.Notes', '少用'])], pages)
    expect(out.map((x) => x.name)).toEqual(['常用', '少用'])
    expect(out[0].count).toBe(4)
    expect(out[0].from).toHaveLength(3)
  })

  it('同一个名字解析判据与 resolvePageName 一致(随机抽查)', () => {
    const names = ['甲笔记', '乙笔记', 'DAILY', 'Inbox/Daily', 'inbox/daily.md', '丙', '资料/丙', '']
    const out = new Set(unresolvedLinkNames([entry('x.md', names)], pages).map((x) => x.name.toLowerCase()))
    for (const n of names.filter(Boolean)) expect(out.has(n.toLowerCase()), n).toBe(resolvePageName(n, pages, 'x.md') === null)
  })
})

import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { rewriteDbRefs, type DbRefSnapshot } from './db/rewriteDbRefs'
import { fileRenameTargets } from './fileRenameTargets'
import { resolvePageName } from './links'
import * as noteHref from './noteHref'
import * as pageLookup from './pageLookup'
import { rewriteNoteRefs, type NoteRenamePlan } from './rewriteNoteRefs'

/** pairs + 操作前页面表 → plan(pagesAfter 由映射得出,与主进程 propagateRenames 同一算法)。 */
const plan = (pairs: Record<string, string>, pagesBefore: string[]): NoteRenamePlan => {
  const m = new Map(Object.entries(pairs))
  return {
    pairs: m,
    pagesBefore: [...pagesBefore].sort(),
    pagesAfter: pagesBefore.map((p) => m.get(p) ?? p).sort(),
  }
}

// Keep the linear lookups independent of the snapshot indexes. Both runs use the
// same Markdown parser and replacement rules so the comparison includes every byte.
function withLinearLookups<T>(run: () => T): T {
  const resolve = (name: string, pages: readonly string[], source?: string) =>
    resolvePageName(name, pages as string[], source)
  const page = vi.spyOn(pageLookup, 'resolveSnapshotPage').mockImplementation(resolve)
  const href = vi.spyOn(noteHref, 'noteLinkTarget').mockImplementation((raw, source, input = []) => {
    const pages = Array.isArray(input) ? input : input.snapshot
    let path = raw.trim().replace(/[?#].*$/, '')
    try { path = decodeURIComponent(path) } catch { /* Keep the literal path. */ }
    path = path.replace(/\\/g, '/')
    const exact = (name: string) => {
      const match = resolve(name, pages, source ?? undefined)
      return !name.includes('/') && match && match.toLowerCase() !== name.toLowerCase() ? '/' + name : name
    }
    if (path.startsWith('/')) return exact(path.replace(/^\/+/, ''))
    if (!path.includes('/')) return path
    const parts = source?.split('/').slice(0, -1) ?? []
    for (const part of path.split('/')) {
      if (!part || part === '.') continue
      if (part === '..') parts.pop()
      else parts.push(part)
    }
    const joined = parts.join('/')
    if (path.startsWith('./') || path.startsWith('../')) return exact(joined)
    const key = (p: string) => p.replace(/\.md$/i, '').toLowerCase()
    return pages.some(p => key(p.replace(/\\/g, '/')) === key(joined)) ? joined : path
  })
  try { return run() } finally { href.mockRestore(); page.mockRestore() }
}

function dbPlan(pages: readonly string[]) {
  const snapshot = (name: string): DbRefSnapshot => ({
    pages, files: ['Archive/Board.db', 'Work/' + name], also: [],
    bareEmbeds: new Map([['board.db', 'Archive/Board.db'], [name.toLowerCase(), 'Work/' + name]]),
  })
  return { oldRel: 'Work/Board.db', newRel: 'Work/Log.db', before: snapshot('Board.db'), after: snapshot('Log.db') }
}

it('matches the linear rewrite byte for byte on every page across renames and moves', () => {
  const notes = {
    'Work/Plan A.md': '[[ Plan A.MD#self|here]] ![[#part]] [self](./Plan%20A.md?q=1#top "title")\r\n',
    'Work/Host.md': [
      '[[  pLaN A.md  |label ]] ![[WORK\\Plan A#^id]] [[/work/plan a.MD]] [[missing/Plan A]]',
      '[local](Plan%20A.md) [up](../Work/Plan%20A.md#s) [root](/Plan%20A.md) [ref][id]',
      '', '[id]: <./Plan A.md> "keep"', '',
      '[nested](Sub/Item.md) [space](Sub/Item%20.md) [[Guide.txt]]',
      '[[ BOARD.db#row|table]] [[Work/Board.db]] [[Log.db]]', '![[Board.db|view]]',
      '| Note | Table |', '| --- | --- |', '| [[Plan A\\|alias]] | ![[Board.db\\|view]] |',
      '`[[Plan A]]`', '~~~', '[[Work/Plan A]] [example](Plan%20A.md)', '~~~', '',
    ].join('\r\n'),
    'Archive/Plan A.md': '[[Plan A]] [[Work/Plan A]] [[Board.db]]',
    'work/Plan A.md': '[[Plan A]] [[work/plan a]]',
    'Plan A.md': '[[Plan A]] [root](/Plan%20A.md)',
    'Notes/Host.md': '[[Plan A]] [[Next]] [moved](Work/Plan%20A.md)',
    'Notes/Host.fd/Deep/Plan A.md': '[[Plan A]]',
    'Work/Next.md': '[[Next]] [[Plan A]]',
    'Work/Sub/Item.md': '[[Item]]',
    'Sub/Item .md': '[[Sub/Item ]]',
    'Archive/Log.db.md': '[[Log.db]] ![[Work/Board.db]]',
    'Archive/Read me.txt.md': '[[Read me.txt]]',
  }
  const pages = Object.keys(notes)
  const moves = [
    plan({ 'Work/Plan A.md': 'Notes/Next.md' }, pages),
    plan({ 'Notes/Host.fd/Deep/Plan A.md': 'Notes/Child.md' }, pages),
    plan({ 'Plan A.md': 'Root.md' }, pages),
    plan({ 'Sub/Item .md': 'Sub/Renamed.md' }, pages),
    plan({ 'Work/Host.md': 'Archive/Host.md' }, pages),
  ]
  const file = plan({ 'Work/Guide.txt': 'Work/Read me.txt' }, pages)
  file.fileTarget = fileRenameTargets(['Work/Guide.txt'], path => file.pairs.get(path) ?? path)
  const db = dbPlan(file.pagesBefore)
  for (const p of [...moves, file]) {
    Object.freeze(p.pagesBefore)
    Object.freeze(p.pagesAfter)
  }
  const rewrite = () => Object.entries(notes).map(([src, raw]) => [
    ...moves.map(p => rewriteNoteRefs(raw, src, p.pairs.get(src) ?? src, p)),
    rewriteNoteRefs(raw, src, src, file, true),
    rewriteDbRefs(raw, src, db),
  ])
  const expected = withLinearLookups(rewrite)
  expect(rewrite()).toEqual(expected)
})

it('matches the linear rewrite when generated moves change the order of same-name candidates', () => {
  const path = fc.tuple(
    fc.constantFrom('', 'Work/', 'work/', 'Notes/', 'Work/Host.fd/Sub/'),
    fc.constantFrom('Plan', 'PLAN', 'Plan ', 'Plan A', 'Next'),
    fc.constantFrom('.md', '.MD'),
  ).map(parts => parts.join(''))
  fc.assert(fc.property(fc.uniqueArray(path, { minLength: 3, maxLength: 9 }), ([from, to, ...others]) => {
    const pages = [from, 'Work/Host.md', ...others]
    const p = plan({ [from]: to }, pages)
    const name = from.split('/').pop()!
    const raw = `[[${name}#top|label]] ![[${from}]] [link](<${from}>) [local](<./${name}>)`
    const rewrite = () => pages.map(src => rewriteNoteRefs(raw, src, p.pairs.get(src) ?? src, p))
    const expected = withLinearLookups(rewrite)
    expect(rewrite()).toEqual(expected)
  }), { seed: 4171, numRuns: 32 })
})

it('resolves an implicit Markdown path against the current contents of a mutable page list', () => {
  const pages = ['Work/Host.md', 'Sub/Item.md']
  const target = () => noteHref.noteLinkTarget('Sub/Item.md', 'Work/Host.md', pages)
  expect(target()).toBe('Sub/Item.md')
  pages.push('Work/Sub/Item.md')
  expect(target()).toBe('Work/Sub/Item.md')
  pages[2] = 'Work/Sub/Item .md'
  expect(target()).toBe('Sub/Item.md')
  expect(noteHref.noteLinkTarget('Sub/Item%20.md', 'Work/Host.md', pages)).toBe('Work/Sub/Item .md')
})

it('rechecks root Markdown paths when same-name pages change order in place', () => {
  const pages = ['Item.md', 'Notes/Item.md', 'Work/Host.md']
  const target = () => noteHref.noteLinkTarget('/Item.md', 'Work/Host.md', pages)
  expect(target()).toBe('Item.md')
  pages.reverse()
  expect(target()).toBe('/Item.md')
})

it('keeps lookup counts fixed and never rescans a warmed page snapshot as the vault grows', () => {
  const lookup = vi.spyOn(pageLookup, 'resolveSnapshotPage')
  const count = (extra: number) => {
    let reads = 0
    const track = (pages: readonly string[]) => new Proxy(pages, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++
        return Reflect.get(target, key, receiver)
      },
    })
    const p = plan({ 'Work/Old.md': 'Notes/New.md' }, [
      'Work/Old.md', 'Work/Host.md', ...Array.from({ length: extra }, (_, i) => 'Archive/Note' + i + '.md'),
    ])
    p.pagesBefore = track(p.pagesBefore)
    p.pagesAfter = track(p.pagesAfter)
    p.fileTarget = fileRenameTargets(['Work/Guide.txt'], () => 'Work/Read.txt')
    const db = dbPlan(p.pagesBefore)
    const rewrite = () => [
      rewriteNoteRefs('[[Old]] [[Work/Old]] [[Guide.txt]] ![[Missing]] [a](./Old.md) [b](Work/Old.md)', 'Work/Host.md', 'Work/Host.md', p),
      rewriteDbRefs('[[Board.db]]', 'Work/Host.md', db),
    ]
    const first = rewrite()
    expect(first[0]).toContain('[[New]] [[Notes/New]] [[Read.txt]]')
    expect(first[1]).toBe('[[Log.db]]')
    const buildReads = reads
    reads = 0
    lookup.mockClear()
    expect(rewrite()).toEqual(first)
    return { lookups: lookup.mock.calls.length, reads, buildReads, pages: p.pagesBefore.length + p.pagesAfter.length }
  }
  try {
    const small = count(0)
    const large = count(1000)
    expect(large.reads).toBe(small.reads)
    expect(small.reads).toBe(0)
    expect(large.lookups).toBe(small.lookups)
    expect(small.lookups).toBeGreaterThan(0)
    // Each snapshot can be indexed once by name, by path and by untrimmed Markdown path.
    expect(large.buildReads).toBeLessThanOrEqual(3 * large.pages)
  } finally { lookup.mockRestore() }
})

it('updates Markdown destinations, preserves labels, titles and anchors, and ignores code, images and web links', () => {
  const p = plan({ 'sub/Old.md': 'sub/New name.md' }, ['sub/Old.md', 'Old.md', 'sub/Host.md'])
  const input = '[shown](Old.md?q=1#section "a title")\n\n[id]: <./Old.md> "title"\n\n' +
    '[root](/Old.md) [web](https://example.org/Old.md) ![image](Old.md) `[example](Old.md)`\n\n~~~\n[code](Old.md)\n~~~'
  expect(rewriteNoteRefs('[x](Old.md&#35;part)', 'sub/Host.md', 'sub/Host.md', p)).toBe('[x](New%20name.md&#35;part)')
  const out = rewriteNoteRefs(input, 'sub/Host.md', 'sub/Host.md', p)
  expect(out).toBe(input.replace('(Old.md?q=', '(New%20name.md?q=').replace('<./Old.md>', '<./New%20name.md>'))
})

it('preserves a relative Markdown target when the referring note moves', () => {
  const p = plan({ 'A/Host.md': 'B/Host.md' }, ['A/Host.md', 'A/Old.md', 'B/Old.md'])
  expect(rewriteNoteRefs('[x](./Old.md)', 'A/Host.md', 'B/Host.md', p)).toBe('[x](../A/Old.md)')
})

describe('rewriteNoteRefs — 改名', () => {
  const P = plan({ 'Foo.md': 'Bar.md' }, ['Foo.md', 'Other.md', 'S.md'])

  it('裸名/别名/锚点/嵌入全部跟随,别的引用不动', () => {
    expect(rewriteNoteRefs('见 [[Foo]] 与 [[Other]]', 'S.md', 'S.md', P)).toBe('见 [[Bar]] 与 [[Other]]')
    expect(rewriteNoteRefs('[[Foo|展示名]]', 'S.md', 'S.md', P)).toBe('[[Bar|展示名]]')
    expect(rewriteNoteRefs('[[Foo#标题]]', 'S.md', 'S.md', P)).toBe('[[Bar#标题]]')
    expect(rewriteNoteRefs('![[Foo#abc123]]', 'S.md', 'S.md', P)).toBe('![[Bar#abc123]]')
    expect(rewriteNoteRefs('![[Foo]]', 'S.md', 'S.md', P)).toBe('![[Bar]]')
  })

  it('表格里的别名 `\\|`(L-09):跟随改名,尾巴 `\\|别名` 原样(不拆单元格)', () => {
    expect(rewriteNoteRefs('| [[Foo\\|展示名]] | x |', 'S.md', 'S.md', P)).toBe('| [[Bar\\|展示名]] | x |')
    expect(rewriteNoteRefs('| [[Foo#标题\\|展示名]] |', 'S.md', 'S.md', P)).toBe('| [[Bar#标题\\|展示名]] |')
  })

  it('断链/文件引用/本页锚不接手', () => {
    const src = '[[不存在]] ![[img.png|200]] [[#本页锚]] ![[#blockid]]'
    expect(rewriteNoteRefs(src, 'S.md', 'S.md', P)).toBe(src)
  })

  it('围栏代码块里的 [[Foo]] 不动,块外照改', () => {
    const src = '[[Foo]]\n```\n[[Foo]]\n```\n[[Foo]]'
    expect(rewriteNoteRefs(src, 'S.md', 'S.md', P)).toBe('[[Bar]]\n```\n[[Foo]]\n```\n[[Bar]]')
  })

  it('四反引号块里的三反引号行不当闭栏(闭栏须 ≥ 开栏长度)', () => {
    const src = '````md\n```\n[[Foo]]\n```\n````\n[[Foo]]'
    expect(rewriteNoteRefs(src, 'S.md', 'S.md', P)).toBe('````md\n```\n[[Foo]]\n```\n````\n[[Bar]]')
  })

  it('被改名页自己的自链接也跟随(srcBefore=旧路径,srcAfter=新路径)', () => {
    expect(rewriteNoteRefs('自引 [[Foo]]', 'Foo.md', 'Bar.md', P)).toBe('自引 [[Bar]]')
  })

  it('大小写不同的写法按解析命中', () => {
    expect(rewriteNoteRefs('[[foo]]', 'S.md', 'S.md', P)).toBe('[[Bar]]')
  })
})

describe('rewriteNoteRefs — 移动', () => {
  it('裸名跨移动自愈 → 不动;路径限定 → 跟到新路径', () => {
    const P = plan({ 'a/Foo.md': 'b/Foo.md' }, ['a/Foo.md', 'S.md'])
    expect(rewriteNoteRefs('[[Foo]]', 'S.md', 'S.md', P)).toBe('[[Foo]]')
    expect(rewriteNoteRefs('[[a/Foo]]', 'S.md', 'S.md', P)).toBe('[[b/Foo]]')
    expect(rewriteNoteRefs('![[a/Foo#x]]', 'S.md', 'S.md', P)).toBe('![[b/Foo#x]]')
  })

  it('移动后裸名会解析到别人 → 补路径限定', () => {
    // dir/S 的 [[Foo]] 原指同文件夹 dir/Foo;Foo 移走后裸名会落到排序靠前的 aaa/Foo → 必须限定
    const P = plan({ 'dir/Foo.md': 'zzz/Foo.md' }, ['aaa/Foo.md', 'dir/Foo.md', 'dir/S.md'])
    expect(rewriteNoteRefs('[[Foo]]', 'dir/S.md', 'dir/S.md', P)).toBe('[[zzz/Foo]]')
  })

  it('遮蔽防护:同名文件移进我的文件夹抢走裸名 → 原链接补路径限定', () => {
    // dir/S 的 [[Foo]] 原指 aaa/Foo(全库并列排序第一);另一个 other/Foo 移进 dir/ 后
    // 「同文件夹优先」会抢走这条裸名链接 → 必须补路径限定才仍指向 aaa/Foo
    const P = plan({ 'other/Foo.md': 'dir/Foo.md' }, ['aaa/Foo.md', 'dir/S.md', 'other/Foo.md'])
    expect(rewriteNoteRefs('[[Foo]]', 'dir/S.md', 'dir/S.md', P)).toBe('[[aaa/Foo]]')
  })

  it('源页自己被移动(文件夹操作):裸名同伴链接跟着走 → 不动;指向老位置的路径限定跟随', () => {
    const P = plan({ 'a/S.md': 'b/S.md', 'a/Peer.md': 'b/Peer.md' }, ['a/S.md', 'a/Peer.md', 'x.md'])
    expect(rewriteNoteRefs('[[Peer]]', 'a/S.md', 'b/S.md', P)).toBe('[[Peer]]')
    expect(rewriteNoteRefs('[[a/Peer]]', 'a/S.md', 'b/S.md', P)).toBe('[[b/Peer]]')
  })

  it('.fd 级联(renameFolder 第二遍):宿主页对子页的裸名链接自愈 → 不动', () => {
    // Foo→Bar 改名后第二遍级联 Foo.fd→Bar.fd;Bar.md 里的 [[X]] 全程无需改写
    const P = plan({ 'Foo.fd/X.md': 'Bar.fd/X.md' }, ['Bar.md', 'Foo.fd/X.md', 'S.md'])
    expect(rewriteNoteRefs('[[X]]', 'Bar.md', 'Bar.md', P)).toBe('[[X]]')
    // 第三方页的路径限定链接则必须跟随
    expect(rewriteNoteRefs('[[Foo.fd/X]]', 'S.md', 'S.md', P)).toBe('[[Bar.fd/X]]')
  })
})

// 09-18:围栏判断换成 links.ts 的配对版(mapOutsideFences)。旧判断已认「同字符 + 不短于开栏」,但不认
// 列表前缀、也把带信息串的 ```js 当收尾 —— 列表里的代码块之后,整篇的 [[链接]] 改名都不跟。
describe('rewriteNoteRefs — 围栏配对(09-18)', () => {
  const P = plan({ 'Foo.md': 'Bar.md' }, ['Foo.md', 'S.md'])
  it('列表项首个子块是代码块(`* ```js` + 缩进收尾):块内不动,块后照改', () => {
    const src = ['* ```js', '  [[Foo]]', '  ```', '见 [[Foo]]'].join('\n')
    expect(rewriteNoteRefs(src, 'S.md', 'S.md', P)).toBe(['* ```js', '  [[Foo]]', '  ```', '见 [[Bar]]'].join('\n'))
  })
  it('块里一行 ```js 不是收尾', () => {
    const src = ['```', '```js', '[[Foo]]', '```', '见 [[Foo]]'].join('\n')
    expect(rewriteNoteRefs(src, 'S.md', 'S.md', P)).toBe(['```', '```js', '[[Foo]]', '```', '见 [[Bar]]'].join('\n'))
  })
})

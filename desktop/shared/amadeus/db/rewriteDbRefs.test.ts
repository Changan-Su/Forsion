import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { dbRenameBareNames, resolveDbRef, rewriteDbRefs, type DbRefSnapshot, type DbRenamePlan } from './rewriteDbRefs'

/** 快照:裸名嵌入的去向按给定顺序取第一个同名文件(模拟主进程 findByBasename 的遍历序)。 */
const snap = (files: string[], order: string[] = files, pages: string[] = [], also: string[] = []): DbRefSnapshot => {
  const bareEmbeds = new Map<string, string | null>()
  for (const f of files) {
    const k = f.slice(f.lastIndexOf('/') + 1).toLowerCase()
    if (!bareEmbeds.has(k)) bareEmbeds.set(k, order.find((o) => o.slice(o.lastIndexOf('/') + 1).toLowerCase() === k) ?? null)
  }
  return { files, pages, bareEmbeds, also }
}
/** 一次同目录改名:after 的文件表 = before 里把旧路径换成新路径。order = 遍历序(缺省 = 文件表顺序)。 */
const plan = (oldRel: string, newRel: string, files: string[], order?: string[], pages: string[] = []): DbRenamePlan => {
  const swap = (l: string[]): string[] => l.map((f) => (f === oldRel ? newRel : f))
  const p: DbRenamePlan = {
    oldRel, newRel, before: snap(files, order, pages, [oldRel]), after: snap(swap(files), order && swap(order), pages, [newRel]),
  }
  // 改名后才出现的新名字也要有一份去向(快照只问 dbRenameBareNames 给的那几个)
  for (const n of dbRenameBareNames(oldRel, newRel)) {
    for (const s of [p.before, p.after]) {
      const m = s.bareEmbeds as Map<string, string | null>
      if (!m.has(n.toLowerCase())) m.set(n.toLowerCase(), null)
    }
  }
  return p
}

describe('rewriteDbRefs:原有行为', () => {
  const root = plan('a.db', 'b.db', ['a.db'])
  it('裸 basename 命中并保留 ! 前缀', () => {
    expect(rewriteDbRefs('前 ![[a.db]] 后', 'p.md', root)).toBe('前 ![[b.db]] 后')
    expect(rewriteDbRefs('[[a.db]]', 'p.md', root)).toBe('[[b.db]]')
  })

  it('保留 |alias', () => {
    expect(rewriteDbRefs('![[a.db|我的表]]', 'p.md', root)).toBe('![[b.db|我的表]]')
  })

  const sub = plan('notes/sub/a.db', 'notes/sub/b.db', ['notes/sub/a.db'])
  it('路径型嵌入按页目录相对解析命中,只换最后一段', () => {
    expect(rewriteDbRefs('![[sub/a.db]]', 'notes/p.md', sub)).toBe('![[sub/b.db]]')
  })

  it('路径型 ref 按 vault 根解析也命中(根兜底语义)', () => {
    expect(rewriteDbRefs('![[notes/sub/a.db]]', 'notes/p.md', sub)).toBe('![[notes/sub/b.db]]')
    expect(rewriteDbRefs('[[notes/sub/a.db]]', 'notes/p.md', sub)).toBe('[[notes/sub/b.db]]')
  })

  it('不命中不动:别的 basename / 非 .db / 不同路径', () => {
    const src = '![[c.db]] [[a.md]] ![[other/a.db]] 普通文字 [[a]]'
    expect(rewriteDbRefs(src, 'notes/p.md', sub)).toBe(src)
  })

  it('同页多处引用全部重写', () => {
    expect(rewriteDbRefs('![[a.db]]\n[[a.db|x]]', 'p.md', root)).toBe('![[b.db]]\n[[b.db|x]]')
  })
})

describe('rewriteDbRefs:只改确实指向被改名那份的(12-05)', () => {
  const files = ['A/Budget.db', 'B/Budget.db']

  it('同名两夹:双链按同目录优先,另一夹的不动', () => {
    const p = plan('B/Budget.db', 'B/Report.db', files)
    expect(rewriteDbRefs('[[Budget.db]] [[budget.db|小写]]', 'B/N.md', p)).toBe('[[Report.db]] [[Report.db|小写]]')
    expect(rewriteDbRefs('[[Budget.db]] [[BUDGET.db]]', 'A/N.md', p)).toBe('[[Budget.db]] [[BUDGET.db]]')
    // 第三个文件夹:裸名落在字典序首个(A),不动;带路径的按路径
    expect(rewriteDbRefs('[[Budget.db]] [[B/Budget.db]] [[A/Budget.db]]', 'C/N.md', p)).toBe('[[Budget.db]] [[B/Report.db]] [[A/Budget.db]]')
  })

  it('裸名嵌入按调用方给的实际去向判,与源笔记目录无关', () => {
    // 遍历序 A 在前:B 里的 ![[Budget.db]] 读到的是 A 那份 → 改 B 那份时不动
    const p = plan('B/Budget.db', 'B/Report.db', files, ['A/Budget.db', 'B/Budget.db'])
    expect(rewriteDbRefs('![[Budget.db]]', 'B/N.md', p)).toBe('![[Budget.db]]')
    // 遍历序 B 在前:A 里的也读 B 那份 → 跟着改
    const q = plan('B/Budget.db', 'B/Report.db', files, ['B/Budget.db', 'A/Budget.db'])
    expect(rewriteDbRefs('![[Budget.db|视图]]', 'A/N.md', q)).toBe('![[Report.db|视图]]')
  })

  it('独占一段 / 一软行 / 一个表格格的 ![[x.db]] 是嵌入;混在文字里的渲染成链接,按双链判', () => {
    const p = plan('B/Budget.db', 'B/Report.db', files, ['A/Budget.db', 'B/Budget.db']) // 裸名嵌入读 A 那份
    const embeds = '- [ ] ![[Budget.db]]\n> ![[Budget.db]]\n**![[Budget.db]]**\n| ![[Budget.db\\|视图]] | x |'
    expect(rewriteDbRefs(embeds, 'B/N.md', p)).toBe(embeds)
    expect(rewriteDbRefs('见 ![[Budget.db]] 行内', 'B/N.md', p)).toBe('见 ![[Report.db]] 行内')
    expect(rewriteDbRefs('| a | x ![[Budget.db\\|视图]] |', 'B/N.md', p)).toBe('| a | x ![[Report.db\\|视图]] |')
  })

  it('新名与别处同名:裸名写回会落到别处 → 写全路径', () => {
    const p = plan('B/Budget.db', 'B/Report.db', ['A/Report.db', 'B/Budget.db'])
    expect(rewriteDbRefs('[[Budget.db]]', 'C/N.md', p)).toBe('[[B/Report.db]]')
    expect(rewriteDbRefs('[[Budget.db]]', 'B/N.md', p)).toBe('[[Report.db]]')
  })

  it('遮蔽:新名字抢走了别人原本的裸链接 → 钉成全路径;同目录的不受影响', () => {
    const p = plan('B/Budget.db', 'B/Report.db', ['A/Report.db', 'B/Budget.db'])
    expect(rewriteDbRefs('[[Report.db|别名]]', 'B/Other.md', p)).toBe('[[A/Report.db|别名]]')
    expect(rewriteDbRefs('[[Report.db]]', 'A/N.md', p)).toBe('[[Report.db]]')
  })

  it('表格里的 \\| 尾巴原样接回', () => {
    const p = plan('a.db', 'b.db', ['a.db'])
    expect(rewriteDbRefs('| ![[a.db\\|视图]] |', 'p.md', p)).toBe('| ![[b.db\\|视图]] |')
  })

  it('围栏代码块里的不改', () => {
    const p = plan('a.db', 'b.db', ['a.db'])
    expect(rewriteDbRefs('[[a.db]]\n```\n[[a.db]]\n```\n', 'p.md', p)).toBe('[[b.db]]\n```\n[[a.db]]\n```\n')
  })

  it('断链保持断(改名前就指不到的不接手)', () => {
    const p = plan('B/Budget.db', 'B/Report.db', ['B/Budget.db'])
    expect(rewriteDbRefs('[[A/Budget.db]] ![[x/Budget.db]]', 'C/N.md', p)).toBe('[[A/Budget.db]] ![[x/Budget.db]]')
  })

  it('库根文件被同名裸名遮蔽:嵌入写页相对路径钉住;双链没有库根写法,照旧换成新名', () => {
    const p = plan('Budget.db', 'Report.db', ['A/Report.db', 'Budget.db']) // 遍历序 A 在前
    expect(rewriteDbRefs('![[Budget.db]]', 'N.md', p)).toBe('![[./Report.db]]')
    expect(rewriteDbRefs('- ![[Budget.db|v]]', 'S/N.md', p)).toBe('- ![[../Report.db|v]]')
    expect(rewriteDbRefs('[[Budget.db]]', 'C/N.md', p)).toBe('[[Report.db]]')
  })

  it('同名笔记优先:`x.db.md` 这篇笔记存在时 [[x.db]] 是笔记链接,不碰', () => {
    const p = plan('B/Budget.db', 'B/Report.db', ['A/Report.db', 'B/Budget.db'], undefined, ['C/Report.db.md'])
    expect(rewriteDbRefs('[[Report.db]]', 'B/N.md', p)).toBe('[[Report.db]]')
    // 指向表的照改;候选写法若会落到同名笔记上就换下一个
    const q = plan('B/Budget.db', 'B/Report.db', ['B/Budget.db'], undefined, ['Report.db.md'])
    expect(rewriteDbRefs('[[Budget.db]]', 'C/N.md', q)).toBe('[[B/Report.db]]')
  })

  it('双链的 #锚点 尾巴原样接回;带 # 的独占一段的嵌入编辑器不当表格,不碰', () => {
    const p = plan('a.db', 'b.db', ['a.db'])
    expect(rewriteDbRefs('[[a.db#视图]] 和 [[a.db#x|别名]]', 'p.md', p)).toBe('[[b.db#视图]] 和 [[b.db#x|别名]]')
    expect(rewriteDbRefs('![[a.db#x]]', 'p.md', p)).toBe('![[a.db#x]]')
  })

  it('带路径的嵌入按 %XX 解码后的名字判', () => {
    const p = plan('A/Plan Q.db', 'A/Plan R.db', ['A/Plan Q.db'])
    expect(rewriteDbRefs('![[A/Plan%20Q.db]]', 'N.md', p)).toBe('![[A/Plan R.db]]')
  })

  it('点开头文件夹里的表(listFiles 看不到,dbRead 读得到):带路径的嵌入照样跟着改', () => {
    const p = plan('.private/Budget.db', '.private/Report.db', [])
    expect(rewriteDbRefs('![[.private/Budget.db]]', 'N.md', p)).toBe('![[.private/Report.db]]')
  })

  it('大小写敏感的卷上同目录两份只差大小写:按精确的那份判', () => {
    const p = plan('A/Budget.db', 'A/Report.db', ['A/Budget.db', 'A/budget.db'])
    expect(rewriteDbRefs('![[./budget.db]]', 'A/N.md', p)).toBe('![[./budget.db]]')
    expect(rewriteDbRefs('![[./Budget.db]]', 'A/N.md', p)).toBe('![[./Report.db]]')
  })
})

describe('resolveDbRef', () => {
  const s = snap(['notes/sub/a.db', 'sub/a.db', 'x y.db'], undefined, ['note.db.md'])
  it('带路径的嵌入:页相对优先,再库根;解码 %20;越出库根 → null', () => {
    expect(resolveDbRef('sub/a.db', true, 'notes/p.md', s)).toBe('notes/sub/a.db')
    expect(resolveDbRef('sub/a.db', true, 'other/p.md', s)).toBe('sub/a.db')
    expect(resolveDbRef('./x%20y.db', true, 'p.md', s)).toBe('x y.db')
    expect(resolveDbRef('../../a.db', true, 'notes/p.md', s)).toBeNull()
  })
  it('带路径的双链:只认库根精确(同渲染端 resolveVaultPath)', () => {
    expect(resolveDbRef('sub/a.db', false, 'notes/p.md', s)).toBe('sub/a.db')
    expect(resolveDbRef('SUB/A.db', false, 'notes/p.md', s)).toBe('sub/a.db')
    expect(resolveDbRef('note.db', false, 'p.md', s)).toBeNull() // 笔记链接
  })
})

it('0e9b54a22 / f85dfd8cb / 67993e660 / 0fd9f75cc • keep the same file across embed order, collisions and link contexts', () => {
  fc.assert(fc.property(fc.nat(), fc.boolean(), fc.boolean(), fc.boolean(), (i, first, reorder, competing) => {
    const old = 'Old' + i + '.db', next = 'New' + i + '.db'
    const a = 'A/' + old, b = 'B/' + old, renamed = 'B/' + next
    const entries = [a, b, ...(competing ? ['A/' + next] : [])]
    const order = first ? [b, ...entries.filter(f => f !== b)] : entries
    const p = plan(b, renamed, reorder ? [...entries].reverse() : entries, order)
    // In B a link resolves locally, even when a block would open A's copy.
    const page = 'B/N.md'
    const inline = 'see ![[' + old + '|label]] and [[' + old + '#row|alias]]'
    expect(rewriteDbRefs(inline, page, p)).toBe(inline.replaceAll(old, next))
    const code = '`[[' + old + ']]`\n~~~md\n![[' + b + ']]\n'
    expect(rewriteDbRefs(code, page, p)).toBe(code)
    for (const [before, after] of [['', ''], ['- [ ] ', ''], ['h | k\n--- | ---\n', ' | keep']]) {
      const embed = (ref: string) => before + '![[' + ref + ']]' + after
      expect(rewriteDbRefs(embed(old), page, p)).toBe(embed(first ? next : old))
    }
    if (competing) {
      // Before the rename the only match for next was A, even from a page in B.
      expect(rewriteDbRefs('[[' + next + ']]', page, p)).toBe('[[A/' + next + ']]')
    }
  }), { seed: 5122026, numRuns: 80 })
})

it('28822d7f8 • a renamed path embed decodes exactly once, even with a competing decoded file', () => {
  fc.assert(fc.property(fc.nat(), fc.constantFrom('%20', '%41', '#', '|', '[', ']'), fc.boolean(), (i, ch, cloud) => {
    const name = 'new' + ch + i + '.db'
    const literal = 'A/' + name
    const other = decodeURIComponent(literal)
    const p = plan('A/old.db', literal, ['A/old.db', ...(other === literal ? [] : [other])])
    p.before.exactPaths = p.after.exactPaths = cloud
    const output = rewriteDbRefs('![[A/old.db|view]]', 'N.md', p)
    const match = /^!\[\[([^\[\]#|]+)\|view\]\]$/.exec(output)
    expect(match, output).toBeTruthy()
    expect(decodeURIComponent(match![1])).toBe(literal)
  }), { seed: 5122027, numRuns: 60 })
})

it('0fd9f75cc • a table cannot change the resolution of prose after a block boundary', () => {
  fc.assert(fc.property(fc.constantFrom('***', '---', '___', '* * *', '---  ', '# Section', '> block', ''), fc.nat(), (divider, id) => {
    const ref = 'A/Old' + id + '.db'
    const p = plan('B/' + ref, 'B/A/New.db', [ref, 'B/' + ref])
    const before = 'Name | Value\n--- | ---\na | b\n' + divider + '\nSee | ![[' + ref + ']]'
    expect(rewriteDbRefs(before, 'B/Note.md', p)).toBe(before)
  }), { seed: 121220, numRuns: 32 })
})

it('0e9b54a22 • ordinary links preserve opening brackets in table names', () => {
  fc.assert(fc.property(fc.nat(), fc.boolean(), (id, nested) => {
    const dir = nested ? 'A/' : ''
    const name = 'Budget [draft ' + id + '.db'
    const p = plan(dir + 'Old.db', dir + name, [dir + 'Old.db'])
    expect(rewriteDbRefs('[[Old.db|draft]]', 'N.md', p)).toBe('[[' + name + '|draft]]')
  }), { seed: 121221, numRuns: 20 })
})

import { describe, expect, it, vi } from 'vitest'
import { CALLOUT_TOKEN_SRC } from './calloutToken'
import { isRealDate, parseCalDate } from './db/calDate'
import { parseTags, stripForIndex } from './links'
import { findMarkLine, parseMdMarks, resolveMark, withChecked, withDue, type MdMark } from './mdMarks'

const P = 'note.md'
const T = 'note'
const parse = (md: string) => parseMdMarks(md, P, T)
const D = '2026-09-01'
const DT = '2026-09-01T14:30'

// Keep the reference independent of parseMdMarks so parser changes cannot alter the expected output.
const legacyHeadingRe = /^ {0,3}(#{1,6})\s+(.*\S)\s*$/
const legacyMaxSubDepth = 2
const legacyIndentOf = (s: string): number => { let n = 0; for (const c of s) { if (c === ' ') n++; else if (c === '\t') n += 4; else break } return n }
const legacyTaskRe = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/

function legacyQuoteParts(raw: string): { body: string; prefix: number; depth: number } {
  let body = raw, depth = 0
  for (;;) {
    const quote = /^ {0,3}>[ \t]?/.exec(body)
    if (!quote) return { body, prefix: raw.length - body.length, depth }
    body = body.slice(quote[0].length)
    depth++
  }
}

const legacyFenceRe = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/
const legacyLeadRe = /^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+)?/
const legacySide = String.raw`\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?`
const legacyBlockedBefore = /[A-Za-z0-9._%+-]/
const legacyMarkRe = new RegExp(
  String.raw`(?<!${legacyBlockedBefore.source})@(remind:)?(${legacySide}(?:/${legacySide})?)(?=$|[\s,;.。，、；)）\]】!?！？])`,
  'g',
)
const legacyTodoRe = new RegExp(String.raw`(?<!${legacyBlockedBefore.source})@todo(?=$|[\s,;.。，、；)）\]】!?！？])`, 'gi')

function legacyTodoHits(s: string): Array<{ index: number; len: number }> {
  const code: Array<[number, number]> = []
  for (const c of s.matchAll(/(`+)[^`]*?\1/g)) code.push([c.index!, c.index! + c[0].length])
  const out: Array<{ index: number; len: number }> = []
  legacyTodoRe.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = legacyTodoRe.exec(s))) {
    const i = m.index
    if (!code.some(([a, b]) => i >= a && i < b)) out.push({ index: i, len: m[0].length })
  }
  return out
}

const legacyCalloutRe = new RegExp(`^${CALLOUT_TOKEN_SRC}[+-]?\\s*`)
const legacyHasContent = (s: string): boolean => s.replace(/<[^>]*>/g, '').trim().length > 0

interface LegacyMarks {
  due: string
  remind?: string
  todo?: boolean
  rest: string
}

function* legacyMarksIn(s: string): Generator<{ index: number; whole: string; remind: boolean; val: string }> {
  legacyMarkRe.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = legacyMarkRe.exec(s))) {
    if (!m[2].split('/').every(isRealDate)) continue
    yield { index: m.index, whole: m[0], remind: !!m[1], val: m[2] }
  }
}

function legacyExtractMarks(s: string): LegacyMarks | null {
  let due = ''
  let remind = ''
  let rest = ''
  let at = 0
  for (const mk of legacyMarksIn(s)) {
    if (mk.remind) { if (!remind) remind = mk.val }
    else if (!due) due = mk.val
    rest += s.slice(at, mk.index) + ' '
    at = mk.index + mk.whole.length
  }
  rest += s.slice(at)
  const hits = legacyTodoHits(rest)
  const todo = hits.length > 0
  for (const h of [...hits].reverse()) rest = rest.slice(0, h.index) + ' ' + rest.slice(h.index + h.len)
  if (!due && !remind && !todo) return null
  return { due: due || remind, remind: remind || undefined, ...(todo ? { todo: true } : {}), rest: rest.replace(/\s+/g, ' ').trim() }
}

const legacyDated = (m: LegacyMarks | null): LegacyMarks | null => (m && m.due ? m : null)
const legacyPlainText = (rest: string): string => {
  const a = rest.replace(legacyLeadRe, '').trim()
  return legacyCalloutRe.test(a) ? a.replace(legacyCalloutRe, '').replace(legacyLeadRe, '').trim() : a
}

function legacyParseMdMarks(text: string, path: string, title: string): MdMark[] {
  const out: MdMark[] = []
  let heading = ''
  let fence: string | null = null
  let fenceDepth = 0
  let quoteDepth = 0
  const lines = text.split(/\r?\n/)
  const seen = new Map<string, number>()
  const push = (m: LegacyMarks, body: string, isTask: boolean, checked: boolean, line: number, raw: string, occ: number, parentId?: string): boolean => {
    if (!legacyHasContent(body)) return false
    const tags = parseTags(body)
    out.push({ path, title, heading, text: body, isTask, checked, due: m.due, remind: m.remind, line, raw, occ, ...(parentId ? { parentId } : {}), ...(tags.length ? { tags } : {}) })
    return true
  }
  let chain: Array<{ indent: number; line: number; depth: number }> = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const occ = seen.get(raw) ?? 0
    seen.set(raw, occ + 1)
    const { body, depth } = legacyQuoteParts(raw)
    if (fence !== null && depth < fenceDepth) fence = null
    if (fence === null && depth !== quoteDepth) { chain = []; quoteDepth = depth }
    const f = legacyFenceRe.exec(body)
    if (f) {
      if (fence === null) { fence = f[1]; fenceDepth = depth }
      else if (depth === fenceDepth && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null
      continue
    }
    if (fence !== null) continue
    const h = legacyHeadingRe.exec(body)
    if (h) {
      chain = []
      const m = legacyDated(legacyExtractMarks(h[2]))
      if (m) push(m, m.rest, false, false, i + 1, raw, occ)
      heading = m ? m.rest : h[2]
      continue
    }
    const t = legacyTaskRe.exec(body)
    if (t) {
      const m = legacyExtractMarks(t[3])
      const indent = legacyIndentOf(t[1])
      while (chain.length && chain[chain.length - 1].indent >= indent) chain.pop()
      const up = chain[chain.length - 1]
      if (up && up.depth < legacyMaxSubDepth) {
        const sub = m ?? { due: '', rest: t[3].replace(/\s+/g, ' ').trim() }
        if (push(sub, sub.rest, true, t[2].toLowerCase() === 'x', i + 1, raw, occ, `${path}:${up.line}`)) chain.push({ indent, line: i + 1, depth: up.depth + 1 })
      } else if (m && push(m, m.rest, true, t[2].toLowerCase() === 'x', i + 1, raw, occ) && !up) chain = [{ indent, line: i + 1, depth: 0 }]
      continue
    }
    if (body.trim() && chain.length && legacyIndentOf(body) <= chain[0].indent) chain = []
    const m = legacyDated(legacyExtractMarks(body))
    if (m) push(m, legacyPlainText(m.rest), false, false, i + 1, raw, occ)
  }
  return out
}

describe('parseMdMarks', () => {
  it('标记的字段和序列化结果与对照实现逐字相同', () => {
    const fixtures = [
      '- [ ] 没有标记\n普通文字',
      `# 计划\n- [ ] 交周报 @${D}\n周会 @${DT}`,
      `> [!tip]sync @${D}\n> [!tip]s @${D}`,
      `- [ ] 归档 #work @todo\n  - [ ] 附件\n会议 @remind:${DT}`,
      '全角＠2026-09-01 只保留原文',
      `\`\`\`md\n- [ ] 代码里的 @${D}\n\`\`\`\n- [ ] 真的 @${D}`,
      `---\ntitle: "frontmatter @${D}"\n---\n- [ ] 正文`,
    ]
    for (const fixture of fixtures) {
      const text = stripForIndex(fixture)
      const expected = legacyParseMdMarks(text, P, T)
      const actual = parseMdMarks(text, P, T)
      expect(actual).toStrictEqual(expected)
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected))
    }
  })

  it('没有半角 @ 的正文不切行', () => {
    const split = vi.spyOn(String.prototype, 'split')
    let calls: number
    try {
      parse('普通文字\n全角＠2026-09-01')
      calls = split.mock.calls.length
    } finally {
      split.mockRestore()
    }
    expect(calls).toBe(0)
  })

  it('无 @ 标记 = 什么都不出(旧「任何 - [ ] 都算待办」口径已废)', () => {
    expect(parse('- [ ] a\n* [x] b\n普通一行\n# 标题')).toEqual([])
  })

  it('三种项目符号 + 大小写 X 都算任务;标记从文本里摘干净', () => {
    const r = parse(`- [ ] a @${D}\n* [x] b @${D}\n+ [X] c @${D}`)
    expect(r.map((t) => [t.text, t.checked, t.isTask, t.due])).toEqual([
      ['a', false, true, D], ['b', true, true, D], ['c', true, true, D],
    ])
  })

  it('勾选框 → 待办;普通行块 → 日程(isTask 分流)', () => {
    const r = parse(`- [ ] 交周报 @${D}\n周会 @${DT}`)
    expect(r.map((m) => [m.text, m.isTask])).toEqual([['交周报', true], ['周会', false]])
  })

  it('引用与折叠块里的勾选框仍是待办，子任务只跟随同一引用层', () => {
    const r = parse(`> [!fold]- 本周\n> - [ ] 交周报 @${D}\n>   - [x] 附件\n> > - [ ] 嵌套引用 @${D}\n  - [ ] 外面的未排期`)
    expect(r.map((m) => [m.text, m.isTask, m.checked, m.parentId])).toEqual([
      ['交周报', true, false, undefined], ['附件', true, true, `${P}:2`], ['嵌套引用', true, false, undefined],
    ])
    expect(r[0].raw).toBe(`> - [ ] 交周报 @${D}`)
    expect(withChecked(r[0].raw, true)).toBe(`> - [x] 交周报 @${D}`)
    expect(withChecked(`> > + [X] 已完成 @${D}`, false)).toBe(`> > + [ ] 已完成 @${D}`)
  })

  it('引用里的围栏示例不进入待办或日历，离开引用后恢复解析', () => {
    expect(parse(`> \`\`\`md\n> - [ ] 示例 @${D}\n> \`\`\`\n> - [ ] 真的 @${D}\n- [ ] 外面 @${D}`).map((m) => [m.text, m.isTask])).toEqual([
      ['真的', true], ['外面', true],
    ])
    expect(parse(`> \`\`\`\n> - [ ] 示例 @${D}\n- [ ] 外面 @${D}`).map((m) => m.text)).toEqual(['外面'])
  })

  it('围栏内像引用的文本不打断外围任务的子任务链', () => {
    const r = parse(`- [ ] Parent @${D}\n  \`\`\`md\n  > example\n  \`\`\`\n  - [ ] Child`)
    expect(r.map((m) => [m.text, m.parentId])).toEqual([['Parent', undefined], ['Child', `${P}:1`]])
  })

  it('落盘串就是 calendarDate 编码 —— 下游 parseCalDate 直接吃(零适配的根据)', () => {
    const r = parse(`周会 @2026-09-01T09:00/2026-09-01T10:30`)
    expect(parseCalDate(r[0].due)).toEqual({ start: '2026-09-01T09:00', end: '2026-09-01T10:30', allDay: false })
    expect(parseCalDate(parse(`全天 @${D}`)[0].due)?.allDay).toBe(true)
  })

  it('@remind: 单独出现时兼作日期;两个都写时各归各位', () => {
    expect(parse(`吃药 @remind:${DT}`)[0]).toMatchObject({ due: DT, remind: DT })
    expect(parse(`体检 @${D} @remind:2026-08-31T20:00`)[0]).toMatchObject({ due: D, remind: '2026-08-31T20:00' })
  })

  it('I-06:旧编辑器把空格落成 U+00A0 的存量行照样认(JS `\\s` 含 NBSP);日期紧贴汉字才失效', () => {
    // 修复前 .ProseMirror 是 white-space:normal,空格以 NBSP 落盘 —— 这些行已经在用户库里,不能因为口径收紧而掉出视图。
    const legacy = parse(`开会\u00a0@${D}\u00a0讨论方案`)
    expect(legacy.map((m) => m.due)).toEqual([D])
    expect(legacy[0].text).toMatch(/^开会\s讨论方案$/)
    // 反面:空格被塌掉吃掉后的落盘形(修复前 `@明天` 回车后接着打字)—— 这就是 I-06 要堵的那条。
    expect(parse(`开会 @${D}讨论方案`)).toEqual([])
  })

  it('负对照:@ 紧挨 ASCII 邮箱字符不触发(邮箱 / 词中 @)', () => {
    expect(parse(`寄给 foo@${D} 看看`)).toEqual([])
    expect(parse(`a@${DT}`)).toEqual([])
    expect(parse(`v2@${D}\nx.y@${D}\na_b@${D}\nc-d@${D}\ne+f@${D}\n9@${D}`)).toEqual([])
  })

  it('L-18(拍板 #18):汉字 / 中文标点紧挨 @ 照样是标记,摘完不粘字', () => {
    expect(parse(`开会@${D}`).map((m) => [m.text, m.due])).toEqual([['开会', D]])
    expect(parse(`- [ ] 交周报@${DT}`).map((m) => [m.text, m.due, m.isTask])).toEqual([['交周报', DT, true]])
    expect(parse(`截止：@${D}，别忘`).map((m) => [m.text, m.due])).toEqual([['截止： ，别忘', D]])
    expect(parse(`吃药@remind:${DT}`)[0]).toMatchObject({ text: '吃药', remind: DT })
    // 回写:只换标记本身,紧挨的汉字一个不动
    expect(withDue(`开会@${D}`, '2026-10-02')).toBe('开会@2026-10-02')
  })

  it('负对照:日期形状不对不触发', () => {
    expect(parse('@2026-9-1 会\n@2200 会\n@remind: 会\n@2026-09-01T14 会')).toEqual([])
  })

  it('收尾标点后仍然算(中文句号/逗号/右括号)', () => {
    expect(parse(`周会 @${D}。`)[0].due).toBe(D)
    expect(parse(`(周会 @${D})`)[0].due).toBe(D)
  })

  it('负对照:形状对但日子不存在的一律不算(平年 2-29 / 4-31),闰年 2-29 算', () => {
    expect(parse(`会 @2026-02-29\n会 @2026-04-31`)).toEqual([])
    expect(parse(`会 @2028-02-29`)[0].due).toBe('2028-02-29')
    expect(parse(`会 @2026-01-01/2026-02-30`)).toEqual([]) // 区间任一侧不存在即整条不算
  })

  it('四反引号围栏可以合法包住三反引号(闭围栏不得更短,且不带 info)', () => {
    expect(parse('````\n```\n- [ ] 代码示例里的 @2026-09-01\n```\n````\n- [ ] 真的 @2026-09-01'))
      .toEqual([expect.objectContaining({ text: '真的' })])
    // 带 info 的那行不是闭围栏(CommonMark),块仍开着
    expect(parse('```\n``` js\n- [ ] 仍在块里 @2026-09-01\n```')).toEqual([])
  })

  it('围栏代码块里的标记不算,且只有同种栅栏能收口', () => {
    expect(parse(`\`\`\`\n- [ ] 代码里的 @${D}\n\`\`\`\n- [ ] 真的 @${D}`)).toHaveLength(1)
    expect(parse(`\`\`\`md\n~~~\n- [ ] 仍在 \`\`\` 里 @${D}\n\`\`\`\n- [ ] 真的 @${D}`)).toHaveLength(1)
    expect(parse(`~~~\n- [ ] 代码里的 @${D}\n~~~`)).toHaveLength(0)
  })

  it('记住最近的上级标题;标题自己带标记时归属上一级', () => {
    const r = parse(`- [ ] 无归属 @${D}\n# 一级\n- [ ] 甲 @${D}\n### 三级 @${D}\n- [ ] 乙 @${D}`)
    expect(r.map((m) => [m.heading, m.text])).toEqual([
      ['', '无归属'], ['一级', '甲'], ['一级', '三级'], ['三级', '乙'],
    ])
  })

  it('普通行块剥掉行首块标记(引用 / 项目符号 / 序号)', () => {
    const r = parse(`> 引用 @${D}\n- 列表 @${D}\n3. 序号 @${D}`)
    expect(r.map((m) => m.text)).toEqual(['引用', '列表', '序号'])
  })

  it('摘掉标记后只剩 HTML/空白的行不算', () => {
    expect(parse(`- [ ] <br /> @${D}\n- [ ] 真的 @${D}`)).toEqual([expect.objectContaining({ text: '真的' })])
    expect(parse(`@${D}`)).toEqual([])
  })

  it('行号是 1-based,针对传入的这份文本', () => {
    expect(parse(`# h\n\n- [ ] x @${D}`)[0].line).toBe(3)
  })

  it('必须有一个空格分隔:`-[ ]` / `- []` 不是任务(降级成普通行块)', () => {
    expect(parse(`-[ ] a @${D}\n- [] b @${D}`).map((m) => m.isTask)).toEqual([false, false])
  })

  // 与编辑器互锁:structuralSource.ts 把任务块写回磁盘的字面形态必须能被本解析器认出。
  // 负对照:把下面任一 SOURCE 改成 `-[ ] ` 之类,这条必须变红。
  it('编辑器写回磁盘的任务形态解析得出来(与 structuralSource 互锁)', () => {
    const SOURCE = { unchecked: '- [ ] ', checked: '- [x] ' }
    const r = parse(`${SOURCE.unchecked}未完 @${D}\n${SOURCE.checked}已完 @${D}`)
    expect(r.map((t) => [t.text, t.checked, t.isTask])).toEqual([['未完', false, true], ['已完', true, true]])
  })
})

describe('withDue / withChecked（回写用的纯函数）', () => {
  it('改日程标记,行里其余部分一个字节不动', () => {
    expect(withDue(`- [ ] 交周报 @${D} #tag`, '2026-10-02T09:00')).toBe('- [ ] 交周报 @2026-10-02T09:00 #tag')
    expect(withDue(`周会 @${DT}`, `${D}T09:00/${D}T10:30`)).toBe(`周会 @${D}T09:00/${D}T10:30`)
  })

  it('日程 + 提醒并存时只动日程那条', () => {
    expect(withDue(`体检 @${D} @remind:2026-08-31T20:00`, '2026-09-05'))
      .toBe('体检 @2026-09-05 @remind:2026-08-31T20:00')
  })

  it('整行只有 @remind: 时改的就是它(它本来就兼作日期)', () => {
    expect(withDue('吃药 @remind:2026-09-01T08:00', '2026-09-02T08:00')).toBe('吃药 @remind:2026-09-02T08:00')
  })

  it('没有可改的标记 = null(绝不瞎写)', () => {
    expect(withDue('普通一行', '2026-09-01')).toBeNull()
    expect(withDue('会 @2026-02-29', '2026-09-01')).toBeNull() // 非法日期不是标记
  })

  it('勾选框往返,三种项目符号都认;非任务行 = null', () => {
    expect(withChecked(`- [ ] a @${D}`, true)).toBe(`- [x] a @${D}`)
    expect(withChecked(`  * [x] b @${D}`, false)).toBe(`  * [ ] b @${D}`)
    expect(withChecked(`+ [X] c @${D}`, false)).toBe(`+ [ ] c @${D}`)
    expect(withChecked(`周会 @${D}`, true)).toBeNull()
  })
})

describe('findMarkLine（清洗坐标 → 磁盘坐标）', () => {
  const file = ['---', 'title: x', 'aliases: [重复行]', '---', '重复行', '正文', '重复行'].join('\n')

  it('跳过 frontmatter 后按第 occ 条同文行定位', () => {
    expect(findMarkLine(file, '重复行', 0)).toBe(4)
    expect(findMarkLine(file, '重复行', 1)).toBe(6)
    expect(findMarkLine(file, '不存在', 0)).toBe(-1)
    expect(findMarkLine(file, '重复行', 2)).toBe(-1)
  })

  // ⚠️ 负对照:注释体里一行与目标逐字相同 —— 不跳注释就会占掉 occ=0 的名额,静默改错行。
  it('多行注释体里的同文行不占名额', () => {
    const f = ['<!--', '- [ ] 交周报 @2026-09-01', '-->', '- [ ] 交周报 @2026-09-01'].join('\n')
    expect(findMarkLine(f, '- [ ] 交周报 @2026-09-01', 0)).toBe(3)
  })

  // D-01:findMarkLine 与 stripForIndex 必须同口径跳 fm —— 带 BOM 时一边跳一边不跳,
  // fm 里一行与标记行逐字相同就会占掉 occ=0 的名额 → 回写落到 fm 里(静默改错行)。
  it('文件头 BOM 的 fm 同样跳过,且与 stripForIndex 同口径', () => {
    const line = '- [ ] 交周报 @2026-09-01'
    for (const nl of ['\n', '\r\n']) {
      const f = ['\uFEFF---', `note: "${line}"`, line, '---', line].join(nl)
      const cleaned = stripForIndex(f)
      expect(cleaned).toBe(line)
      const marks = parseMdMarks(cleaned, P, T)
      expect(marks).toHaveLength(1)
      expect(findMarkLine(f, marks[0].raw, marks[0].occ)).toBe(4)
    }
  })

  it('与解析器的 occ 端到端对齐(同一篇里两行逐字相同)', () => {
    const body = ['---', 'k: v', '---', '- [ ] 买菜 @2026-09-01', '## 二', '- [ ] 买菜 @2026-09-01'].join('\n')
    const cleaned = body.replace(/^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, '')
    const marks = parseMdMarks(cleaned, P, T)
    expect(marks).toHaveLength(2)
    expect(marks.map((m) => findMarkLine(body, m.raw, m.occ))).toEqual([3, 5])
  })
})

describe('resolveMark(撤销 / 迟到的回写找回原来那一条)', () => {
  const mk = (line: number, text: string, path = P) => ({ path, line, text })
  it('原行号上还是同一句 → 就是它', () => expect(resolveMark([mk(3, 'A'), mk(4, 'B')], mk(3, 'A'))?.line).toBe(3))
  it('前面插了一行:行号挪了,同篇唯一同名 → 认新行号', () => expect(resolveMark([mk(3, 'X'), mk(4, 'A')], mk(3, 'A'))?.line).toBe(4))
  // 负对照:只按「路径:行号」找会拿到 B,把 B 的日期改掉
  it('原行号上换成了别的任务、同名也找不到 → 不认', () => expect(resolveMark([mk(3, 'B')], mk(3, 'A'))).toBeUndefined())
  it('同名不止一条且原行号对不上 → 不猜', () => expect(resolveMark([mk(5, 'A'), mk(9, 'A')], mk(3, 'A'))).toBeUndefined())
  // 两段互换后原行号上是另一条同名任务:按行号认就会改错那一条
  it('同名不止一条、原行号上也有一条 → 照样不猜', () => expect(resolveMark([mk(3, 'A'), mk(9, 'A')], mk(3, 'A'))).toBeUndefined())
  it('别的笔记里的同名任务不算', () => expect(resolveMark([mk(3, 'A', 'other.md')], mk(3, 'A'))).toBeUndefined())
})

describe('parseMdMarks · 子任务与标签(2026-11-02)', () => {
  const md = [
    `- [ ] 复习 物理 @${D} #学习`,
    '  - [x] 第 1 节',
    '  - [ ] 第 2 节 #难',
    '    - [ ] 习题 1–12',
    '      - [ ] 第三层不收',
    '  说明文字(缩进,不结束块)',
    '',
    '  - [ ] 空行后照样是子任务',
    '- [ ] 无标记的同级任务不算',
    '  - [ ] 它的子项也不算',
    `- [ ] 另一条 @${D}`,
    '正文顶格一行结束块',
    '  - [ ] 不再是子任务',
  ].join('\n')
  const r = parse(md)
  it('缩进在带 @ 任务下的 - [ ] 收成子任务,最多两层;没写 @ 的日期为空串', () => {
    expect(r.map((m) => [m.text, m.line, m.parentId ?? null, m.due])).toEqual([
      ['复习 物理 #学习', 1, null, D],
      ['第 1 节', 2, `${P}:1`, ''],
      ['第 2 节 #难', 3, `${P}:1`, ''],
      ['习题 1–12', 4, `${P}:3`, ''],
      ['空行后照样是子任务', 8, `${P}:1`, ''],
      ['另一条', 11, null, D],
    ])
    expect(r[1].checked).toBe(true)
  })
  it('标签口径同 parseTags,文本里原样保留(text 是回写的身份,不能剥)', () => {
    expect(r[0].tags).toEqual(['学习'])
    expect(r[2].tags).toEqual(['难'])
    expect(r[1].tags).toBeUndefined()
  })
  it('多收子任务不挪 occ:子任务行能按 raw+occ 在原文里找回(回写走同一把尺子)', () => {
    const twice = `- [ ] A @${D}\n  - [ ] x\n- [ ] B @${D}\n  - [ ] x`
    const subs = parse(twice).filter((m) => m.parentId)
    expect(subs.map((m) => [m.occ, findMarkLine(twice, m.raw, m.occ)])).toEqual([[0, 1], [1, 3]])
    expect(withChecked(subs[1].raw, true)).toBe('  - [x] x')
  })
  it('标题结束块', () => {
    expect(parse(`- [ ] A @${D}\n# H\n  - [ ] x`).filter((m) => m.parentId)).toEqual([])
  })
})

describe('parseMdMarks · @todo 与标注框标题(2026-11-15)', () => {
  it('任务行上的 @todo = 没日期但进清单:顶层任务、due 为空、文字里不留 @todo', () => {
    const [m] = parse('- [ ] 买菜 @todo')
    expect(m).toMatchObject({ isTask: true, checked: false, due: '', text: '买菜' })
    expect(m.parentId).toBeUndefined()
  })
  it('@todo 下面缩进的方框照样收成它的子任务', () => {
    const ms = parse('- [ ] 买菜 @todo\n  - [ ] 鸡蛋')
    expect(ms.map((m) => [m.text, !!m.parentId])).toEqual([['买菜', false], ['鸡蛋', true]])
  })
  it('普通行、标题行上的 @todo 不算;邮箱形态、代码里的不算', () => {
    expect(parse('买菜 @todo')).toEqual([])
    expect(parse('# 计划 @todo')).toEqual([])
    expect(parse('- [ ] a foo@todo')).toEqual([])
    expect(parse('- [ ] a `@todo`')).toEqual([])
  })
  it('日期和 @todo 同时写:日期为准,@todo 也从文字里剥掉', () => {
    expect(parse(`- [ ] 买菜 @todo @${D}`)[0]).toMatchObject({ due: D, text: '买菜' })
  })
  it('标注框 / 折叠块标题带日期:文字里去掉 [!type]± 记号(以及其后的 ##)', () => {
    const ms = parse(`> [!fold]- 周会 @${DT}\n> 正文\n\n> [!note]+ 读书会 @${D}\n\n> [!fold]+## 复盘 @${D}`)
    expect(ms.map((m) => [m.text, m.isTask])).toEqual([['周会', false], ['读书会', false], ['复盘', false]])
  })
  it('折叠块里面写的待办照常算', () => {
    expect(parse(`> [!fold]- 周会\n> - [ ] 准备材料 @${D}`)[0]).toMatchObject({ isTask: true, text: '准备材料', due: D })
  })
})

describe('withDue · @todo(2026-11-15)', () => {
  it('给 @todo 任务设日期:@todo 就地换成日期;设回空串:日期换回 @todo', () => {
    expect(withDue('- [ ] 买菜 @todo', D)).toBe(`- [ ] 买菜 @${D}`)
    expect(withDue(`- [ ] 买菜 @${D}`, '')).toBe('- [ ] 买菜 @todo')
    expect(withDue('> - [ ] 买菜 @todo #家里', DT)).toBe(`> - [ ] 买菜 @${DT} #家里`)
  })
  it('行内代码里的 @todo 不动,改的是真正的记号(Codex 评审 P1)', () => {
    expect(withDue('- [ ] 说明 `@todo 示例` @todo', D)).toBe(`- [ ] 说明 \`@todo 示例\` @${D}`)
    expect(withDue('- [ ] 说明 `@todo 示例`', D)).toBeNull()
  })
  it('既没日期也没 @todo:不改;只有提醒时不允许清空', () => {
    expect(withDue('- [ ] 买菜', D)).toBeNull()
    expect(withDue('- [ ] 买菜', '')).toBeNull()
    expect(withDue(`- [ ] 买菜 @remind:${DT}`, '')).toBeNull()
  })
  it('改完的那一行重新解析:日期 / @todo 来回切,文字不变', () => {
    const a = withDue('- [ ] 买菜 @todo', D)!
    expect(parse(a)[0]).toMatchObject({ due: D, text: '买菜' })
    expect(parse(withDue(a, '')!)[0]).toMatchObject({ due: '', text: '买菜' })
  })
})

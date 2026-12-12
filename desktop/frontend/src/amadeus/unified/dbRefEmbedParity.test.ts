// @vitest-environment happy-dom
/**
 * .db 改名的引用改写(shared/amadeus/db/rewriteDbRefs)按行判「这条 `![[x.db]]` 是不是表格嵌入」:是 → 按主进程 dbRead
 * 的去向判,不是 → 渲染成链接、按双链判。两套裸名解析不一致,判错就会该改的没改、改名后悄悄指到另一张表。
 * 这里拿真编辑器(Milkdown 解析 + embedLayer 的 embedMatches / classifyEmbed)逐篇对照(2026-12-05)。
 */
import { expect, it } from 'vitest'
import { bootEditor } from '../blocks/markdown/parseFidelity.testkit'
import { classifyEmbed, embedMatches } from './embedLayer'
import { isBlockEmbedAt, mapDbLines } from '@amadeus-shared/db/rewriteDbRefs'

const DOCS = [
  'Name | Value\n--- | ---\na | b\n***\nSee | ![[A/Old.db]]\n',
  'h | k\n--- | ---\n![[a.db]] | text\nnext | ![[b.db]]\n',
  '![[a.db]] | text\n',
  'h | k\n--- | ---\n![[a.db]] | text\n\n![[b.db]] | text\n',
  '![[a.db]]\n',
  'text\n![[a.db]]\nmore\n',
  '![[a.db]]\n[[a.db]]\n',
  'see ![[a.db]] inline\n',
  '- ![[a.db]]\n- item ![[b.db]]\n',
  '- [ ] ![[a.db]]\n',
  '> ![[a.db]]\n> > ![[b.db|v]]\n',
  '1. ![[a.db|v]]\n',
  '- item\n  ![[a.db]]\n',
  '| h | k |\n| --- | --- |\n| ![[a.db\\|v]] | x ![[b.db]] |\n',
  '| h |\n| --- |\n| **![[a.db]]** |\n',
  '  ![[a.db]]\n',
  '![[a.db]] \n',
  '**![[a.db]]**\n_![[b.db]]_\n',
  '**![[a.db]]\n',
  '![[a.db#x]]\n',
  // 不对照:单独成段的行内代码 `![[a.db]]` 与转义的 \![[a.db]] —— 编辑器整段判时不看标记,也当嵌入
  // (同样的写法在多行段落里却不算,见 embedLines.test);这两种本意是字面量,改写器按链接判。
]

/** 编辑器认的数据库嵌入(按文档序,源码写法:格里的 `\|` 还原成 `|`)。 */
async function editorEmbeds(md: string): Promise<string[]> {
  const b = await bootEditor(md)
  const out: string[] = []
  try {
    b.view.state.doc.descendants((n, p) => {
      for (const m of embedMatches(n, p)) if (classifyEmbed(m.node)?.k === 'db') out.push(m.node.textContent)
      return true
    })
  } finally { await b.destroy() }
  return out
}

/** 改写器按行认的数据库嵌入(同 rewriteDbRefs:名字止于 `|` / `\|`,带 `#` 的不算)。 */
function rewriterEmbeds(md: string): string[] {
  const out: string[] = []
  mapDbLines(md, (line, table) => {
    for (const m of line.matchAll(/!\[\[([^\]\n]+)\]\]/g)) {
      const name = m[1].split(/\\\||\|/)[0].trim()
      if (!/\.db$/i.test(name) || name.includes('#')) continue
      if (isBlockEmbedAt(line, m.index!, m[0].length, table)) out.push(m[0].replace(/\\\|/g, '|'))
    }
    return line
  })
  return out
}

it.each(DOCS)('改写器判的表格嵌入与编辑器一致:%j', async (md) => {
  expect(rewriterEmbeds(md)).toEqual(await editorEmbeds(md))
})

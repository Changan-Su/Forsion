import type { Mark, Node as PMNode } from '@milkdown/kit/prose/model'

/** 只取覆盖完整源码的行内标记，排除会接管点击或改变语义的链接和代码。
 * side: -1 的 widget 默认沿用前文格式，交集为空时也要显式传 marks: []。
 * 标记随 key 更新，避免 ProseMirror 在改色后复用旧渲染。 */
const WRAP_SKIP = /link|code/i
export function inlinePreviewMarks(doc: PMNode, from: number, to: number): readonly Mark[] {
  const acc: { marks: readonly Mark[] | null } = { marks: null }
  doc.nodesBetween(from, to, (n) => {
    if (!n.isInline) return true
    acc.marks = acc.marks === null ? n.marks : acc.marks.filter((m) => m.isInSet(n.marks))
    return false
  })
  return (acc.marks ?? []).filter((m) => !WRAP_SKIP.test(m.type.name))
}
export const marksKey = (marks: readonly Mark[]): string => marks.map((m) => `${m.type.name}${JSON.stringify(m.attrs)}`).join('|')

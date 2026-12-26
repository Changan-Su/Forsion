import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkFrontmatter from 'remark-frontmatter'
import { decodeString } from 'micromark-util-decode-string'
import type { RootContent, Root } from 'mdast'
import { relPath } from './assets'
import { resolveSnapshotPage } from './pageLookup'
import { hrefKind, noteLinkTarget } from './noteHref'
import type { NoteRenamePlan } from './rewriteNoteRefs'

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter, ['yaml'])
const encodePath = (p: string) => p.replace(/[\s%#?&|"'()\x60[\]*:<>\u0000-\u001f\u007f-\u009f]/g, c =>
  Array.from(new TextEncoder().encode(c), byte => '%' + byte.toString(16).toUpperCase().padStart(2, '0')).join(''))

/** The AST distinguishes links and definitions from code, HTML, and literal examples.
 * Replace only destination bytes so surrounding Markdown, including the title, survives. */
export function rewriteMarkdownNoteLinks(source: string, src: string, dst: string, plan: NoteRenamePlan, filesOnly = false): string {
  if (!source.includes('](') && !source.includes(']:')) return source
  const edits: { start: number; end: number; value: string }[] = []
  const resolve = (href: string, host: string, pages: readonly string[]) =>
    resolveSnapshotPage(noteLinkTarget(href, host, { snapshot: pages }), pages, host)
  const visit = (node: Root | RootContent): void => {
    if (node.type !== 'link' && node.type !== 'definition') {
      if ('children' in node) for (const child of node.children) visit(child)
      return
    }
    const kind = hrefKind(node.url)
    const attachment = kind === 'file'
    const was = attachment ? plan.attachmentTarget?.(node.url, src)
      : kind === 'note' && !filesOnly ? resolve(node.url, src, plan.pagesBefore) : null
    if (!was) return
    const want = plan.pairs.get(was) ?? was
    if (attachment ? want === was : resolve(node.url, dst, plan.pagesAfter) === want) return
    const start = node.position?.start.offset, end = node.position?.end.offset
    if (start === undefined || end === undefined) return
    const raw = source.slice(start, end)
    const labelEnd = node.type === 'link' ? (node.children.at(-1)?.position?.end.offset ?? start + 1) - start : 0
    const header = node.type === 'link' ? /^\]\(\s*/.exec(raw.slice(labelEnd)) : /^\[(?:\\[\s\S]|[^\]\\])*\]:\s*/.exec(raw)
    if (!header) return
    let at = labelEnd + header[0].length
    const angle = raw[at] === '<'
    if (angle) at++
    let stop = at, depth = 0
    for (; stop < raw.length; stop++) {
      const c = raw[stop]
      if (c === '\\') { stop++; continue }
      if (angle ? c === '>' : /\s/.test(c) || (c === ')' && !depth)) break
      if (c === '(') depth++
      if (c === ')') depth--
    }
    const literal = raw.slice(at, stop)
    if (decodeString(literal) !== node.url) return
    // Markdown escapes and entities retain their source length. A literal '#' inside
    // '&#35;' is not the source boundary of the decoded fragment.
    const parts = /\\[!-/:-@[-\x60{-~]|&(?:#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});|[?#]/gi
    let delimiter = -1
    for (const match of literal.matchAll(parts)) {
      if (/^[?#]/.test(decodeString(match[0]))) { delimiter = match.index!; break }
    }
    const pathname = delimiter < 0 ? literal : literal.slice(0, delimiter)
    const suffix = delimiter < 0 ? '' : literal.slice(delimiter)
    if (decodeString(pathname) !== node.url.split(/[?#]/)[0]) return
    const relative = relPath(dst.split('/').slice(0, -1).join('/'), want)
    const pageRelative = relative.startsWith('..' + '/') ? relative : './' + relative
    const bare = want.split('/').pop()!
    const choices = pathname.startsWith('/') ? ['/' + want]
      : pathname.startsWith('.') ? [pageRelative]
      : pathname.includes('/') ? [relative, want, pageRelative] : [bare, want, pageRelative]
    const attachmentPaths = pathname.includes('/') && !pathname.startsWith('.') && relative.includes('/')
      ? [relative, pageRelative] : [pageRelative]
    const encoded = attachment ? attachmentPaths.map(encodePath).find(p => hrefKind(p) === 'file')
      : choices.concat('/' + want).map(encodePath).find(p => hrefKind(p) === 'note' && resolve(p, dst, plan.pagesAfter) === want)
    if (encoded) edits.push({ start: start + at, end: start + stop, value: encoded + suffix })
  }
  visit(parser.parse(source))
  let result = source
  for (const e of edits.reverse()) result = result.slice(0, e.start) + e.value + result.slice(e.end)
  return result
}

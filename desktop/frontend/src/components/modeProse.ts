/**
 * 插件模式点名的宿主通用排版(chatModes.ts 的 ChatModeRender.prose):三种围栏块 + 术语标记。
 * 只在会话的模式点名时由 Markdown 挂上;没点名 = 不挂,围栏原样当代码块。
 *
 * - ```steps:正文是有序列表 → div[data-prose=steps](编号分步块)。没有有序列表 = 原样当代码块。
 * - ```hint 1/2:折叠提示 → div[data-prose=hint](data-level / data-total / data-at = 源码里的位置,当块序号)。
 * - ```cite file="…" page="47":来源卡 → div[data-prose=cite](data-file / data-page,正文是引文)。属性解析不了 = 原样当代码块。
 * - 未闭合的围栏(流式还在写)照旧当代码块,闭合后再换。
 * - 术语:只标正文文字节点,不进代码、链接、标题和上面三种块的头。
 */
import type { Root, RootContent, Parent, Text, Code } from 'mdast'
import type { VFile } from 'vfile'
import { parseMarkdown } from './markdownParse'
import { parseFileHref, resolveAgainst } from './wikiChat'

export type ProseKind = 'steps' | 'hint' | 'terms' | 'cite'
export interface ModeTerm { term: string; def?: string }

/** 围栏有没有收口:节点源码末行是 ``` / ~~~(至少和开头一样长)。 */
function fenceClosed(src: string, node: Code): boolean {
  const s = node.position?.start.offset, e = node.position?.end.offset
  if (s == null || e == null) return false
  const raw = src.slice(s, e)
  const open = /^[ \t]*(`{3,}|~{3,})/.exec(raw)
  if (!open) return false
  const lines = raw.replace(/\s+$/, '').split(/\r\n?|\n/)
  if (lines.length < 2) return false
  const tail = lines[lines.length - 1].replace(/^(?:[ \t]*>)*/, '') // 块引用里的收口行带 >
  if (/^( {4,}|\t)/.test(tail)) return false // 缩进四格以上的 ``` 是正文,不是收口
  const last = tail.trim()
  return last[0] === open[1][0] && /^(`{3,}|~{3,})$/.test(last) && last.length >= open[1].length
}

/** `file="a b.pdf" page="47"` → { file, page };解析不了 = null。 */
export function parseCiteMeta(meta: string | null | undefined): { file: string; page?: number } | null {
  if (!meta) return null
  const attrs: Record<string, string> = {}
  let rest = meta.trim()
  const re = /^([a-z]+)=(?:"([^"]*)"|'([^']*)'|([^\s"']+))\s*/i
  while (rest) {
    const m = re.exec(rest)
    if (!m) return null
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
    rest = rest.slice(m[0].length)
  }
  const file = attrs.file?.trim()
  if (!file) return null
  if (attrs.page == null) return { file }
  if (!/^[1-9]\d{0,5}$/.test(attrs.page.trim())) return null
  return { file, page: Number(attrs.page) }
}

/** `1/2` → { level: 1, total: 2 };解析不了 = null。 */
export function parseHintMeta(meta: string | null | undefined): { level: number; total: number } | null {
  const m = /^\s*([1-9]\d?)\s*\/\s*([1-9]\d?)\s*$/.exec(meta || '')
  if (!m) return null
  const level = Number(m[1]), total = Number(m[2])
  return level <= total ? { level, total } : null
}

const block = (kind: string, props: Record<string, unknown>, children: RootContent[]): RootContent =>
  ({ type: 'modeProse', data: { hName: 'div', hProperties: { dataProse: kind, ...props } }, children } as unknown as RootContent)

function replaceFence(node: Code, src: string, prose: ReadonlySet<string>, base: number): RootContent | null {
  const lang = node.lang || ''
  if (!prose.has(lang) || (lang !== 'steps' && lang !== 'hint' && lang !== 'cite')) return null
  if (!fenceClosed(src, node)) return null
  const at = base + (node.position?.start.offset ?? 0)
  if (lang === 'steps') {
    // 有序列表画成分步(起始号照原样,CSS 计数从 start 起);列表前后的说明文字照常画,不丢
    const kids = parseMarkdown(node.value).children
    if (!kids.some((c) => c.type === 'list' && c.ordered)) return null
    return block('steps', { dataAt: at }, kids.map((c) => (c.type === 'list' && c.ordered
      ? { ...c, data: { ...(c.data || {}), hProperties: { style: `counter-reset: mode-step ${(c.start ?? 1) - 1}` } } } as RootContent
      : c)))
  }
  if (lang === 'hint') {
    const h = parseHintMeta(node.meta)
    if (!h) return null
    return block('hint', { dataAt: at, dataLevel: h.level, dataTotal: h.total }, parseMarkdown(node.value).children)
  }
  const c = parseCiteMeta(node.meta)
  if (!c) return null
  // 只认本机文件路径:协议链接、网络共享、认不出的路径原样当代码块。能不能「打开原文」到画的时候按工作目录再判(citeTarget)。
  if (BAD.test(c.file) || !parseFileHref(c.file) || c.file.split(/[\\/]/).includes('..')) return null
  const page = c.page && /\.pdf$/i.test(c.file) ? c.page : undefined // 页码只给 PDF:别的文件不写「第 N 页」
  const text = node.value.trim()
  return block('cite', { dataAt: at, dataFile: c.file, ...(page ? { dataPage: page } : {}) },
    text ? [{ type: 'paragraph', children: [{ type: 'text', value: text }] }] : [])
}

const ABS = /^\/|^[A-Za-z]:[\\/]/
const BAD = /^(?:\\\\|\/\/)|[#|?\0]|^[a-z][a-z0-9+.-]+:/i // 网络共享、协议、会被双链解析当分隔符的 # |
const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
const same = (a: string, b: string): boolean => (/^[A-Za-z]:/.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b)

/** 来源卡「打开原文」的目标:本机文件、解析后落在某个根(会话工作目录 / 笔记库)里面才给绝对路径,否则 null(卡照画,不给打开)。 */
export function citeTarget(file: string, cwd: string | null | undefined, roots: ReadonlyArray<string | null | undefined>): string | null {
  const raw = file.trim()
  if (!raw || BAD.test(raw) || !parseFileHref(raw)) return null
  if (raw.split(/[\\/]/).includes('..')) return null
  if (!ABS.test(raw) && !cwd) return null
  const abs = norm(ABS.test(raw) ? raw : resolveAgainst(cwd!, raw))
  for (const r of roots) {
    if (!r || BAD.test(r)) continue
    const root = norm(r)
    if (!root) { if (abs.startsWith('/')) return abs; continue }
    if (same(abs.slice(0, root.length), root) && abs.length > root.length && abs[root.length] === '/') return abs
  }
  return null
}

/** 术语切词:长词优先,大小写不敏感(拉丁字母),中文按原样;拉丁字母开头 / 结尾的词要求词边界(cat 不标进 educate)。 */
export function termMatcher(terms: readonly ModeTerm[]): RegExp | null {
  const words = [...new Set(terms.map((t) => t.term.trim()).filter((w) => w.length > 0 && w.length <= 60))]
    .sort((a, b) => b.length - a.length).slice(0, 300)
  if (!words.length) return null
  const esc = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const edge = /[\p{Script=Latin}\d]/u
  return new RegExp(words.map((w) => `${edge.test(w[0]) ? '(?<![\\p{L}\\d])' : ''}${esc(w)}${edge.test(w[w.length - 1]) ? '(?![\\p{L}\\d])' : ''}`).join('|'), 'giu')
}

const NO_TERMS = new Set(['code', 'inlineCode', 'link', 'linkReference', 'heading', 'definition', 'html', 'math', 'inlineMath', 'image', 'imageReference'])

function markTerms(parent: Parent, re: RegExp, defs: Map<string, string | undefined>): void {
  parent.children = parent.children.flatMap((c: RootContent) => {
    if (c.type !== 'text') {
      if (!NO_TERMS.has(c.type) && 'children' in c) markTerms(c as Parent, re, defs)
      return [c]
    }
    const v = (c as Text).value
    re.lastIndex = 0
    if (!re.test(v)) return [c]
    re.lastIndex = 0
    const out: RootContent[] = []
    let last = 0
    for (const m of v.matchAll(re)) {
      const i = m.index ?? 0
      if (i > last) out.push({ type: 'text', value: v.slice(last, i) })
      const def = defs.get(m[0].toLowerCase())
      out.push({ type: 'modeTerm', data: { hName: 'span', hProperties: { className: ['mode-term'], ...(def ? { title: def } : {}) } }, children: [{ type: 'text', value: m[0] }] } as unknown as RootContent)
      last = i + m[0].length
    }
    if (last < v.length) out.push({ type: 'text', value: v.slice(last) })
    return out
  }) as Parent['children']
}

export interface ModeProseOptions { prose: ReadonlySet<string>; terms?: readonly ModeTerm[] | null; base?: number }

/** remark 变换(排在 wiki / 文件链接之后:链接已成 link 节点,术语不进去)。 */
export function remarkModeProse(opts: ModeProseOptions) {
  const { prose, terms, base = 0 } = opts
  const re = prose.has('terms') && terms?.length ? termMatcher(terms) : null
  const defs = new Map((terms || []).map((t) => [t.term.trim().toLowerCase(), t.def?.trim() || undefined] as const))
  return (tree: Root, file: VFile): void => {
    const src = String(file.value ?? '')
    const walk = (p: Parent): void => {
      p.children = p.children.map((c: RootContent) => {
        if (c.type === 'code') return replaceFence(c, src, prose, base) ?? c
        if ('children' in c) walk(c as Parent)
        return c
      }) as Parent['children']
    }
    walk(tree)
    if (re) markTerms(tree, re, defs)
  }
}

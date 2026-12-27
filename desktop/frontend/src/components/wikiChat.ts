// 聊天消息里的 [[双链]]:纯文本切分 + remark 插件(assistant 的 Markdown 与 user 纯文本气泡共用)。
// 消息契约(Composer [[ 选笔记时插入):`[[<vault 绝对路径>|<笔记名>]]` —— 气泡显示笔记名,agent 读到路径。
// 本模块保持纯净(只依赖 links.ts 与 excalidraw/format 的路径判定),解析/打开等副作用在 ChatWikiLink.tsx。
import { WIKILINK_RE, linkTarget } from '@amadeus-shared/links'
import { isDrawingPath } from '@amadeus-shared/excalidraw/format'

export interface WikiPiece {
  /** 原文片段(双链片段 = 含 [[ ]] 的原文)。 */
  text: string
  wiki?: { inner: string; label: string; target: string }
}

/** [[Name|alias]] → alias;[[Name#h]] / [[Name]] → 原样内文(与编辑器 wikilink.ts 同规则)。
 *  只对白板路径:末段是卡片尺寸 `|宽x高`(笔记里白板卡片改过高,`![[x.excalidraw.md|720x420]]` 被原样贴进聊天)不当别名。
 *  别的链接 `|1920x1080` 就是别名(`[[打印设置|1920x1080]]` 显示 1920x1080)。 */
export function wikiLabel(inner: string): string {
  if (isDrawingPath(inner.split('|')[0].trim())) inner = inner.replace(/\|\s*\d{2,4}x\d{2,4}\s*$/, '')
  const bar = inner.indexOf('|')
  const l = (bar === -1 ? inner : inner.slice(bar + 1)).trim()
  return l || inner.trim()
}

/** PDF 引用的**单层方括号**兜底:`[…/书.pdf#page=32]`。
 *  模型被要求写 `[[路径#page=N]]`,但库外文件的锚点是两百来字符的绝对路径、一段答案里还要重复好几次,
 *  实测(gpt-5.6-luna,08-27)会写丢一层括号 —— 那形态在 markdown 里就是一段普通文本,引用条直接消失。
 *  形态足够特征(必须以 `.pdf#page=<数字>` 收尾)才认,不会把寻常的 `[某某]` 误当引用。 */
const PDF_CITE_RE = /\[([^[\]\n]*\.pdf#page=\d+[^[\]\n]*)\]/gi

/** 行号引用的单层方括号兜底,同 PDF 那条的教训(锚点是长绝对路径,模型会写丢一层括号)。
 *  形态要求「扩展名 + #L<数字>」连写才认 —— 寻常散文里的 `[见 #L42]`、脚注 `[1]` 都不带
 *  扩展名紧贴 `#L`。行号之后只许 `|别名` 或直接收括号:放任尾随文本会把
 *  `[src/app.ts#L42 详见下文]` 这种正常散文整个吞成一条解析必败的灰链(Codex 一审)。 */
const LINE_CITE_RE = /\[([^[\]\n]*\.[A-Za-z0-9]{1,10}#L\d+(?:-L?\d+)?(?:\|[^[\]\n]*)?)\]/gi

/** 单括号行号引用的**路径头**校验(Codex 二审):`[see src/app.ts#L42]` 的前导散文也会被
 *  正则吞进 target,解析必败还吃掉原括号。判据:首个路径分隔符之前不许有空格 ——
 *  绝对路径(`/Users/x/My Docs/a.ts`)首字符就是分隔符,天然不受影响;误杀面只剩
 *  「首段目录名带空格的相对路径 + 手写单括号」这种影子形态。 */
function lineCiteHeadOk(inner: string): boolean {
  const target = inner.slice(0, inner.indexOf('#')) // LINE_CITE_RE 保证有 '#'
  const cut = target.search(/[/\\]/)
  const head = cut >= 0 ? target.slice(0, cut) : target // 裸文件名(无分隔符)整段都是头
  return !head.includes(' ')
}

/** 把一段纯文本按 [[..]](以及 PDF/行号引用的单括号兜底)切开;都没有 → 单段原文。
 *  三条形态并成一条正则:同一位置上双括号的分支排在前,`[[x]]` 不会被兜底那条抢去半截。 */
export function splitWiki(text: string): WikiPiece[] {
  if (text.indexOf('[') === -1) return [{ text }]
  // 全局正则防共享 lastIndex(与 parseWikiLinks 同款防御)
  const re = new RegExp(`${WIKILINK_RE.source}|${PDF_CITE_RE.source}|${LINE_CITE_RE.source}`, 'gi')
  const out: WikiPiece[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    // 单括号行号分支(m[3])多一道路径头校验:前导散文形态按普通文本放行,不吞括号
    if (m[3] !== undefined && !lineCiteHeadOk(m[3])) continue
    if (m.index > last) out.push({ text: text.slice(last, m.index) })
    const inner = m[1] ?? m[2] ?? m[3]
    out.push({ text: m[0], wiki: { inner, label: wikiLabel(inner), target: linkTarget(inner) } })
    last = m.index + m[0].length
  }
  if (last < text.length || !out.length) out.push({ text: text.slice(last) })
  return out
}

/** Composer [[ 选中笔记时插入的文本:`[[<vault 绝对路径>|<名字>]] ` —— splitWiki 的逆向契约。 */
export function noteRefInsert(vaultRoot: string, pagePath: string): string {
  const base = pagePath.split('/').pop()!.replace(/\.md$/i, '')
  return `[[${vaultRoot}/${pagePath}|${base}]] `
}

interface MdNode {
  type: string
  value?: string
  url?: string
  children?: MdNode[]
  data?: { hProperties?: Record<string, unknown> }
}

/** 整段只有 `![[…]]`(可连写多条,空白/换行隔开)→ 各条内文;否则 null。
 *  句中的 `![[x]]` 不算 —— 与 Amadeus 编辑器同口径:块级嵌入必须独占一段。
 *  段尾允许一截没写完的 `![[…`(tail,原样显示):流式输出里下一条还在路上时,整段若退回普通段落,
 *  已渲出的图片/视频会随每条新嵌入卸载重挂、重读一遍盘。 */
export function embedsOfParagraph(node: MdNode): { inners: string[]; tail: string } | null {
  const kids = node.children
  if (!kids?.length || !kids.every((k) => k.type === 'text' || k.type === 'break')) return null
  const text = kids.map((k) => (k.type === 'break' ? '\n' : k.value || '')).join('')
  const m = /^((?:\s*!\[\[[^\]\n]+\]\])+)\s*(!(?:\[(?:\[[^\]\n]*\]?)?)?)?$/.exec(text)
  if (!m) return null
  return { inners: [...m[1].matchAll(/!\[\[([^\]\n]+)\]\]/g)].map((x) => x[1]), tail: m[2] ?? '' }
}

/** remark 插件:text 节点里的 [[x]] → link(url=`#wiki=<inner>`),由 Markdown.tsx 的 a 组件拦截渲染。
 *  code/inlineCode/math 是独立节点类型天然不碰;link 内部不递归(双链不嵌进已有链接)。
 *  嵌入段(embedsOfParagraph)另在段落上挂 `data-embeds`,由 Markdown 的 p 组件在开了嵌入的调用点
 *  换成内联嵌入;子节点照旧变引用条 —— 没开嵌入的调用点 / 渲不了的类型就拿它兜底。 */
export function remarkWiki() {
  const SKIP = new Set(['code', 'inlineCode', 'link', 'linkReference', 'math', 'inlineMath'])
  const walk = (node: MdNode): void => {
    const kids = node.children
    if (!kids) return
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]
      if (SKIP.has(k.type)) continue
      if (k.type === 'paragraph') {
        const embeds = embedsOfParagraph(k)
        if (embeds) k.data = { ...k.data, hProperties: { ...k.data?.hProperties, dataEmbeds: JSON.stringify(embeds) } }
      }
      if (k.type !== 'text' || !k.value || k.value.indexOf('[') === -1) {
        walk(k)
        continue
      }
      const pieces = splitWiki(k.value)
      if (pieces.length === 1 && !pieces[0].wiki) continue
      const repl: MdNode[] = pieces.map((p) =>
        p.wiki
          ? { type: 'link', url: '#wiki=' + encodeURIComponent(p.wiki.inner), children: [{ type: 'text', value: p.wiki.label }] }
          : { type: 'text', value: p.text },
      )
      kids.splice(i, 1, ...repl)
      i += repl.length - 1
    }
  }
  return (tree: MdNode) => walk(tree)
}

/** 普通 Markdown 链接指向文件时的目标(D25):`src/a.ts`、`src/a.ts:12`、`a.ts:12-30`、`a.ts:12:5`(行:列,列不用)、
 *  `a.ts#L12-L20`、`file:///abs/a.ts`。GPT / Codex 系模型常这样写。网址、`#锚点`、`mailto:` 之类 → null。
 *  行号写成 0 或解不出来时只丢行号,文件照样打开。 */
export function parseFileHref(href: string, allowDirectory = false): { path: string; line?: number; end?: number; page?: number } | null {
  let s = href.trim()
  const fileUrl = /^file:\/\/\//i.test(s)
  if (fileUrl && /%(?:2f|5c)/i.test(s)) return null
  // Parse the fragment separately so %23 in a file URL stays part of the name.
  const hash = s.indexOf('#')
  const fragment = hash < 0 ? '' : s.slice(hash)
  if (fragment && !/^#(?:L\d+(?:-L?\d+)?|page=[1-9]\d*)$/i.test(fragment)) return null
  if (hash >= 0) s = s.slice(0, hash)
  // Markdown encodes Windows separators as %5C. Decode once before testing the scheme.
  try { s = fileUrl ? decodeURIComponent(s) : decodeURI(s) } catch { return null }
  if (!s || s.startsWith('#') || /[?|\x00-\x1f]/.test(s)) return null
  if (fileUrl) s = s.slice(7).replace(/^\/(?=[a-z]:[\\/])/i, '')
  // 带协议的不算文件;Windows 盘符和「文件名.扩展名:行号」长得像协议,放行
  else if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s) && !/^[^/\\:]+\.[A-Za-z0-9]{1,10}:\d/.test(s)) return null
  if (/^[\\/]{2}/.test(s)) return null
  const pdf = /^#page=([1-9]\d*)$/i.exec(fragment)
  if (pdf) return /\.pdf$/i.test(s) ? { path: s, page: Number(pdf[1]) } : null
  const m = fragment ? /^#L(\d+)(?:-L?(\d+))?$/i.exec(fragment) : /^(.+?)(?::(\d+)(?:-(\d+)|:\d+)?)?$/.exec(s)
  if (!m) return null
  const path = fragment ? s : m[1]
  const line = Number(m[fragment ? 1 : 2]) || undefined
  const end = Number(m[fragment ? 2 : 3]) || undefined
  const absolute = /^\/|^[A-Za-z]:[\\/]/.test(path)
  if (/^[a-z]:/i.test(path) && path.slice(2).includes(':')) return null
  if (!line && !/\.[A-Za-z0-9]{1,10}$/.test(path) && !(allowDirectory && absolute)) return null
  return { path, ...(line ? { line, ...(end && end > line ? { end } : {}) } : {}) }
}

/** 相对路径按会话工作目录拼成绝对路径,`.` / `..` 就地消掉;已是绝对路径原样返回。 */
export function resolveAgainst(cwd: string, path: string): string {
  if (/^\/|^[A-Za-z]:[\\/]/.test(path)) return path
  const parts = `${cwd}/${path}`.split(/[\\/]+/)
  const out: string[] = []
  for (const p of parts) {
    if (p === '.' || (p === '' && out.length)) continue
    if (p === '..') { if (out.length > 1) out.pop(); continue }
    out.push(p)
  }
  return out.join('/') || '/'
}

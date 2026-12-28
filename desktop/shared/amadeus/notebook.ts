/** 笔记本(`X.notebook.md`):目录文件的读写与合并。纯字符串进出,主进程、渲染层、同步都能用。
 *
 *  磁盘上:
 *    生物.notebook.md           目录,一篇普通 Markdown:一行 `![[k3f9x2ab.excalidraw.md]]` = 一页,行序 = 页序
 *    生物.notebook.fd/          页文件夹(笔记的 `.fd` 约定,见 frontend/src/amadeus/lib/fd.ts:改名、移动、删除、分享、
 *      k3f9x2ab.excalidraw.md     选择性同步都把它和目录当一件处理);一页 = 一份普通白板文件
 *
 *  不变量:
 *  - 目录里只写页文件的**文件名**,不写文件夹:笔记本改名后目录一个字都不用改。
 *  - 认不出的行(用户自己写的、别的编辑器加的)原样留在原位。
 *  - 读不出(没有 `forsion-notebook` 键)= null = 不知道,不是空本子:调用方不许据此写回。
 *  - 页文件先落盘再进目录;删页先出目录再动文件。中断只会多出「没排进来」的页,不会丢页。 */

const SUFFIX = /\.notebook\.md$/i
const KEY = 'forsion-notebook'
const VIEW_KEY = 'forsion-notebook-view'
const PAGE_EXT = '.excalidraw.md'
/** 整行只有一枚白板嵌入(允许列表记号、尺寸或别名)。组 1 = 引用。 */
const PAGE_LINE = /^\s*(?:[-*+]\s+)?!\[\[([^\]|#]+?\.excalidraw(?:\.md)?)\s*(?:[|#][^\]]*)?\]\]\s*$/i

const slash = (p: string): string => p.replace(/\\/g, '/')
const baseOf = (p: string): string => slash(p).split('/').pop()!

export const isNotebookPath = (p: string): boolean => SUFFIX.test(p)

/** 显示名:去掉目录和 `.notebook.md`。 */
export const notebookName = (p: string): string => baseOf(p).replace(SUFFIX, '')

/** 页文件夹:'课/生物.notebook.md' → '课/生物.notebook.fd'。 */
export const notebookFolder = (p: string): string => slash(p).replace(/\.md$/i, '.fd')

export const notebookPagePath = (notebook: string, file: string): string => `${notebookFolder(notebook)}/${file}`

export type NotebookView = 'flip' | 'vertical'

/** 这条路径是不是某本笔记本的页(只看直接放在页文件夹里的)。 */
export function notebookOfPage(path: string): { notebook: string; file: string } | null {
  const m = /^(.*\.notebook)\.fd\/([^/]+\.excalidraw\.md)$/i.exec(slash(path))
  return m ? { notebook: `${m[1]}.md`, file: m[2] } : null
}

/** 新页的文件名:随机短码,不带页号(排序时不用改名)。 */
export function newPageFile(taken: Iterable<string> = [], random: () => number = Math.random): string {
  const used = new Set([...taken].map((f) => f.toLowerCase()))
  for (;;) {
    const id = Array.from({ length: 8 }, () => Math.floor(random() * 36).toString(36)).join('')
    if (!used.has(id + PAGE_EXT)) return id + PAGE_EXT
  }
}

export const newNotebookText = (files: readonly string[]): string =>
  ['---', `${KEY}: 1`, '---', '', ...files.map(lineOf), ''].join('\n')

const lineOf = (file: string): string => `![[${file}]]`

/** 这一行是哪一页;不是页 → null。 */
function pageOfLine(line: string): string | null {
  const m = PAGE_LINE.exec(line)
  if (!m) return null
  const name = baseOf(m[1].trim())
  return /\.md$/i.test(name) ? name : `${name}.md`
}

function hasKey(text: string): boolean {
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  return !!fm && new RegExp(`^${KEY}\\s*:\\s*1\\s*$`, 'm').test(fm[1])
}

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n')

interface FrontmatterLine { line: string; start: number; end: number; after: number }
const VIEW_LINE = /^(forsion-notebook-view[ \t]*:[ \t]*)(?:"([^"]*)"|([^\s#]*))(.*)$/
function frontmatterLines(text: string): FrontmatterLine[] {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text)
  if (!match) return []
  const start = match.index + match[0].indexOf(match[1])
  const lines: FrontmatterLine[] = []
  let offset = 0
  for (const raw of match[1].match(/[^\r\n]*(?:\r\n|\n|$)/g) ?? []) {
    if (!raw) break
    const line = raw.replace(/\r?\n$/, '')
    const at = start + offset
    const end = at + line.length
    let after = at + raw.length
    if (after === end) after += text.startsWith('\r\n', end) ? 2 : text.startsWith('\n', end) ? 1 : 0
    lines.push({ line, start: at, end, after })
    offset += raw.length
  }
  return lines
}

interface NotebookViewInfo { lines: FrontmatterLine[]; line: FrontmatterLine | null; raw: string | null; view: NotebookView; match: RegExpExecArray | null }

function notebookViewInfo(text: string): NotebookViewInfo {
  const lines = frontmatterLines(text)
  const line = lines.find((entry) => VIEW_LINE.test(entry.line)) ?? null
  const match = line && VIEW_LINE.exec(line.line)
  const raw = line?.line ?? null
  const value = match?.[2] ?? match?.[3]
  return { lines, line, raw, view: value === 'vertical' ? 'vertical' : 'flip', match }
}

function insertViewLine(text: string, lines: readonly FrontmatterLine[], line: string): string {
  const key = lines.find((entry) => /^forsion-notebook\s*:\s*1\s*$/.test(entry.line))
  return key ? text.slice(0, key.after) + line + eolOf(text) + text.slice(key.after) : text
}

function setNotebookViewText(text: string, view: NotebookView): string {
  const info = notebookViewInfo(text)
  if (info.view === view) return text
  if (info.line && info.match) {
    const quote = info.match[2] === undefined ? '' : '"'
    const line = `${info.match[1]}${quote}${view}${quote}${info.match[4]}`
    return text.slice(0, info.line.start) + line + text.slice(info.line.end)
  }
  return insertViewLine(text, info.lines, `${VIEW_KEY}: ${view}`)
}

function applyNotebookViewLine(text: string, raw: string | null): string {
  const info = notebookViewInfo(text)
  if (!raw) return info.line ? text.slice(0, info.line.start) + text.slice(info.line.after) : text
  if (info.line) return info.raw === raw ? text : text.slice(0, info.line.start) + raw + text.slice(info.line.end)
  return insertViewLine(text, info.lines, raw)
}

/** Effective view stored in the notebook directory. Unknown or absent values use the legacy flip view. */
export function readNotebookView(text: string): NotebookView | null {
  if (!hasKey(text)) return null
  return notebookViewInfo(text).view
}

/** 页序(文件名)。同一页写了两行的只算第一行。不是笔记本目录 → null。 */
export function readNotebook(text: string): string[] | null {
  if (!hasKey(text)) return null
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const file = pageOfLine(line)
    if (!file || seen.has(file.toLowerCase())) continue
    seen.add(file.toLowerCase())
    out.push(file)
  }
  return out
}

/** 改成这个页序,页以外的行不动:去掉的页连行删掉;新加的页紧跟在它前一页那行后面;顺序变了的页在原来那些行里换位置。 */
export function withPages(text: string, files: readonly string[]): string | null {
  if (readNotebook(text) === null) return null
  const eol = eolOf(text)
  const want = [...new Map(files.map((f) => [f.toLowerCase(), f])).values()]
  const wanted = new Set(want.map((f) => f.toLowerCase()))
  const seen = new Set<string>()
  const rows = text.split(/\r?\n/).map((line) => ({ line, page: pageOfLine(line)?.toLowerCase() ?? null })).filter(({ page }) => {
    if (!page) return true
    if (!wanted.has(page) || seen.has(page)) return false
    seen.add(page)
    return true
  })
  const old = new Map(rows.filter((r) => r.page).map((r) => [r.page!, r]))
  const order = want.filter((f) => old.has(f.toLowerCase())).map((f) => old.get(f.toLowerCase())!)
  let next = 0
  const out = rows.map((r) => (r.page ? order[next++] : r))
  want.forEach((f, i) => {
    const page = f.toLowerCase()
    if (old.has(page)) return
    const row = { line: lineOf(f), page }
    if (i > 0) {
      const before = want[i - 1].toLowerCase()
      out.splice(out.findIndex((r) => r.page === before) + 1, 0, row)
      return
    }
    const first = out.findIndex((r) => r.page)
    if (first >= 0) return void out.splice(first, 0, row)
    // 一页都没有:接在正文末尾,留一个空行
    while (out.length && !out[out.length - 1].line.trim()) out.pop()
    out.push({ line: '', page: null }, row, { line: '', page: null })
  })
  return out.map((r) => r.line).join(eol)
}

export type NotebookEdit =
  /** after:插在这一页后面;null = 最前面;不给或那一页已经不在 = 最后面。 */
  | { op: 'insert'; files: readonly string[]; after?: string | null }
  | { op: 'remove'; files: readonly string[] }
  | { op: 'move'; files: readonly string[]; after?: string | null }
  | { op: 'view'; view: NotebookView }

const place = (rest: readonly string[], files: readonly string[], after: string | null | undefined): string[] => {
  const at = after === null ? 0 : rest.findIndex((f) => f.toLowerCase() === after?.toLowerCase()) + 1 || rest.length
  return [...rest.slice(0, at), ...files, ...rest.slice(at)]
}

/** 在此刻的目录上做一次改动。按页说话、不按行号:别的设备刚插过页时,重做同一次改动仍然落在对的地方。
 *  读不出 → null;没有要改的 → 原文。 */
export function editNotebook(text: string, edit: NotebookEdit): string | null {
  const pages = readNotebook(text)
  if (!pages) return null
  if (edit.op === 'view') return setNotebookViewText(text, edit.view)
  const named = new Set(edit.files.map((f) => f.toLowerCase()))
  const has = new Set(pages.map((f) => f.toLowerCase()))
  const rest = pages.filter((f) => !named.has(f.toLowerCase()))
  let next: string[]
  if (edit.op === 'remove') next = rest
  else if (edit.op === 'insert') next = place(pages, edit.files.filter((f) => !has.has(f.toLowerCase())), edit.after)
  else next = place(rest, edit.files.filter((f) => has.has(f.toLowerCase())), edit.after)
  return next.length === pages.length && next.every((f, i) => f === pages[i]) ? text : withPages(text, next)
}

/** 两边都改了目录时按页合并。base = 分开之前的那一版(null = 没有)。
 *  - 任何一边新加的页都留下;一边删掉、另一边没动的页去掉。
 *  - 只有一边排过序就用它的顺序;两边都排过,用 ours 的。
 *  - 页以外的文字只有一边改过就用那一边的;两边都改了 → null,交给调用方按普通文件的冲突处理。 */
export function mergeNotebooks(ours: string, base: string | null, theirs: string): string | null {
  const o = readNotebook(ours)
  const t = readNotebook(theirs)
  if (!o || !t) return null
  const b = base === null ? [] : readNotebook(base)
  if (!b) return null
  const set = (xs: readonly string[]): Set<string> => new Set(xs.map((f) => f.toLowerCase()))
  const [so, st, sb] = [set(o), set(t), set(b)]
  const kept = (f: string): boolean => {
    const k = f.toLowerCase()
    return so.has(k) && st.has(k) ? true : !sb.has(k)
  }
  const both = (xs: readonly string[], other: Set<string>): string => xs.filter((f) => sb.has(f.toLowerCase()) && other.has(f.toLowerCase())).join('\n').toLowerCase()
  const theirsLead = both(o, so) === both(b, so) && both(t, st) !== both(b, st)
  const [lead, follow] = theirsLead ? [t, o] : [o, t]
  const pages = lead.filter(kept)
  follow.forEach((f, i) => {
    if (!kept(f) || pages.some((x) => x.toLowerCase() === f.toLowerCase())) return
    // 跟在它原来的前一页后面;前面几页都没了就放最前
    let at = 0
    for (let k = i - 1; k >= 0; k--) {
      const j = pages.findIndex((x) => x.toLowerCase() === follow[k].toLowerCase())
      if (j >= 0) { at = j + 1; break }
    }
    pages.splice(at, 0, f)
  })
  const [vo, vt, vb] = [notebookViewInfo(ours), notebookViewInfo(theirs), base === null ? null : notebookViewInfo(base)]
  const prose = (text: string, info: NotebookViewInfo): string => {
    const viewLines = new Set(info.lines.filter((line) => VIEW_LINE.test(line.line)).map((line) => line.line))
    let inFrontmatter = false
    let firstLine = true
    return text.split(/\r?\n/).filter((line) => {
      const plain = firstLine ? line.replace(/^\uFEFF/, '') : line
      firstLine = false
      if (plain === '---' && !inFrontmatter) inFrontmatter = true
      else if (plain === '---' && inFrontmatter) inFrontmatter = false
      return !pageOfLine(line) && !(inFrontmatter && viewLines.has(line))
    }).join('\n').trim()
  }
  const [po, pt, pb] = [prose(ours, vo), prose(theirs, vt), base === null ? null : prose(base, vb!)]
  if (po !== pt && pb !== po && pb !== pt) return null
  const merged = withPages(po === pt || pb === pt ? ours : theirs, pages)
  if (merged === null) return null
  const raw = base === null
    ? vo.raw ?? vt.raw
    : vo.raw !== vb!.raw && vt.raw === vb!.raw ? vo.raw
    : vt.raw !== vb!.raw && vo.raw === vb!.raw ? vt.raw
    : vo.raw
  return applyNotebookViewLine(merged, raw)
}

/** 页文件夹里有、目录里没有的页(中断的加页、别处拷进来的文件)。 */
export function loosePages(notebook: string, pages: readonly string[], files: readonly string[]): string[] {
  const listed = new Set(pages.map((f) => f.toLowerCase()))
  return files
    .map((p) => notebookOfPage(p))
    .filter((x): x is { notebook: string; file: string } => !!x && x.notebook === slash(notebook) && !listed.has(x.file.toLowerCase()))
    .map((x) => x.file)
    .sort((a, b) => a.localeCompare(b))
}

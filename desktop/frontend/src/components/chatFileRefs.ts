import type { Root, Nodes, PhrasingContent } from 'mdast'
import type { AgentConfig, TanguDesktopConfig, UiMessage } from '../../../../tangu-agent/src/contracts/clientTypes'
import { isHostPath } from '@amadeus-shared/pdfLink'
import { parseFileHref, resolveAgainst } from './wikiChat'

export interface ChatFileSource extends Pick<UiMessage, 'toolEvents' | 'displayFiles'> {
  sessionId: string
  cfg: TanguDesktopConfig
  execMode: AgentConfig['execMode']
  local: boolean
  cwd?: string
}

const slash = (path: string) => path.replace(/\\/g, '/')
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// A mention in prose never authorizes a disk read. Only index files handled by
// this reply. Do not guess between equally named files or borrow a team member's cwd.
export function chatFileIndex(source: ChatFileSource, vault?: string | null) {
  const paths = new Set<string>()
  const byName = new Map<string, string | null>()
  const windows = /^[a-z]:[\\/]/i.test(source.cwd ?? '') || (typeof navigator !== 'undefined' && /^Win/.test(navigator.platform))
  const cwd = source.cwd && slash(source.cwd).replace(/\/$/, '')
  function add(value: unknown) {
    if (typeof value !== 'string' || !value || value.length > 2048 || /[|#[\]\r\n\0]/.test(value) || /^(?:~|[\\/]{2})/.test(value)) return
    // Match hostShell.fromShellPath on Windows. Keep the spelling used by Git Bash as an alias.
    const drive = windows && /^\/([a-z])\/(.+)$/i.exec(value)
    const shellPath = drive ? drive[1].toUpperCase() + ':/' + drive[2] : value
    const abs = isHostPath(shellPath) ? slash(shellPath) : cwd && isHostPath(cwd) ? resolveAgainst(cwd, value) : ''
    if (!abs || /\/\.\.?(?:\/|$)/.test(abs) || !/\.[a-z\d]{1,12}$/i.test(abs)) return
    const name = abs.slice(abs.lastIndexOf('/') + 1)
    const external = !vault || !abs.startsWith(slash(vault) + '/')
    if (external) paths.add(abs)
    for (const alias of [abs, name, ...(drive ? [value] : []), ...(cwd && abs.startsWith(cwd + '/') ? [abs.slice(cwd.length + 1), './' + abs.slice(cwd.length + 1)] : []),
      abs.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)\//, '~/')]) {
      for (const key of /^[A-Za-z]:\//.test(abs) ? [alias, alias.replaceAll('/', '\\')] : [alias]) {
        byName.set(key, !external || (byName.has(key) && byName.get(key) !== abs) ? null : abs)
      }
    }
  }
  const localChat = source.local && source.execMode === 'host'
  if (localChat) {
    for (const f of source.displayFiles ?? []) if (!f.dataUrl && (!f.sourceSessionId || f.sourceSessionId === source.sessionId)) add(f.path)
    for (const e of source.toolEvents ?? []) {
      if (!e.done || e.result == null || /^Error[:\s]/i.test(e.result) || e.parked || e.isError || !e.arguments || !['read_file', 'read_document', 'write_file', 'edit_file', 'multi_edit', 'view_image', 'display_file'].includes(e.name)) continue
      try { add(JSON.parse(e.arguments).path) } catch { /* truncated tool input */ }
    }
  }
  const keys = [...byName.keys()].filter(k => byName.get(k)).sort((a, b) => b.length - a.length)
  // Keep large tool histories bounded. Explicit links still work.
  const pattern = keys.length && keys.join('').length <= 64000
    ? new RegExp('(^|[\\s(（【「“‘，。；：、])(' + keys.map(escape).join('|') + ')(#page=[1-9]\\d*|#L[1-9]\\d*(?:-L?\\d+)?|:[1-9]\\d*(?:-\\d+)?)?(?=$|[\\s)）】」”’，。；：、！？,;!?]|\\.(?:\\s|$))', 'g')
    : null
  return { paths, pattern, byName, source, localChat }
}
export type ChatFileIndex = ReturnType<typeof chatFileIndex>

// A backslash before the wiki alias separator would escape it (including C:\).
export const pathWithLabel = (path: string, label: string) => path.replace(/\\$/, '/') + '|' + label

// Absolute workspace references cannot be shortened against a different device's vault.
export function citationRoot(root: string | null, target: string, index?: ChatFileIndex) {
  return index && !index.source.local && isHostPath(target) ? null : root
}

const command = /^\s*(?:[$>]\s+|(?:[\w.-]+\s+-\S*|rg|grep|find|sed|awk|cat|cd|cp|mv|rm|ls|less|head|tail|open|vim|git|node|python3?|bash|sh|source|sudo|dir|start|explorer|type|copy|del|move|pushd|powershell)\s+)/m

// A drive path needs no tool result to be clickable. Keep quoted paths and code
// spans intact, but stop at punctuation or whitespace in ordinary prose.
const driveToken = /(?:file:\/\/\/|[a-z]:[\\/])/i
const drive = driveToken.source
const prosePath = new RegExp([
  // CommonMark leaves a link in a text node if it contains unescaped spaces
  // or a final backslash that escaped the closing parenthesis.
  '\\[([^\\[\\]\\r\\n|]+)\\]\\(((?:' + drive + '|/)[^()\\r\\n]*)\\)',
  '(?:^|[\\s(（【「，。；：、])(?:' + [
    '["“](' + drive + '[^"”\\r\\n]*)["”]',
    "['‘](" + drive + "[^'’\\r\\n]*)['’]",
    '(' + drive + '[^\\s<>"\\x27“”‘’()（）【】「」，。；：、！？,;!?]*?)(?=$|[\\s)）】」，。；：、！？,;!?]|\\.(?:\\s|$))',
  ].join('|') + ')',
].join('|'), 'gi')

export function chatPathPieces(text: string, inlineCode = false) {
  const parts: { text: string; inner?: string; alias?: string }[] = []
  if ((!driveToken.test(text) && !text.includes('](/')) || (!inlineCode && command.test(text))) return parts
  const pattern = inlineCode ? /^((?:file:\/\/\/|[a-z]:[\\/])[^\r\n]*)$/gi : prosePath
  let pos = 0
  for (const m of text.matchAll(pattern)) {
    const alias = inlineCode ? undefined : m[1]
    const label = inlineCode ? m[1] : m[2] ?? m[3] ?? m[4] ?? m[5]
    if (label.length > 2048 || /[|<>*?[\]]/.test(label)) continue
    // A literal percent in a native path is not a URL escape.
    const file = parseFileHref(/^file:/i.test(label) ? label : label.replaceAll('%', '%25'), true)
    if (!file) continue
    const suffix = file.page ? '#page=' + file.page : file.line ? '#L' + file.line + (file.end ? '-L' + file.end : '') : ''
    const start = m.index! + (alias ? 0 : m[0].indexOf(label))
    if (start > pos) parts.push({ text: text.slice(pos, start) })
    parts.push({ text: alias ? m[0] : label, inner: file.path.includes('#') ? label : file.path + suffix, alias })
    pos = start + (alias ? m[0].length : label.length)
  }
  if (pos && pos < text.length) parts.push({ text: text.slice(pos) })
  return parts
}

// Applied to the cloned Markdown tree after remarkWiki. Never rewrite prompt
// text, code blocks, command snippets, existing links or math.
export function remarkFileRefs(index: ChatFileIndex) {
  const { pattern, byName } = index
  function walk(node: Nodes): void {
    if (!index.localChat || !('children' in node) || node.type === 'link' || node.type === 'linkReference') return
    const children = node.children
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (child.type !== 'text' && child.type !== 'inlineCode') { walk(child); continue }
      const text = child.value
      if (child.type === 'text' && command.test(text)) continue
      if (!pattern && !driveToken.test(text)) continue
      const parts: PhrasingContent[] = []
      let end = 0
      for (const m of pattern ? text.matchAll(pattern) : []) {
        if (child.type === 'inlineCode' && m[0] !== text) continue
        const path = byName.get(m[2])
        if (!path) continue
        let suffix = m[3] || ''
        if (suffix && /^#page=/.test(suffix) !== /\.pdf$/i.test(path)) continue
        if (suffix.startsWith(':')) suffix = '#L' + suffix.slice(1).replace('-', '-L')
        const before = text.slice(end, m.index! + m[1].length)
        if (before) parts.push({ type: 'text', value: before })
        end = m.index! + m[0].length
        if (!suffix && /\.pdf$/i.test(path)) {
          const next = children[i + 1]
          const tail = child.type === 'inlineCode' && next?.type === 'text' ? next : null
          const page = /^\s*第\s*([1-9]\d*)\s*页/.exec(tail ? tail.value : text.slice(end))
          if (page) {
            suffix = '#page=' + page[1]
            if (tail) tail.value = tail.value.slice(page[0].length)
            else end += page[0].length
          }
        }
        parts.push({ type: 'link', url: '#wiki=' + encodeURIComponent(path + suffix), children: [{ type: 'text', value: m[2] }] })
      }
      if (end < text.length) parts.push({ type: 'text', value: text.slice(end) })
      // Preserve evidence-based aliases and PDF hints above. Never add a path
      // inferred from text to index.paths, which would grant hover reads.
      for (let j = parts.length - 1; j >= 0; j--) {
        const part = parts[j]
        if (part.type !== 'text') continue
        const pieces = chatPathPieces(part.value, child.type === 'inlineCode')
        if (pieces.length) parts.splice(j, 1, ...pieces.map<PhrasingContent>(p => p.inner
          ? { type: 'link', url: '#wiki=' + encodeURIComponent(p.alias ? pathWithLabel(p.inner, p.alias) : p.inner), children: [{ type: 'text', value: p.text }] }
          : { type: 'text', value: p.text }))
      }
      if (!parts.some(p => p.type === 'link')) continue
      children.splice(i, 1, ...parts)
      i += parts.length - 1
    }
  }
  return (tree: Root) => walk(tree)
}

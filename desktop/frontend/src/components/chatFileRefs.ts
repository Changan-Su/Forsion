import type { Root, Nodes, PhrasingContent } from 'mdast'
import type { AgentConfig, TanguDesktopConfig, ToolEvent, UiMessage } from '../../../../tangu-agent/src/contracts/clientTypes'
import { isHostPath } from '@amadeus-shared/pdfLink'
import { resolveAgainst } from './wikiChat'

export interface ChatFileSource extends Pick<UiMessage, 'toolEvents' | 'displayFiles'> {
  sessionId: string
  cfg: TanguDesktopConfig
  execMode: AgentConfig['execMode']
  local: boolean
  cwd?: string
}

const FILE_REFERENCE_TOOLS = new Set(['read_file', 'read_document', 'write_file', 'edit_file', 'multi_edit', 'view_image', 'display_file'])

const isFileReference = (event: ToolEvent): event is ToolEvent & { arguments: string } =>
  event.done && event.result != null && !/^Error[:\s]/i.test(event.result) && !event.parked && !event.isError &&
  !!event.arguments && FILE_REFERENCE_TOOLS.has(event.name)

// tool_stream 只替换正在输出的调用，已完成的参数无需再序列化。
export function fileReferenceEvents(events: readonly ToolEvent[] | undefined, previous: ToolEvent[]): ToolEvent[] {
  const all = events ?? []
  let count = 0
  for (const event of all) {
    const prior = previous[count]
    if (event !== prior) {
      if (!isFileReference(event)) continue
      if (!prior || prior.id !== event.id || prior.name !== event.name || prior.arguments !== event.arguments) {
        return all.filter(isFileReference)
      }
    }
    count++
  }
  return count === previous.length ? previous : previous.slice(0, count)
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
  if (source.local && source.execMode === 'host') {
    for (const f of source.displayFiles ?? []) if (!f.dataUrl && (!f.sourceSessionId || f.sourceSessionId === source.sessionId)) add(f.path)
    for (const e of source.toolEvents ?? []) {
      if (!isFileReference(e)) continue
      try { add(JSON.parse(e.arguments).path) } catch { /* truncated tool input */ }
    }
  }
  const keys = [...byName.keys()].filter(k => byName.get(k)).sort((a, b) => b.length - a.length)
  // Keep large tool histories bounded. Explicit links still work.
  const pattern = keys.length && keys.join('').length <= 64000
    ? new RegExp('(^|[\\s(（【「“‘，。；：、])(' + keys.map(escape).join('|') + ')(#page=[1-9]\\d*|#L[1-9]\\d*(?:-L?\\d+)?|:[1-9]\\d*(?:-\\d+)?)?(?=$|[\\s)）】」”’，。；：、！？,;!?]|\\.(?:\\s|$))', 'g')
    : null
  return { paths, pattern, byName, source }
}
export type ChatFileIndex = ReturnType<typeof chatFileIndex>

// Absolute workspace references cannot be shortened against a different device's vault.
export function citationRoot(root: string | null, target: string, index?: ChatFileIndex) {
  return index && !index.source.local && isHostPath(target) ? null : root
}

// Applied to the cloned Markdown tree after remarkWiki. Never rewrite prompt
// text, code blocks, command snippets, existing links or math.
export function remarkFileRefs(index: ChatFileIndex) {
  const { pattern, byName } = index
  function walk(node: Nodes): void {
    if (!pattern || !('children' in node) || node.type === 'link' || node.type === 'linkReference') return
    const children = node.children
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (child.type !== 'text' && child.type !== 'inlineCode') { walk(child); continue }
      const text = child.value
      if (child.type === 'text' && /^\s*(?:[$>]\s+|(?:[\w.-]+\s+-\S*|rg|grep|find|sed|awk|cat|cd|cp|mv|rm|ls|less|head|tail|open|vim|git|node|python3?|bash|sh|source|sudo)\s+)/m.test(text)) continue
      const parts: PhrasingContent[] = []
      let end = 0
      for (const m of text.matchAll(pattern)) {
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
      if (!parts.length) continue
      if (end < text.length) parts.push({ type: 'text', value: text.slice(end) })
      children.splice(i, 1, ...parts)
      i += parts.length - 1
    }
  }
  return (tree: Root) => walk(tree)
}

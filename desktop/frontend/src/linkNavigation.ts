import { canPreview, linkPreviewEnabled, previewSnapshot, workspace, type LinkMode, type OpenTarget } from '@lcl/engine'
import { normPath } from '@amadeus-shared/assets'
import { parseBlockSubpath, parseMediaLinkInner, parsePdfLinkInner, type MediaLoc } from '@amadeus-shared/pdfLink'
import { resolveWikiTarget, type WikiTarget } from '@amadeus/lib/wikiTarget'
import type { LinkRequest } from '@amadeus/lib/linkRequest'
import { usePageStore } from '@amadeus/store/pageStore'
import { fileViewRef, revealNoteSubpath } from './amadeusNav'

/** Keep the view selected by the vault (including plugin overrides), with its landing position. */
export function linkView(target: WikiTarget, inner: string, mediaLocation?: MediaLoc): OpenTarget | null {
  if (target.kind !== 'note' && target.kind !== 'file') return null
  const view = fileViewRef(target.path)
  if (!view) return null
  if (target.kind === 'note' && target.subpath && view.type === 'amadeus-editor') view.params.wikiSubpath = target.subpath
  if (view.type === 'amadeus-pdf' || view.type === 'amadeus-plugin-file') {
    const pdf = parsePdfLinkInner(inner)?.loc
    if (pdf) Object.assign(view.params, { page: pdf.page, q: pdf.q })
  }
  if (view.type === 'amadeus-media') {
    const loc = mediaLocation ?? parseMediaLinkInner(inner)?.loc
    if (loc) Object.assign(view.params, { at: loc.at, to: loc.to })
  }
  return view
}

export function followView(view: OpenTarget | null, mode?: LinkMode): boolean {
  if (!view || !canPreview(view.type)) return false
  if (!mode && !linkPreviewEnabled() && !previewSnapshot()) return false
  void workspace.open(view, { mode })
  return true
}

/** 插件 `ctx.app.openNote(path, { preview: true, heading })` 的落点(12-19):一篇 `.md` 笔记 + 标题 → 编辑器视图,
 *  标题照 `[[笔记#标题]]` 写进 wikiSubpath。不是笔记编辑器开的(白板 / 插件文件类型)不给,交回整页那条路;
 *  长得像块锚的标题(`^abc`、`#^abc`)在 wikiSubpath 里会被当成块,也交回整页(那边按标题文本跳)。 */
export function noteView(path: string, heading?: string): OpenTarget | null {
  const view = fileViewRef(path)
  if (!view || view.type !== 'amadeus-editor') return null
  if (heading) {
    if (heading.trimStart().startsWith('^') || parseBlockSubpath(heading)) return null
    view.params.wikiSubpath = heading
  }
  return view
}

/** 先试链接预览栈,开成了才回 true;用户关了「链接预览」(哪怕此刻开着一张预览卡)、这里挂不了预览卡、
 *  或预览栈拒了这次(比如正忙着存盘切换)都回 false,调用方照旧整页开。不用 followView:它不看打开结果,
 *  而且预览卡开着时会无视开关往栈里推(正文链接要那样,插件的 preview 选项按文档跟开关走)。 */
export async function previewNote(path: string, heading?: string): Promise<boolean> {
  const view = noteView(path, heading)
  if (!view || !linkPreviewEnabled() || !canPreview(view.type)) return false
  try {
    return (await workspace.open(view, { mode: 'preview' })).ok
  } catch { return false }
}

export function followFile(path: string, params?: Record<string, unknown>, newTab?: boolean): boolean {
  const view = fileViewRef(path)
  if (!view) return false
  Object.assign(view.params, params)
  return followView(view, newTab ? 'newTab' : undefined)
}

// Match the host's attachment rules. For duplicate bare names only its directory walk
// can choose the winner. Leave that click with the host instead of guessing from the page.
export function attachmentPath(files: string[], src: string, name: string): string | undefined {
  const slash = (s: string): string => s.replace(/\\/g, '/')
  const ref = slash(name)
  if (!ref.includes('/')) {
    const hits = files.filter(p => slash(p).split('/').pop()?.toLowerCase() === ref.toLowerCase())
    return hits.length === 1 ? hits[0] : undefined
  }
  const rel = normPath([...slash(src).split('/').slice(0, -1), ref].join('/'))
  return files.find(p => slash(p) === rel) ?? files.find(p => slash(p) === normPath(ref))
}

export function followLink({ inner, src, attachment, newTab, split }: LinkRequest): boolean {
  const { pages, files } = usePageStore.getState()
  let target: WikiTarget
  if (attachment) {
    // Markdown paths are relative to the owning note. Never open a same-named file elsewhere.
    if (!src || /^(?:[a-z]+:|[/\\])/i.test(inner)) return false
    let name = inner.split('#')[0]
    try { name = decodeURIComponent(name) } catch { return false }
    const path = attachmentPath(files, src, name)
    if (!path) return false
    target = { kind: 'file', path }
  } else {
    target = resolveWikiTarget(inner, pages, files, src)
    if (!newTab && !split && target.kind === 'note' && target.path === src) {
      const stack = previewSnapshot()
      const entry = stack?.entries[stack.index]
      if (!target.subpath || !entry || entry.params.notePath !== src) return false
      void revealNoteSubpath(target.path, target.subpath, entry.id)
      return true
    }
  }
  return followView(linkView(target, inner), newTab ? 'newTab' : split ? 'split' : undefined)
}

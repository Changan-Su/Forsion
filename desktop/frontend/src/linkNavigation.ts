import { canPreview, linkPreviewEnabled, previewSnapshot, workspace, type LinkMode, type OpenTarget } from '@lcl/engine'
import { normPath } from '@amadeus-shared/assets'
import { parseMediaLinkInner, parsePdfLinkInner, type MediaLoc } from '@amadeus-shared/pdfLink'
import { resolveWikiTarget, type WikiTarget } from '@amadeus/lib/wikiTarget'
import type { LinkRequest } from '@amadeus/lib/linkRequest'
import { usePageStore } from '@amadeus/store/pageStore'
import { fileViewRef } from './amadeusNav'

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

export function followFile(path: string, params?: Record<string, unknown>, newTab?: boolean): boolean {
  const view = fileViewRef(path)
  if (!view) return false
  Object.assign(view.params, params)
  return followView(view, newTab ? 'newTab' : undefined)
}

export function followLink({ inner, src, attachment, newTab, split }: LinkRequest): boolean {
  const { pages, files } = usePageStore.getState()
  let target: WikiTarget
  if (attachment) {
    // Markdown paths are relative to the owning note. Never open a same-named file elsewhere.
    if (!src || /^(?:[a-z]+:|[/\\])/i.test(inner)) return false
    let name = inner.split('#')[0]
    try { name = decodeURIComponent(name) } catch { return false }
    const path = normPath([...src.split('/').slice(0, -1), name].join('/'))
    if (!files.includes(path)) return false
    target = { kind: 'file', path }
  } else {
    target = resolveWikiTarget(inner, pages, files, src)
    if (!newTab && !split && target.kind === 'note' && target.path === src) return false
  }
  return followView(linkView(target, inner), newTab ? 'newTab' : split ? 'split' : undefined)
}

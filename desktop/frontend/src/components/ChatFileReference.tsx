import { createContext, useEffect, useState, type ReactNode } from 'react'
import { canLocateHostFile, locateHostFile } from '../hostFileLocate'
import { LocateFixed, Columns2, Copy, ExternalLink, Eye, FolderOpen, Link2, MessageSquarePlus, Plus } from 'lucide-react'
import { useHoverCard } from '@lcl/components'
import { openMenu, type SheetMenuItem } from '@lcl/engine'
import type { LineLoc } from '@amadeus-shared/pdfLink'
import { registerMessages, useI18n } from '../i18n'
import { hostFsForSession } from '../services/engine/hostFs'
import { previewKindFor, b64ToBytes } from '../services/fileKinds'
import { notifyApp } from '../stores/notificationStore'
import { newTabOf } from '../views/itemSelect'
import { PATHS_MIME } from './chatDragRef'
import type { ChatFileIndex } from './chatFileRefs'
import { PdfPagePreview } from './PdfPagePreview'
import './chatFileReference.css'
// 与 shared/amadeus/builtinTypes 的 isExternalBridgeType 同一张表(Tangu 界面包不新引宿主模块,check:tanguboundary)
const isExternalBridgeType = (p: string): boolean => /\.(pdf|docx|xlsx|pptx)$/i.test(p)

export const ChatFileContext = createContext<ChatFileIndex | undefined>(undefined)
registerMessages({
  'fileRef.here': { zh: '本机', en: 'Local' },
  'fileRef.remote': { zh: '远程工作区', en: 'Remote workspace' },
  'fileRef.page': { zh: '第 {n} 页', en: 'Page {n}' },
  'fileRef.peek': { zh: '预览', en: 'Preview' },
  'fileRef.tab': { zh: '在新标签页打开', en: 'Open in new tab' },
  'fileRef.split': { zh: '在分屏中打开', en: 'Open in split view' },
  'fileRef.default': { zh: '用默认应用打开', en: 'Open in default app' },
  'fileRef.finder': { zh: '在 Finder 中显示', en: 'Show in Finder' },
  'fileRef.folder': { zh: '在文件管理器中显示', en: 'Show in file manager' },
  'fileRef.add': { zh: '引用到下一条消息', en: 'Add to next message' },
  'fileRef.wiki': { zh: '复制为双链', en: 'Copy as wikilink' },
  'fileRef.copy': { zh: '复制完整路径', en: 'Copy full path' },
  'fileRef.failed': { zh: '无法预览，文件可能已移动或无权访问', en: 'Preview unavailable. The file may have moved or access is restricted.' },
  'fileRef.large': { zh: '文件较大，点击打开查看', en: 'Large file. Click to open.' },
  'fileRef.click': { zh: '点击打开文件', en: 'Click to open file' },
  'fileRef.openFolder': { zh: '打开文件夹', en: 'Open folder' },
  'fileRef.openPath': { zh: '点击打开文件或文件夹', en: 'Click to open file or folder' },
  'fileRef.pathError': { zh: '无法打开此路径，请检查它是否存在以及你是否有访问权限。', en: 'Cannot open this path. Check that it exists and you have access.' },
  'fileRef.error': { zh: '操作未完成', en: 'Could not complete action' },
})

interface Reference {
  index: ChatFileIndex
  path: string
  line?: LineLoc | null
  page?: number
  quote?: string
  inner: string
  children: ReactNode
  open?: (nt?: { newTab: true }) => Promise<void>
}

const maxBytes = 12 * 1024 * 1024
const fail = (err: unknown) => notifyApp({ text: String(err), level: 'error' })

// Mounted only while the shared hover surface is open. No byte cache across sessions.
function FileExcerpt({ path, index, page, line }: Reference) {
  const { t } = useI18n()
  const [body, setBody] = useState<ReactNode>('…')
  useEffect(() => {
    let live = true
    const show = (value: ReactNode) => { if (live) setBody(value) }
    const unavailable = () => show(t('fileRef.failed'))
    void (async () => {
      const fs = hostFsForSession(index.source.sessionId)
      if (!fs?.local || !index.localChat || !index.paths.has(path.replace(/\\/g, '/'))) return show(t('fileRef.openPath'))
      // The host checks MAX_PREVIEW_BYTES before reading; keep a smaller decode budget here.
      const data = await fs.readHostFile(path)
      if (!live) return
      if (data.tooLarge || data.size > maxBytes) return show(t('fileRef.large'))
      const kind = previewKindFor(data.mimeType, path)
      if (kind === 'pdf') return show(<PdfPagePreview bytes={b64ToBytes(data.content)} pageNumber={page} onFail={unavailable} />)
      if (kind === 'image' && /^image\/(png|jpeg|webp|gif|avif)$/i.test(data.mimeType)) {
        return show(<img alt="" src={'data:' + data.mimeType + ';base64,' + data.content} onError={unavailable} />)
      }
      if (!['markdown', 'code', 'text', 'html', 'csv', 'json', 'diff'].includes(kind)) return show(t('fileRef.click'))
      const start = Math.max(1, (line?.from ?? 1) - 2)
      const text = new TextDecoder().decode(b64ToBytes(data.content))
      const rows: ReactNode[] = []
      let offset = 0
      for (let n = 1; n < start + 6 && offset < text.length; n++) {
        const end = text.indexOf('\n', offset)
        if (n >= start) {
          const hit = line && n >= line.from && n <= (line.to ?? line.from)
          rows.push(<div key={n} data-hit={hit || undefined}><span>{n}</span>{text.slice(offset, Math.min(offset + 200, end < 0 ? text.length : end)).trimEnd()}</div>)
        }
        if (end < 0) break
        offset = end + 1
      }
      show(rows.length ? <div className="chat-file-lines">{rows}</div> : t('fileRef.click'))
    })().catch(unavailable)
    return () => { live = false }
  }, [index, path, line, page, t])
  return <div className="chat-file-excerpt">{body}</div>
}

export function ChatFileReference(props: Reference) {
  const { path, page, quote, line, children, index, inner, open } = props
  const { t } = useI18n()
  const { source } = index
  const { sessionId, cfg, execMode } = source
  const local = index.localChat && hostFsForSession(sessionId)?.local === true
  const folder = !open
  const base = path.replace(/[\\/]+$/, '')
  const name = base.split(/[\\/]/).pop() || path
  const dir = base.slice(0, -name.length).replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/])/, '~')
  const loc = page ? ' · ' + t('fileRef.page', { n: String(page) }) : line ? ':' + line.from + (line.to ? '–' + line.to : '') : ''
  const wiki = '[[' + inner + ']]'
  const card = useHoverCard(<>
    <b>{name}{loc}</b>
    <small>{t(local ? 'fileRef.here' : 'fileRef.remote')} · <bdi>{dir}</bdi></small>
    {folder ? <small>{t('fileRef.openFolder')}</small> : <FileExcerpt key={sessionId + inner} {...props} />}
  </>, { className: 'chat-link-card chat-file-card', side: 'bottom', rect: el => el.getClientRects()[0] ?? el.getBoundingClientRect() })

  async function go(mode?: 'newTab' | 'split') {
    if (index.localChat && !hostFsForSession(sessionId)?.local) throw new Error(t('fileRef.pathError'))
    if (!local) {
      const [{ targetFor }, { openWsFile }] = await Promise.all([import('./InlineFiles'), import('../views/wsFileNav')])
      const target = targetFor({ name, path }, cfg, sessionId, execMode)
      if (target.path) throw new Error(t('fileRef.error'))
      return openWsFile(target, { newTab: mode === 'newTab', line: line?.from, endLine: line?.to })
    }
    if (window.tangu?.openChatDirectory) {
      const result = await window.tangu.openChatDirectory(path)
      if (result === 'opened') return
      if (result !== 'file') throw new Error(t('fileRef.pathError'))
    }
    if (!open) throw new Error(t('fileRef.pathError'))
    if (mode === 'split') {
      const [{ followView }, { fileViewRef }, { vaultRelOf }] = await Promise.all([import('../linkNavigation'), import('../amadeusNav'), import('../openFileInstall')])
      // PDF 恒走 fileViewRef(插件或内置阅读器);Office 三种被插件认领时也是(库里的按库内路径问,同点击那条路),
      // 没认领 fileViewRef 回 null → wsfile
      const office = !/\.pdf$/i.test(path) && isExternalBridgeType(path)
      const view = (isExternalBridgeType(path) ? fileViewRef(office ? vaultRelOf(path) ?? path : path) : null) ?? { type: 'wsfile', params: { path, name } }
      if (view) Object.assign(view.params, { page, q: quote, line: line?.from, endLine: line?.to })
      if (followView(view, 'split')) return
    }
    return open(mode === 'newTab' ? { newTab: true } : undefined)
  }

  function menu(el: HTMLElement, x: number, y: number) {
    const item = (id: string, label: string, icon: ReactNode, run: () => unknown): SheetMenuItem =>
      ({ id, label, icon, run: () => { void Promise.resolve().then(run).catch(fail) } })
    const system: SheetMenuItem[] = []
    const actions: SheetMenuItem[] = []
    if (local) {
      if (window.tangu?.openHostPath && index.paths.has(path.replace(/\\/g, '/')) && /\.(pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|txt|md|csv|json|tsx?|rs|go)$/i.test(name)) {
        system.push(item('default', t('fileRef.default'), <ExternalLink size={14} />, async () => {
          const r = await window.tangu?.openHostPath?.(path)
          if (!r?.ok) throw new Error(r?.error || t('fileRef.error'))
        }))
      }
      if (canLocateHostFile() && index.paths.has(path.replace(/\\/g, '/'))) {
        system.push(item('locate', t('fileTab.locate'), <LocateFixed size={14} />, () => {
          if (hostFsForSession(sessionId)?.local) locateHostFile(path)
        }))
      }
      if (window.tangu?.revealHostPath) system.push(item('reveal', /Mac/.test(navigator.platform) ? t('fileRef.finder') : t('fileRef.folder'), <FolderOpen size={14} />, () => window.tangu?.revealHostPath?.(path)))
      if (!folder) actions.push(item('add', t('fileRef.add'), <MessageSquarePlus size={14} />, async () => {
        const { useApp } = await import('../stores/appStore')
        const app = useApp.getState()
        if (app.activeId === sessionId) app.appendRefs([{ kind: 'file', path }])
      }))
    }
    actions.push(item('wiki', t('fileRef.wiki'), <Link2 size={14} />, () => navigator.clipboard.writeText(wiki)),
      item('copy', t('fileRef.copy'), <Copy size={14} />, () => navigator.clipboard.writeText(path)))
    openMenu({ x, y, returnFocus: el, className: 'chat-file-menu', menu: { title: name, sections: [
      { items: folder ? [item('folder', t('fileRef.openFolder'), <FolderOpen size={14} />, () => go())]
        : [item('peek', t('fileRef.peek'), <Eye size={14} />, () => go()), item('tab', t('fileRef.tab'), <Plus size={14} />, () => go('newTab')),
        ...(local ? [item('split', t('fileRef.split'), <Columns2 size={14} />, () => go('split'))] : [])] },
      { items: system }, { items: actions },
    ] } })
  }

  return <>
    <a className="wikilink" data-wiki={path} data-chat-file={inner.split('|')[0]} role="link" tabIndex={0} {...card.triggerProps}
      draggable={local} onDragStart={e => {
        if (!local) return
        e.dataTransfer.setData(PATHS_MIME, JSON.stringify([path]))
        e.dataTransfer.setData('text/plain', wiki)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={e => { void go(newTabOf(e) ? 'newTab' : undefined).catch(fail) }}
      onKeyDown={e => {
        if (e.key === 'Enter') { e.preventDefault(); void go(newTabOf(e) ? 'newTab' : undefined).catch(fail) }
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          menu(e.currentTarget, r.left, r.bottom)
        }
      }}
      onContextMenu={e => { e.preventDefault(); e.stopPropagation(); menu(e.currentTarget, e.clientX, e.clientY) }}>
      {children}
    </a>
    {card.portal}
  </>
}

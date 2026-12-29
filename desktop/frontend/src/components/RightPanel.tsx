/**
 * 右侧面板:工作区文件 / 目录(会话大纲) / 记忆·日志 三个 tab(对标 openhanako Desk 的右栏形态)。
 * 文件区是一个迷你文件管理器:单击选中(cmd/shift 多选)、双击打开/预览、右键菜单、
 * 拖行进文件夹移动、拖 OS 文件进来复制(host)。预览走 App 的工作区文件浮层面板。
 */
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  FolderOpen, Folder, List, BookOpen, Download, Trash2, Upload, RefreshCw, FileText, Image as ImageIcon, Loader2, CornerLeftUp,
  FolderPlus, Pencil, ExternalLink, Check, X, Eye, MessageCircle, ChevronDown, ChevronRight, RotateCw, CircleAlert,
} from 'lucide-react'
import { UploadRing } from '@lcl/components'
import { cancelUpload, forgetUpload, readAsBase64, retryUpload, startUpload, uploadBusy, uploadBytesLabel, uploadFraction, useUploads } from '../services/uploads'
import type { AgentConfig, SubChat, TanguDesktopConfig, UiMessage, WorkspaceFileMeta } from '../types'
import { DEFAULT_AGENT_SLUG } from '../types'
import * as api from '../services/backendService'
import { Markdown } from './Markdown'
import { logForReading } from './AgentLogPanel'
import { ChatToc } from './ChatToc'
import { OverlayAt, isMacPlatform, nativeSheetPresenter, openPanel, runNativeSheetMenu, type SheetMenuSection, MenuBranch, moveMenuFocus, useMenuSession, type Droplet } from '@lcl/engine'
import { SubChatsTab } from './SubChatsTab'
import type { PreviewTarget } from './WorkspaceFilePreview'
import { fmtSize, b64ToBytes } from '../services/fileKinds'
import { registerMessages, useI18n } from '../i18n'

registerMessages({
  'panel.fileCopyPath': { zh: '复制路径', en: 'Copy path' },
  'panel.fileChanged': { zh: '文件已变化，请刷新后重新选择', en: 'File changed. Refresh and select again.' },
  'panel.upload.failed': { zh: '上传失败', en: 'Upload failed' },
  'panel.upload.retry': { zh: '重试', en: 'Retry' },
  'panel.upload.remove': { zh: '移除', en: 'Remove' },
  'panel.upload.waiting': { zh: '等待中', en: 'Waiting' },
})

/** 会话文件面板里正在传的那几行(按会话):面板卸载 / 切会话再回来,行和进度还在(上传本身在台账里不停)。 */
const panelUploads = new Map<string, string[]>()

/** 正在传的一行:名字 + 进度环 + 已传 / 总共;失败给重试 / 移除。传完由上传本身收尾(面板关着也收)。 */
const UploadingRow: React.FC<{ id: string; onRemove: (id: string) => void }> = ({ id, onRemove }) => {
  const { t } = useI18n()
  const e = useUploads((all) => all[id])
  if (!e || e.phase === 'done') return null
  const failed = e.phase === 'failed'
  return (
    <div className={`file-row file-row--uploading${failed ? ' is-failed' : ''}`} role="status" title={failed ? e.error : e.name}>
      {failed ? <CircleAlert size={13} /> : <FileText size={13} />}
      <span className="file-name">{e.name}</span>
      {failed ? (
        <>
          <span className="file-size">{t('panel.upload.failed')}</span>
          <button type="button" className="icon-btn" style={{ width: 20, height: 20 }} title={t('panel.upload.retry')} onClick={() => retryUpload(id)}><RotateCw size={12} /></button>
          <button type="button" className="icon-btn" style={{ width: 20, height: 20 }} title={t('panel.upload.remove')} onClick={() => onRemove(id)}><X size={12} /></button>
        </>
      ) : (
        <>
          <span className="file-size">{e.phase === 'queued' ? t('panel.upload.waiting') : uploadBytesLabel(e)}</span>
          {uploadBusy(e) && <UploadRing value={uploadFraction(e)} size={14} />}
          <button type="button" className="icon-btn" style={{ width: 20, height: 20 }} title={t('panel.upload.remove')} onClick={() => onRemove(id)}><X size={12} /></button>
        </>
      )}
    </div>
  )
}
import { capsForRef } from '../services/engine/targetCaps'
import { homeTarget, refForSession, sameRef, targetKeyOf, useComposerRef, targetForSession } from '../services/engine/targets'

type Tab = 'workspace' | 'toc' | 'memory' | 'subchats'

/** 内部拖拽(拖行进文件夹)携带的源路径;区别于 OS 文件拖入('Files')。 */
const DRAG_MIME = 'application/x-tangu-paths'

export const RightPanel: React.FC<{
  cfg: TanguDesktopConfig
  sessionId: string
  sessionConfig: AgentConfig
  running: boolean
  messages: UiMessage[]
  chatScrollRef: React.RefObject<HTMLDivElement | null>
  onToast: (text: string, error?: boolean) => void
  /** 打开工作区文件浮层预览(由 App 在聊天列渲染面板)。 */
  onOpenPreview: (target: PreviewTarget) => void
  /** 当前会话的子聊天(discussion/subagent)实时内容,渲染在「子聊天」tab。 */
  subChats?: SubChat[]
  /** 工作台(Dockview)模式:只渲染单一 surface(无内置 tab 条 / aside 外壳,由 Dockview tab 头代替)。 */
  view?: Tab
}> = (p) => {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('workspace')
  const active: Tab = p.view ?? tab

  const body = (
    <>
      {active === 'workspace' && <WorkspaceTab {...p} />}
      {active === 'toc' && <ChatToc containerRef={p.chatScrollRef} scanTrigger={p.messages.length} />}
      {active === 'memory' && <MemoryTab {...p} />}
      {active === 'subchats' && <SubChatsTab sessionId={p.sessionId} subChats={p.subChats} />}
    </>
  )

  // 工作台模式:单一 surface,Dockview 的 tab 头充当导航,这里只出 body。
  if (p.view) return <div className="right-panel-body">{body}</div>

  return (
    <aside className="right-panel">
      <div className="right-panel-tabs">
        <button className={tab === 'workspace' ? 'active' : ''} onClick={() => setTab('workspace')}>
          <FolderOpen size={13} /> {t('panel.tab.workspace')}
        </button>
        <button className={tab === 'toc' ? 'active' : ''} onClick={() => setTab('toc')}>
          <List size={13} /> {t('panel.tab.toc')}
        </button>
        <button className={tab === 'memory' ? 'active' : ''} onClick={() => setTab('memory')}>
          <BookOpen size={13} /> {t('panel.tab.memory')}
        </button>
        <button className={tab === 'subchats' ? 'active' : ''} onClick={() => setTab('subchats')}>
          <MessageCircle size={13} /> {t('panel.tab.subchats')}
          {p.subChats && p.subChats.length > 0 && (
            <span style={{ marginLeft: 3, fontSize: 'var(--ui-font-caption, 11px)', fontWeight: 700, background: 'var(--action-fill)', color: 'var(--on-action)', borderRadius: 'var(--radius-sm, 8px)', padding: '0 4px', lineHeight: '14px' }}>{p.subChats.length}</span>
          )}
        </button>
      </div>
      <div className="right-panel-body">{body}</div>
    </aside>
  )
}

// ── 选中模型 + 右键菜单(两个文件 tab 共用) ──────────────────────────────────────

/** 单击选中,cmd/ctrl 切换,shift 区间;列表变化时剔除消失项。 */
function useSelection(orderedPaths: string[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const anchorRef = useRef<string | null>(null)
  const key = orderedPaths.join('\n')
  useEffect(() => {
    setSelected((prev) => {
      const next = new Set([...prev].filter((p) => orderedPaths.includes(p)))
      return next.size === prev.size ? prev : next
    })
  }, [key]) // eslint 无 —— key 已涵盖 orderedPaths 变化
  const only = (path: string) => { setSelected(new Set([path])); anchorRef.current = path }
  const clear = () => { setSelected(new Set()); anchorRef.current = null }
  const onClick = (path: string, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) {
      setSelected((prev) => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n })
      anchorRef.current = path
    } else if (e.shiftKey && anchorRef.current) {
      const a = orderedPaths.indexOf(anchorRef.current); const b = orderedPaths.indexOf(path)
      if (a >= 0 && b >= 0) { const [lo, hi] = a < b ? [a, b] : [b, a]; setSelected(new Set(orderedPaths.slice(lo, hi + 1))) }
      else only(path)
    } else only(path)
  }
  return { selected, onClick, only, clear }
}

export interface CtxItem {
  id?: string; children?: CtxItem[]
  label: string; icon?: React.ReactNode; danger?: boolean; disabled?: boolean; separatorBefore?: boolean; shortcut?: string; run: () => void
  /** 第二行小字(路径 / 状态);checked = 行尾打勾(当前项);onSecondary = 在这一行上右键(关掉本菜单,坐标交给调用方再弹一个)。原生半屏菜单只认 label。 */
  kind?: 'head' | 'note'
  detail?: string; title?: string; checked?: boolean; dimmed?: boolean; status?: string
  action?: { label: string; run: () => void }
  onSecondary?: (at: { x: number; y: number }) => void
}
/** anchorTop:从一颗按钮弹出时给按钮上沿 —— 下面放不下就翻到它上面(而不是盖住按钮);右键菜单不用给。
 *  prefer / alignEnd 原样交给 OverlayAt(贴在底部按钮上、往上开且右缘对齐按钮的那种);className 加在 .ctx-menu 旁边。
 *  source:菜单从这颗按钮里流出来(openPanel,跟动效主题;11-16 Chat Box 水滴方案的运行中发送键)。点空白 / Esc = 倒放缩回,
 *  点了一行照旧直接收。缝要 ≤ 12px。右键菜单(没有源)不给。 */
export type CtxMenu = { x: number; y: number; anchorTop?: number; prefer?: 'below' | 'above'; alignEnd?: boolean; className?: string; source?: HTMLElement | null; items: CtxItem[] } | null

function ctxSections(items: CtxItem[], prefix = 'ctx'): SheetMenuSection[] {
  const sections: SheetMenuSection[] = []
  items.forEach((item, index) => {
    if (item.separatorBefore || !sections.length || item.kind === 'head') sections.push({ items: [] })
    const section = sections[sections.length - 1]
    if (item.kind === 'head') { section.title = item.label; return }
    if (item.kind === 'note') { section.footer = item.label; return }
    const id = prefix + '.' + (item.id ?? index)
    section.items.push({ ...item, id, children: item.children && ctxSections(item.children, id) })
    if (item.action) section.items.push({ ...item.action, id: id + '.secondary', disabled: item.disabled })
  })
  return sections
}

/** 右键浮层菜单(portal 到 body;任意点击/右键/Esc/失焦关闭)。
 *  Android 装了原生半屏宿主(lcl nativeSheet)时改由原生菜单呈现,本组件不渲染 DOM;宿主缺席或呈现失败
 *  才画 Web 菜单 —— 调用方零改动(AgentSelectStrip / FilesPanel / WorkspaceView / ImageContextMenu / 本文件)。 */
export const ContextMenu: React.FC<{ menu: NonNullable<CtxMenu>; onClose: () => void; autoFocus?: boolean }> = ({ menu, onClose, autoFocus = true }) => {
  useMenuSession(true, onClose)
  const [web, setWeb] = useState(() => !nativeSheetPresenter())
  const latest = useRef({ menu, onClose })
  latest.current = { menu, onClose }
  useEffect(() => {
    if (web) return
    const ctl = new AbortController()
    // 菜单项在呈现那一刻定格:原生答复的下标只指向这一份,不会落到后来换掉的列表里。
    void runNativeSheetMenu({ sections: ctxSections(menu.items) }, {
      signal: ctl.signal, onClose: () => latest.current.onClose(),
    }).then(handled => { if (!ctl.signal.aborted && !handled) setWeb(true) })
    return () => ctl.abort()
  }, [web, menu.x, menu.y])
  const back = useRef(document.activeElement)
  useEffect(() => { if (web && autoFocus) panelRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }) }, [web, autoFocus, menu.x, menu.y])
  // 从按钮流出(menu.source):挂上、定好位之后开流;倒放完再交给调用方卸载
  const panelRef = useRef<HTMLDivElement | null>(null)
  const drop = useRef<Droplet | null>(null)
  const closing = useRef(false)
  useLayoutEffect(() => {
    const el = panelRef.current
    if (!web || !menu.source || !el) return
    const d = openPanel(menu.source, el)
    drop.current = d
    closing.current = false
    return () => { d.cancel(); if (drop.current === d) drop.current = null }
  }, [web, menu.source])
  const dismiss = (): void => {
    const d = drop.current
    if (!d) { onClose(); return }
    if (closing.current) return
    closing.current = true
    if (panelRef.current) panelRef.current.inert = true
    void d.retract().then(() => { if (drop.current === d) latest.current.onClose() })
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss
  useEffect(() => {
    // 原生菜单是独立窗口:WebView 失焦(blur)是它弹出的必然结果,不能当「点外面」把它关掉。
    if (!web) return
    // 只认菜单出来之后的事件:右键是离散事件,React 可能在这次 contextmenu 还没冒泡到 window 时就把菜单挂上、跑到这里,
    // 不比时间就被打开它的那一下当场关掉(canvasKit 的右键走原生监听,不 stopPropagation)
    const armed = performance.now()
    const close = (e: Event) => { if (e.timeStamp >= armed) dismissRef.current() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismissRef.current() }
    window.addEventListener('pointerdown', close)
    window.addEventListener('contextmenu', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('contextmenu', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [onClose, web])
  if (!web) return null
  return createPortal(
    <OverlayAt
      innerRef={(el) => { panelRef.current = el }}
      className={`ctx-menu${menu.className ? ` ${menu.className}` : ''}${menu.source ? ' t2c-pour' : ''}`}
      role="menu"
      x={menu.x}
      y={menu.y}
      anchorTop={menu.anchorTop}
      prefer={menu.prefer}
      alignEnd={menu.alignEnd}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); if (back.current instanceof HTMLElement) back.current.focus({ preventScroll: true }); return }
        if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose(); return }
        moveMenuFocus(e)
      }}
    >
      <CtxRows items={menu.items} onClose={onClose} />
    </OverlayAt>,
    document.body,
  )
}

function CtxRows({ items, onClose }: { items: CtxItem[]; onClose: () => void; }) {
  return <>
      {items.map((it, i) => (
        <React.Fragment key={i}>
          {i > 0 && it.separatorBefore && <div className="ctx-separator" role="separator" />}
          {it.children?.some(child => !child.kind) ? (
            <MenuBranch label={it.label} icon={it.icon} act={it.id} disabled={it.disabled} title={it.title ?? it.detail}>
              <CtxRows items={it.children} onClose={onClose} />
            </MenuBranch>
          ) : it.kind === 'head' ? <div className="ctx-head">{it.label}</div>
            : it.kind === 'note' ? <div className="ctx-note" role="status">{it.icon}{it.label}</div> : <div className={it.action ? 'ctx-split' : undefined} style={it.action ? undefined : { display: 'contents' }}>
          <button
            data-act={it.id} role={it.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={it.checked} aria-label={it.label} title={it.title ?? it.detail}
            disabled={it.disabled} className={`ctx-item${it.dimmed ? ' ctx-dimmed' : ''}${it.danger ? ' danger' : ''}`} onClick={() => { onClose(); it.run() }}
            onContextMenu={it.onSecondary && ((e) => { e.preventDefault(); e.stopPropagation(); onClose(); it.onSecondary!({ x: e.clientX, y: e.clientY }) })}
          >
            {it.icon}
            {it.detail ? <span className="ctx-text"><span>{it.label}</span><span className="ctx-detail">{it.detail}</span></span> : <span>{it.label}</span>}
            {it.shortcut && <kbd className="ctx-shortcut" aria-hidden="true">{it.shortcut}</kbd>}
            {it.status && <span className="ctx-shortcut">{it.status}</span>}
            {it.checked ? <Check size={14} className="ctx-check" aria-hidden="true" />
              : it.checked === false && it.status ? <span className="ctx-check-space" aria-hidden="true" /> : null}
          </button>
          {it.action && <button type="button" role="menuitem" className="ctx-item ctx-row-action"
            onClick={() => { onClose(); it.action?.run() }}>{it.action.label}</button>}
          </div>}
        </React.Fragment>
      ))}
  </>
}

/** 右键坐标原样交给 OverlayAt —— 夹取/翻面由它量真实尺寸后决定。
 *  ⚠️别恢复这里按 count 估高度的预夹:预夹过的 y 会被当成真锚点再翻一次面(codex#2)。
 *  count 保留在签名里,免得改所有调用点。 */
export const menuPos = (e: React.MouseEvent, count?: number) => {
  void count
  return { x: e.clientX, y: e.clientY }
}

// ── 工作区 ──────────────────────────────────────────────────────────────────

/** 工作区分发:本机会话浏览 cwd 真实目录(Electron fs);云沙箱走后端工作区。 */
const WorkspaceTab: React.FC<{
  cfg: TanguDesktopConfig
  sessionId: string
  sessionConfig?: AgentConfig
  running: boolean
  onToast: (t: string, e?: boolean) => void
  onOpenPreview: (target: PreviewTarget) => void
}> = (p) => {
  if (p.sessionConfig?.execMode === 'host' && p.sessionConfig.cwd && window.tangu?.listDir) {
    return <HostFilesTab cwd={p.sessionConfig.cwd} running={p.running} onToast={p.onToast} onOpenPreview={p.onOpenPreview} />
  }
  return <SandboxFilesTab {...p} />
}

/** 本机工作区文件浏览(根=会话 cwd;进子目录、选中/双击预览、右键菜单、拖拽移动/复制)。 */
const HostFilesTab: React.FC<{
  cwd: string
  running: boolean
  onToast: (t: string, e?: boolean) => void
  onOpenPreview: (target: PreviewTarget) => void
}> = ({ cwd, running, onToast, onOpenPreview }) => {
  const { t } = useI18n()
  const [curDir, setCurDir] = useState(cwd)
  const [entries, setEntries] = useState<Array<{ name: string; isDir: boolean; size: number; path: string }>>([])
  const [loading, setLoading] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [newFolder, setNewFolder] = useState(false)
  const [newFolderVal, setNewFolderVal] = useState('')
  const [menu, setMenu] = useState<CtxMenu>(null)
  const [dragging, setDragging] = useState<string[] | null>(null) // 内部拖拽的源路径
  const [dropDir, setDropDir] = useState<string | null>(null)      // 高亮的拖入目标
  const [dragInFiles, setDragInFiles] = useState(false)            // OS 文件悬停面板

  const sel = useSelection(entries.map((en) => en.path))

  // 设备页(unitShim)只有 listDir/statPath/readHostFile 只读桥:写类控件按能力嗅探隐藏,
  // 否则新建/重命名/删除/拖拽全是「确认后静默消失」的哑弹(Codex 三轮 P2)。桌面写面四件套
  // 同生同灭,嗅探 mkdirHost 一枚即代表全家;reveal 语义独立单独嗅探。
  const canWrite = !!window.tangu?.mkdirHost
  const canReveal = !!window.tangu?.revealHostPath

  useEffect(() => { setCurDir(cwd); setRenaming(null); setNewFolder(false) }, [cwd])

  const refresh = useCallback(async () => {
    if (!window.tangu?.listDir) return
    setLoading(true)
    try { setEntries(await window.tangu.listDir(curDir)) }
    catch (e: any) { onToast(t('panel.toast.listDirFail', { err: e?.message || e }), true) }
    finally { setLoading(false) }
  }, [curDir, onToast])
  useEffect(() => { void refresh() }, [refresh, running])

  const parentOf = (d: string): string => { const i = Math.max(d.lastIndexOf('/'), d.lastIndexOf('\\')); return i > 0 ? d.slice(0, i) : d }
  const atRoot = curDir === cwd
  const rel = curDir.startsWith(cwd) ? curDir.slice(cwd.length).replace(/^[/\\]+/, '') : curDir

  const preview = (en: { name: string; isDir: boolean; path: string }) => {
    if (en.isDir || !window.tangu?.readHostFile) return
    onOpenPreview({
      name: en.name,
      path: en.path, // 本机路径 → 预览标签页可随布局持久化(见 views/wsFileNav)
      load: async () => {
        const r = await window.tangu!.readHostFile!(en.path)
        if (r.tooLarge) return { tooLarge: true as const, size: r.size }
        return { mimeType: r.mimeType, bytes: b64ToBytes(r.content), size: r.size, mtimeMs: r.mtimeMs }
      },
      // 设备页无 revealHostPath:undefined 藏掉预览页的下载位(否则 WsFileView 兜底渲染死按钮)
      download: canReveal ? () => { void window.tangu?.revealHostPath?.(en.path) } : undefined,
    })
  }
  const open = (en: { name: string; isDir: boolean; path: string }) => { en.isDir ? setCurDir(en.path) : preview(en) }

  const beginRename = (en: { name: string; path: string }) => { setRenaming(en.path); setRenameVal(en.name) }
  const commitRename = async (en: { name: string; path: string }) => {
    const name = renameVal.trim(); setRenaming(null)
    if (!name || name === en.name || !window.tangu?.renameHostPath) return
    try { await window.tangu.renameHostPath(en.path, name); void refresh() }
    catch (e: any) { onToast(t('panel.toast.renameFail', { err: e?.message || e }), true) }
  }
  const commitNewFolder = async () => {
    const name = newFolderVal.trim(); setNewFolder(false); setNewFolderVal('')
    if (!name || !window.tangu?.mkdirHost) return
    try { await window.tangu.mkdirHost(curDir, name); void refresh() }
    catch (e: any) { onToast(t('panel.toast.mkdirFail', { err: e?.message || e }), true) }
  }
  const trashPaths = async (paths: string[]) => {
    if (!paths.length || !window.tangu?.trashHostPath) return
    const ok = window.confirm(paths.length === 1
      ? t('panel.confirm.trash', { name: paths[0].split(/[/\\]/).pop() || '' })
      : t('panel.confirm.trashN', { n: String(paths.length) }))
    if (!ok) return
    try { for (const p of paths) await window.tangu.trashHostPath(p); sel.clear(); void refresh() }
    catch (e: any) { onToast(t('panel.toast.deleteFail', { err: e?.message || e }), true) }
  }

  // 拖入文件夹 → 移动选中(或被拖)项;OS 文件拖入 → 复制。
  const moveInto = async (destDir: string, paths: string[]) => {
    const todo = paths.filter((p) => p !== destDir)
    if (!todo.length || !window.tangu?.moveHostPath) return
    try { for (const p of todo) await window.tangu.moveHostPath(p, destDir); sel.clear(); void refresh() }
    catch (e: any) { onToast(t('panel.toast.moveFail', { err: e?.message || e }), true) }
  }
  const copyFilesInto = async (files: FileList, destDir: string) => {
    if (!window.tangu?.copyHostFiles || !window.tangu?.getPathForFile) return
    const paths = Array.from(files).map((f) => { try { return window.tangu!.getPathForFile!(f) } catch { return '' } }).filter(Boolean)
    if (!paths.length) return
    try { const r = await window.tangu.copyHostFiles(paths, destDir); onToast(t('panel.toast.copied', { n: String(r.copied) })); void refresh() }
    catch (e: any) { onToast(t('panel.toast.copyFail', { err: e?.message || e }), true) }
  }

  const openMenu = (e: React.MouseEvent, en: { name: string; isDir: boolean; path: string }) => {
    e.preventDefault(); e.stopPropagation()
    const selPaths = sel.selected.has(en.path) ? [...sel.selected] : [en.path]
    if (!sel.selected.has(en.path)) sel.only(en.path)
    const multi = selPaths.length > 1
    const items: CtxItem[] = []
    if (!multi && !en.isDir) items.push({ label: t('panel.action.preview'), icon: <Eye size={13} />, run: () => preview(en) })
    if (!multi && canWrite) items.push({ label: t('panel.action.rename'), icon: <Pencil size={13} />, run: () => beginRename(en) })
    if (!multi && canReveal) items.push({ label: t('panel.action.revealInFileManager'), icon: <ExternalLink size={13} />, run: () => window.tangu?.revealHostPath?.(en.path) })
    if (canWrite) items.push({
      label: multi ? t('panel.action.deleteN', { n: String(selPaths.length) }) : t('panel.action.moveToTrash'),
      icon: <Trash2 size={13} />, danger: true, run: () => void trashPaths(selPaths),
    })
    if (!items.length) return // 设备页目录行/多选:没有可用动作就不开空菜单
    setMenu({ ...menuPos(e, items.length), items })
  }

  const rowDragStart = (e: React.DragEvent, en: { path: string }) => {
    // Alt 拖(Windows 和 Linux 上还有 Ctrl 拖)= 原生拖出到 OS / 其它应用(主进程 startDrag);默认 = 内部移动(拖进文件夹)。
    // On Windows, Alt held over Explorer asks for a shortcut, which this drag cannot give, so nothing lands. Ctrl (= copy) does.
    if ((e.altKey || (!isMacPlatform() && e.ctrlKey)) && window.tangu?.startHostDrag) { e.preventDefault(); window.tangu.startHostDrag(en.path); return }
    const paths = sel.selected.has(en.path) ? [...sel.selected] : [en.path]
    setDragging(paths)
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(paths))
    e.dataTransfer.effectAllowed = 'copyMove' // 本面板内是移动,被笔记树接走是复制(协商取交集,只写 move 会整个不许落)
  }
  const folderDragOver = (e: React.DragEvent, destPath: string) => {
    const osFiles = canWrite && e.dataTransfer.types.includes('Files')
    if (!dragging && !osFiles) return
    if (dragging?.includes(destPath)) return // 不能拖进自身
    e.preventDefault(); e.stopPropagation(); setDropDir(destPath); setDragInFiles(false)
  }
  const folderDrop = (e: React.DragEvent, destPath: string) => {
    e.preventDefault(); e.stopPropagation()
    const files = e.dataTransfer.files; const dg = dragging
    setDropDir(null); setDragging(null)
    if (files?.length) void copyFilesInto(files, destPath)
    else if (dg?.length) void moveInto(destPath, dg)
  }

  return (
    <div
      className={dragInFiles ? 'wsfiles dragover' : 'wsfiles'}
      onClick={(e) => { if (e.target === e.currentTarget) sel.clear() }}
      onDragOver={(e) => { if (canWrite && e.dataTransfer.types.includes('Files') && !dragging) { e.preventDefault(); setDragInFiles(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragInFiles(false) }}
      onDrop={(e) => { e.preventDefault(); setDragInFiles(false); setDropDir(null); if (e.dataTransfer.files?.length && !dragging) void copyFilesInto(e.dataTransfer.files, curDir) }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 6 }}>
        <span className="panel-section-title" style={{ flex: 1, padding: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={curDir}>
          {rel ? `…/${rel}` : (cwd.split(/[/\\]/).filter(Boolean).pop() || cwd)}
        </span>
        {canWrite && (
          <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => { setNewFolder(true); setNewFolderVal('') }} title={t('panel.action.newFolder')}>
            <FolderPlus size={13} />
          </button>
        )}
        {canReveal && (
          <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => window.tangu?.revealHostPath?.(curDir)} title={t('panel.action.openCurDirInFileManager')}>
            <ExternalLink size={13} />
          </button>
        )}
        <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => void refresh()} title={t('panel.action.refresh')}>
          {loading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
        </button>
      </div>
      {newFolder && (
        <div className="file-row" style={{ cursor: 'default' }}>
          <Folder size={13} style={{ color: 'var(--accent-ink)' }} />
          <input
            autoFocus
            className="file-rename-input"
            value={newFolderVal}
            placeholder={t('panel.placeholder.newFolderName')}
            onChange={(e) => setNewFolderVal(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void commitNewFolder(); else if (e.key === 'Escape') { setNewFolder(false); setNewFolderVal('') } }}
            onBlur={() => { setNewFolder(false); setNewFolderVal('') }}
          />
          <span className="file-act" style={{ opacity: 1 }}>
            <button className="icon-btn" style={{ width: 22, height: 22 }} title={t('panel.action.create')} onMouseDown={(e) => { e.preventDefault(); void commitNewFolder() }}><Check size={12} /></button>
            <button className="icon-btn" style={{ width: 22, height: 22 }} title={t('panel.action.cancel')} onMouseDown={(e) => { e.preventDefault(); setNewFolder(false); setNewFolderVal('') }}><X size={12} /></button>
          </span>
        </div>
      )}
      {!atRoot && (
        <div
          className={`file-row${dropDir === parentOf(curDir) ? ' drop-target' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => setCurDir(parentOf(curDir))}
          onDragOver={(e) => folderDragOver(e, parentOf(curDir))}
          onDragLeave={() => setDropDir(null)}
          onDrop={(e) => folderDrop(e, parentOf(curDir))}
        >
          <CornerLeftUp size={13} />
          <span className="file-name">{t('panel.parentDir')}</span>
        </div>
      )}
      {entries.length === 0 && !loading && !newFolder && <div className="panel-note">{t('panel.emptyDir')}</div>}
      {entries.map((en) => {
        const isSel = sel.selected.has(en.path)
        const isDrop = en.isDir && dropDir === en.path
        return (
          <div
            className={`file-row${isSel ? ' selected' : ''}${isDrop ? ' drop-target' : ''}`}
            key={en.path}
            role="button"
            tabIndex={0}
            draggable={canWrite && renaming !== en.path}
            onDragStart={(e) => rowDragStart(e, en)}
            onDragEnd={() => { setDragging(null); setDropDir(null) }}
            onDragOver={en.isDir ? (e) => folderDragOver(e, en.path) : undefined}
            onDragLeave={en.isDir ? () => setDropDir(null) : undefined}
            onDrop={en.isDir ? (e) => folderDrop(e, en.path) : undefined}
            onClick={(e) => { if (renaming !== en.path) sel.onClick(en.path, e) }}
            onDoubleClick={() => { if (renaming !== en.path) open(en) }}
            onContextMenu={(e) => openMenu(e, en)}
            onKeyDown={(e) => { if (renaming !== en.path && e.key === 'Enter') { e.preventDefault(); open(en) } }}
          >
            {en.isDir ? <Folder size={13} style={{ color: 'var(--accent-ink)' }} /> : /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(en.name) ? <ImageIcon size={13} /> : <FileText size={13} />}
            {renaming === en.path ? (
              <input
                autoFocus
                className="file-rename-input"
                value={renameVal}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setRenameVal(e.target.value)}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') void commitRename(en); else if (e.key === 'Escape') setRenaming(null) }}
                onBlur={() => setRenaming(null)}
              />
            ) : (
              <>
                <span className="file-name">{en.name}</span>
                {!en.isDir && <span className="file-size">{fmtSize(en.size)}</span>}
              </>
            )}
          </div>
        )
      })}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

const SandboxFilesTab: React.FC<{
  cfg: TanguDesktopConfig
  sessionId: string
  sessionConfig?: AgentConfig
  running: boolean
  onToast: (t: string, e?: boolean) => void
  onOpenPreview: (target: PreviewTarget) => void
}> = ({ cfg, sessionId, running, onToast, onOpenPreview }) => {
  const { t } = useI18n()
  const [files, setFiles] = useState<WorkspaceFileMeta[]>([])
  const [loading, setLoading] = useState(false)
  const [menu, setMenu] = useState<CtxMenu>(null)
  const sel = useSelection(files.map((f) => f.path))

  const targetRef = useComposerRef(sessionId)
  const scope = JSON.stringify([sessionId, targetKeyOf(targetRef)])
  const activeScope = useRef(scope)
  activeScope.current = scope
  const live = () => scope === activeScope.current && sameRef(targetRef, refForSession(sessionId))
  useLayoutEffect(() => { setFiles([]); setMenu(null); sel.clear() }, [scope])
  const refresh = useCallback(async () => {
    if (!live()) return
    setLoading(true)
    try { const rows = await api.listWorkspace(targetForSession(sessionId), sessionId); if (live()) setFiles(rows) }
    catch (e: any) { onToast(t('panel.toast.workspaceLoadFail', { err: e?.message || e }), true) }
    finally { if (live()) setLoading(false) }
  }, [cfg, scope, onToast])
  useEffect(() => { void refresh() }, [refresh, running]) // run 结束(running 变化)后刷新,看到新产物

  const preview = (f: WorkspaceFileMeta) => {
    onOpenPreview({
      name: f.path,
      load: async () => {
        const r = await api.readWorkspaceFile(targetForSession(sessionId), sessionId, f.path)
        return { mimeType: r.mimeType, bytes: b64ToBytes(r.content), size: r.size }
      },
      download: () => { void api.downloadWorkspaceFile(targetForSession(sessionId), sessionId, f.path).catch((err) => onToast(err.message, true)) },
    })
  }
  const download = (path: string) => { void api.downloadWorkspaceFile(targetForSession(sessionId), sessionId, path).catch((err) => onToast(err.message, true)) }
  const deleting = useRef(false)
  const del = async (paths: string[]) => {
    if (!paths.length || deleting.current || !live()) return
    const ok = window.confirm(paths.length === 1
      ? t('panel.confirm.delete', { name: paths[0].replace(/^\//, '') })
      : t('panel.confirm.deleteN', { n: String(paths.length) }))
    if (!ok) return
    deleting.current = true
    try {
      for (const p of new Set(paths)) {
        if (!live()) break
        const saved = files.find(f => f.path === p)
        const latest = (await api.listWorkspace(targetForSession(sessionId), sessionId)).find(f => f.path === p)
        if (!saved || !latest || saved.updatedAt !== latest.updatedAt || saved.size !== latest.size || saved.mimeType !== latest.mimeType) {
          throw Error(t('panel.fileChanged'))
        }
        if (!live() || !capsForRef(refForSession(sessionId)).workspaceDelete) break
        await api.deleteWorkspaceFile(targetForSession(sessionId), sessionId, p)
      }
      if (live()) { sel.clear(); void refresh() }
    }
    catch (err: any) { onToast(err.message, true) }
    finally { deleting.current = false }
  }
  // 正在传的行:一选文件就出来,传完换成列表里的真行;失败的留着给重试 / 移除(不再只弹一条「已上传」)
  const [uploads, setUploads] = useState<string[]>(() => panelUploads.get(sessionId) ?? [])
  useEffect(() => { setUploads(panelUploads.get(sessionId) ?? []) }, [sessionId])
  const setSessionUploads = useCallback((fn: (prev: string[]) => string[]) => {
    const next = fn(panelUploads.get(sessionId) ?? [])
    if (next.length) panelUploads.set(sessionId, next)
    else panelUploads.delete(sessionId)
    setUploads(next)
  }, [sessionId])
  const uploadDone = useCallback((id: string) => {
    forgetUpload(id)
    setSessionUploads((prev) => prev.filter((x) => x !== id))
    void refresh()
  }, [setSessionUploads, refresh])
  const uploadRemove = useCallback((id: string) => {
    cancelUpload(id)
    setSessionUploads((prev) => prev.filter((x) => x !== id))
  }, [setSessionUploads])
  const upload = (list: FileList | null) => {
    if (!list?.length) return
    const target = targetForSession(sessionId)
    const ids = Array.from(list).map((f) => {
      const id: string = startUpload(f.name, f.size, async ({ stage, progress, signal }) => {
        const content = await readAsBase64(f, progress, signal)
        stage('uploading')
        const r = await api.uploadWorkspaceFiles(target, sessionId, [{ path: f.name, content, encoding: 'base64', mimeType: f.type }],
          { onProgress: (x) => progress(x * f.size), signal })
        if (!r.success || !r.saved) throw new Error(r.errors?.[0] || t('panel.upload.failed'))
        uploadDone(id) // 在这里收尾而不是等行挂着:面板关着时传完,台账与行表也不留着它
      })
      return id
    })
    setSessionUploads((prev) => [...prev, ...ids])
  }

  const openMenu = (e: React.MouseEvent, f: WorkspaceFileMeta) => {
    e.preventDefault(); e.stopPropagation()
    const selPaths = sel.selected.has(f.path) ? [...sel.selected] : [f.path]
    if (!sel.selected.has(f.path)) sel.only(f.path)
    const multi = selPaths.length > 1
    const items: CtxItem[] = []
    if (!multi) items.push({ label: t('panel.action.preview'), icon: <Eye size={13} />, run: () => preview(f) })
    if (!multi) items.push({ label: t('panel.action.download'), icon: <Download size={13} />, run: () => download(f.path) })
    items.push({ label: t('panel.fileCopyPath'), icon: <FileText size={13} />, run: () => navigator.clipboard.writeText(selPaths.join('\n')) })
    if (capsForRef(targetRef).workspaceDelete) items.push({
      separatorBefore: true, label: multi ? t('panel.action.deleteN', { n: String(selPaths.length) }) : t('panel.action.delete'),
      icon: <Trash2 size={13} />, danger: true, run: () => void del(selPaths),
    })
    setMenu({ ...menuPos(e, items.length), items })
  }

  return (
    <div
      onClick={(e) => { if (e.target === e.currentTarget) sel.clear() }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files) }}
    >
      <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
        <span className="panel-section-title" style={{ flex: 1, padding: 0 }}>{t('panel.sessionFiles')}</span>
        <label className="icon-btn" style={{ width: 24, height: 24 }} title={t('panel.action.uploadFile')}>
          <Upload size={13} />
          <input type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
        </label>
        <button className="icon-btn" style={{ width: 24, height: 24 }} onClick={() => void refresh()} title={t('panel.action.refresh')}>
          {loading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
        </button>
      </div>
      {uploads.map((id) => <UploadingRow key={id} id={id} onRemove={uploadRemove} />)}
      {files.length === 0 && !uploads.length && <div className="panel-note">{t('panel.noFilesYet')}</div>}
      {files.map((f) => {
        const isSel = sel.selected.has(f.path)
        return (
          <div
            className={`file-row${isSel ? ' selected' : ''}`}
            key={f.path}
            role="button"
            tabIndex={0}
            onClick={(e) => sel.onClick(f.path, e)}
            onDoubleClick={() => preview(f)}
            onContextMenu={(e) => openMenu(e, f)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); preview(f) } }}
          >
            {f.mimeType.startsWith('image/') ? <ImageIcon size={13} /> : <FileText size={13} />}
            <span className="file-name">{f.path.replace(/^\//, '')}</span>
            <span className="file-size">{fmtSize(f.size)}</span>
          </div>
        )
      })}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  )
}

// ── 当前 Agent 记忆·日志 ──────────────────────────────────────────────────────

/** 「当前 Agent 记忆」面板:随会话 agent 实时切换;群聊时列出所有参与 agent。
 *  每个 agent 显示其记忆 + 最近 3 条日志(可折叠);单 agent 时可追加记忆。 */
const MemoryTab: React.FC<{
  cfg: TanguDesktopConfig
  sessionConfig?: AgentConfig
  onToast: (t: string, e?: boolean) => void
}> = ({ cfg, sessionConfig, onToast }) => {
  // 群聊:所有参与 agent;否则只当前会话 agent(无则默认)。
  const slugs = sessionConfig?.groupChat && sessionConfig.groupAgents?.length
    ? Array.from(new Set(sessionConfig.groupAgents))
    : [sessionConfig?.agentSlug || DEFAULT_AGENT_SLUG]
  return (
    <div>
      {slugs.map((slug) => (
        <AgentMemoryBlock key={slug} cfg={cfg} slug={slug} onToast={onToast} showName={slugs.length > 1} canAppend={slugs.length === 1} />
      ))}
    </div>
  )
}

/** 单个 agent 的记忆 + 最近 3 条日志(每条折叠)。日志按「天」为一条,取最近 3 天。 */
const AgentMemoryBlock: React.FC<{
  cfg: TanguDesktopConfig
  slug: string
  onToast: (t: string, e?: boolean) => void
  showName: boolean
  canAppend: boolean
}> = ({ cfg, slug, onToast, showName, canAppend }) => {
  const { t } = useI18n()
  const [memory, setMemory] = useState<string | null>(null)
  const [logs, setLogs] = useState<Array<{ date: string; content: string }>>([])
  const [openDate, setOpenDate] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const refresh = useCallback(async () => {
    try {
      setMemory(await api.getAgentMemory(homeTarget(), slug))
    } catch (e: any) {
      setMemory(null)
      onToast(t('panel.toast.memoryLoadFail', { err: e?.message || e }), true)
    }
    try {
      const dates = (await api.listAgentLogDates(homeTarget(), slug)).slice().sort((a, b) => b.localeCompare(a)).slice(0, 3)
      const entries = await Promise.all(dates.map(async (d) => ({ date: d, content: await api.getAgentLog(homeTarget(), slug, d) })))
      const nonEmpty = entries.filter((e) => e.content.trim())
      setLogs(nonEmpty) // 日志默认全折叠(10-13):这一栏先看到的是记忆本体;用户点开过的那天刷新后仍开着
    } catch { setLogs([]) }
  }, [cfg, slug, onToast, t])

  useEffect(() => { void refresh() }, [refresh])

  const append = async () => {
    const text = draft.trim()
    if (!text) return
    try {
      const r = await api.appendMemory(homeTarget(), text, slug)
      onToast(r.appended ? t('panel.toast.memorySaved') : t('panel.toast.memoryNotWritten'))
      setDraft('')
      void refresh()
    } catch (e: any) {
      onToast(t('panel.toast.appendFail', { err: e?.message || e }), true)
    }
  }

  return (
    <div className="agentmem">
      {showName && <div className="agentmem-agent">{slug}</div>}
      <div className="panel-section-title">{t('panel.memory.currentAgent')}</div>
      {memory === null && <div className="panel-note">{t('panel.memory.notConnected')}</div>}
      {memory !== null && (
        memory.trim() ? (
          <div style={{ fontSize: 'var(--ui-font-meta, 12px)', padding: '0 8px' }} className="msg-content">
            <Markdown content={memory} />
          </div>
        ) : (
          <div className="panel-note">{t('panel.memory.empty')}</div>
        )
      )}
      {canAppend && (
        <div style={{ display: 'flex', gap: 6, padding: '8px 8px 0' }}>
          <input
            type="text"
            value={draft}
            placeholder={t('panel.memory.appendPlaceholder')}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void append()}
            style={{
              flex: 1, fontSize: 'var(--ui-font-meta, 12px)', padding: '5px 8px', background: 'var(--bg-card)',
              border: 'var(--border-width) solid var(--border)', borderRadius: 'var(--radius-sm)', outline: 'none',
            }}
          />
          <button className="btn ghost sm" onClick={() => void append()}>{t('panel.memory.append')}</button>
        </div>
      )}

      <div className="panel-section-title" style={{ marginTop: 14 }}>{t('panel.memory.recentLogs')}</div>
      {logs.length === 0 && <div className="panel-note">{t('panel.log.none')}</div>}
      {logs.map((lg) => {
        const open = openDate === lg.date
        return (
          <div key={lg.date} className="agentmem-log">
            <button className="agentmem-log-head" onClick={() => setOpenDate(open ? null : lg.date)}>
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>{lg.date}</span>
            </button>
            {open && (
              <div className="agentmem-log-body msg-content">
                <Markdown content={logForReading(lg.content)} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

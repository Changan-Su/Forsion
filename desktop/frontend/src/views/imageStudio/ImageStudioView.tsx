import { useStudioSidebar } from '../useStudioSidebar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Upload, Download, Undo2, Redo2, LayoutGrid, SlidersHorizontal, Layers, Trash2, Loader2, ArrowUpRight, FileDown, Type, Square, Circle, Frame, MousePointer2, Hand, Copy, Sparkles, X, MessageCircle, MessageSquarePlus } from 'lucide-react'
import { useActiveMainType } from "../activeMainType"
import { openCreationsPage } from "../tanguPageNav"
import { getView, useSpaceStore, type ViewProps } from '@lcl/engine'
import { windowKind } from '../../windowKind'
import { CanvasChrome, CanvasMiniMap, useCanvasViewport, useCanvasGestures, hostSize, zoomAt, gridLayerStyle, type ResizeEdge } from '../../amadeus/unified/canvasKit'
import { useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { selectionOf, useImageStudio } from '../../stores/imageStudioStore'
import { LayerPreview } from './LayerPreview'
import { ExportPanel } from './ExportPanel'
import { ImageContextMenu, type ImageMenuTarget } from './ImageContextMenu'
import { copySelection, pasteSelection, referenceSelection, removeSelection } from './actions'
import { useCollectImages } from './useImages'
import { makeImage, exportProject } from './files'
import { arrangeImages, nextBox, isChatBoard, boardItems, replaceItems, moveItems, newElement, isImage, isVideo, imageSize, type ImageBoard, type StudioElement, type StudioImage } from './model'
import { promptImageStudio } from './session'
import { WorksImageTools, type WorksImageUse } from './WorksImageTools'
import { ClipPlayer } from './ClipPlayer'
import { ImageLaunchpad } from './ImageLaunchpad'
import { STUDIO_CHAT, STUDIO_INSPECTOR, STUDIO_LAYERS, enterProjectLayout, leaveProjectLayout, revealStudioPanel } from './layout'
import type { GenerationPlaceholder } from './generation'
import './messages'
import './imageStudio.css'

const EMPTY_PLACEHOLDERS: GenerationPlaceholder[] = []

/** Load the projects while a canvas is on screen, and save what is pending when it goes away or the window closes. */
export function useStudioSaving(): void {
  useEffect(() => {
    void useImageStudio.getState().hydrate()
    const flush = () => { void useImageStudio.getState().flush() }
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const state = useImageStudio.getState()
      if (state.saving || (state.ready && state.error)) { flush(); event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', beforeUnload)
    return () => { window.removeEventListener('pagehide', flush); window.removeEventListener('beforeunload', beforeUnload); flush() }
  }, [])
}
export function ImageStudioView(_props: ViewProps) {
  const { t } = useI18n()
  const ready = useImageStudio(s => s.ready), error = useImageStudio(s => s.error)
  const id = useImageStudio(s => s.activeId)
  useStudioSaving()
  // 进出项目时两侧跟着换(照 Coding / Video Studio):进 = 导航旁开「图层」、右栏带出对话;出 = 收走。
  // 只在图像工作室这个 Space 里做 —— 别的 Space 里开着这个视图时,那里的侧栏不归它管。
  // 摆位是这个 Space 的事,只在主窗做:分离窗读到的是同一个「当前 Space」,却不承载这套布局(没有固定 View、没有侧栏默认)。
  const inSpace = useSpaceStore(s => s.activeSpaceId === 'image-studio') && windowKind() === 'main'
  const inTangu = useSpaceStore(s=>s.activeSpaceId==='tangu')
  const title=useImageStudio(s=>id?s.boards[id]?.name:undefined)
  const front=useActiveMainType(true)==='image-studio' && inTangu && !!id
  useEffect(()=>{if(inTangu)_props.leaf.setTitle(title||t('imageStudio.title'))},[title,inTangu,_props.leaf,t])
  useStudioSidebar(front)
  const open = !!id, wasOpen = useRef(false)
  useEffect(() => {
    if (!ready || !inSpace) return
    if (open) enterProjectLayout()
    else leaveProjectLayout(wasOpen.current)
    wasOpen.current = open
  }, [ready, inSpace, open])
  if (!ready) return <div className="ims-panel ims-panel-empty">{error ? <><p role="alert">{t('imageStudio.error', { error })}</p><button onClick={() => void useImageStudio.getState().hydrate()}>{t('imageStudio.retry')}</button></> : <Loader2 className="ims-spin" />}</div>
  return id ? <ImageCanvas key={id} boardId={id} /> : <ImageLaunchpad />
}
/** One project's canvas. `compact` is the look it has as a chat's works on Agent Desk: no header, footer or panels, one floating
 *  row of tools, and a row of actions beside a selected image. `picking`: the chat beside it takes the image that is clicked. */
export interface CanvasPicking extends WorksImageUse {
  /** One image was selected with a plain click; null = the click was on an empty place. A click on a video or a drawn element does not call this. */
  pick?(image: StudioImage | null): void
  /** The images as they are now. */
  follow?(images: readonly StudioImage[]): void
}
const CLICK_SLOP = 4
export function ImageCanvas({ boardId, compact = false, picking }: { boardId: string; compact?: boolean; picking?: CanvasPicking }) {
  const { t } = useI18n()
  const board = useImageStudio(s => s.boards[boardId])
  const saving = useImageStudio(s => s.saving), saveError = useImageStudio(s => s.error)
  const past = useImageStudio(s => board ? s.past[board.id]?.length || 0 : 0)
  const future = useImageStudio(s => board ? s.future[board.id]?.length || 0 : 0)
  const selection = useImageStudio(s => selectionOf(s, boardId))
  const select = useCallback((ids: string[]) => useImageStudio.getState().select(boardId, ids), [boardId])
  const placeholders = useImageStudio(s => board ? s.placeholders[board.id] || EMPTY_PLACEHOLDERS : EMPTY_PLACEHOLDERS)
  const running = useApp(s => !!(board?.sessionId && s.runningBySession[board.sessionId]))
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  const [exporting, setExporting] = useState(false), [hand, setHand] = useState(false), [spaceHand, setSpaceHand] = useState(false)
  const pan = useRef<{ id: number; x: number; y: number; vx: number; vy: number } | null>(null)
  const [snap, setSnap] = useState(true), [mini, setMini] = useState(false), [dropping, setDropping] = useState(false)
  const host = useRef<HTMLDivElement>(null), picker = useRef<HTMLInputElement>(null)
  const moved = useRef(false)
  const fitRef = useRef(() => {})
  const [menu, setMenu] = useState<ImageMenuTarget | null>(null)
  const closeMenu = useCallback(() => { setMenu(null); host.current?.focus({ preventScroll: true }) }, [])
  const view = useCanvasViewport(host, `${compact ? 'image-works' : 'image-studio'}:${board?.id || ''}`, () => { moved.current = true }, { x: 56, y: 64, z: 1 })
  const images = board?.images || []
  const items = board ? boardItems(board) : []
  const visible = items.filter(i => !i.hidden)
  const blankCanvas = !items.length && !past && !future
  const visibleWithPlaceholders = [...visible, ...placeholders]
  const active = useRef(true)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const reportError = useCallback((message: string) => { if (active.current) setError(message) }, [])
  useCollectImages(board || EMPTY_BOARD, reportError, retry)
  const gesture = useCanvasGestures(host, view, {
    boxes: () => new Map(visible.map(i => [i.id, i])), identity: () => board?.id,
    commit: next => { if (board) useImageStudio.getState().update(board.id, b => moveItems(b, next)) },
    constrain: (next, op) => {
      if (op.kind !== 'resize') return next
      const image = images.find(i => i.id === op.key), box = next.get(op.key)
      if (!image || !box) return next
      const size = imageSize(image), w = Math.max(48, box.w), h = w * size.h / size.w
      return new Map(next).set(op.key, { ...box, w, h })
    },
    hitKey: target => target.closest<HTMLElement>('[data-image-id]')?.dataset.imageId || null,
    isEditing: key => !!items.find(i => i.id === key)?.locked,
    hitEdge: target => target.dataset.resize as ResizeEdge || null,
    onDelete: ids => { if (board) useImageStudio.getState().update(board.id, b => replaceItems(b, boardItems(b).filter(i => i.locked || !ids.includes(i.id)))) },
    onDoubleClick: key => { if (key) { select([key]); if (!compact) revealStudioPanel(STUDIO_INSPECTOR) } },
    onContextMenu: (key, at) => {
      const ids = key ? (gesture.sel.includes(key) ? gesture.sel : [key]) : []
      gesture.setSel(ids)
      select(ids)
      setMenu({ x: at.clientX, y: at.clientY, ids })
    },
    minW: 48, minH: 48, repel: false,
  }, snap)
  useEffect(() => gesture.bind(host.current), [gesture.bind])
  useEffect(() => view.bindWheel(host.current), [view.bindWheel])
  useEffect(() => {
    const clear = () => { setSpaceHand(false); pan.current = null }
    window.addEventListener('blur', clear)
    return () => window.removeEventListener('blur', clear)
  }, [])
  const [playing, setPlaying] = useState<string | null>(null)
  // A click is a press that neither moved nor added to the selection. Dragging, the marquee and the hand tool are not clicks.
  const press = useRef<{ id: number; x: number; y: number; key: string | null } | null>(null)
  const latest = useRef({ sel: gesture.sel, images, picking })
  latest.current = { sel: gesture.sel, images, picking }
  const clicked = (key: string | null) => {
    const now = latest.current
    if (key && (now.sel.length !== 1 || now.sel[0] !== key)) return
    const image = now.images.find(i => i.id === key)
    if (!key || (image && !isVideo(image))) now.picking?.pick?.(image || null)
  }
  const follow = picking?.follow
  useEffect(() => { follow?.(images) }, [follow, images])
  const previousSelection = useRef(gesture.sel)
  useEffect(() => {
    if (previousSelection.current === gesture.sel) return
    previousSelection.current = gesture.sel
    select(gesture.sel)
  }, [gesture.sel, select])
  useEffect(() => {
    if (selection.join('|') !== gesture.sel.join('|')) {
      gesture.setSel(selection)
      const image = items.find(i => i.id === selection[0])
      if (image) {
        const { w, h } = hostSize(host.current), vp = view.vpRef.current
        const cx = (image.x + image.w / 2) * vp.z + vp.x, cy = (image.y + image.h / 2) * vp.z + vp.y
        if (compact && !moved.current) fitRef.current()
        else if (cx < 0 || cx > w || cy < 0 || cy > h) view.centerOn(image.x + image.w / 2, image.y + image.h / 2)
      }
    }
  }, [selection, gesture.setSel]) // eslint-disable-line react-hooks/exhaustive-deps
  const fit = () => {
    if (!compact) { view.fitTo(visibleWithPlaceholders, 64); return }
    // A chat's canvas is one long column in a narrow place: frame its end, and the selected image when it is further up.
    view.fitTo(visibleWithPlaceholders.slice().sort((a, b) => a.y + a.h - b.y - b.h).slice(-3).map(i => ({ x: i.x, y: i.y, w: i.w, h: i.h + 28 })), 68)
    moved.current = false // framing the picture also reports a move
    const picked = selection.length === 1 && items.find(i => i.id === selection[0])
    if (!picked) return
    const { h } = hostSize(host.current), top = picked.y * view.vpRef.current.z + view.vpRef.current.y
    if (h && (top < 0 || top + picked.h * view.vpRef.current.z > h)) view.centerOn(picked.x + picked.w / 2, picked.y + picked.h / 2)
    moved.current = false
  }
  const previousCount = useRef(0)
  useEffect(() => {
    const count = items.length + placeholders.length
    if (count > previousCount.current) { moved.current = false; fit() }
    previousCount.current = count
  }, [items, placeholders, view.fitTo]) // eslint-disable-line react-hooks/exhaustive-deps
  // The Desk grows and shrinks around this canvas: keep the picture framed until the user moves the view themselves.
  fitRef.current = fit
  useEffect(() => {
    const el = host.current
    if (!compact || !el) return
    const watch = new ResizeObserver(() => { if (!moved.current) fitRef.current() })
    watch.observe(el)
    return () => watch.disconnect()
  }, [compact])
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try { await action() } catch (e) { reportError(String(e)) } finally { if (active.current) setBusy(false) }
  }
  const currentOrNew = () => board?.id || useImageStudio.getState().create(t('imageStudio.untitled'))
  const importFiles = async (files: File[]) => {
    // Read every file before mutating the board; a bad file never silently creates a partial import.
    const added = await Promise.all(files.map(file => makeImage(file, file.name, 'import')))
    if (!added.length) return
    const id = currentOrNew()
    useImageStudio.getState().update(id, b => {
      const next = [...b.images]
      for (const image of added) next.push({ ...image, ...nextBox(b, image.width, image.height, next) })
      return { ...b, images: next }
    })
  }
  const seed = (key: string) => void run(async () => { const id = currentOrNew(); await promptImageStudio(id, t(key)) })
  const selected = items.filter(i => selection.includes(i.id))
  const liveItems = board && gesture.live ? boardItems(moveItems(board, gesture.live)) : items
  const addElement = (kind: StudioElement['kind']) => {
    const id = currentOrNew(), { w, h } = hostSize(host.current)
    const element = newElement(kind, t(`imageStudio.new.${kind}`), (w / 2 - view.vp.x) / view.vp.z, (h / 2 - view.vp.y) / view.vp.z)
    element.x -= element.w / 2; element.y -= element.h / 2
    useImageStudio.getState().update(id, b => replaceItems(b, [...boardItems(b), element]))
    useImageStudio.getState().select(id, [element.id]); revealStudioPanel(STUDIO_INSPECTOR)
  }
  const zoomBy = (factor: number) => { const { w, h } = hostSize(host.current); if (compact) moved.current = true; view.setVp(zoomAt(view.vp, view.vp.z * factor, w / 2, h / 2)) }
  const arrange = () => {
    if (!board) return
    const free = images.filter(i => !i.locked && !i.hidden)
    const arranged = isChatBoard(board) ? free.reduce<typeof images>((done, i) => {
      const size = imageSize(i)
      return [...done, { ...i, ...nextBox(board, size.w, size.h, done) }]
    }, []) : arrangeImages(free)
    useImageStudio.getState().update(board.id, b => ({ ...b, images: b.images.map(i => arranged.find(a => a.id === i.id) || i) }))
    if (compact) { moved.current = false; requestAnimationFrame(() => fitRef.current()) }
    else view.fitTo(arranged)
  }
  const picked = compact && !gesture.live && !menu && selected.length === 1 && isImage(selected[0]) ? selected[0] : undefined
  return <div className={`ims${compact ? ' ims-works' : ''}`} onKeyDownCapture={e => {
    if ((e.target as HTMLElement).closest('input, select, textarea, button, [contenteditable="true"]')) return
    const command = e.metaKey || e.ctrlKey, key = e.key.toLowerCase()
    let handled = true
    if (command && key === 'z' && board) useImageStudio.getState().undo(board.id, e.shiftKey)
    else if (command && key === 'c') copySelection(board?.id)
    else if (command && key === 'v') pasteSelection(board?.id)
    else if (command && key === 'd') pasteSelection(board?.id, true)
    else if (command && key === 'e' && !compact) setExporting(true)
    else if (!compact && !command && key === 't') addElement('text')
    else if (!compact && !command && key === 'f') addElement('frame')
    else if (!command && key === 'h') setHand(true)
    else if (!command && key === 'v') setHand(false)
    else if (key === ' ') setSpaceHand(true)
    else if (key === 'escape') { setHand(false); setExporting(false); handled = false }
    else handled = false
    if (handled) { e.preventDefault(); e.stopPropagation() }
  }} onKeyUpCapture={e => { if (e.key === ' ') { setSpaceHand(false); e.preventDefault(); e.stopPropagation() } }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) { setSpaceHand(false); pan.current = null } }}>
    {!compact && <><header className="ims-header">
      {/* 页头不再写「图像工作室」:标签已经是这个名字(10-02 用户拍板 v6)。切项目走左栏导航或启动台,这里只留「← 项目名」回去(同 Coding)。 */}
      <button className="ims-back" title={t('imageStudio.back')} onClick={() => useSpaceStore.getState().activeSpaceId==='tangu' && getView('artificial') ? openCreationsPage() : useImageStudio.getState().close()}><ArrowLeft size={15} /><span>{board?.name}</span></button>
      <div className="ims-head-actions">{board && <button disabled={busy} title={t('imageStudio.backup')} aria-label={t('imageStudio.backup')} onClick={() => void run(() => exportProject(board))}><FileDown size={16} /></button>}<button className="ims-primary" disabled={!visible.length || busy} onClick={() => setExporting(!exporting)}><Download size={14} /><span>{t('imageStudio.exportOptions')}</span></button></div>
    </header>
    <div className="ims-toolbar" role="toolbar" aria-label={t('imageStudio.title')}>
      <button disabled={busy} onClick={() => picker.current?.click()}><Upload size={15} /><span>{t('imageStudio.import')}</span></button>
      {/* 空画布(没有对象、也没有可撤销的历史)时编辑组整组不占位:六枚全是灰的(10-02 用户拍板 v7)。按组藏不按钮藏,选中变化时工具条不跳。 */}
      {!blankCanvas && <>
        <div className="ims-divider" />
        <button disabled={!past} title={t('imageStudio.undo')} aria-label={t('imageStudio.undo')} onClick={() => board && useImageStudio.getState().undo(board.id)}><Undo2 size={15} /></button><button disabled={!future} title={t('imageStudio.redo')} aria-label={t('imageStudio.redo')} onClick={() => board && useImageStudio.getState().undo(board.id, true)}><Redo2 size={15} /></button>
        <button disabled={!images.some(i => !i.locked && !i.hidden)} title={t('imageStudio.arrange')} aria-label={t('imageStudio.arrange')} onClick={arrange}><LayoutGrid size={15} /></button>
        <button disabled={!selected.length} title={t('imageStudio.remove')} aria-label={t('imageStudio.remove')} onClick={() => removeSelection(board?.id)}><Trash2 size={15} /></button>
        <button disabled={!selected.length} title={t('imageStudio.duplicate')} aria-label={t('imageStudio.duplicate')} onClick={() => pasteSelection(board?.id, true)}><Copy size={15} /></button>
        <button disabled={!selected.length || busy || selected.some(isVideo)} title={t('imageStudio.reference')} aria-label={t('imageStudio.reference')} onClick={() => void run(() => referenceSelection(board?.id))}><MessageSquarePlus size={15} /></button>
      </>}
      <span className="ims-toolbar-space" />
      {([[STUDIO_CHAT, MessageCircle, 'imageStudio.chat'], [STUDIO_LAYERS, Layers, 'imageStudio.layers'], [STUDIO_INSPECTOR, SlidersHorizontal, 'imageStudio.inspector']] as const).map(([type, Icon, key]) => <button key={type} title={t(key)} aria-label={t(key)} onClick={() => revealStudioPanel(type)}><Icon size={16} /></button>)}
    </div></>}
    {exporting && board && <ExportPanel board={board} selection={selection} onClose={() => setExporting(false)} />}
    {saveError && <div className="ims-error" role="alert">{t(saveError.includes('IMAGE_BOARD_CONFLICT') ? 'imageStudio.conflict' : 'imageStudio.saveError')}<button onClick={() => void useImageStudio.getState().flush()}>{t('imageStudio.retry')}</button></div>}
    {error && <div className="ims-error" role="alert">{t('imageStudio.error', { error })}<button onClick={() => { setError(''); setRetry(n => n + 1) }}>{t('imageStudio.retry')}</button></div>}
    <div ref={host} className={`ims-stage${hand || spaceHand ? ' is-panning' : ''}`} tabIndex={0}
      onContextMenu={e => e.stopPropagation()}
      onPointerDownCapture={e => {
        const on = e.target as HTMLElement
        press.current = picking && e.isPrimary && e.button === 0 && !hand && !spaceHand && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !on.closest('.amx-stage-tools, .amx-stage-hud, .amx-stage-minimap, [data-generation-id], button, [data-resize]')
          ? { id: e.pointerId, x: e.clientX, y: e.clientY, key: on.closest<HTMLElement>('[data-image-id]')?.dataset.imageId || null } : null
        if (e.button === 2 || !(hand || spaceHand) || (e.target as HTMLElement).closest('.amx-stage-tools, .amx-stage-hud, .amx-stage-minimap')) return
        e.stopPropagation(); e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId)
        pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.vp.x, vy: view.vp.y }
      }} onPointerMoveCapture={e => {
        const p = pan.current
        if (!p || p.id !== e.pointerId) return
        e.stopPropagation(); const { u } = hostSize(host.current)
        view.setVp({ ...view.vp, x: p.vx + (e.clientX - p.x) / u, y: p.vy + (e.clientY - p.y) / u })
      }} onPointerUpCapture={e => {
        const p = press.current
        press.current = null
        // A click on an item leaves the focus where it was: on a button beside the canvas, Delete would do nothing. Someone typing keeps typing.
        if (compact && e.target === host.current && !document.activeElement?.closest('input, textarea, [contenteditable="true"]')) host.current.focus({ preventScroll: true })
        // After the canvas has set its selection.
        if (p?.id === e.pointerId && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= CLICK_SLOP) setTimeout(() => clicked(p.key), 0)
        if (pan.current?.id === e.pointerId) { e.stopPropagation(); pan.current = null } }} onPointerCancel={() => { pan.current = null; press.current = null }} aria-label={t('imageStudio.title')} onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true) } }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false) }} onDrop={e => { e.preventDefault(); setDropping(false); if (!busy) void run(() => importFiles(Array.from(e.dataTransfer.files))) }}>
      <div className="ims-grid" style={gridLayerStyle(view.vp)} />
      <div className="ims-world" style={{ transform: `translate(${view.vp.x}px, ${view.vp.y}px) scale(${view.vp.z})` }}>{visible.map(image => {
        const rect = liveItems.find(i => i.id === image.id) || image
        return <div key={image.id} data-image-id={image.id} className={`ims-layer ${isImage(image) ? 'ims-image' : `ims-${image.kind}`}${gesture.sel.includes(image.id) ? ' is-selected' : ''}${image.locked ? ' is-locked' : ''}`} style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <LayerPreview item={image} />{isVideo(image) && <ClipPlayer item={{ ...image, w: rect.w }} sessionId={board!.sessionId} zoom={view.vp.z} playing={playing === image.id} onPlay={() => setPlaying(image.id)} onStop={() => setPlaying(now => now === image.id ? null : now)} />}<div className="ims-image-label">{image.name}</div>
          {gesture.sel.includes(image.id) && !image.locked && <div className="ims-resize" data-resize="se" />}
        </div>
      })}{placeholders.map(item => {
        const source = images.find(image => image.id === item.sourceIds[0])
        return <div key={item.id} data-generation-id={item.id} className={`ims-generation${item.status === 'failed' ? ' is-failed' : ''}`} style={{ left: item.x, top: item.y, width: item.w, height: item.h }} role={item.status === 'failed' ? 'alert' : 'status'} aria-live="polite" onPointerDown={event => event.stopPropagation()}>
          <div className="ims-generation-sheen" />
          <div className="ims-generation-copy"><Sparkles size={20} strokeWidth={1.5} /><strong>{t(item.kind === 'edit' ? 'imageStudio.generation.editing' : 'imageStudio.generation.creating')}</strong>
            <span>{item.status === 'failed' ? t('imageStudio.generation.failed') : t(item.status === 'preparing' ? 'imageStudio.generation.preparing' : 'imageStudio.generation.running')}</span>
            {source && <small>{t('imageStudio.generation.versionOf', { name: source.name })}</small>}
            {item.count > 1 && <small>{item.index + 1} / {item.count}</small>}
          </div>
          {item.status === 'failed' && <div className="ims-generation-actions amx-stage-tools">{!compact && <button onClick={() => revealStudioPanel(STUDIO_CHAT)}>{t('imageStudio.generation.openChat')}</button>}<button title={t('imageStudio.generation.dismiss')} aria-label={t('imageStudio.generation.dismiss')} onClick={() => useImageStudio.getState().removeGeneration(board!.id, item.id)}><X size={14} /></button></div>}
        </div>
      })}{gesture.marquee && <div className="ims-marquee" style={{ left: gesture.marquee.x, top: gesture.marquee.y, width: gesture.marquee.w, height: gesture.marquee.h }} />}</div>
      {compact && !items.length && !placeholders.length && <p className="ims-works-empty">{t('imageStudio.works.empty')}</p>}
      {!compact && !items.length && !placeholders.length && <div className="ims-empty amx-stage-tools"><div className="ims-eyebrow">{t('imageStudio.title')} <span>/</span> {t('imageStudio.new')}</div><h1>{t('imageStudio.headline')}</h1><p>{t('imageStudio.intro')}</p>
        <div className="ims-starters">{(['poster', 'product', 'illustration'] as const).map(key => <button key={key} disabled={busy} onClick={() => seed(`imageStudio.${key}Prompt`)}><span>{t(`imageStudio.${key}`)}</span><ArrowUpRight size={14} /></button>)}</div>
        <button className="ims-empty-import" disabled={busy} onClick={() => picker.current?.click()}><Upload size={16} />{t('imageStudio.import')}</button><small>{t('imageStudio.importLimit')}</small>
      </div>}
      {!placeholders.length && (running || busy) && <div className="ims-progress amx-stage-tools" role="status"><Loader2 size={15} className="ims-spin" />{t(running ? 'imageStudio.generating' : 'imageStudio.busy')}</div>}
      {dropping && <div className="ims-drop"><Upload size={28} />{t('imageStudio.drop')}</div>}
      {compact && board && <>
        <div className="ims-create-tools ims-works-tools amx-stage-tools" role="toolbar" aria-label={t('imageStudio.canvasTools')}>
          <button title={t('imageStudio.handTool')} aria-label={t('imageStudio.handTool')} aria-pressed={hand} onClick={() => { setHand(!hand); host.current?.focus() }}><Hand size={15} /></button>
          <button disabled={busy} title={t('imageStudio.import')} aria-label={t('imageStudio.import')} onClick={() => picker.current?.click()}><Upload size={15} /></button>
          <button disabled={!past} title={t('imageStudio.undo')} aria-label={t('imageStudio.undo')} onClick={() => useImageStudio.getState().undo(board.id)}><Undo2 size={15} /></button>
          <button disabled={!future} title={t('imageStudio.redo')} aria-label={t('imageStudio.redo')} onClick={() => useImageStudio.getState().undo(board.id, true)}><Redo2 size={15} /></button>
          <button disabled={!images.some(i => !i.locked && !i.hidden)} title={t('imageStudio.arrange')} aria-label={t('imageStudio.arrange')} onClick={arrange}><LayoutGrid size={15} /></button>
        </div>
        {picked && <WorksImageTools key={picked.id} board={board} image={picked} vp={view.vp} host={host} busy={busy || running} run={run} use={picking} />}
      </>}
      {!compact && <div className="ims-create-tools amx-stage-tools" role="toolbar" aria-label={t('imageStudio.canvasTools')}>
        <button title={t('imageStudio.selectTool')} aria-label={t('imageStudio.selectTool')} aria-pressed={!hand} onClick={() => { setHand(false); host.current?.focus() }}><MousePointer2 size={17} /></button>
        <button title={t('imageStudio.handTool')} aria-label={t('imageStudio.handTool')} aria-pressed={hand} onClick={() => { setHand(true); host.current?.focus() }}><Hand size={17} /></button>
        <span />
        {([['text', Type], ['rectangle', Square], ['ellipse', Circle], ['frame', Frame]] as const).map(([kind, Icon]) => <button key={kind} title={t(`imageStudio.add.${kind}`)} aria-label={t(`imageStudio.add.${kind}`)} onClick={() => addElement(kind)}><Icon size={17} /></button>)}
      </div>}
      {mini && <CanvasMiniMap hostRef={host} vp={view.vp} items={visibleWithPlaceholders.map(i => ({ key: i.id, kind: 'card', box: i }))} onCenter={view.centerOn} />}
      <CanvasChrome zoom={view.vp.z} onZoomBy={zoomBy} onFit={() => { moved.current = compact; view.fitTo(visibleWithPlaceholders) }} snap={snap} onSnap={compact ? undefined : setSnap} mini={mini} onMini={compact ? undefined : setMini} />
    </div>
    {!compact && <footer className="ims-footer"><span title={t('imageStudio.hint')}>{board ? t(saveError ? 'imageStudio.unsaved' : saving ? 'imageStudio.saving' : 'imageStudio.local') : t('imageStudio.empty')}</span>{board && <input aria-label={t('imageStudio.name')} value={board.name} onChange={e => useImageStudio.getState().update(board.id, b => ({ ...b, name: e.target.value }), false)} />}<span>{t('imageStudio.itemCount', { count: items.length })}</span></footer>}
    {menu && <ImageContextMenu target={menu} board={board} busy={busy} onClose={closeMenu} onImport={() => picker.current?.click()} compact={compact} onExport={() => setExporting(true)} onInspect={() => revealStudioPanel(STUDIO_INSPECTOR)} run={run} />}
    <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; void run(() => importFiles(files)) }} />
  </div>
}
const EMPTY_BOARD: ImageBoard = { version: 1, id: '', name: '', updatedAt: 0, sessionId: null, images: [], collected: [] }

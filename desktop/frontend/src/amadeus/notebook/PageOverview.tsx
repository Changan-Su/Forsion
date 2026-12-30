/** 笔记本的页面总览。两种摆法:电脑右栏的「页面」标签(side),手机 / 平板盖满整页(full)。
 *  点一下打开;拖动排序;每页「⋯」或右键:前后插页、复制、换纸、选择、删除(可撤销)。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, BookOpen, Check, CheckSquare, Copy, FileDown, FileText, MoreHorizontal, Notebook, PanelBottomClose, PanelTopClose, Plus, Trash2, X } from 'lucide-react'
import { DndContext, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable'
import { openMenu, zoomOf, type SheetMenuItem } from '@lcl/engine'
import { notebookPagePath } from '@amadeus-shared/notebook'
import { paperKind, paperSize, PAPER_KINDS, PAPERS, type BoardSettings, type PaperKind } from '@amadeus-shared/excalidraw/board'
import { notifyApp } from '../../stores/notificationStore'
import { registerMessages, translate, useI18n } from '../../i18n'
import { useItemSelect } from '../../views/itemSelect'
import { trashVaultFiles, usePageStore } from '../store/pageStore'
import { addPage, duplicatePage, looseIn, movePages, paperOfPage, removePages, setPagePaper, takeInPage, useNotebooks } from '../store/notebookStore'
import { useDrawStore } from '../store/drawingStore'
import { useViewSwitch } from './viewSwitch'
import { usePagePicture } from './pagePictures'
import { askExportPdf } from './exportPdf'
import './paperNames'

registerMessages({
  'pageOverview.title': { zh: '页面', en: 'Pages' },
  'pageOverview.count': { zh: '{n} 页', en: '{n} pages' },
  'pageOverview.close': { zh: '关闭', en: 'Close' },
  'pageOverview.page': { zh: '第 {n} 页', en: 'Page {n}' },
  'pageOverview.more': { zh: '第 {n} 页的操作', en: 'Actions for page {n}' },
  'pageOverview.add': { zh: '加一页', en: 'Add page' },
  'pageOverview.before': { zh: '在前面插一页', en: 'Insert page before' },
  'pageOverview.after': { zh: '在后面插一页', en: 'Insert page after' },
  'pageOverview.copy': { zh: '复制这一页', en: 'Duplicate page' },
  'pageOverview.paper': { zh: '换这一页的纸', en: 'Change paper for this page' },
  'pageOverview.paperSome': { zh: '换这 {n} 页的纸', en: 'Change paper for {n} pages' },
  'pageOverview.paperAll': { zh: '换整本的纸', en: 'Change paper for the notebook' },
  'pageOverview.pdf': { zh: '导出 PDF', en: 'Export as PDF' },
  'pageOverview.pdfOne': { zh: '导出这一页为 PDF', en: 'Export this page as PDF' },
  'pageOverview.pdfSome': { zh: '导出这 {n} 页为 PDF', en: 'Export {n} pages as PDF' },
  'pageOverview.select': { zh: '选择', en: 'Select' },
  'pageOverview.selected': { zh: '已选 {n} 页', en: '{n} selected' },
  'pageOverview.done': { zh: '完成', en: 'Done' },
  'pageOverview.delete': { zh: '删除这一页', en: 'Delete page' },
  'pageOverview.deleteSome': { zh: '删除这 {n} 页', en: 'Delete {n} pages' },
  'pageOverview.deleted': { zh: '删除了 {n} 页', en: 'Deleted {n} page(s)' },
  'pageOverview.papered': { zh: '换了 {n} 页的纸', en: 'Changed the paper of {n} page(s)' },
  'pageOverview.undo': { zh: '撤销', en: 'Undo' },
  'pageOverview.failed': { zh: '没有改成，本子保持原样。', en: 'That did not go through. The notebook is unchanged.' },
  'pageOverview.undoFailed': { zh: '没能全部放回来。删掉的页文件在回收站里。', en: 'Some pages could not be put back. Their files are in the trash.' },
  'pageOverview.loose': { zh: '没排进来', en: 'Not in the notebook yet' },
  'pageOverview.looseHint': { zh: '这些页在本子的文件夹里，目录里没有它们。', en: "These pages are in the notebook's folder but not in its page list." },
  'pageOverview.takeIn': { zh: '放到最后', en: 'Add at the end' },
  'pageOverview.unreadable': { zh: '读不出这一页', en: 'This page cannot be read' },
  'pageOverview.scrollMode': { zh: '笔记本滚动方式', en: 'Notebook scrolling' },
  'pageOverview.turn': { zh: '左右翻页', en: 'Turn pages' },
  'pageOverview.vertical': { zh: '上下滚动', en: 'Vertical scrolling' },
  'pageOverview.deviceFixed': { zh: '这台设备固定了翻法，去设置里改', en: 'Fixed on this device. Change it in settings' },
})

const failed = (): void => { notifyApp({ text: translate('pageOverview.failed'), level: 'error', receipt: true, sticky: false }) }
const n = (value: number): { n: string } => ({ n: String(value) })
/** 缩略图的宽,设备像素。 */
const WIDTH = Math.round(170 * Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1))

/** 插一页(纸照 `like` 那一页)并翻过去。 */
async function insertPage(path: string, like: string, after: string | null): Promise<boolean> {
  const paper = await paperOfPage(path, like)
  const file = paper && await addPage(path, paper, after)
  if (!file) { failed(); return false }
  useNotebooks.getState().goTo(path, file)
  return true
}

async function removeWithUndo(path: string, files: readonly string[]): Promise<void> {
  const undo = await removePages(path, files)
  if (!undo) return failed()
  notifyApp({
    text: translate('pageOverview.deleted', n(files.length)), receipt: true, durationMs: 8000,
    action: {
      label: translate('pageOverview.undo'),
      run: () => { void undo().then((ok) => { if (!ok) notifyApp({ text: translate('pageOverview.undoFailed'), level: 'error', receipt: true, sticky: false }) }) },
    },
  })
}

async function changePaper(path: string, files: readonly string[], kind: PaperKind): Promise<void> {
  const undo = await setPagePaper(path, files, PAPERS[kind])
  if (files.length < 2) return
  notifyApp({
    text: translate('pageOverview.papered', n(files.length)), receipt: true, durationMs: 8000,
    action: { label: translate('pageOverview.undo'), run: () => { void undo() } },
  })
}

export function PageOverview({ path, layout, onClose }: {
  path: string
  layout: 'side' | 'full'
  /** full:关掉总览,回到正在写的那一页。 */
  onClose?: () => void
}): React.JSX.Element | null {
  const { t } = useI18n()
  const book = useNotebooks((s) => s.books[path])
  const at = useNotebooks((s) => s.at[path])
  const files = usePageStore((s) => s.files)
  const saved = book?.pages
  // 松手后先按新顺序摆着,等目录写完;不等的话会先弹回原位再跳过去
  const [moved, setMoved] = useState<string[] | null>(null)
  useEffect(() => setMoved(null), [saved])
  const pages = moved ?? saved ?? []
  const loose = useMemo(() => (saved ? looseIn(path, files) : []), [path, files, saved])
  const grid = useRef<HTMLDivElement>(null)
  const sel = useItemSelect(grid)
  const [picking, setPicking] = useState(false)
  const picked = sel.ids.filter((f) => pages.includes(f))
  // 别的页还没量到纸的比例时,照正看着的那一页摆
  const like = useDrawStore((s) => (at ? s.entries[notebookPagePath(path, at)]?.settings : undefined))
  const turning = useViewSwitch(path)
  const askView = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const row = (id: 'flip' | 'vertical', label: string) => ({ id: `notebook-${id}`, label: t(label), checked: turning.view === id, disabled: turning.fixed, run: () => turning.change(id) })
    openMenu({ x: 0, y: 0, trigger: event.currentTarget, menu: { sections: [
      { items: [row('flip', 'pageOverview.turn'), row('vertical', 'pageOverview.vertical')] },
      ...(turning.fixed ? [{ items: [{ id: 'notebook-device-fixed', label: t('pageOverview.deviceFixed'), run: turning.openSetting }] }] : []),
    ] } })
  }

  useLayoutEffect(() => {
    const cell = at && grid.current?.querySelector(`[data-sel-id="${CSS.escape(at)}"]`)
    if (cell) cell.scrollIntoView({ block: 'nearest' })
  }, [at, !saved]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (layout !== 'full' || !onClose) return
    const back = (e: Event): void => {
      if (e.defaultPrevented) return
      e.preventDefault()
      if ((e as CustomEvent<{ probe?: boolean } | undefined>).detail?.probe) return
      onClose()
    }
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape' && !e.defaultPrevented) onClose() }
    window.addEventListener('forsion:mobile-back', back)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('forsion:mobile-back', back); window.removeEventListener('keydown', key) }
  }, [layout, onClose])

  const zoom = useRef(1)
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    // 回车留给「打开这一页」
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] } }),
  )
  const drop = ({ active, over }: DragEndEvent): void => {
    if (!over || over.id === active.id) return
    const target = String(over.id)
    const batch = sel.batch(String(active.id)).filter((f) => pages.includes(f)).sort((a, b) => pages.indexOf(a) - pages.indexOf(b))
    if (batch.includes(target)) return
    const rest = pages.filter((f) => !batch.includes(f))
    const down = pages.indexOf(String(active.id)) < pages.indexOf(target)
    const spot = rest.indexOf(target) + (down ? 1 : 0)
    setMoved([...rest.slice(0, spot), ...batch, ...rest.slice(spot)])
    void movePages(path, batch, spot ? rest[spot - 1] : null).then((ok) => { if (!ok) { failed(); setMoved(null) } })
  }

  const stopPicking = (): void => { setPicking(false); sel.clear() }
  const papers = (of: readonly string[], now?: PaperKind): SheetMenuItem[] => PAPER_KINDS.map((kind) => ({
    id: `paper-${kind}`, label: t(`paperKind.${kind}`), checked: kind === now, run: () => { void changePaper(path, of, kind).then(stopPicking) },
  }))
  const menuFor = (file: string, where: { x: number; y: number; trigger?: HTMLElement }): void => {
    const batch = sel.batch(file).filter((f) => pages.includes(f))
    const many = batch.length > 1
    if (!many && !picking) sel.only(file)
    const own = useDrawStore.getState().entries[notebookPagePath(path, file)]?.settings
    openMenu({
      ...where,
      menu: {
        sections: [
          ...(many ? [] : [{ items: [
            { id: 'before', label: t('pageOverview.before'), icon: <PanelTopClose size={13} />, run: () => { void insertPage(path, file, pages[pages.indexOf(file) - 1] ?? null) } },
            { id: 'after', label: t('pageOverview.after'), icon: <PanelBottomClose size={13} />, run: () => { void insertPage(path, file, file) } },
            { id: 'copy', label: t('pageOverview.copy'), icon: <Copy size={13} />, run: () => { void duplicatePage(path, file).then((copy) => { if (copy) useNotebooks.getState().goTo(path, copy); else failed() }) } },
          ] }]),
          { items: [
            { id: 'paper', label: many ? t('pageOverview.paperSome', n(batch.length)) : t('pageOverview.paper'), icon: <FileText size={13} />, children: [{ items: papers(batch, many || !own ? undefined : paperKind(own)) }] },
            ...(many || pages.length < 2 ? [] : [{ id: 'paper-all', label: t('pageOverview.paperAll'), icon: <Notebook size={13} />, children: [{ items: papers(pages) }] }]),
            { id: 'pdf', label: many ? t('pageOverview.pdfSome', n(batch.length)) : t('pageOverview.pdfOne'), icon: <FileDown size={13} />, run: () => askExportPdf(path, batch) },
            ...(picking || pages.length < 2 ? [] : [{ id: 'select', label: t('pageOverview.select'), icon: <CheckSquare size={13} />, run: () => { setPicking(true); if (!many) sel.only(file) } }]),
          ] },
          // 本子里至少留一页
          { items: [{ id: 'delete', label: many ? t('pageOverview.deleteSome', n(batch.length)) : t('pageOverview.delete'), icon: <Trash2 size={13} />, danger: true, disabled: batch.length >= pages.length, run: () => { void removeWithUndo(path, batch).then(stopPicking) } }] },
        ],
      },
    })
  }

  if (book?.status !== 'ok') return null
  return (
    <div className="amx-pages" data-layout={layout} data-picking={picking || undefined} role={layout === 'full' ? 'dialog' : undefined} aria-label={t('pageOverview.title')}>
      <div className="amx-pages-head">
        <span className="amx-pages-title">{picking ? t('pageOverview.selected', n(picked.length)) : layout === 'full' ? t('pageOverview.title') : t('pageOverview.count', n(pages.length))}</span>
        {layout === 'full' && !picking && <span className="amx-pages-n">{t('pageOverview.count', n(pages.length))}</span>}
        <span className="amx-pages-gap" />
        {turning.can && <button type="button" className="amx-mode-btn" title={t('pageOverview.scrollMode')} aria-label={t('pageOverview.scrollMode')} onClick={askView}>{turning.view === 'vertical' ? <ArrowDownUp size={15} /> : <BookOpen size={15} />}</button>}
        <button type="button" className="amx-mode-btn" data-pages-pdf disabled={picking && !picked.length} title={picking ? t('pageOverview.pdfSome', n(picked.length)) : t('pageOverview.pdf')} aria-label={picking ? t('pageOverview.pdfSome', n(picked.length)) : t('pageOverview.pdf')}
          onClick={() => askExportPdf(path, picking || picked.length > 1 ? picked : [])}><FileDown size={15} /></button>
        {picking && <>
          <button type="button" className="amx-mode-btn" disabled={!picked.length} title={t('pageOverview.paperSome', n(picked.length))} aria-label={t('pageOverview.paperSome', n(picked.length))}
            onClick={(e) => openMenu({ x: 0, y: 0, trigger: e.currentTarget, menu: { sections: [{ items: papers(picked) }] } })}><FileText size={15} /></button>
          <button type="button" className="amx-mode-btn" disabled={!picked.length || picked.length >= pages.length} title={t('pageOverview.deleteSome', n(picked.length))} aria-label={t('pageOverview.deleteSome', n(picked.length))}
            onClick={() => { void removeWithUndo(path, picked).then(stopPicking) }}><Trash2 size={15} /></button>
        </>}
        {picking
          ? <button type="button" className="amx-pages-text" onClick={stopPicking}>{t('pageOverview.done')}</button>
          : layout === 'full' && pages.length > 1 && <button type="button" className="amx-pages-text" onClick={() => { setPicking(true); sel.clear() }}>{t('pageOverview.select')}</button>}
        {layout === 'full' && <button type="button" className="amx-mode-btn" title={t('pageOverview.close')} aria-label={t('pageOverview.close')} onClick={onClose}><X size={16} /></button>}
      </div>
      <div className="amx-pages-scroll">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={() => { zoom.current = grid.current ? zoomOf(grid.current) : 1 }} onDragEnd={drop}>
          <SortableContext items={pages} strategy={rectSortingStrategy}>
            <div ref={grid} className="amx-pages-grid">
              {pages.map((file, i) => (
                <Cell key={file} page={notebookPagePath(path, file)} file={file} number={i + 1} like={like} zoom={zoom}
                  current={file === at} picking={picking} picked={picking ? sel.has(file) : picked.length > 1 && sel.has(file)}
                  onClick={(e) => {
                    if (picking) { sel.click(file, { shiftKey: e.shiftKey, altKey: true, metaKey: false, ctrlKey: false }); return }
                    if (sel.click(file, e).open === 'none') return
                    useNotebooks.getState().goTo(path, file)
                    onClose?.()
                  }}
                  onMenu={(where) => menuFor(file, where)} t={t} />
              ))}
              {!picking && (
                <div className="amx-pg">
                  <button type="button" className="amx-pg-add" style={ratioOf(like)} onClick={() => { const last = pages.at(-1); if (last) void insertPage(path, last, last).then((ok) => { if (ok) onClose?.() }) }}>
                    <Plus size={18} /><span>{t('pageOverview.add')}</span>
                  </button>
                </div>
              )}
            </div>
          </SortableContext>
        </DndContext>
        {!!loose.length && (
          <section className="amx-pages-loose">
            <h3>{t('pageOverview.loose')}</h3>
            <p>{t('pageOverview.looseHint')}</p>
            <div className="amx-pages-grid">
              {loose.map((file) => <Loose key={file} path={path} file={file} like={like} t={t} />)}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

type T = (key: string, vars?: Record<string, string>) => string

const ratioOf = (settings: BoardSettings | undefined): React.CSSProperties => {
  const size = settings && paperSize(settings)
  return { aspectRatio: size ? `${size.w} / ${size.h}` : '210 / 297' }
}

/** 离屏幕不远了才画图。 */
function useNear(ref: React.RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const watch = new IntersectionObserver((seen) => setNear(seen.at(-1)!.isIntersecting), { rootMargin: '240px 0px' })
    watch.observe(el)
    return () => watch.disconnect()
  }, [ref])
  return near
}

function Paper({ page, like, near, t }: { page: string; like: BoardSettings | undefined; near: boolean; t: T }): React.JSX.Element {
  const picture = usePagePicture('thumb', page, WIDTH, near)
  return (
    <span className="amx-pg-paper" style={ratioOf(picture?.settings.paper ? picture.settings : like)}>
      {picture?.url
        ? <img src={picture.url} alt="" draggable={false} />
        : picture ? <span className="amx-pg-note">{t('pageOverview.unreadable')}</span> : null}
    </span>
  )
}

function Cell({ page, file, number, like, zoom, current, picking, picked, onClick, onMenu, t }: {
  page: string
  file: string
  number: number
  like: BoardSettings | undefined
  zoom: React.RefObject<number>
  current: boolean
  picking: boolean
  picked: boolean
  onClick: (e: React.MouseEvent) => void
  onMenu: (where: { x: number; y: number; trigger?: HTMLElement }) => void
  t: T
}): React.JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const near = useNear(box)
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: file, disabled: false })
  return (
    <div
      ref={(el) => { box.current = el; setNodeRef(el) }}
      className="amx-pg" data-sel-id={file} data-current={current || undefined} data-picked={picked || undefined} data-drag={isDragging || undefined}
      style={{ transform: transform ? `translate3d(${transform.x / zoom.current}px, ${transform.y / zoom.current}px, 0)` : undefined, transition }}
      onContextMenu={(e) => { e.preventDefault(); if (!isDragging) onMenu({ x: e.clientX, y: e.clientY }) }}
    >
      <button type="button" className="amx-pg-open" {...attributes} {...listeners} aria-label={t('pageOverview.page', n(number))} aria-current={current ? 'page' : undefined} aria-pressed={picking ? picked : undefined} onClick={onClick}>
        <Paper page={page} like={like} near={near} t={t} />
        {picking && <span className="amx-pg-check" aria-hidden>{picked && <Check size={12} />}</span>}
      </button>
      <span className="amx-pg-foot">
        <span>{number}</span>
        {!picking && (
          <button type="button" className="amx-pg-more" aria-label={t('pageOverview.more', n(number))} title={t('pageOverview.more', n(number))} onClick={(e) => onMenu({ x: 0, y: 0, trigger: e.currentTarget })}>
            <MoreHorizontal size={14} />
          </button>
        )}
      </span>
    </div>
  )
}

function Loose({ path, file, like, t }: { path: string; file: string; like: BoardSettings | undefined; t: T }): React.JSX.Element {
  const box = useRef<HTMLDivElement | null>(null)
  const near = useNear(box)
  const page = notebookPagePath(path, file)
  return (
    <div ref={box} className="amx-pg">
      <button type="button" className="amx-pg-open" aria-label={t('pageOverview.loose')} onClick={(e) => openMenu({
        x: 0, y: 0, trigger: e.currentTarget, align: 'start',
        menu: { sections: [
          { items: [{ id: 'take-in', label: t('pageOverview.takeIn'), icon: <Plus size={13} />, run: () => { void takeInPage(path, file).then((ok) => { if (ok) useNotebooks.getState().goTo(path, file); else failed() }) } }] },
          { items: [{ id: 'delete', label: t('pageOverview.delete'), icon: <Trash2 size={13} />, danger: true, run: () => { void trashVaultFiles([page]).then(() => usePageStore.getState().refreshStructure()) } }] },
        ] },
      })}>
        <Paper page={page} like={like} near={near} t={t} />
      </button>
    </div>
  )
}

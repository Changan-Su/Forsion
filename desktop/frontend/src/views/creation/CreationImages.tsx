import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { Download, FlipHorizontal2, LayoutGrid, MessageSquarePlus, PenLine, Plus, Redo2, RotateCw, Sun, Undo2 } from 'lucide-react'
import { CanvasChrome, CanvasMiniMap, gridLayerStyle, hostSize, useCanvasGestures, useCanvasViewport, zoomAt } from '../../amadeus/unified/canvasKit'
import { ImageMarkup } from '../../components/ImageMarkup'
import type { ChatImage } from '../../components/creationEntry'
import { MAX_ATTACHMENTS, type Mark } from '../../components/imageMarkupModel'
import { registerMessages, useI18n } from '../../i18n'
import { useApp } from '../../stores/appStore'
import { LayerPreview } from '../imageStudio/LayerPreview'
import { chatImageKey, saveChatCanvas } from '../imageStudio/fromChat'
import { blobDataUrl, downloadBlob, imageAttachment, makeImage, renderImages } from '../imageStudio/files'
import { arrangeImages, imageBox, imageSize, MAX_IMAGE_BYTES, transformImage, type StudioImage } from '../imageStudio/model'
import type { ElementPick } from '@tangu/ui/views/chat2/elementPick'
import type { Attachment } from '../../types'
import { canvasPick } from './CanvasPickEditor'
import type { Creation, ImageWork } from '../../components/creationEntry'
import '../imageStudio/messages'
import '../imageStudio/imageStudio.css'

registerMessages({
  'creation.collect': { zh: '加入造物', en: 'Add to Creations' },
  'creation.scratch': { zh: '临时画布 · 加入造物后保存', en: 'Temporary canvas · Add to Creations to save' },
})

// SVG chat previews are image-only. Rasterize in an Image, never inline their markup.
async function raster(blob: Blob) {
  if (blob.type.split(';')[0] !== 'image/svg+xml') return blob
  const image = new Image()
  image.src = URL.createObjectURL(blob)
  try {
    await image.decode()
    const canvas = document.createElement('canvas')
    const k = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = image.naturalWidth * k
    canvas.height = image.naturalHeight * k
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject()))
  } finally { URL.revokeObjectURL(image.src) }
}

export async function prepareCanvas(sid: string, inputs: ChatImage[], bytes: Blob[]) {
  if (bytes.some(b => b.size > MAX_IMAGE_BYTES) || bytes.reduce((n, b) => n + b.size, 0) > 64 * 1024 * 1024) throw Error()
  const key = await chatImageKey(sid, bytes)
  return { key, async create(): Promise<Creation> {
    const images: StudioImage[] = []
    for (const [i, blob] of bytes.entries()) {
      const item = await makeImage(await raster(blob), inputs[i].name, 'import')
      images.push({ ...item, ...imageBox(item.width, item.height, images) })
    }
    return { sid, key, kind: 'images', name: images[0].name, images, selected: [], past: [], future: [] }
  } }
}

export default function CreationImages({ work, onReference, onPick }: {
  work: ImageWork & { sid: string; key: string }
  onReference(files: Attachment[]): void
  onPick(pick: ElementPick): void
}) {
  const { t } = useI18n()
  const host = useRef<HTMLDivElement>(null)
  const [, refresh] = useReducer(n => n + 1, 0)
  const [snap, setSnap] = useState(true)
  const [mini, setMini] = useState(false)
  const [compact, setCompact] = useState(false)
  const [busy, setBusy] = useState(false)
  const { images, past, future, annotation } = work
  const view = useCanvasViewport(host, '', undefined, work.viewport)
  function commit(next: StudioImage[]) {
    past.push(images)
    if (past.length > 40) past.shift()
    future.length = 0
    work.images = next
    refresh()
  }
  function undo(redo = false) {
    const next = (redo ? future : past).pop()
    if (!next) return
    const opposite = redo ? past : future
    opposite.push(images)
    work.images = next
    refresh()
  }
  const gesture = useCanvasGestures(host, view, {
    boxes: () => new Map(images.map(i => [i.id, i])),
    identity: () => work.key,
    commit: boxes => commit(images.map(i => boxes.has(i.id) ? { ...i, ...boxes.get(i.id)! } : i)),
    constrain(next, op) {
      if (op.kind !== 'resize') return next
      const item = images.find(i => i.id === op.key)
      const box = next.get(op.key)
      if (!item || !box) return next
      const size = imageSize(item)
      return new Map(next).set(op.key, { ...box, h: box.w * size.h / size.w })
    },
    hitKey: target => target.closest<HTMLElement>('[data-image-id]')?.dataset.imageId || null,
    hitEdge: target => target.dataset.resize === 'se' ? 'se' : null,
    minW: 48, minH: 48, repel: false,
  }, snap)
  useEffect(() => gesture.bind(host.current), [gesture.bind])
  useEffect(() => view.bindWheel(host.current), [view.bindWheel])
  useLayoutEffect(() => {
    gesture.setSel(work.selected)
    if (!work.viewport) view.fitTo(images, 44)
    let size = hostSize(host.current)
    const observer = new ResizeObserver(([entry]) => {
      setCompact(entry.contentRect.width < 740)
      const next = hostSize(host.current)
      if (next.w > 0 && next.h > 0 && (next.w !== size.w || next.h !== size.h)) {
        const v = view.vpRef.current
        view.setVp({ ...v, x: v.x + (next.w - size.w) / 2, y: v.y + (next.h - size.h) / 2 })
        size = next
      }
    })
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [work])
  useLayoutEffect(() => { work.selected = gesture.sel; work.viewport = view.vp }, [work, gesture.sel, view.vp])
  const selected = images.filter(i => gesture.sel.includes(i.id))
  const one = selected.length === 1 ? selected[0] : null
  const transform = (change: (i: StudioImage) => Partial<StudioImage>) =>
    commit(images.map(i => selected.includes(i) ? transformImage(i, change(i)) : i))

  async function run(task: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    try { await task() }
    catch { if (host.current) useApp.getState().toast(t('viewer.canvasFailed'), true) }
    finally { setBusy(false) }
  }
  async function reference() {
    const attachments: Attachment[] = []
    if (selected.length > MAX_ATTACHMENTS) return useApp.getState().toast(t('imageStudio.referenceLimit'), true)
    for (const item of selected) attachments.push(await imageAttachment(item))
    if (!host.current) return
    onReference(attachments)
  }
  async function mark(item: StudioImage) {
    const src = await blobDataUrl(await renderImages([item], true, 2048))
    if (!host.current) return
    work.annotation = { id: item.id, src, ...imageSize(item), marks: [] }
    refresh()
  }
  const cancel = () => { work.annotation = undefined; refresh(); host.current?.focus() }
  async function collect(marks: Mark[]) {
    if (!annotation || !marks.length) return cancel()
    const item = images.find(i => i.id === annotation.id)!
    const pick = await canvasPick(annotation.src, item.name.replace(/\.[^.]+$/, '') + '.png', annotation.w, annotation.h, marks)
    if (!host.current || work.annotation !== annotation) return
    onPick(pick)
    cancel()
  }
  return <div className="creation-board">
    <div className="ims" inert={!!annotation || busy} onKeyDown={e => {
      if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); undo(e.shiftKey) }
    }}>
      <div className="ims-toolbar">
        <button disabled={!past.length} title={t('imageStudio.undo')} onClick={() => undo()}><Undo2 size={15} /></button>
        <button disabled={!future.length} title={t('imageStudio.redo')} onClick={() => undo(true)}><Redo2 size={15} /></button>
        <button title={t('imageStudio.arrange')} onClick={() => { const next = arrangeImages(images); commit(next); view.fitTo(next) }}><LayoutGrid size={15} /></button>
        <button disabled={!one || busy} onClick={() => one && void run(() => mark(one))}><PenLine size={15} />{t('markup.title')}</button>
        <button disabled={!selected.length || busy} onClick={() => void run(reference)}><MessageSquarePlus size={15} />{t('imageStudio.reference')}</button>
        <span className="ims-toolbar-space" />
        <button title={t('imageStudio.download')} disabled={busy} onClick={() => void run(async () => {
          const list = selected.length ? selected : images
          downloadBlob(await renderImages(list, true), list[0].name.replace(/\.[^.]+$/, '') + '.png')
        })}><Download size={15} /></button>
        <button className="ims-primary" disabled={busy} onClick={() => void run(() => saveChatCanvas(work.sid, images, () => !!host.current))}><Plus size={15} />{t('creation.collect')}</button>
      </div>
      <div ref={host} className="ims-stage" tabIndex={0}>
        <div className="ims-grid" style={gridLayerStyle(view.vp)} />
        <div className="ims-world" style={{ transform: `translate(${view.vp.x}px, ${view.vp.y}px) scale(${view.vp.z})` }}>
          {images.map(item => {
            const rect = gesture.live?.get(item.id) || item
            const on = selected.includes(item)
            return <div key={item.id} data-image-id={item.id} className={'ims-layer ims-image' + (on ? ' is-selected' : '')}
              style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
              <LayerPreview item={item} /><div className="ims-image-label">{item.name}</div>
              {on && <div className="ims-resize" data-resize="se" />}
            </div>
          })}
        </div>
        {mini && <CanvasMiniMap hostRef={host} vp={view.vp} items={images.map(i => ({ key: i.id, kind: 'card', box: i }))} onCenter={view.centerOn} />}
        <CanvasChrome zoom={view.vp.z} snap={snap} onSnap={setSnap} mini={mini} onMini={setMini} onFit={() => view.fitTo(images)}
          onZoomBy={k => { const { w, h } = hostSize(host.current); view.setVp(zoomAt(view.vp, view.vp.z * k, w / 2, h / 2)) }} />
      </div>
      <div className="ims-toolbar">
        <button disabled={!selected.length} title={t('imageStudio.rotate')} onClick={() => transform(i => ({ rotation: ((i.rotation || 0) + 90) % 360 }))}><RotateCw size={15} /></button>
        <button disabled={!selected.length} title={t('imageStudio.flipX')} onClick={() => transform(i => ({ flipX: !i.flipX }))}><FlipHorizontal2 size={15} /></button>
        <Sun size={15} /><input type="range" min={0} max={200} disabled={!one} aria-label={t('imageStudio.brightness')} value={one?.brightness ?? 100}
          onChange={e => transform(() => ({ brightness: Number(e.target.value) }))} />
        <span className="ims-toolbar-space" /><small>{t('creation.scratch')}</small>
      </div>
    </div>
    {annotation && <div className={'forsion-image-viewer creation-markup' + (compact ? ' is-compact' : '')}>
      <ImageMarkup mode="collect" compact={compact} name={images.find(i => i.id === annotation.id)!.name}
        src={annotation.src} w={annotation.w} h={annotation.h} initial={annotation.marks}
        embedded={{ remember: marks => { annotation.marks = marks } }} collectLabel={t('creation.add')} collectHint={t('creation.hint')}
        onCancel={cancel} onCollect={marks => void run(() => collect(marks))} />
    </div>}
  </div>
}

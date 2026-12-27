import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Clapperboard, Crop, Download, Eraser, Expand, Images, ListVideo } from 'lucide-react'
import { useI18n } from '../../i18n'
import { useImageStudio } from '../../stores/imageStudioStore'
import { hostSize, type Viewport } from '../../amadeus/unified/canvasKit'
import { CropEditor } from './CropEditor'
import { runImageEdit } from './editRun'
import { downloadClip } from './clip'
import { downloadBlob, renderImages } from './files'
import { openStudioProject } from './fromChat'
import { isVideo, mapItems, transformImage, isImage, type ImageBoard, type StudioImage } from './model'
import type { EditMode } from './aiEditing'

const GAP = 10, EDGE = 8
/** What the chat beside the works can do with an image; an absent one is not offered. */
export interface WorksImageUse { film?(image: StudioImage): void; toStoryboard?(image: StudioImage): Promise<void> }
/**
 * The row of actions beside one selected image on a chat's works. It sits above the image, below it when there is no
 * room, and always inside the canvas. A further action is one more entry in `actions`. A video only downloads: the
 * edits are for still images.
 */
export function WorksImageTools({ board, image, vp, host, busy, run, use }: {
  board: ImageBoard; image: StudioImage; vp: Viewport; host: RefObject<HTMLDivElement | null>; busy: boolean; run(job: () => Promise<unknown>): Promise<void>; use?: WorksImageUse
}) {
  const { t } = useI18n()
  const el = useRef<HTMLDivElement>(null)
  const [cropping, setCropping] = useState(false)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const node = el.current
    if (!node) return
    const measure = () => setSize(old => old.w === node.offsetWidth && old.h === node.offsetHeight ? old : { w: node.offsetWidth, h: node.offsetHeight })
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(node)
    return () => watch.disconnect()
  }, [])
  // The button that opened the crop panel is gone by then: keyboard focus goes into the panel, and back to the canvas after it.
  const cropped = useRef(false)
  useLayoutEffect(() => {
    if (cropping) { cropped.current = true; el.current?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true }) }
    else if (cropped.current) { cropped.current = false; host.current?.focus({ preventScroll: true }) }
  }, [cropping, host])
  const area = hostSize(host.current)
  const left = image.x * vp.z + vp.x, top = image.y * vp.z + vp.y, bottom = top + image.h * vp.z
  const x = Math.max(EDGE, Math.min(area.w - size.w - EDGE, left + image.w * vp.z / 2 - size.w / 2))
  const above = top - GAP - size.h
  const y = Math.max(EDGE, Math.min(area.h - size.h - EDGE, above >= EDGE ? above : bottom + GAP + 24 + size.h < area.h ? bottom + GAP + 24 : EDGE))
  const edit = (mode: EditMode) => void run(() => runImageEdit(board.id, [image], { mode, instruction: '', ratio: 'original', count: 1, margin: .5, source: 'current', quality: '' }))
  const actions = isVideo(image) ? [
    { id: 'download', icon: Download, label: t('imageStudio.download'), off: false, run: () => void run(() => downloadClip(board.sessionId, image)) },
  ] : [
    { id: 'background', icon: Eraser, label: t('imageStudio.ai.background'), off: busy, run: () => edit('background') },
    { id: 'expand', icon: Expand, label: t('imageStudio.ai.expand'), off: busy, run: () => edit('expand') },
    { id: 'crop', icon: Crop, label: t('imageStudio.crop'), off: !!image.locked, run: () => setCropping(true) },
    { id: 'download', icon: Download, label: t('imageStudio.download'), off: false, run: () => void run(async () => downloadBlob(await renderImages([image], true), image.name.replace(/\.[^.]+$/, '') + '.png')) },
  ]
  return <div ref={el} className={`ims-works-pick amx-stage-tools${cropping ? ' is-cropping' : ''}`} style={{ left: x, top: y, maxWidth: area.w ? area.w - EDGE * 2 : undefined, maxHeight: area.h ? area.h - EDGE * 2 : undefined, visibility: size.w ? undefined : 'hidden' }}
    role={cropping ? 'dialog' : 'toolbar'} aria-label={cropping ? t('imageStudio.crop') : image.name} onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
    {cropping ? <CropEditor image={image} onCancel={() => setCropping(false)} onApply={crop => {
      useImageStudio.getState().update(board.id, b => mapItems(b, item => item.id === image.id && isImage(item) ? transformImage(item, { crop }) : item))
      setCropping(false)
    }} /> : <>
      {actions.map(({ id, icon: Icon, label, off, run: act }) => <button key={id} data-action={id} disabled={off} title={off && busy ? t('imageStudio.ai.wait') : undefined} onClick={act}><Icon size={16} /><span>{label}</span></button>)}
      <i />
      {!isVideo(image) && use?.film && <button data-action="film" onClick={() => use.film!(image)}><Clapperboard size={16} /><span>{t('imageStudio.works.film')}</span></button>}
      {!isVideo(image) && use?.toStoryboard && <button data-action="storyboard" onClick={() => void run(() => use.toStoryboard!(image))}><ListVideo size={16} /><span>{t('imageStudio.works.storyboard')}</span></button>}
      <button data-action="studio" onClick={() => void run(() => openStudioProject(board.id, [image.id]))}><Images size={16} /><span>{t('imageStudio.title')}</span></button>
    </>}
  </div>
}

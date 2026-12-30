import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { ViewProps } from '@lcl/engine'
import { DeskLook } from '../../components/creationEntry'
import { useI18n } from '../../i18n'
import { useImageStudio } from '../../stores/imageStudioStore'
import { ImageCanvas, useStudioSaving, type CanvasPicking } from './ImageStudioView'
import { readTanguChatViews } from '../../amadeus/plugins/tanguSeam'
import { ClipMark } from './ClipPlayer'
import { LayerPreview } from './LayerPreview'
import { boardForSession, boardItems, cardColumns, isVideo } from './model'
import './messages'
import './imageStudio.css'

const CARD_IMAGES = 12, CARD_GAP = 10

/** The images made in one chat: a canvas on Agent Desk or in a tab, and pictures only in the folded Desk card. */
export function WorksView({ leaf, params }: ViewProps) {
  const { t } = useI18n()
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
  const card = useContext(DeskLook) === 'card'
  const ready = useImageStudio(s => s.ready), error = useImageStudio(s => s.error)
  const boardId = useImageStudio(s => boardForSession(Object.values(s.boards), sessionId)?.id)
  useStudioSaving()
  useEffect(() => { leaf.setTitle(t('imageStudio.works')) }, [leaf, t])
  if (!ready) return <div className="ims-panel ims-panel-empty">{error ? <><p role="alert">{t('imageStudio.error', { error })}</p>{!card && <button onClick={() => void useImageStudio.getState().hydrate()}>{t('imageStudio.retry')}</button>}</> : <Loader2 className="ims-spin" />}</div>
  if (!boardId) return <div className="ims-panel ims-panel-empty"><p>{t('imageStudio.works.empty')}</p></div>
  if (card) return <WorksCard boardId={boardId} />
  const Picking = readTanguChatViews()?.WorksPicking
  const canvas = (picking?: CanvasPicking) => <ImageCanvas key={boardId} boardId={boardId} compact picking={picking} />
  return Picking ? <Picking sessionId={sessionId}>{canvas}</Picking> : canvas()
}

function WorksCard({ boardId }: { boardId: string }) {
  const { t } = useI18n()
  const board = useImageStudio(s => s.boards[boardId])
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const items = boardItems(board).filter(i => !i.hidden).sort((a, b) => a.y - b.y || a.x - b.x).slice(-CARD_IMAGES)
  const columns = cardColumns(items, size.w - CARD_GAP * 2, size.h - CARD_GAP * 2, CARD_GAP)
  return <div ref={host} className="ims-works-card">
    {items.length ? <div style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${Math.ceil(items.length / columns)}, minmax(0, 1fr))` }}>
      {items.map(item => <figure key={item.id}><LayerPreview item={item} />{isVideo(item) && <ClipMark />}</figure>)}
    </div> : <p className="ims-works-empty">{t('imageStudio.works.empty')}</p>}
  </div>
}

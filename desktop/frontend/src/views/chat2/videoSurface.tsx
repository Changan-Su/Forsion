/** 插件界面里的一张生成单(ctx.media.mountVideo)。整张由宿主画:预计、开拍、成片都和对话里的那张同一份组件、同一份状态,插件只定放在哪、用哪种样子。 */
import { useEffect, useRef, type ReactElement } from 'react'
import { mountHostReact } from '@lcl/components'
import { HostLocaleProvider, useI18n } from '../../i18n'
import { VideoTicketCard, VideoTicketView, videoWhy } from './VideoCards'
import { holdInView, isOpen, useSessionVideos, watchVideos } from './videoTickets'

/** 'card' = 对话里那张卡的样子;'form' = 没有卡底、描述一直可写,摆在插件自己的输入区里。 */
export type PlacedLook = 'card' | 'form'
/** hold = 插件还在往单子上放东西,先不能拍。 */
export interface PlacedAt { sessionId: string; id: string; hold?: boolean }

/** el 真的露在屏上时才算「摆在插件视图里」:视图被别的标签盖住时,对话里要照常出卡。 */
function useHoldInView(sessionId: string, on: boolean): (el: HTMLElement | null) => void {
  const box = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!on || !box.current) return
    let off: (() => void) | null = null
    const set = (seen: boolean): void => { if (seen) off ??= holdInView(sessionId); else { off?.(); off = null } }
    if (typeof IntersectionObserver === 'undefined') { set(true); return () => set(false) }
    const io = new IntersectionObserver((es) => set(es[es.length - 1].isIntersecting))
    io.observe(box.current)
    return () => { io.disconnect(); set(false) }
  }, [sessionId, on])
  return (el) => { box.current = el }
}

function Placed({ sessionId, id, hold, look }: PlacedAt & { look: PlacedLook }): ReactElement | null {
  const { t } = useI18n()
  const ticket = useSessionVideos(sessionId).tickets.find((x) => x.id === id)
  useEffect(() => watchVideos(sessionId), [sessionId])
  const box = useHoldInView(sessionId, !!ticket && ticket.state === 'draft' && (look === 'form' || isOpen(ticket)))
  if (!ticket) return null
  return (
    <div ref={box} className={look === 'form' ? 't2v-placed is-form' : 't2v-placed'} data-video-placed={ticket.id}>
      {ticket.state === 'draft' && !!ticket.revised?.length && <div className="t2v-placed-why">{videoWhy(ticket, t)}</div>}
      {look === 'form' ? <VideoTicketCard ticket={ticket} sessionId={sessionId} hold={hold} form /> : <VideoTicketView ticket={ticket} sessionId={sessionId} />}
    </div>
  )
}

export function mountPluginVideo(el: HTMLElement, look: PlacedLook = 'card'): { show(at: PlacedAt | null): void; dispose(): void } {
  const tree = (at: PlacedAt | null): ReactElement => <HostLocaleProvider>{at && <Placed key={at.id} {...at} look={look} />}</HostLocaleProvider>
  const m = mountHostReact(el, tree(null))
  return { show: (at) => m.render(tree(at)), dispose: m.dispose }
}

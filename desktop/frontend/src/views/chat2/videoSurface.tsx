/** 插件界面里的一张生成单(ctx.media.mountVideo)和分镜页的主按钮那一行(ctx.media.mountStoryboardBar)。
 *  整张由宿主画:预计、开拍、成片都和对话里的那张同一份组件、同一份状态,插件只定放在哪、用哪种样子。 */
import { useEffect, useRef, type ReactElement } from 'react'
import { mountHostReact } from '@lcl/components'
import { HostLocaleProvider, useI18n } from '../../i18n'
import type { StoryboardFilm } from '../../../../../tangu-agent/src/contracts/storyboard'
import { VideoBoardBar, VideoShot, VideoTicketCard, VideoTicketView, videoWhy } from './VideoCards'
import { holdInView, isOpen, showsShot, useSessionVideos, watchVideos } from './videoTickets'

/** 'card' = 对话里那张卡的样子;'form' = 没有卡底、描述一直可写,摆在插件自己的输入区里;
 *  'shot' = 分镜里的一个镜头:只有描述(data-part="text")和下面那行(data-part="foot")两块,摆在插件的格子里。 */
export type PlacedLook = 'card' | 'form' | 'shot'
/** hold = 插件还在往单子上放东西,先不能拍。open 只有 'shot' 认:展开着,描述和参数能改。 */
export interface PlacedAt { sessionId: string; id: string; hold?: boolean; open?: boolean }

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

function PlacedShot({ sessionId, id, hold = false, open = false }: PlacedAt): ReactElement | null {
  const ticket = useSessionVideos(sessionId).tickets.find((x) => x.id === id)
  useEffect(() => watchVideos(sessionId), [sessionId])
  const draft = ticket?.state === 'draft'
  const see = useHoldInView(sessionId, draft)
  const root = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const text = root.current?.querySelector<HTMLElement>('[data-part="text"]')
    if (draft && text) return showsShot(id, text, hold)
  }, [draft, id, hold])
  if (!ticket) return null
  // 外层不占格子(display: contents),看得见看不见要看描述那一块
  return <div ref={(el) => { root.current = el; see(el?.querySelector<HTMLElement>('[data-part="text"]') ?? null) }} className="t2v-shot" data-video-placed={id}><VideoShot ticket={ticket} sessionId={sessionId} open={open} hold={hold} /></div>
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
      {look === 'form' ? <VideoTicketCard ticket={ticket} sessionId={sessionId} hold={hold} look="form" /> : <VideoTicketView ticket={ticket} sessionId={sessionId} />}
    </div>
  )
}

export function mountPluginVideo(el: HTMLElement, look: PlacedLook = 'card'): { show(at: PlacedAt | null): void; dispose(): void } {
  const tree = (at: PlacedAt | null): ReactElement => <HostLocaleProvider>{at && (look === 'shot' ? <PlacedShot key={at.id} {...at} /> : <Placed key={at.id} {...at} look={look} />)}</HostLocaleProvider>
  const m = mountHostReact(el, tree(null))
  return { show: (at) => m.render(tree(at)), dispose: m.dispose }
}

export interface BarAt { sessionId: string; changeFilm(set: StoryboardFilm, was: StoryboardFilm): Promise<void> }
function Bar(at: BarAt): ReactElement {
  useEffect(() => watchVideos(at.sessionId), [at.sessionId])
  return <div className="t2v-bar" data-video-board={at.sessionId}><VideoBoardBar {...at} /></div>
}
export function mountStoryboardBar(el: HTMLElement): { show(at: BarAt | null): void; dispose(): void } {
  const tree = (at: BarAt | null): ReactElement => <HostLocaleProvider>{at && <Bar key={at.sessionId} {...at} />}</HostLocaleProvider>
  const m = mountHostReact(el, tree(null))
  return { show: (at) => m.render(tree(at)), dispose: m.dispose }
}

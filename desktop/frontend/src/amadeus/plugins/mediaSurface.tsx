/** 插件界面里的一张生成单(ctx.media.mountVideo)。整张由宿主画:预计、开拍、成片都和对话里的那张同一份组件、同一份状态,插件只定放在哪。 */
import { useEffect, type ReactElement } from 'react'
import { mountHostReact } from '@lcl/components'
import { HostLocaleProvider, useI18n } from '../../i18n'
import { VideoTicketView, videoWhy } from '../../views/chat2/VideoCards'
import { useSessionVideos, watchVideos } from '../../views/chat2/videoTickets'

function Placed({ sessionId, id }: { sessionId: string; id: string }): ReactElement | null {
  const { t } = useI18n()
  const ticket = useSessionVideos(sessionId).tickets.find((x) => x.id === id)
  useEffect(() => watchVideos(sessionId), [sessionId])
  if (!ticket) return null
  return (
    <div className="t2v-placed" data-video-placed={ticket.id}>
      {ticket.state === 'draft' && !!ticket.revised?.length && <div className="t2v-placed-why">{videoWhy(ticket, t)}</div>}
      <VideoTicketView ticket={ticket} sessionId={sessionId} />
    </div>
  )
}

export function mountPluginVideo(el: HTMLElement): { show(at: { sessionId: string; id: string } | null): void; dispose(): void } {
  const tree = (at: { sessionId: string; id: string } | null): ReactElement => <HostLocaleProvider>{at && <Placed key={at.id} sessionId={at.sessionId} id={at.id} />}</HostLocaleProvider>
  const m = mountHostReact(el, tree(null))
  return { show: (at) => m.render(tree(at)), dispose: m.dispose }
}

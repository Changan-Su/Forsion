import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSpaceStore, type ViewProps } from '@lcl/engine'
import { useI18n } from '../i18n'
import { streamInput } from './browser'
import { MediaControls, mediaErrorKey } from './MediaControls'
import { bindMediaWindow, receiveSource } from './windowMove'
import { createPlayer, parkPlayer, playerKey, reclaimPlayer, type PlayerLease } from './playerLease'
import { useMediaStatus } from './useMediaSurface'

export function MediaPlayerView({ leaf }: ViewProps) {
  const { t } = useI18n()
  const ticket = leaf.params.mediaMove
  const [player, setPlayer] = useState<PlayerLease>()
  const current = useRef<PlayerLease | undefined>(undefined)
  const [address, setAddress] = useState('')
  const [failure, setFailure] = useState('')
  const viewport = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const last = useRef(0)
  const incoming = useRef<unknown>(undefined)
  const open = (value: File | string, resume = 0, transfer?: unknown) => {
    if (typeof value === 'string' && !streamInput(value)) { setFailure('media.badLink'); return }
    const next = createPlayer(value, resume)
    if (!next) { setFailure('media.unsupported'); return }
    incoming.current = transfer
    current.current?.release()
    last.current = resume
    current.current = next
    setPlayer(next)
    setFailure('')
    setAddress('')
  }
  useLayoutEffect(() => {
    const space = useSpaceStore.getState().activeSpaceId
    const id = playerKey(space, leaf.id)
    const saved = reclaimPlayer(id)
    last.current = saved?.element.currentTime ?? 0
    current.current = saved
    setPlayer(saved)
    return () => {
      const owned = current.current
      current.current = undefined
      if (!owned) return
      if (space !== useSpaceStore.getState().activeSpaceId) parkPlayer(id, owned)
      else owned.release()
    }
  }, [leaf.id])
  useEffect(() => {
    if (ticket) return receiveSource(ticket, source => open(source, 0, ticket))
  }, [ticket])
  useLayoutEffect(() => {
    if (!player || !viewport.current) return
    const { element, source } = player
    viewport.current.appendChild(element)
    const off = bindMediaWindow(leaf.id, incoming.current, element,
      typeof source === 'string' ? source : undefined, source instanceof File ? source : undefined, () => {
        if (current.current !== player) return
        player.release()
        current.current = undefined
        setPlayer(undefined)
        setFailure('media.load')
      })
    return () => { off(); element.remove() }
  }, [leaf.id, player, ticket])
  const playback = useMediaStatus(player?.session, state => {
    if (state.error) setFailure(mediaErrorKey(state.error))
    else if (player && !player.element.seeking && player.element.readyState && Number.isFinite(state.positionMs)) last.current = state.positionMs / 1000
  })
  return <div className="am-app tangu-lovable amx-mediaview media-player-view">
    <div className="amx-mediaview-box">
      <form className="amx-web-foot" onSubmit={event => { event.preventDefault(); open(address.trim()) }}>
        <input hidden ref={fileInput} type="file" accept="video/*,audio/*" onChange={event => {
          const selected = event.target.files?.[0]
          event.target.value = ''
          if (selected) open(selected)
        }} />
        <button type="button" className="embed-media-btn" onClick={() => fileInput.current?.click()}>{t('media.file')}</button>
        <input type="url" autoComplete="off" spellCheck={false} placeholder={t('media.address')} aria-label={t('media.address')}
          value={address} onChange={e => setAddress(e.target.value)} />
        <button type="submit" className="embed-media-btn" disabled={!address.trim()}>{t('media.openLink')}</button>
      </form>
      <div className="media-viewport" hidden={!player} ref={viewport} />
      {failure && <div role="status" className="amx-web-note">{t(failure)}
        {player && failure !== 'media.badLink' && <button type="button" className="embed-media-btn"
          onClick={() => open(player.source, last.current)}>{t('media.retry')}</button>}
      </div>}
      {player && <div className="amx-web-foot"><MediaControls surface={{ current: player.element }} playback={playback} /></div>}
    </div>
  </div>
}

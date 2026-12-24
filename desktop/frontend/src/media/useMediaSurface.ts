import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { mediaForOwner, type MediaFailure, type MediaSession, type MediaState, type MediaTracks } from '@lcl/engine/media'
import { bindMediaWindow, type WindowBinding } from './windowMove'

/** Keep the element stable for timestamp listeners, replace its session when the source changes. */
export function useMediaSurface(
  surface: RefObject<HTMLMediaElement | null>,
  source: 'file' | 'embed',
  url: string,
  onError?: (reason: MediaFailure) => void,
  reloadKey?: unknown,
  binding?: WindowBinding,
) {
  const report = useRef(onError)
  const [mounted, setMounted] = useState<MediaSession>()
  const leafId = binding?.leafId
  const file = binding?.file
  const ticket = binding?.ticket
  useLayoutEffect(() => { report.current = onError })
  useLayoutEffect(() => {
    setMounted(undefined)
    const el = surface.current
    if (!el || !url) return
    const client = mediaForOwner({})
    if (!client) {
      if (source !== 'file') { report.current?.('unavailable'); return }
      el.src = url
      return () => { el.removeAttribute('src') }
    }
    const session = client.open({ ref: { source, resourceId: url } }, el)
    setMounted(session)
    return () => client.release()
  }, [surface, source, url, reloadKey])
  useLayoutEffect(() => {
    const el = surface.current
    if (el && leafId && url && mounted) return bindMediaWindow(leafId, ticket, el,
      source === 'embed' ? url : undefined, file, () => mounted.close())
  }, [leafId, ticket, file, surface, source, url, reloadKey, mounted])
  return useMediaStatus(mounted, state => {
    if (state.phase === 'failed' && state.error) report.current?.(state.error)
  })
}

export function useMediaStatus(session: MediaSession | undefined, onState: (state: MediaState) => void) {
  const report = useRef(onState)
  const [tracks, setTracks] = useState<MediaTracks>()
  const [buffering, setBuffering] = useState(false)
  useLayoutEffect(() => { report.current = onState })
  useLayoutEffect(() => {
    setTracks(undefined)
    setBuffering(false)
    return session?.subscribe(state => {
      setTracks(state.tracks)
      setBuffering(state.phase === 'buffering' || state.phase === 'opening')
      report.current(state)
    })
  }, [session])
  return { tracks, buffering, session }
}

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { mediaForOwner, type MediaFailure } from '@lcl/engine/media'

/** Keep the element stable for timestamp listeners, replace its session when the source changes. */
export function useMediaSurface(
  surface: RefObject<HTMLMediaElement | null>,
  source: 'file' | 'embed',
  url: string,
  onError?: (reason: MediaFailure) => void,
  reloadKey?: unknown,
) {
  const report = useRef(onError)
  useLayoutEffect(() => { report.current = onError })
  useLayoutEffect(() => {
    const el = surface.current
    if (!el || !url) return
    const client = mediaForOwner({})
    if (!client) {
      // Standalone legacy file surfaces may be mounted without the workspace.
      if (source !== 'file') { report.current?.('unavailable'); return }
      el.src = url
      return () => { el.removeAttribute('src') }
    }
    const session = client.open({ ref: { source, resourceId: url } }, el)
    const off = session.subscribe(state => {
      if (state.phase === 'failed' && state.error) report.current?.(state.error)
    })
    return () => { off(); client.release() }
  }, [surface, source, url, reloadKey])
}

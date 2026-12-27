import { useEffect, useRef, useState } from 'react'
import { Loader2, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { useI18n } from '../../i18n'
import { currentPlatform } from '../../services/platform'
import { clipGone, openClip, type OpenClip } from './clip'
import type { StudioImage, StudioVideo } from './model'

/** Where each clip was left, so that playing it again goes on from there. */
const left = new Map<string, number>()
let muted = false
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
type Trouble = 'gone' | 'failed' | 'format'

/**
 * A clip on the canvas, drawn over its cover. The canvas says which one plays, so there is never more than one; the clip
 * stops when it is no longer visible (scrolled away, the Desk folded, another tab in front). `zoom` keeps the controls
 * the same size at every zoom. Dragging and selecting stay with the canvas: only the buttons take the pointer.
 */
export function ClipPlayer({ item, sessionId, zoom, playing, onPlay, onStop }: {
  item: StudioImage & { video: StudioVideo }; sessionId: string | null; zoom: number; playing: boolean; onPlay(): void; onStop(): void
}) {
  const { t } = useI18n()
  const { ticket, index, blank } = item.video
  const host = useRef<HTMLDivElement>(null), video = useRef<HTMLVideoElement>(null)
  const [src, setSrc] = useState(''), [trouble, setTrouble] = useState<Trouble | null>(null)
  const [paused, setPaused] = useState(true), [quiet, setQuiet] = useState(muted)
  const [time, setTime] = useState(0), [length, setLength] = useState(0)
  const stop = useRef(onStop)
  stop.current = onStop
  const key = `${ticket}/${index}`
  useEffect(() => {
    if (!playing) return
    let live = true, open: OpenClip | null = null
    setTrouble(null); setQuiet(muted); setPaused(true)
    openClip(sessionId, { ticket, index }).then(got => { if (live) { open = got; setSrc(got.src) } else got.close() }, error => {
      if (!live) return
      setTrouble(clipGone(error) ? 'gone' : 'failed')
      stop.current()
    })
    const watch = new IntersectionObserver(seen => { if (seen.some(entry => !entry.isIntersecting)) stop.current() })
    if (host.current) watch.observe(host.current)
    return () => { live = false; watch.disconnect(); setSrc(''); open?.close(); stop.current() }
  }, [playing, sessionId, ticket, index])
  const toggle = () => { const v = video.current; if (v) { if (v.paused) void v.play().catch(() => {}); else v.pause() } }
  const width = item.w * zoom, room = width >= 210
  const note = trouble ? t(`imageStudio.clip.${trouble}`) : blank ? t('imageStudio.clip.noCover') : ''
  const fits = { width, transform: `scale(${1 / zoom})` }
  return <div ref={host} className="ims-clip" data-clip={key} data-playing={playing || undefined}>
    {playing && src && <video ref={video} src={src} autoPlay playsInline muted={quiet}
      onLoadedMetadata={e => { const v = e.currentTarget, from = left.get(key) || 0; setLength(Number.isFinite(v.duration) ? v.duration : 0); if (from && from < v.duration - .3) v.currentTime = from }}
      onTimeUpdate={e => { const now = e.currentTarget.currentTime; left.set(key, now); setTime(now) }}
      onPlay={() => setPaused(false)} onPause={() => setPaused(true)}
      onEnded={() => { left.delete(key); setTime(0); onStop() }}
      onError={() => { setTrouble('format'); onStop() }} />}
    {!playing && <div className="ims-clip-face" style={{ transform: `translate(-50%, -50%) scale(${Math.min(1, Math.max(.4, width / 110)) / zoom})` }}>
      {currentPlatform() === 'mobile' ? <span className="ims-clip-play" role="img" aria-label={t('imageStudio.kind.video')}><Play size={16} /></span>
        : <button className="ims-clip-play" title={t('imageStudio.clip.play')} aria-label={t('imageStudio.clip.play')} onClick={onPlay}><Play size={16} /></button>}
    </div>}
    {!playing && note && width >= 110 && <div className="ims-clip-foot" style={fits}><span role={trouble ? 'alert' : undefined}>{note}</span></div>}
    {playing && <div className="ims-clip-foot ims-clip-bar amx-stage-tools" style={fits} role="group" aria-label={item.name} onPointerDown={e => e.stopPropagation()}>
      <button disabled={!src} aria-label={t(paused ? 'imageStudio.clip.play' : 'imageStudio.clip.pause')} title={t(paused ? 'imageStudio.clip.play' : 'imageStudio.clip.pause')} onClick={toggle}>{!src ? <Loader2 size={14} className="ims-spin" /> : paused ? <Play size={14} /> : <Pause size={14} />}</button>
      {room && <input type="range" min={0} max={length || 1} step="any" value={Math.min(time, length || 1)} disabled={!length} aria-label={t('imageStudio.clip.position')} aria-valuetext={clock(time)} onChange={e => { const v = video.current, to = Number(e.target.value); if (v) { v.currentTime = to; setTime(to) } }} />}
      {room && <span>{clock(time)} / {clock(length)}</span>}
      {!room && <i />}
      <button aria-label={t(quiet ? 'imageStudio.clip.unmute' : 'imageStudio.clip.mute')} title={t(quiet ? 'imageStudio.clip.unmute' : 'imageStudio.clip.mute')} onClick={() => { muted = !quiet; setQuiet(muted) }}>{quiet ? <VolumeX size={14} /> : <Volume2 size={14} />}</button>
    </div>}
  </div>
}
/** On a small preview: this one is a video. */
export function ClipMark() {
  const { t } = useI18n()
  return <span className="ims-clip-mark" role="img" aria-label={t('imageStudio.kind.video')}><Play size={10} /></span>
}

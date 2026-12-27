import { videoClipUrl } from '@amadeus-shared/assets'
import { saveVideoClip, videoTicketFile } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import { currentPlatform } from '../../services/platform'
import { translate } from '../../i18n'
import type { ClipOutput, StudioImage, StudioVideo } from './model'

/** The address a player reads a clip from; call `close` when done with it. `openClip` throws when the clip cannot be read, with the HTTP `status` if there was an answer. */
export interface OpenClip { src: string; close(): void }
export async function openClip(sessionId: string | null | undefined, { ticket, index }: Pick<StudioVideo, 'ticket' | 'index'>): Promise<OpenClip> {
  const target = targetForSession(sessionId || undefined)
  if (currentPlatform() === 'desktop' && target.via === 'local') {
    const src = videoClipUrl(ticket, index)
    // A <video> only reports that it failed. Asking for one byte first shows whether the clip is gone or the engine did not answer.
    const r = await fetch(src, { headers: { Range: 'bytes=0-0' } })
    void r.body?.cancel().catch(() => {})
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status })
    return { src, close: () => {} }
  }
  // Another computer, or a browser: the login header cannot travel with a <video> address.
  const src = URL.createObjectURL(await videoTicketFile(target, ticket, `clips/${index}`))
  return { src, close: () => URL.revokeObjectURL(src) }
}
export const clipGone = (error: unknown): boolean => (error as { status?: number } | null)?.status === 404

/** Saves the clip itself, not its cover. */
export async function downloadClip(sessionId: string | null | undefined, item: StudioImage & { video: StudioVideo }): Promise<void> {
  await saveVideoClip(targetForSession(sessionId || undefined), item.video.ticket, item.video.index, item.name.replace(/\.[^.]+$/, '') + '.mp4')
    .catch(error => { throw new Error(translate(clipGone(error) ? 'imageStudio.clip.gone' : 'imageStudio.clip.failed')) })
}

const COVER_SIDE = 1280
/** An early picture of the clip, scaled down. */
async function frameOf(src: string): Promise<Blob> {
  const v = document.createElement('video')
  const on = (type: string): Promise<void> => new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('timeout')), 10_000)
    v.addEventListener(type, () => { clearTimeout(timer); ok() }, { once: true })
    v.addEventListener('error', () => { clearTimeout(timer); no(new Error('decode')) }, { once: true })
  })
  v.crossOrigin = 'anonymous'
  v.muted = true
  v.preload = 'auto'
  try {
    const data = on('loadeddata')
    v.src = src
    await data
    if (Number.isFinite(v.duration) && v.duration > 0) {
      const seeked = on('seeked')
      v.currentTime = Math.min(0.1, v.duration / 4)
      await seeked
    }
    const scale = Math.min(1, COVER_SIDE / Math.max(v.videoWidth, v.videoHeight))
    return await draw(Math.round(v.videoWidth * scale), Math.round(v.videoHeight * scale), 'image/jpeg', (c, w, h) => c.drawImage(v, 0, 0, w, h))
  } finally { v.removeAttribute('src'); v.load() }
}
function draw(w: number, h: number, type: string, paint: (c: CanvasRenderingContext2D, w: number, h: number) => void): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx || !w || !h) throw new Error('Canvas unavailable')
  paint(ctx, w, h)
  return new Promise((ok, no) => canvas.toBlob((blob) => (blob ? ok(blob) : no(new Error('Cover failed'))), type, 0.9))
}
/** No words in it: an app that does not know clips shows it as a plain picture. */
function blankCover(ratio: string): Promise<Blob> {
  const m = /^(\d+):(\d+)$/.exec(ratio), r = m && +m[1] && +m[2] ? Math.min(4, Math.max(0.25, +m[1] / +m[2])) : 16 / 9
  return draw(Math.round(r >= 1 ? 640 : 640 * r), Math.round(r >= 1 ? 640 / r : 640), 'image/png', (c, w, h) => { c.fillStyle = '#6b6b6b'; c.fillRect(0, 0, w, h) })
}

/** The picture a clip is shown as on the canvas. Throws when the clip itself cannot be read now: nothing is collected then. */
export async function coverOf(sessionId: string, clip: ClipOutput): Promise<{ blob: Blob; blank: boolean }> {
  const target = targetForSession(sessionId)
  const frame = async (): Promise<Blob> => {
    if (!clip.firstFrame) throw new Error('No first frame')
    const got = await videoTicketFile(target, clip.ticket, 'frames/first')
    ;(await createImageBitmap(got)).close()
    return got
  }
  // A clip that would have to be downloaded whole is not, when the picture it starts from is at hand.
  if (target.via !== 'local' && clip.firstFrame) try { return { blob: await frame(), blank: false } } catch { /* then from the clip */ }
  const open = await openClip(sessionId, clip)
  try { return { blob: await frameOf(open.src).catch(frame), blank: false } } catch { /* a format this app cannot decode, or the clip went away meanwhile */ } finally { open.close() }
  ;(await openClip(sessionId, clip)).close() // throws in the second case: a blank cover would be kept for good
  return { blob: await blankCover(clip.ratio), blank: true }
}

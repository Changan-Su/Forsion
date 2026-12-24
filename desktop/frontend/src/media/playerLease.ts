import { mediaForOwner, type MediaSession } from '@lcl/engine/media'

export type PlayerLease = {
  element: HTMLVideoElement
  source: File | string
  session: MediaSession
  release: () => void
}
const parked = new Map<string, { player: PlayerLease; timer: ReturnType<typeof setTimeout> }>()

export function playerKey(space: string, leaf: string) {
  return JSON.stringify([space, leaf])
}

export function forgetPlayer(id: string) {
  const entry = parked.get(id)
  if (entry) {
    parked.delete(id)
    clearTimeout(entry.timer)
    entry.player.release()
  }
}

export function reclaimPlayer(id: string) {
  const entry = parked.get(id)
  if (!entry) return
  clearTimeout(entry.timer)
  parked.delete(id)
  if (entry.player.session.state().phase !== 'closed') return entry.player
  entry.player.release()
}

// Only the independent View can outlive a Space switch. Never persist URLs, Files or media elements.
export function parkPlayer(id: string, player: PlayerLease) {
  if (player.session.state().phase === 'failed' || player.session.state().phase === 'closed') return player.release()
  if (document.pictureInPictureElement !== player.element) player.element.pause()
  forgetPlayer(id)
  if (parked.size >= 3) forgetPlayer(parked.keys().next().value!)
  const timer = setTimeout(() => forgetPlayer(id), 120_000)
  parked.set(id, { player, timer })
}

export function createPlayer(source: File | string, resume = 0): PlayerLease | undefined {
  const client = mediaForOwner({})
  if (!client) return
  const element = document.createElement('video')
  element.className = 'embed-video'
  element.controls = element.playsInline = true
  element.preload = 'metadata'
  const local = typeof source !== 'string'
  const resourceId = local ? URL.createObjectURL(source) : source
  const session = client.open({ ref: { source: local ? 'file' : 'embed', resourceId } }, element)
  if (resume > 0) element.addEventListener('loadedmetadata', () => {
    if (resume < element.duration && session.state().phase !== 'closed') element.currentTime = resume
  }, { once: true })
  return { element, session, source, release() {
    client.release()
    element.remove()
    if (local) URL.revokeObjectURL(resourceId)
  } }
}

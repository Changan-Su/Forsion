/** Internal View API. Hosts resolve references and authorize resources before a driver sees them. */
export interface MediaRef {
  source: string
  resourceId: string
}
export type MediaFeature = 'play' | 'seek' | 'rate' | 'live' | 'adaptive' | 'audioTracks' | 'subtitles'
export type MediaFailure = 'unavailable' | 'denied' | 'unsupported' | 'load' | 'decode' | 'network' | 'range' | 'size' | 'expired'
export interface MediaRequest {
  ref: MediaRef
  require?: readonly MediaFeature[]
}
export type MediaSelection = 'level' | 'audioTrack' | 'subtitleTrack'
export interface MediaTracks {
  levels: readonly string[]
  audio: readonly string[]
  subtitles: readonly string[]
  level: number
  audioTrack: number
  subtitleTrack: number
}
export interface MediaState {
  tracks?: MediaTracks
  phase: 'opening' | 'ready' | 'playing' | 'buffering' | 'paused' | 'ended' | 'failed' | 'closed'
  positionMs: number
  durationMs: number | null
  rangesMs: ReadonlyArray<readonly [number, number]>
  error?: MediaFailure
}
export type MediaCommand = { type: 'select'; kind: MediaSelection; index: number } | { type: 'play' | 'pause' } | { type: 'seek'; atMs: number } | { type: 'rate'; value: number }
export interface MediaSession {
  state(): MediaState
  subscribe(listener: (state: MediaState) => void): () => void
  command(action: MediaCommand): Promise<void>
  close(): void
}
export interface MediaHost {
  probe(request: MediaRequest): readonly MediaFeature[]
  open(request: MediaRequest, surface: HTMLMediaElement, owner: object): MediaSession
  releaseOwner(owner: object): void
  dispose(): void
}

let host: MediaHost | undefined

/** Install before restoring the workspace. A stale installation cannot revoke a newer one. */
export function setMediaHost(next: MediaHost | null): () => void {
  const previous = host
  host = next ?? undefined
  if (previous !== host) previous?.dispose()
  return () => { if (host === next) setMediaHost(null) }
}

export function mediaCapabilities(request: MediaRequest): readonly MediaFeature[] {
  return host?.probe(request) ?? []
}

export function mediaForOwner(owner: object) {
  const installed = host
  if (!installed) return null
  return {
    open: (request: MediaRequest, surface: HTMLMediaElement) => installed.open(request, surface, owner),
    release: () => installed.releaseOwner(owner),
  }
}

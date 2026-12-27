/** Which of a page's requests are video. Pure, so the rules can be tested without a browser. */
import type { VideoKind } from '../../shared/pluginSites'

const NOT_VIDEO = /^(text\/(html|css|javascript)|image\/|font\/|application\/(json|javascript|x-javascript|wasm|xml))/i

/** `url` as requested, `type` = the response's Content-Type. HLS segments and init files are parts of a video, not a video. */
export function videoKind(url: string, status: number, type: string): VideoKind | null {
  if ((status !== 200 && status !== 206) || NOT_VIDEO.test(type)) return null
  let path: string
  try { const u = new URL(url); if (u.protocol !== 'https:') return null; path = u.pathname } catch { return null }
  if (/mpegurl/i.test(type)) return 'hls'
  if (/\.m3u8$/i.test(path)) return 'hls'
  if (/\.(ts|m4s|m4a|aac|vtt|key)$/i.test(path) || /mp2t|iso\.segment/i.test(type)) return null
  if (/^video\//i.test(type) || /\.(mp4|m4v|webm)$/i.test(path)) return 'file'
  return null
}

/** Playlists first, then files, each in the order the page asked for them. */
export function ranked<T extends { kind: VideoKind }>(list: readonly T[]): T[] {
  return [...list.filter((v) => v.kind === 'hls'), ...list.filter((v) => v.kind === 'file')]
}

export type PageVerdict = 'load' | 'stop' | { ask: string }
/**
 * What a page may request. The top page stays on allowed sites. What it loads may come from anywhere on the public internet,
 * as in a browser: pages keep their scripts and players on other hosts, and stopping those would leave no video to find.
 * It must be https on the default port, and the proxy keeps private addresses out.
 */
export function pageRequest(raw: string, top: boolean, allowed: (host: string) => boolean): PageVerdict {
  let u: URL
  try { u = new URL(raw) } catch { return 'stop' }
  if (top) {
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return 'stop'
    return allowed(u.hostname) ? 'load' : { ask: u.hostname }
  }
  return u.protocol === 'data:' || u.protocol === 'blob:' || ((u.protocol === 'https:' || u.protocol === 'wss:') && !u.port) ? 'load' : 'stop'
}

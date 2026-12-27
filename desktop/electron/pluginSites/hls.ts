/**
 * Rewrites an HLS playlist so that every address in it becomes a token of ours. The page then never holds, and can never
 * ask for, a website address: it can only fetch what a playlist we read ourselves pointed at.
 *
 * A playlist protected by a DRM system is refused. Plain AES-128 with a key anyone can fetch is ordinary HLS and stays.
 */
export type HlsPart = 'playlist' | 'key' | 'data'
export class HlsError extends Error { constructor(readonly why: 'drm' | 'unsupported') { super(why) } }

const MAX_LINES = 60_000
/** Tags whose URI attribute the player needs, and what the address is. */
const URI_TAGS: Record<string, HlsPart> = {
  'EXT-X-KEY': 'key', 'EXT-X-SESSION-KEY': 'key', 'EXT-X-MAP': 'data', 'EXT-X-PART': 'data', 'EXT-X-PRELOAD-HINT': 'data',
  'EXT-X-MEDIA': 'playlist', 'EXT-X-I-FRAME-STREAM-INF': 'playlist', 'EXT-X-RENDITION-REPORT': 'playlist',
}
/** Tags that make a player fetch from somewhere else on its own: ad breaks, server steering, side data. */
const DROPPED = new Set(['EXT-X-CONTENT-STEERING', 'EXT-X-SESSION-DATA', 'EXT-X-DATERANGE'])

const attribute = (line: string, name: string): string | null =>
  new RegExp(`(?:^|[:,])${name}=("([^"]*)"|[^,]*)`).exec(line)?.slice(1).reverse().find((v) => v !== undefined) ?? null

export function rewriteHls(text: string, base: string, token: (url: string, part: HlsPart) => string): { text: string; master: boolean } {
  if (!/^\ufeff?#EXTM3U(?:\s|$)/.test(text)) throw new HlsError('unsupported')
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/)
  if (lines.length > MAX_LINES) throw new HlsError('unsupported')
  const master = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'))
  const absolute = (raw: string, part: HlsPart): string => {
    let url: URL
    try { url = new URL(raw, base) } catch { throw new HlsError('unsupported') }
    return token(url.href, part)
  }
  const out: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (!line.startsWith('#')) { out.push(absolute(line, master ? 'playlist' : 'data')); continue }
    const tag = /^#(EXT[A-Z0-9-]*)/.exec(line)?.[1]
    if (!tag) continue // comments
    if (DROPPED.has(tag)) continue
    // Variables would let an address slip past as plain text.
    if (tag === 'EXT-X-DEFINE') throw new HlsError('unsupported')
    if (tag === 'EXT-X-KEY' || tag === 'EXT-X-SESSION-KEY') {
      const method = attribute(line, 'METHOD'), format = attribute(line, 'KEYFORMAT')
      if (method !== 'NONE' && (method !== 'AES-128' || (format !== null && format !== 'identity'))) throw new HlsError('drm')
    }
    const part = URI_TAGS[tag]
    if (!part) { if (attribute(line, 'URI') === null) out.push(line); continue }
    out.push(line.replace(/([:,])URI="([^"]*)"/, (_m, sep: string, uri: string) => `${sep}URI="${absolute(uri, part)}"`))
  }
  return { text: `${out.join('\n')}\n`, master }
}

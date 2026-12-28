/**
 * Reads video for a plugin's player. The page gets `forsion-media://<handle>/<token>`: both parts are random, and a token
 * stands for one address that either the plugin was allowed to open or a playlist we read ourselves pointed at. There is
 * no way to hand in an address here, so this is not a proxy.
 *
 * Every read asks for permission again (and again on each redirect) and goes through ctx.net's checks (followHops). Taking
 * a site back or disabling the plugin cuts reads that are under way. Nothing is written to disk.
 */
import { randomUUID } from 'node:crypto'
import type { Activation } from '../pluginHostIdentity'
import { followHops, NetError, netFailure, type NetHopResponse, type PluginNetDeps } from '../pluginNet'
import { MEDIA_SCHEME, type FoundVideo, type OpenedVideo, type SitesFailure, type SitesReply, type VideoFailure, type VideoKind } from '../../shared/pluginSites'
import { HlsError, rewriteHls, type HlsPart } from './hls'

const PLAYLIST_MAX = 2 * 1024 * 1024
const KEY_MAX = 64 * 1024
const MAX_TOKENS = 50_000
const MAX_HANDLES_PER_PLUGIN = 4
const MAX_READS_PER_HANDLE = 12
const MAX_WANTED = 1000
export const FIRST_BYTE_MS = 20_000
export const STALL_MS = 30_000

type Part = HlsPart | 'root'
interface Entry { url: string; part: Part }
interface Read { stop(why: VideoFailure): void }
interface Handle {
  id: string
  who: Activation
  kind: VideoKind
  referer: string
  /** The page's site, for videos found on a page: its "video hosts too" answer applies. */
  site: string | null
  agent?: string
  tokens: Map<string, Entry>
  byUrl: Map<string, string>
  reads: Set<Read>
  /** Hosts it was read from. */
  used: Set<string>
  failure: VideoFailure | null
  revoked?: VideoFailure
  gone(): void
}

/** A video address seen while loading a page on an allowed site. Main-process record; the plugin only gets a copy. */
export interface Sighting { video: FoundVideo; site: string; agent: string }

export interface MediaDeps {
  /** manifest `network` plus what the user allowed. */
  allows(pluginId: string, host: string): boolean
  followsVideos(pluginId: string, site: string, host: string): boolean
  stopped(who: Activation, handle: string, failure: VideoFailure): void
  sighting(who: Activation, id: string): Sighting | null
  net: Pick<PluginNetDeps, 'resolve' | 'transport' | 'isBlockedIp' | 'userAgent'>
  cookieFor(who: Activation, url: URL): Promise<string>
  firstByteMs?: number
  stallMs?: number
}

const CORS = {
  'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range, content-length, etag, last-modified',
  'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox', 'cache-control': 'no-store',
}
const plain = (status: number): Response => new Response(null, { status, headers: CORS })
const isHlsType = (type: string): boolean => /mpegurl/i.test(type)

export function createSiteMedia(d: MediaDeps) {
  const handles = new Map<string, Handle>()
  /** Per activation: hosts that videos found on a site turned out to need, and the user has not allowed. */
  const wanted = new Map<string, Set<string>>()

  const permits = (h: Pick<Handle, 'who' | 'site'>, host: string): boolean =>
    !h.who.signal.aborted && (d.allows(h.who.pluginId, host) || (!!h.site && d.followsVideos(h.who.pluginId, h.site, host)))
  const want = (h: Handle, hosts: Iterable<string>): void => {
    const known = wanted.get(h.who.stamp)
    if (known && h.site) for (const x of hosts) if (known.size < MAX_WANTED) known.add(`${h.site} ${x}`)
  }

  const why = (e: unknown): VideoFailure => {
    if (e instanceof HlsError) return { reason: 'unsupported' }
    if (e instanceof NetError) {
      if (e.code === 'net_domain_not_declared' && e.host) return { reason: 'not-allowed', hosts: [e.host] }
      if (e.code === 'net_bad_url' || e.code === 'net_blocked_address' || e.code === 'net_too_large') return { reason: 'unsupported' }
    }
    return { reason: 'network' }
  }
  const statusFailure = (status: number): VideoFailure =>
    [401, 403, 404, 410].includes(status) ? { reason: 'expired', status } : { reason: status >= 500 || status === 408 || status === 429 ? 'network' : 'unsupported', status }

  /** One request. Resolves with the response open; `end` must be called when it is done with. */
  async function request(h: Handle, url: string, range: string | null) {
    if (h.revoked) throw h.revoked
    if (!handles.has(h.id)) throw { reason: 'network' } satisfies VideoFailure
    const ctl = new AbortController(), state = { blocked: false }
    let res: NetHopResponse | null = null
    let stopped: VideoFailure | null = null
    // Ends a waiting reader itself, without relying on the connection to notice that it was closed.
    let cut!: (f: VideoFailure) => void
    const over = new Promise<never>((_ok, no) => { cut = no })
    over.catch(() => {})
    const stop = (f: VideoFailure): void => { stopped ??= f; ctl.abort(); res?.discard(); cut(stopped) }
    const read: Read = { stop }
    const gone = (): void => stop({ reason: 'network' })
    const end = (): void => { h.reads.delete(read); h.who.signal.removeEventListener('abort', gone); res?.discard() }
    h.reads.add(read)
    h.who.signal.addEventListener('abort', gone, { once: true })
    const timer = setTimeout(() => stop({ reason: 'network' }), d.firstByteMs ?? FIRST_BYTE_MS)
    try {
      const headers: Record<string, string> = { accept: '*/*', ...(h.referer ? { referer: h.referer } : {}), ...(range ? { range } : {}) }
      const got = await followHops({
        rawUrl: url, method: 'GET', headers, body: null, signal: ctl.signal, state, wholeFile: true, allowMediaPorts: true,
        patterns: (host) => {
          const ok = permits(h, host)
          if (ok) h.used.add(host)
          else want(h, [host])
          return ok
        },
      }, { ...d.net, ...(h.agent ? { userAgent: h.agent } : {}), cookieFor: (u) => d.cookieFor(h.who, u) })
      res = got.res
      if (stopped) throw stopped
      return { res: got.res, url: got.url, end, over, stall: () => stop({ reason: 'network' }), failure: () => stopped }
    } catch (e) {
      end()
      throw stopped ?? (e && typeof e === 'object' && 'reason' in e ? e : why(e instanceof HlsError ? e : netFailure(e, state)))
    } finally { clearTimeout(timer) }
  }

  async function* chunks(body: AsyncIterable<Uint8Array>, over: Promise<never>, stalled: () => void): AsyncGenerator<Uint8Array> {
    const it = body[Symbol.asyncIterator]()
    try {
      for (;;) {
        // Only counts while the player is waiting for data: a full buffer may leave the connection idle for minutes.
        const timer = setTimeout(stalled, d.stallMs ?? STALL_MS)
        const r = await Promise.race([it.next(), over]).finally(() => clearTimeout(timer))
        if (r.done) return
        yield r.value
      }
    } finally { void Promise.resolve(it.return?.()).catch(() => {}) }
  }

  async function text(h: Handle, url: string): Promise<{ body: string; url: string }> {
    const { res, url: at, end, over, stall, failure } = await request(h, url, null)
    try {
      if (res.status !== 200) throw statusFailure(res.status)
      const parts: Uint8Array[] = []
      let size = 0
      for await (const c of chunks(res.body, over, stall)) {
        size += c.byteLength
        if (size > PLAYLIST_MAX) throw { reason: 'unsupported' } satisfies VideoFailure
        parts.push(c)
      }
      if (failure()) throw failure()
      return { body: Buffer.concat(parts).toString('utf8'), url: at.href }
    } catch (e) {
      throw failure() ?? (e && typeof e === 'object' && 'reason' in e ? e : { reason: 'network' })
    } finally { end() }
  }

  const token = (h: Handle, url: string, part: Part): string => {
    const known = h.byUrl.get(`${part} ${url}`)
    if (known) return known
    if (h.tokens.size >= MAX_TOKENS) throw new HlsError('unsupported')
    const id = randomUUID()
    h.tokens.set(id, { url, part })
    h.byUrl.set(`${part} ${url}`, id)
    return id
  }
  const address = (h: Handle, url: string, part: Part): string => `${MEDIA_SCHEME}://${h.id}/${token(h, url, part)}`
  const playlist = (h: Handle, body: string, base: string, hosts?: Set<string>): { text: string; master: boolean; children: string[] } => {
    const children: string[] = []
    const r = rewriteHls(body, base, (url, part) => {
      hosts?.add(new URL(url).hostname)
      if (part === 'playlist') children.push(url)
      return address(h, url, part)
    })
    return { ...r, children }
  }

  const drop = (h: Handle): void => {
    handles.delete(h.id)
    h.who.signal.removeEventListener('abort', h.gone)
    for (const r of [...h.reads]) r.stop({ reason: 'network' })
  }

  /** What the address serves: a playlist, or a file the player can read directly. */
  async function sniff(h: Handle, url: string): Promise<VideoKind> {
    const { res, end, over, stall } = await request(h, url, 'bytes=0-1023')
    try {
      if (res.status !== 200 && res.status !== 206) throw statusFailure(res.status)
      const type = res.headers['content-type'] ?? ''
      let head = Buffer.alloc(0)
      for await (const c of chunks(res.body, over, stall)) { head = Buffer.concat([head, c]); if (head.length >= 7) break }
      if (head.subarray(0, 10).toString('utf8').replace(/^\ufeff/, '').startsWith('#EXTM3U')) return 'hls'
      if (isHlsType(type) || /^(text|image)\/|json|xml|javascript/i.test(type)) throw { reason: 'unsupported' } satisfies VideoFailure
      return 'file'
    } catch (e) { throw e && typeof e === 'object' && 'reason' in e ? e : { reason: 'network' } } finally { end() }
  }

  async function open(who: Activation, source: unknown): Promise<SitesReply<OpenedVideo> | { ok: false; failure: VideoFailure }> {
    const bad = (message: string): SitesFailure => ({ ok: false, code: 'sites_bad_request', message })
    const s = (source && typeof source === 'object' ? source : {}) as { found?: unknown; url?: unknown; referer?: unknown }
    let url: string, referer = '', site: string | null = null, agent: string | undefined
    if (typeof s.found === 'string') {
      const seen = d.sighting(who, s.found)
      if (!seen) return bad('that video was not found by this plugin, or its page is long closed; look for it again')
      ;({ url, referer } = seen.video)
      site = seen.site
      agent = seen.agent
    } else {
      if (typeof s.url !== 'string' || s.url.length > 8192) return bad('url must be a string')
      url = s.url
      // Only page sightings, playlist entries and redirects may supply a non-default port.
      if (URL.parse(url)?.port !== '') return { ok: false, failure: { reason: 'unsupported' } }
      if (s.referer != null) {
        if (typeof s.referer !== 'string' || s.referer.length > 8192 || !/^https?:\/\/[^\s]+$/i.test(s.referer)) return bad('referer must be an http(s) address')
        referer = s.referer
      }
    }
    // A plugin that forgets to close players loses its oldest one instead of piling them up.
    const mine = [...handles.values()].filter((h) => h.who.stamp === who.stamp)
    if (mine.length >= MAX_HANDLES_PER_PLUGIN) {
      const oldest = mine[0]
      drop(oldest)
      if (!oldest.revoked) d.stopped(oldest.who, oldest.id, { reason: 'network' })
    }
    const h: Handle = { id: randomUUID(), who, kind: 'file', referer, site, ...(agent ? { agent } : {}), tokens: new Map(), byUrl: new Map(), reads: new Set(), used: new Set(), failure: null, gone: () => drop(h) }
    if (who.signal.aborted) return bad('plugin disabled')
    handles.set(h.id, h)
    who.signal.addEventListener('abort', h.gone, { once: true })
    if (!wanted.has(who.stamp)) {
      wanted.set(who.stamp, new Set())
      who.signal.addEventListener('abort', () => wanted.delete(who.stamp), { once: true })
    }
    const missing = (hosts: Iterable<string>): void => {
      const refused = [...hosts].filter((x) => !permits(h, x))
      if (!refused.length) return
      want(h, refused)
      throw { reason: 'not-allowed', hosts: refused } satisfies VideoFailure
    }
    try {
      h.kind = await sniff(h, url)
      if (h.kind === 'hls') {
        // Read far enough to know which hosts the segments live on, so the user is asked once and before playback starts.
        const hosts = new Set<string>(), first = await text(h, url), top = playlist(h, first.body, first.url, hosts)
        if (top.master && top.children[0]) {
          missing(hosts)
          const child = await text(h, top.children[0])
          playlist(h, child.body, child.url, hosts)
        }
        missing(hosts)
      }
      if (!handles.has(h.id)) throw { reason: 'network' } satisfies VideoFailure
      if (h.revoked) throw h.revoked
      return { ok: true, value: { handle: h.id, kind: h.kind, src: address(h, url, h.kind === 'hls' ? 'playlist' : 'root') } }
    } catch (e) {
      drop(h)
      return { ok: false, failure: h.revoked ?? (e instanceof HlsError ? { reason: 'unsupported' } : e as VideoFailure) }
    }
  }

  async function serve(req: Request): Promise<Response> {
    let at: URL
    try { at = new URL(req.url) } catch { return plain(400) }
    const h = handles.get(at.hostname), entry = h?.tokens.get(at.pathname.slice(1))
    if (!h || !entry || (req.method !== 'GET' && req.method !== 'HEAD')) return plain(404)
    if (h.revoked) return plain(403)
    if (h.reads.size >= MAX_READS_PER_HANDLE) return plain(429)
    const fail = (f: VideoFailure): Response => {
      h.failure = f
      return plain(f.reason === 'network' ? 502 : f.reason === 'unsupported' ? 415 : f.reason === 'expired' ? 410 : 403)
    }
    try {
      if (entry.part === 'playlist') {
        const { body, url } = await text(h, entry.url)
        return new Response(playlist(h, body, url).text, { headers: { ...CORS, 'content-type': 'application/vnd.apple.mpegurl' } })
      }
      const wanted = req.headers.get('range')
      const range = wanted && /^bytes=(\d+-\d*|-\d+)$/.test(wanted) ? wanted : null
      const { res, end, over, stall, failure } = await request(h, entry.url, range)
      if (res.status === 416) { end(); return plain(416) }
      if (res.status !== 200 && res.status !== 206) { end(); return fail(statusFailure(res.status)) }
      if (entry.part === 'key' && !(Number(res.headers['content-length'] ?? 0) <= KEY_MAX)) { end(); return fail({ reason: 'unsupported' }) }
      const headers: Record<string, string> = { ...CORS }
      const type = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      headers['content-type'] = /^(video|audio)\/[\w.+-]+$/.test(type) ? type : entry.part === 'root' ? (/\.webm$/i.test(new URL(entry.url).pathname) ? 'video/webm' : 'video/mp4') : 'application/octet-stream'
      for (const k of ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) if (res.headers[k]) headers[k] = res.headers[k]
      if (req.method === 'HEAD') { end(); return new Response(null, { status: res.status, headers }) }
      const it = chunks(res.body, over, stall)
      let sent = 0
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          try {
            const r = await it.next()
            const cut = failure()
            if (cut) throw cut
            if (r.done) { end(); c.close(); return }
            sent += r.value.byteLength
            if (entry.part === 'key' && sent > KEY_MAX) throw { reason: 'unsupported' } satisfies VideoFailure
            c.enqueue(r.value)
          } catch (e) {
            h.failure = failure() ?? (e && typeof e === 'object' && 'reason' in e ? e as VideoFailure : { reason: 'network' })
            end()
            c.error(new Error(h.failure.reason))
          }
        },
        async cancel() { end() },
      }, { highWaterMark: 2 })
      return new Response(body, { status: res.status, headers })
    } catch (e) {
      return fail(e instanceof HlsError ? { reason: 'unsupported' } : e && typeof e === 'object' && 'reason' in e ? e as VideoFailure : { reason: 'network' })
    }
  }

  const own = (who: Activation, id: unknown): Handle | undefined => {
    const h = typeof id === 'string' ? handles.get(id) : undefined
    return h && h.who.stamp === who.stamp ? h : undefined
  }
  // A read can recover. Losing permission ends this playback even if the host is allowed again.
  function stillAllowed(h: Handle): boolean {
    if (h.revoked) return false
    const lost = [...h.used].filter((host) => !permits(h, host))
    if (!lost.length) return true
    const failure: VideoFailure = { reason: 'not-allowed', hosts: lost }
    h.revoked = failure
    for (const read of [...h.reads]) read.stop(failure)
    d.stopped(h.who, h.id, failure)
    return false
  }
  return {
    open, serve,
    canCapture(who: Activation, id: unknown): boolean {
      const h = own(who, id)
      return !!h && !who.signal.aborted && h.used.size > 0 && stillAllowed(h)
    },
    failure(who: Activation, id: unknown): VideoFailure | null {
      const h = own(who, id)
      return h?.revoked ?? h?.failure ?? null
    },
    close: (who: Activation, id: unknown): void => { const h = own(who, id); if (h) drop(h) },
    /** A video found on this site really led to this host. */
    wanted: (who: Activation, site: string, host: string): boolean => wanted.get(who.stamp)?.has(`${site} ${host}`) ?? false,
    recheck(pluginId: string): void {
      for (const h of handles.values()) if (h.who.pluginId === pluginId) stillAllowed(h)
    },
    size: () => handles.size,
  }
}
export type SiteMedia = ReturnType<typeof createSiteMedia>

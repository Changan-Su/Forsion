import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: class {}, session: {} }))
import type { Activation } from '../pluginHostIdentity'
import type { NetHop, NetHopResponse } from '../pluginNet'
import { normalizeSiteHost, siteReason, type OpenedVideo, type SitesReply, type VideoFailure } from '../../shared/pluginSites'
import { questionHtml, readAnswer, type SitesAnswer, type SitesQuestion } from './dialog'
import { createSiteGrants, SITE_GRANTS_FILE, type SiteGrants } from './grants'
import { rewriteHls } from './hls'
import { createSiteMedia, type Sighting } from './media'
import { createSitesService, type SitesServiceDeps } from './service'
import { pageRequest, ranked, videoKind } from './sightings'

let dir: string
let grants: SiteGrants
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'plugin-sites-')); grants = createSiteGrants({ userDataDir: dir }) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const activation = (pluginId: string, stamp = `${pluginId}-1`) => {
  const life = new AbortController()
  return { who: { pluginId, version: '1', stamp, webContents: {} as Electron.WebContents, signal: life.signal, end: () => life.abort() } satisfies Activation, end: () => life.abort() }
}

// ── A pretend internet: host → handler ──
type Reply = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array | AsyncIterable<Uint8Array> }
function internet(sites: Record<string, (hop: NetHop) => Reply>, addresses: Record<string, string> = {}) {
  const hops: NetHop[] = []
  return {
    hops,
    resolve: async (host: string) => [{ address: addresses[host] ?? '93.184.216.34', family: 4 }],
    transport: async (hop: NetHop): Promise<NetHopResponse> => {
      await new Promise<void>((ok, no) => hop.lookup(hop.url.hostname, {}, (e) => (e ? no(e) : ok())))
      hops.push(hop)
      const r = sites[hop.url.hostname]?.(hop) ?? { status: 404 }
      let open = true
      const body = typeof r.body === 'string' ? new TextEncoder().encode(r.body) : r.body
      return {
        status: r.status ?? 200, headers: { ...r.headers },
        body: (async function* () {
          if (!body) return
          if (body instanceof Uint8Array) { yield body; return }
          for await (const c of body) { if (!open) throw new Error('aborted'); yield c }
        })(),
        discard: () => { open = false },
      }
    },
  }
}

// ── Names, text, dialog ──
it('takes exact host names only, from a name or an address', () => {
  expect(normalizeSiteHost('Anime.Example.')).toBe('anime.example')
  expect(normalizeSiteHost('https://anime.example/a?b=1')).toBe('anime.example')
  for (const bad of ['*.anime.example', 'localhost', '127.0.0.1', '[::1]', 'https://10.0.0.5/', 'http://anime.example/', 'https://anime.example:8443/', 'com', '', 5, null]) expect(normalizeSiteHost(bad)).toBeNull()
})
it('plugin text cannot break out of its line or the dialog', () => {
  expect(siteReason('a\n\u202eb\u0000c')).toBe('a b c')
  expect(siteReason('x'.repeat(500))).toHaveLength(80)
  const html = questionHtml({ name: '<b>"', sites: [{ host: 'a.example', reason: '"><button name="a" value="yes">' }] }, false)
  expect(html).not.toContain('<b>"')
  expect(html.match(/<button/g)).toHaveLength(2)
  // Enter presses the first button of a form.
  expect(html.indexOf('value="no"')).toBeLessThan(html.indexOf('value="yes"'))
})
it('reads an answer only from its own address, and only for the sites it listed', () => {
  const q: SitesQuestion = { name: 'P', sites: [{ host: 'a.example', reason: '' }, { host: 'b.example', reason: '' }], videosFrom: 'w.example' }
  expect(readAnswer('https://answer.invalid/?s=1&s=7&a=yes', q)).toEqual({ allowed: ['b.example'], follow: false })
  expect(readAnswer('https://answer.invalid/?s=0&follow=1&a=yes', q)).toEqual({ allowed: ['a.example'], follow: true })
  expect(readAnswer('https://answer.invalid/?follow=1&a=yes', q)).toEqual({ allowed: [], follow: false })
  expect(readAnswer('https://answer.invalid/?s=0&s=1&a=no', q)).toEqual({ allowed: [], follow: false })
  expect(readAnswer('https://evil.example/?s=0&a=yes', q)).toBeUndefined()
  expect(readAnswer('https://answer.invalid/?s=0&follow=1&a=yes', { ...q, videosFrom: undefined })!.follow).toBe(false)
})

// ── Saved answers ──
it('keeps answers per plugin and forgets them on uninstall', () => {
  expect(grants.save('one', { allow: ['a.example'], refuse: ['b.example'] })).toBe(true)
  expect(grants.allowed('one', 'a.example')).toBe(true)
  expect(grants.allowed('one', 'b.example')).toBe(false)
  expect(grants.allowed('two', 'a.example')).toBe(false)
  expect(grants.allowed('__proto__', 'constructor')).toBe(false)
  grants.removePlugin('one')
  expect(grants.list('one')).toEqual([])
})
it.each(['', '{"version":1', '[]', '{"version":2,"plugins":{}}'])('an unreadable file allows nothing and is not written over: %j', (text) => {
  const file = join(dir, SITE_GRANTS_FILE)
  writeFileSync(file, text)
  expect(grants.allowed('one', 'a.example')).toBe(false)
  expect(grants.list('one')).toBeNull()
  expect(grants.save('one', { allow: ['a.example'] })).toBe(false)
  expect(readFileSync(file, 'utf8')).toBe(text)
})

// ── The service ──
function service(over: Partial<SitesServiceDeps> = {}, net = internet({})) {
  const ask = vi.fn(async (_who: Activation, q: SitesQuestion): Promise<SitesAnswer> => ({ allowed: q.sites.map((s) => s.host), follow: false }))
  const pages = { find: vi.fn(async () => ({ ok: true as const, value: [] })), check: vi.fn(async () => ({ ok: true as const, value: null })), cookieFor: vi.fn(async () => ''), agentFor: vi.fn(async () => undefined), foundOn: vi.fn(() => false), forgetSightings: vi.fn() }
  const media = { open: vi.fn(), canCapture: vi.fn(), failure: vi.fn(), close: vi.fn(), wanted: vi.fn((_who: Activation, _site: string, _host: string) => false) }
  const s = createSitesService({ manifest: async () => ({ userSites: true, network: ['api.example'] }), nameOf: () => 'P', grants, pages, media, ask, net, ...over } as SitesServiceDeps)
  return { s, ask: (over.ask as typeof ask) ?? ask, pages, media }
}
it('asks once: allowed and refused sites are settled, a closed dialog holds until the plugin restarts', async () => {
  const answers: SitesAnswer[] = [{ allowed: ['a.example'], follow: false }, null]
  const { s, ask } = service({ ask: vi.fn(async () => answers.shift() ?? null) })
  const { who } = activation('one')
  expect(await s.call(who, 'request', ['a.example', 'b.example', 'api.example'])).toEqual({ ok: true, value: { allowed: ['a.example', 'api.example'], refused: ['b.example'] } })
  expect(ask.mock.calls[0][1].sites.map((x) => x.host)).toEqual(['a.example', 'b.example'])
  await s.call(who, 'request', ['a.example', 'b.example'])
  expect(ask).toHaveBeenCalledTimes(1)
  await s.call(who, 'request', ['c.example'])
  await s.call(who, 'request', ['c.example'])
  expect(ask).toHaveBeenCalledTimes(2)
  await s.call(activation('one', 'one-2').who, 'request', ['c.example'])
  expect(ask).toHaveBeenCalledTimes(3)
})
it('stops asking after three dialogs without a yes', async () => {
  const { s, ask } = service({ ask: vi.fn(async () => ({ allowed: [], follow: false })) })
  const { who } = activation('one')
  for (const h of ['a', 'b', 'c', 'd', 'e']) await s.call(who, 'request', [`${h}.example`])
  expect(ask).toHaveBeenCalledTimes(3)
  expect(grants.allowed('one', 'd.example')).toBe(false)
})
it('one plugin\'s permission is of no use to another, whatever the arguments say', async () => {
  const net = internet({ 'a.example': () => ({ body: 'secret' }) })
  const { s } = service({}, net)
  grants.save('one', { allow: ['a.example'] })
  expect(await s.call(activation('one').who, 'net', 'https://a.example/')).toMatchObject({ ok: true, status: 200 })
  const two = activation('two').who
  expect(await s.call(two, 'net', 'https://a.example/', { pluginId: 'one' })).toMatchObject({ ok: false, code: 'net_domain_not_declared', host: 'a.example' })
  expect(await s.call(two, 'findVideo', 'x', 'https://a.example/', { pluginId: 'one' })).toMatchObject({ ok: false, code: 'sites_not_allowed' })
  expect(await s.call(two, 'list', 'one')).toEqual({ ok: true, value: [] })
  expect(net.hops).toHaveLength(1)
})
it('calls a host a video address of a site only when a video found there led to it', async () => {
  const { s, ask, media } = service()
  const { who } = activation('one')
  grants.save('one', { allow: ['page.example'] })
  expect(await s.call(who, 'request', ['bank.example'], { videosFrom: 'page.example' })).toMatchObject({ code: 'sites_bad_request' })
  expect(ask).not.toHaveBeenCalled()
  media.wanted.mockImplementation((_who, site, host) => site === 'page.example' && host === 'v.example')
  expect(await s.call(who, 'request', ['v.example'], { videosFrom: 'page.example' })).toMatchObject({ value: { allowed: ['v.example'] } })
  expect(ask.mock.calls[0][1].videosFrom).toBe('page.example')
})
it('needs userSites in the manifest on disk', async () => {
  const { s, ask } = service({ manifest: async () => ({ network: ['a.example'] }) })
  grants.save('one', { allow: ['a.example'] })
  const { who } = activation('one')
  expect(await s.call(who, 'request', ['b.example'])).toMatchObject({ ok: false, code: 'sites_not_allowed' })
  expect(await s.call(who, 'net', 'https://a.example/')).toMatchObject({ ok: false })
  expect(ask).not.toHaveBeenCalled()
})
it('names the site a redirect leads to, and re-checks permission on every hop', async () => {
  const net = internet({
    'a.example': () => ({ status: 302, headers: { location: 'https://b.example/x' } }),
    'b.example': () => ({ status: 302, headers: { location: 'https://c.example/x' } }),
  })
  const { s } = service({}, net)
  const { who } = activation('one')
  grants.save('one', { allow: ['a.example'] })
  expect(await s.call(who, 'net', 'https://a.example/')).toMatchObject({ code: 'net_domain_not_declared', host: 'b.example' })
  grants.save('one', { allow: ['b.example', 'c.example'] })
  const taken = internet({ 'a.example': () => { grants.save('one', { refuse: ['b.example'] }); return { status: 302, headers: { location: 'https://b.example/x' } } }, 'b.example': () => ({ body: 'no' }) })
  expect(await service({}, taken).s.call(who, 'net', 'https://a.example/')).toMatchObject({ code: 'net_domain_not_declared', host: 'b.example' })
})
it('an allowed name that points into the local network is still refused', async () => {
  const net = internet({ 'a.example': () => ({ body: 'router' }) }, { 'a.example': '192.168.1.1' })
  grants.save('one', { allow: ['a.example'] })
  expect(await service({}, net).s.call(activation('one').who, 'net', 'https://a.example/')).toMatchObject({ code: 'net_blocked_address' })
  expect(await service({}, net).s.call(activation('one').who, 'net', 'https://a.example:8443/')).toMatchObject({ code: 'net_bad_url' })
  for (const url of ['http://a.example/', 'https://user:pw@a.example/', 'https://127.0.0.1/']) {
    expect(await service({}, net).s.call(activation('one').who, 'net', url)).toMatchObject({ ok: false })
  }
  expect(net.hops).toHaveLength(0)
})
it('a taken back site and a disabled plugin stop at once', async () => {
  const net = internet({ 'a.example': () => ({ body: 'x' }) })
  const { s } = service({}, net)
  const { who, end } = activation('one')
  grants.save('one', { allow: ['a.example'] })
  expect(await s.admin('revoke', 'one', 'a.example')).toMatchObject({ ok: true })
  expect(await s.call(who, 'net', 'https://a.example/')).toMatchObject({ code: 'net_domain_not_declared' })
  // Refused now, so the plugin cannot get it back by asking, nor by "forgetting" the refusal.
  await s.call(who, 'forget', ['a.example'])
  expect(await s.call(who, 'request', ['a.example'])).toMatchObject({ value: { allowed: [] } })
  await s.admin('forget', 'one', 'a.example')
  expect(await s.call(who, 'request', ['a.example'])).toMatchObject({ value: { allowed: ['a.example'] } })
  end()
  expect(await s.call(who, 'net', 'https://a.example/')).toMatchObject({ ok: false })
  expect(net.hops).toHaveLength(0)
})
it('the plugin never sees a cookie the site set, nor the ones sent for it', async () => {
  const net = internet({ 'a.example': () => ({ headers: { 'set-cookie': 'sid=1', 'x-a': '1' }, body: 'ok' }) })
  const { s, pages } = service({}, net)
  pages.cookieFor.mockResolvedValue('passed=yes')
  grants.save('one', { allow: ['a.example'] })
  const r = await s.call(activation('one').who, 'net', 'https://a.example/') as { headers: Record<string, string> }
  expect(net.hops[0].headers.cookie).toBe('passed=yes')
  expect(r.headers).toEqual({ 'x-a': '1' })
})

// ── Which requests are video, and where a page may go ──
it('tells video from the rest of a page', () => {
  expect(videoKind('https://v.example/a.m3u8?t=1', 200, 'text/plain')).toBe('hls')
  expect(videoKind('https://v.example/play', 200, 'application/vnd.apple.mpegurl')).toBe('hls')
  expect(videoKind('https://v.example/a', 206, 'video/mp4')).toBe('file')
  expect(videoKind('https://p.example/player?url=https://v.example/a.m3u8', 200, 'text/html')).toBeNull()
  expect(videoKind('https://p.example/a.m3u8', 200, 'text/html; charset=utf-8')).toBeNull()
  expect(videoKind('https://v.example/seg1.ts', 200, 'video/mp2t')).toBeNull()
  expect(videoKind('https://v.example/a.mp4', 403, 'video/mp4')).toBeNull()
  expect(videoKind('blob:https://v.example/1', 200, 'video/mp4')).toBeNull()
  expect(ranked([{ kind: 'file' as const, n: 1 }, { kind: 'hls' as const, n: 2 }]).map((v) => v.n)).toEqual([2, 1])
})
it('restricts top pages to allowed HTTPS hosts on 443 and permits high ports inside the page', () => {
  const allowed = (h: string): boolean => h === 'a.example'
  expect(pageRequest('https://a.example/x', true, allowed)).toBe('load')
  expect(pageRequest('https://b.example/x', true, allowed)).toEqual({ ask: 'b.example' })
  for (const u of ['http://a.example/', 'https://a.example:444/', 'https://a.example:8443/', 'https://u:p@a.example/', 'file:///etc/passwd', 'data:text/html,x']) expect(pageRequest(u, true, allowed)).toBe('stop')
  for (const scheme of ['https', 'wss']) {
    for (const port of ['', ':443', ':1024', ':8443', ':65535']) expect(pageRequest(`${scheme}://cdn.example${port}/x.js`, false, allowed)).toBe('load')
    for (const port of [0, 8, 22, 1023]) expect(pageRequest(`${scheme}://cdn.example:${port}/x.js`, false, allowed)).toBe('stop')
  }
  for (const u of ['http://cdn.example/x.js', 'file:///etc/passwd', 'forsion-media://x/y', 'amadeus-asset://vault/x', 'ws://cdn.example/']) expect(pageRequest(u, false, allowed)).toBe('stop')
})

// ── Playlists ──
it('replaces every address in a playlist', () => {
  const seen: Array<[string, string]> = []
  const token = (url: string, part: string): string => { seen.push([url, part]); return `T${seen.length}` }
  const media = rewriteHls('#EXTM3U\n# note\n#EXT-X-KEY:METHOD=AES-128,URI="k.key",IV=0x1\n#EXT-X-MAP:URI="init.mp4",BYTERANGE="10@0"\n#EXTINF:4,\nseg1.ts\n#EXTINF:4,\nhttps://cdn.example/seg2.ts\n#EXT-X-ENDLIST', 'https://v.example/d/a.m3u8', token)
  expect(media.master).toBe(false)
  expect(media.text).toBe('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="T1",IV=0x1\n#EXT-X-MAP:URI="T2",BYTERANGE="10@0"\n#EXTINF:4,\nT3\n#EXTINF:4,\nT4\n#EXT-X-ENDLIST\n')
  expect(seen).toEqual([['https://v.example/d/k.key', 'key'], ['https://v.example/d/init.mp4', 'data'], ['https://v.example/d/seg1.ts', 'data'], ['https://cdn.example/seg2.ts', 'data']])
  const master = rewriteHls('#EXTM3U\r\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="au.m3u8"\r\n#EXT-X-CONTENT-STEERING:SERVER-URI="https://s.example/"\r\n#EXT-X-STREAM-INF:BANDWIDTH=1\r\nlow.m3u8\r\n', 'https://v.example/', () => 'T')
  expect(master).toEqual({ master: true, text: '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="T"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nT\n' })
})
it('refuses DRM, variables and things that are not playlists', () => {
  const go = (t: string) => () => rewriteHls(t, 'https://v.example/', () => 'T')
  expect(go('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"')).toThrow('drm')
  expect(go('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="x",KEYFORMAT="urn:uuid:edef8ba9"')).toThrow('drm')
  expect(go('#EXTM3U\n#EXT-X-DEFINE:NAME="h",VALUE="x"')).toThrow('unsupported')
  expect(go('<html>')).toThrow('unsupported')
})

// ── Reading video ──
const HLS = '#EXTM3U\n#EXTINF:4,\nhttps://seg.example/1.ts\n#EXTINF:4,\n2.ts\n#EXT-X-ENDLIST\n'
function player(sites: Parameters<typeof internet>[0], sighting: Sighting | null = null, addresses?: Record<string, string>) {
  const net = internet(sites, addresses), stopped = vi.fn()
  const media = createSiteMedia({
    stopped,
    allows: grants.allowed, followsVideos: grants.followsVideos, net, cookieFor: async () => '', firstByteMs: 300, stallMs: 60,
    sighting: (who, id) => (id === 'seen' && who.pluginId === 'one' ? sighting : null),
  })
  return { net, media, stopped, get: (src: string, headers?: Record<string, string>, method = 'GET') => media.serve({ url: src, method, headers: new Headers(headers) } as Request) }
}
const opened = (r: SitesReply<OpenedVideo> | { ok: false; failure: VideoFailure }): OpenedVideo => { if (!r.ok) throw new Error(JSON.stringify(r)); return r.value }

it('requires a live handle from this activation and a readable permission record for capture', async () => {
  const { who, end } = activation('one')
  // A declared host still passes the read check when the permission file is unreadable.
  grants.allowed = (_id, host) => host === 'api.example'
  const { media, get, stopped } = player({ 'api.example': () => ({ body: 'file-data' }) })
  const { s } = service({ media })
  const open = async () => opened(await media.open(who, { url: 'https://api.example/a.mp4' }))
  const allowed = (id: string) => s.call(who, 'canCaptureVideo', id)
  const first = await open()
  expect(await allowed(first.handle)).toBe(true)
  expect(await s.call(activation('one', 'other').who, 'canCaptureVideo', first.handle)).toBe(false)
  expect(await allowed('missing')).toBe(false)
  await open(); await open(); await open()
  const last = await open()
  expect(stopped).toHaveBeenCalledExactlyOnceWith(who, first.handle, { reason: 'network' })
  expect(await allowed(first.handle)).toBe(false)
  expect((await get(first.src)).status).toBe(404)
  expect(await allowed(last.handle)).toBe(true)
  media.close(who, last.handle)
  expect(await allowed(last.handle)).toBe(false)
  const live = await open()
  writeFileSync(join(dir, SITE_GRANTS_FILE), '{')
  expect(await allowed(live.handle)).toBe(false)
  end()
  expect(media.canCapture(who, live.handle)).toBe(false)
})

it('rechecks every host including followed segments without treating recovered reads as withdrawal', async () => {
  const { who } = activation('one')
  const seen: Sighting = { site: 'page.example', agent: 'UA', video: { id: 'seen', url: 'https://v.example/a.m3u8', referer: 'https://page.example/', kind: 'hls' } }
  grants.save('one', { allow: ['page.example'], videosFrom: 'page.example' })
  let retry = false
  const { media, get, stopped } = player({
    'v.example': () => ({ body: HLS }),
    'seg.example': () => retry ? { body: 'segment' } : { status: 503 },
  }, seen)
  const v = opened(await media.open(who, { found: 'seen' }))
  const part = (await (await get(v.src)).text()).match(/^forsion-media:.*$/m)![0]
  expect((await get(part)).status).toBe(502)
  retry = true
  expect(await (await get(part)).text()).toBe('segment')
  expect(media.failure(who, v.handle)).toEqual({ reason: 'network', status: 503 })
  grants.save('one', { refuse: ['other.example'] })
  media.recheck('one')
  expect(media.canCapture(who, v.handle)).toBe(true)
  expect(stopped).not.toHaveBeenCalled()
  // A change on disk need not have sent this process a notification.
  grants.save('one', { refuse: ['seg.example'] })
  expect(media.canCapture(who, v.handle)).toBe(false)
  const why = { reason: 'not-allowed', hosts: ['seg.example'] }
  expect(stopped).toHaveBeenCalledExactlyOnceWith(who, v.handle, why)
  grants.save('one', { allow: ['seg.example'] })
  expect(media.failure(who, v.handle)).toEqual(why)
  expect(media.canCapture(who, v.handle)).toBe(false)
  expect((await get(v.src)).status).toBe(403)
  const next = opened(await media.open(who, { found: 'seen' }))
  expect(media.canCapture(who, next.handle)).toBe(true)
})

it('distinguishes direct URLs from sightings and preserves high ports for playlists, keys and segments', async () => {
  const { who } = activation('one')
  const url = 'https://v.example:8443/top.m3u8'
  const seen: Sighting = { site: 'page.example', agent: 'UA', video: { id: 'seen', url, referer: 'https://page.example/', kind: 'hls' } }
  grants.save('one', { allow: ['page.example', 'v.example', 'seg.example'] })
  const { net, media, get } = player({
    'v.example': ({ url }) => {
      if (url.pathname === '/top.m3u8') return { headers: { 'content-type': 'text/html' }, body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n' }
      if (url.pathname === '/low.m3u8') return { body: '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF:4,\nhttps://seg.example:8443/1.ts\n#EXT-X-ENDLIST\n' }
      return { body: 'key' }
    },
    'seg.example': () => ({ body: 'segment' }),
  }, seen)
  const { s } = service({ media })
  expect(await s.call(who, 'openVideo', { url })).toMatchObject({ ok: false, failure: { reason: 'unsupported' } })
  expect(net.hops).toHaveLength(0)
  const v = opened(await media.open(who, { found: 'seen' }))
  expect(v.kind).toBe('hls')
  const child = (await (await get(v.src)).text()).match(/^forsion-media:.*$/m)![0]
  const list = await (await get(child)).text()
  expect(await (await get(list.match(/URI="([^"]+)"/)![1])).text()).toBe('key')
  expect(await (await get(list.match(/^forsion-media:.*$/m)![0])).text()).toBe('segment')
  expect(new Set(net.hops.map((h) => h.url.href))).toEqual(new Set([
    url, 'https://v.example:8443/low.m3u8', 'https://v.example:8443/k.key', 'https://seg.example:8443/1.ts',
  ]))
})

it('checks permission by hostname and blocks private addresses on high-port media redirects', async () => {
  const { who } = activation('one')
  const source = { url: 'https://v.example:443/start' }
  const addresses: Record<string, string> = { 'cdn.example': '10.0.0.5' }
  const { net, media } = player({
    'v.example': () => ({ status: 302, headers: { location: 'https://cdn.example:8443/video.mp4' } }),
    'cdn.example': () => ({ body: 'file-data' }),
  }, null, addresses)
  grants.save('one', { allow: ['v.example'] })
  expect(await media.open(who, source)).toMatchObject({ failure: { reason: 'not-allowed', hosts: ['cdn.example'] } })
  grants.save('one', { allow: ['cdn.example'] })
  expect(await media.open(who, source)).toMatchObject({ failure: { reason: 'unsupported' } })
  expect(net.hops.map((h) => h.url.hostname)).toEqual(['v.example', 'v.example'])
  delete addresses['cdn.example']
  expect(opened(await media.open(who, source)).kind).toBe('file')
  expect(net.hops.at(-1)!.url.host).toBe('cdn.example:8443')
})

it('plays a playlist through tokens, sending the referring page along', async () => {
  grants.save('one', { allow: ['v.example', 'seg.example'] })
  const { net, media, get } = player({ 'v.example': (h) => (h.url.pathname.endsWith('.m3u8') ? { body: HLS } : { body: 'two' }), 'seg.example': () => ({ headers: { 'content-type': 'image/png' }, body: 'one' }) })
  const { who, end } = activation('one')
  const v = opened(await media.open(who, { url: 'https://v.example/a.m3u8', referer: 'https://page.example/1' }))
  expect(v.kind).toBe('hls')
  const list = await (await get(v.src)).text()
  expect(list).not.toMatch(/example/)
  const parts = list.match(/^forsion-media:.*$/gm)!
  const first = await get(parts[0])
  expect(await first.text()).toBe('one')
  expect(first.headers.get('content-type')).toBe('application/octet-stream')
  expect(await (await get(parts[1])).text()).toBe('two')
  expect(net.hops.every((h) => h.headers.referer === 'https://page.example/1' && !h.headers.cookie)).toBe(true)
  // Only issued addresses work: not a guess, and not a website address in the token's place.
  expect((await get(`forsion-media://${v.handle}/https%3A%2F%2Fv.example%2F2.ts`)).status).toBe(404)
  expect((await get(parts[0], {}, 'POST')).status).toBe(404)
  end()
  expect((await get(parts[0])).status).toBe(404)
  expect(media.size()).toBe(0)
})
it('asks for every host a playlist needs before playing, and for nothing the user allowed to follow', async () => {
  const sites = { 'v.example': (h: NetHop) => (h.url.pathname === '/top.m3u8' ? { body: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n' } : { body: HLS }) }
  const seen: Sighting = { site: 'page.example', agent: 'UA', video: { id: 'seen', url: 'https://v.example/top.m3u8', referer: 'https://page.example/1', kind: 'hls' } }
  const { net, media } = player(sites, seen)
  const { who } = activation('one')
  grants.save('one', { allow: ['page.example'] })
  expect(await media.open(who, { found: 'seen' })).toEqual({ ok: false, failure: { reason: 'not-allowed', hosts: ['v.example'] } })
  grants.save('one', { allow: ['v.example'] })
  expect(await media.open(who, { found: 'seen' })).toEqual({ ok: false, failure: { reason: 'not-allowed', hosts: ['seg.example'] } })
  expect(media.wanted(who, 'page.example', 'seg.example')).toBe(true)
  expect(media.wanted(who, 'page.example', 'bank.example')).toBe(false)
  expect(media.wanted(activation('two').who, 'page.example', 'seg.example')).toBe(false)
  grants.save('one', { videosFrom: 'page.example' })
  expect(opened(await media.open(who, { found: 'seen' })).kind).toBe('hls')
  expect(net.hops.at(-1)!.headers['user-agent']).toBe('UA')
  // A host the user refused stays refused.
  grants.save('one', { refuse: ['seg.example'] })
  expect(await media.open(who, { found: 'seen' })).toEqual({ ok: false, failure: { reason: 'not-allowed', hosts: ['seg.example'] } })
  // "Follow this site" covers what we saw on its pages, not an address the plugin brings, nor another plugin.
  expect(await media.open(who, { url: 'https://other.example/a.mp4' })).toMatchObject({ failure: { reason: 'not-allowed', hosts: ['other.example'] } })
  expect(await media.open(activation('two').who, { found: 'seen' })).toMatchObject({ code: 'sites_bad_request' })
  await expect((async () => { grants.save('one', { refuse: ['page.example'] }); return media.open(who, { found: 'seen' }) })()).resolves.toMatchObject({ failure: { reason: 'not-allowed' } })
})
it('serves a file by ranges', async () => {
  grants.save('one', { allow: ['v.example'] })
  const { net, media, get } = player({ 'v.example': (h): Reply => {
    if (h.headers.range === 'bytes=20-') return { status: 416 }
    if (h.headers.range === 'bytes=5-9') return { status: 206, headers: { 'content-range': 'bytes 5-9/20', 'content-length': '5', 'content-type': 'video/mp4', 'set-cookie': 'a=1' }, body: '56789' }
    return { status: 200, headers: { 'content-type': 'video/mp4' }, body: '01234567890123456789' }
  } })
  const v = opened(await media.open(activation('one').who, { url: 'https://v.example/a.mp4' }))
  const r = await get(v.src, { range: 'bytes=5-9' })
  expect([r.status, r.headers.get('content-range'), r.headers.get('content-type'), r.headers.get('set-cookie'), await r.text()]).toEqual([206, 'bytes 5-9/20', 'video/mp4', null, '56789'])
  expect(r.headers.get('access-control-allow-origin')).toBe('*')
  expect(r.headers.get('access-control-expose-headers')).toContain('content-range')
  const badRange = await get(v.src, { range: 'bytes=20-' })
  expect([badRange.status, badRange.headers.get('access-control-allow-origin')]).toEqual([416, '*'])
  const full = await get(v.src, { range: 'bytes=0-1, 4-5' })
  expect(net.hops.at(-1)!.headers.range).toBeUndefined()
  expect([full.status, full.headers.get('access-control-allow-origin')]).toEqual([200, '*'])
  await full.text()
  grants.save('one', { refuse: ['v.example'] })
  const denied = await get(v.src)
  expect([denied.status, denied.headers.get('access-control-allow-origin')]).toEqual([403, '*'])
})
it('tells a refused address, a dead server and a wrong format apart', async () => {
  grants.save('one', { allow: ['v.example', 'lan.example'] })
  const at: Record<string, Reply> = { '/gone': { status: 403 }, '/down': { status: 503 }, '/page': { headers: { 'content-type': 'text/html' }, body: '<html>' }, '/drm': { body: '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="x"\n#EXTINF:1,\na.ts\n' }, '/away': { status: 302, headers: { location: 'https://new.example/a' } } }
  const { media } = player({ 'v.example': (h) => at[h.url.pathname], 'lan.example': () => ({ body: 'x' }) }, null, { 'lan.example': '10.0.0.5' })
  const { who } = activation('one')
  const why = async (url: string): Promise<unknown> => { const r = await media.open(who, { url }); return r.ok ? 'ok' : 'failure' in r ? r.failure : r.code }
  expect(await why('https://v.example/gone')).toEqual({ reason: 'expired', status: 403 })
  expect(await why('https://v.example/down')).toEqual({ reason: 'network', status: 503 })
  expect(await why('https://v.example/page')).toEqual({ reason: 'unsupported' })
  expect(await why('https://v.example/drm')).toEqual({ reason: 'unsupported' })
  expect(await why('https://v.example/away')).toEqual({ reason: 'not-allowed', hosts: ['new.example'] })
  expect(await why('https://lan.example/a.mp4')).toEqual({ reason: 'unsupported' })
  expect(await why('http://v.example/a.mp4')).toEqual({ reason: 'unsupported' })
  expect(media.size()).toBe(0)
})
it('cuts a read under way when the site is taken back, and a stalled one by time', async () => {
  grants.save('one', { allow: ['v.example'] })
  let pushed = 0
  const slow = async function* (): AsyncGenerator<Uint8Array> { for (;;) { pushed++; yield new Uint8Array(8); await new Promise((r) => setTimeout(r, 5)) } }
  const stuck = async function* (): AsyncGenerator<Uint8Array> { yield new Uint8Array(8); await new Promise(() => {}) }
  const { media, get } = player({ 'v.example': (h) => ({ headers: { 'content-type': 'video/mp4' }, body: h.headers.range === 'bytes=0-1023' ? 'head-of-file' : h.url.pathname === '/slow' ? slow() : stuck() }) })
  grants.onChange((id) => media.recheck(id))
  const { who } = activation('one')
  const v = opened(await media.open(who, { url: 'https://v.example/slow' }))
  const reader = (await get(v.src)).body!.getReader()
  await reader.read()
  // Nobody reading: the source is not pulled ahead without end.
  await new Promise((r) => setTimeout(r, 60))
  expect(pushed).toBeLessThan(6)
  grants.save('one', { refuse: ['v.example'] })
  await expect((async () => { for (;;) if ((await reader.read()).done) return })()).rejects.toThrow('not-allowed')
  expect(media.failure(who, v.handle)).toEqual({ reason: 'not-allowed', hosts: ['v.example'] })
  expect(media.failure(activation('two').who, v.handle)).toBeNull()
  // Nothing is being read, but the player may be showing what it has buffered: it asks for the reason.
  grants.save('one', { allow: ['v.example'] })
  const idle = opened(await media.open(who, { url: 'https://v.example/idle' }))
  expect(media.failure(who, idle.handle)).toBeNull()
  grants.save('one', { refuse: ['v.example'] })
  expect(media.failure(who, idle.handle)).toEqual({ reason: 'not-allowed', hosts: ['v.example'] })
  grants.save('one', { allow: ['v.example'] })
  const w = opened(await media.open(who, { url: 'https://v.example/stuck' }))
  const other = (await get(w.src)).body!.getReader()
  await other.read()
  await expect(other.read()).rejects.toThrow('network')
})

// ── Pages (the parts that need no browser: sessions and windows are stand-ins) ──
it('a session that could not be wiped is not used again, and taking a site back closes its page and drops the check', async () => {
  const { createSitePages } = await import('./pages')
  const electron = await import('electron') as unknown as { BrowserWindow: unknown; session: Record<string, unknown> }
  let wipes = true
  const made: Array<{ hooks: Record<string, (x: unknown, cb: (v: unknown) => void) => void> }> = []
  electron.session.fromPartition = () => {
    const hooks: Record<string, (x: unknown, cb: (v: unknown) => void) => void> = {}
    const hook = (k: string) => (cb: never): void => { hooks[k] = cb }
    const s = {
      hooks, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {}, setProxy: async () => {}, getUserAgent: () => 'UA',
      webRequest: { onBeforeRequest: hook('before'), onSendHeaders: hook('send'), onResponseStarted: hook('response') }, cookies: { get: async () => [] },
      clearStorageData: async () => { if (!wipes) throw new Error('locked') }, clearCache: async () => {}, clearAuthCache: async () => {}, closeAllConnections: async () => {},
    }
    made.push(s)
    return s
  }
  const windows: Array<{ ses: unknown; close(): void }> = []
  let ids = 0
  electron.BrowserWindow = Object.assign(function (this: Record<string, unknown>, o: { webPreferences: { session: unknown } }) {
    const on: Record<string, () => void> = {}
    let dead = false
    const close = (): void => { if (!dead) { dead = true; on.closed?.() } }
    Object.assign(this, {
      webContents: { id: ++ids, setWindowOpenHandler() {}, setWebRTCIPHandlingPolicy() {}, setAudioMuted() {}, on() {}, once() {}, isDestroyed: () => dead, loadURL: async () => {} },
      on: (k: string, cb: () => void) => { on[k] = cb }, once: (k: string, cb: () => void) => { on[k] = cb }, isDestroyed: () => dead, destroy: close, close, show() {}, setTitle() {},
    })
    windows.push({ ses: o.webPreferences.session, close })
  }, { fromWebContents: () => null })
  const pages = createSitePages({ allows: grants.allowed, proxy: async () => 'http://127.0.0.1:1', quiet: false, harness: null })
  grants.onChange(pages.recheck)
  const { who } = activation('one'), page = new URL('https://a.example/1')
  const find = async (): Promise<unknown> => {
    const n = windows.length, r = pages.find(who, page, 5000, new AbortController().signal)
    await vi.waitFor(() => expect(windows.length).toBe(n + 1))
    grants.save('one', { refuse: ['a.example'] })
    const reply = await r
    grants.save('one', { allow: ['a.example'] })
    await new Promise((ok) => setTimeout(ok, 0))
    return reply
  }
  grants.save('one', { allow: ['a.example'] })
  expect(await find()).toMatchObject({ code: 'sites_not_allowed', hosts: ['a.example'] })
  wipes = false
  await find()
  expect(windows[1].ses).toBe(windows[0].ses)
  await find()
  expect(windows[2].ses).not.toBe(windows[0].ses)
  // A passed check counts for that site even if it left no cookie, until the site is taken back.
  const checked = pages.check(who, page, 'P')
  await vi.waitFor(() => expect(windows.length).toBe(4))
  windows[3].close()
  expect(await checked).toMatchObject({ ok: true })
  expect(await pages.agentFor(who, page)).toBe('UA')
  expect(await pages.agentFor(who, new URL('https://b.example/'))).toBeUndefined()
  grants.save('one', { refuse: ['a.example'] })
  expect(await pages.agentFor(who, page)).toBeUndefined()
})

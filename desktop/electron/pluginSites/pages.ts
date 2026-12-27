/**
 * Loads a page of an allowed website in a hidden window to see which video it asks for, and opens a visible window when the
 * site wants the user to prove they are human.
 *
 *  - The window has its own in-memory session: no Forsion or system browser sign-ins, no preload, sandboxed. Pop-ups,
 *    downloads and permission prompts are refused. A hidden page's session is wiped when the page closes; only after the user
 *    passed a check on a site do hidden pages of that site use the session of that check.
 *  - The page itself only goes to allowed hosts, checked on every navigation and redirect. What it loads (scripts, frames,
 *    video) may come from other hosts, through a local proxy that connects to checked public addresses only.
 *  - Taking a site back closes its pages and check windows and throws away the session of a passed check.
 *  - The plugin gets video addresses and the referring page address. Never the page's content or cookies.
 *  - Nothing here solves a check or hides what this browser is. The user does the check in the visible window; the cookies it
 *    leaves stay in memory, are sent only to the host that set them, and go away with the plugin.
 */
import { randomUUID } from 'node:crypto'
import { BrowserWindow, session, type Session, type WebContents } from 'electron'
import type { Activation } from '../pluginHostIdentity'
import { mt } from '../mainI18n'
import type { FoundVideo, SitesFailure, SitesReply } from '../../shared/pluginSites'
import type { SitesHarness } from './harness'
import type { Sighting } from './media'
import { pageRequest, ranked, videoKind } from './sightings'

const PAGES_PER_PLUGIN = 2
const PAGES = 4
/** After the first video shows up, wait this long for a better one (a playlist often follows an ad or a poster clip). */
const SETTLE_MS = 1_200
/** A refused page (403, 429, 503) gets this long to come round by itself before the user is asked. */
const REFUSED_MS = 6_000
const MAX_SIGHTINGS = 200
const REFUSED = new Set([401, 403, 429, 503])

interface PageRoute {
  pluginId: string
  /** Where the page itself is now. */
  top: string
  allowed(host: string): boolean
  asked(host: string): void
  topStatus(status: number): void
  seen(v: { url: string; referer: string; status: number; type: string }): void
}

export interface PagesDeps {
  allows(pluginId: string, host: string): boolean
  proxy(): Promise<string>
  quiet: boolean
  harness: SitesHarness | null
}

/** Starts muted playback where a player waits for it. Runs in the page, returns nothing. */
const NUDGE = `for (const v of document.querySelectorAll('video')) { v.muted = true; try { v.play()?.catch?.(() => {}) } catch {} }; void 0`

export function createSitePages(d: PagesDeps) {
  const routes = new Map<number, PageRoute>()
  const spare: Session[] = []
  /** The session a user passed a check in, one per running plugin. */
  const passed = new Map<string, { who: Activation; made: Promise<Session>; hosts: Set<string>; end(): void }>()
  const running = new Map<string, number>()
  const checking = new Set<string>()
  const sightings = new Map<string, { who: Activation; seen: Sighting }>()
  let total = 0

  async function build(): Promise<Session> {
    const ses = session.fromPartition(`plugin-sites-${randomUUID()}`)
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
    ses.setPermissionCheckHandler(() => false)
    ses.setDevicePermissionHandler(() => false)
    ses.on('will-download', (event) => event.preventDefault())
    if (d.harness) {
      const h = d.harness
      ses.setCertificateVerifyProc((req, cb) => cb(h.owns(req.hostname) ? 0 : -3))
    }
    // Failing to set the proxy must fail the page: without it nothing keeps the page off the local network.
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: await d.proxy(), proxyBypassRules: '<-loopback>' })
    const referers = new Map<number, string>()
    ses.webRequest.onBeforeRequest((x, cb) => {
      const route = x.webContentsId === undefined ? undefined : routes.get(x.webContentsId), top = x.resourceType === 'mainFrame'
      // A request with no page behind it (a service worker) is not a navigation: it only gets https.
      const verdict = pageRequest(x.url, top, (host) => !!route?.allowed(host))
      if (typeof verdict === 'object') route?.asked(verdict.ask)
      else if (route && top && verdict === 'load') route.top = new URL(x.url).hostname
      cb({ cancel: verdict !== 'load' })
    })
    ses.webRequest.onSendHeaders((x) => {
      if (referers.size > 2000) referers.clear()
      const key = Object.keys(x.requestHeaders).find((k) => k.toLowerCase() === 'referer')
      if (key) referers.set(x.id, x.requestHeaders[key])
    })
    ses.webRequest.onResponseStarted((x) => {
      const route = x.webContentsId === undefined ? undefined : routes.get(x.webContentsId)
      const referer = referers.get(x.id) ?? x.referrer ?? ''
      referers.delete(x.id)
      if (!route) return
      if (x.resourceType === 'mainFrame') route.topStatus(x.statusCode)
      const type = Object.entries(x.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]?.[0] ?? ''
      route.seen({ url: x.url, referer, status: x.statusCode, type })
    })
    return ses
  }
  /** False = something may be left in it, so it must not be used again. */
  const wipe = async (ses: Session): Promise<boolean> => (await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.closeAllConnections()])).every((r) => r.status === 'fulfilled')
  /** Reuses wiped sessions: Electron keeps every session it ever made until it quits. */
  const borrow = async (): Promise<Session> => spare.pop() ?? build()
  const giveBack = (ses: Session): void => { void wipe(ses).then((clean) => { if (clean && spare.length < PAGES) spare.push(ses) }) }

  /** The session in which the user went through this site's check, if this plugin asked for one. */
  async function passedFor(who: Activation, url: URL): Promise<Session | null> {
    const p = passed.get(who.stamp)
    return p?.hosts.has(url.hostname) ? await p.made.catch(() => null) : null
  }
  function openPassed(who: Activation) {
    const known = passed.get(who.stamp)
    if (known) return known
    const made = build()
    const p = { who, made, hosts: new Set<string>(), end(): void {
      who.signal.removeEventListener('abort', p.end)
      if (passed.get(who.stamp) === p) passed.delete(who.stamp)
      void made.then(wipe, () => {})
    } }
    passed.set(who.stamp, p)
    who.signal.addEventListener('abort', p.end, { once: true })
    made.catch(p.end)
    return p
  }

  function guard(wc: WebContents): void {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    // Leaving a page on purpose must not raise a native question from a window nobody sees.
    wc.on('will-prevent-unload', (event) => event.preventDefault())
  }
  const prefs = (ses: Session): Electron.WebPreferences => ({
    session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, webSecurity: true,
    devTools: false, backgroundThrottling: false, disableDialogs: true, spellcheck: false, navigateOnDragDrop: false, autoplayPolicy: 'no-user-gesture-required',
  })

  const remember = (who: Activation, seen: Sighting): FoundVideo => {
    sightings.set(seen.video.id, { who, seen })
    if (sightings.size > MAX_SIGHTINGS) sightings.delete(sightings.keys().next().value!)
    return seen.video
  }

  async function find(who: Activation, page: URL, timeoutMs: number, stop: AbortSignal): Promise<SitesReply<FoundVideo[]>> {
    const fail = (code: SitesFailure['code'], message: string, more: Partial<SitesFailure> = {}): SitesFailure => ({ ok: false, code, message, ...more })
    const mine = running.get(who.stamp) ?? 0
    if (mine >= PAGES_PER_PLUGIN || total >= PAGES) return fail('sites_busy', `at most ${PAGES_PER_PLUGIN} pages per plugin at a time`)
    running.set(who.stamp, mine + 1)
    total++
    let ses: Session | null = null, borrowed = false, win: BrowserWindow | null = null, id = 0
    const timers = new Set<ReturnType<typeof setTimeout>>()
    try {
      ses = await passedFor(who, page)
      if (!ses) { ses = await borrow(); borrowed = true }
      if (stop.aborted) return fail('sites_failed', 'stopped')
      win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: prefs(ses) })
      const wc = win.webContents, agent = ses.getUserAgent()
      id = wc.id
      guard(wc)
      wc.setAudioMuted(true)
      return await new Promise<SitesReply<FoundVideo[]>>((resolve) => {
        const found: Array<{ url: string; referer: string; kind: FoundVideo['kind'] }> = []
        let status = 0
        const after = (ms: number, run: () => void): void => { timers.add(setTimeout(run, ms)) }
        const finish = (): void => {
          if (found.length) {
            resolve({ ok: true, value: ranked(found).slice(0, 8).map((v) => remember(who, { video: { id: randomUUID(), ...v }, site: page.hostname, agent })) })
          } else if (REFUSED.has(status)) resolve(fail('sites_check_needed', `the website answered ${status}`, { status, hosts: [page.hostname] }))
          else resolve(fail('sites_no_video', 'the page did not load a video', status ? { status } : {}))
        }
        routes.set(id, {
          pluginId: who.pluginId, top: page.hostname,
          allowed: (host) => !who.signal.aborted && d.allows(who.pluginId, host),
          asked: (host) => resolve(fail('sites_not_allowed', `${host} has not been allowed for this plugin`, { hosts: [host] })),
          topStatus: (s) => { status = s; if (REFUSED.has(s)) after(REFUSED_MS, () => { if (REFUSED.has(status) && !found.length) finish() }) },
          seen: (r) => {
            const kind = videoKind(r.url, r.status, r.type)
            if (!kind || found.some((v) => v.url === r.url) || found.length >= 40) return
            found.push({ url: r.url, referer: r.referer, kind })
            if (found.length === 1) after(SETTLE_MS, finish)
          },
        })
        stop.addEventListener('abort', () => resolve(fail('sites_failed', 'stopped')), { once: true })
        wc.on('render-process-gone', () => resolve(fail('sites_failed', 'the page crashed')))
        win!.on('closed', () => resolve(fail('sites_failed', 'the page was closed')))
        const nudge = (): void => {
          if (wc.isDestroyed()) return
          for (const frame of wc.mainFrame.framesInSubtree) frame.executeJavaScript(NUDGE).catch(() => {})
          after(1_500, nudge)
        }
        wc.once('dom-ready', nudge)
        after(timeoutMs, () => { if (found.length || status) finish(); else resolve(fail('sites_timeout', `the page did not load in ${timeoutMs} ms`)) })
        wc.on('did-fail-load', (_e, code, text, _url, main) => {
          // -3 = replaced by the next navigation, or cancelled by the rules above (which already answered).
          if (main && code !== -3) after(0, () => resolve(fail('sites_failed', text || `error ${code}`)))
        })
        wc.loadURL(page.href).catch(() => {}) // reported by did-fail-load
      })
    } catch (e) {
      return fail('sites_failed', e instanceof Error ? e.message : String(e))
    } finally {
      for (const t of timers) clearTimeout(t)
      if (id) routes.delete(id)
      if (win && !win.isDestroyed()) win.destroy()
      if (ses && borrowed) giveBack(ses)
      total--
      const left = (running.get(who.stamp) ?? 1) - 1
      if (left > 0) running.set(who.stamp, left); else running.delete(who.stamp)
    }
  }

  /** Resolves when the user closes the window. Whether the check passed is for the next request to find out. */
  async function check(who: Activation, page: URL, name: string): Promise<SitesReply<null>> {
    if (checking.has(who.stamp)) return { ok: false, code: 'sites_busy', message: 'a check window is already open' }
    checking.add(who.stamp)
    let id = 0
    try {
      const seat = openPassed(who), ses = await seat.made
      if (who.signal.aborted) return { ok: false, code: 'sites_failed', message: 'plugin disabled' }
      const parent = BrowserWindow.fromWebContents(who.webContents)
      const win = new BrowserWindow({
        show: false, width: 980, height: 740, minWidth: 420, minHeight: 360, title: mt('main.sites.check.title', { host: page.hostname, name }),
        ...(parent && !parent.isDestroyed() ? { parent } : {}), minimizable: false, fullscreenable: false, autoHideMenuBar: true, webPreferences: prefs(ses),
      })
      const wc = win.webContents
      id = wc.id
      guard(wc)
      const title = (host: string): void => { if (!win.isDestroyed()) win.setTitle(mt('main.sites.check.title', { host, name })) }
      // The title is ours: it says which site this is and what to do when done.
      win.on('page-title-updated', (event) => event.preventDefault())
      wc.on('did-navigate', (_e, url) => { try { title(new URL(url).hostname) } catch { /* keep the last one */ } })
      return await new Promise<SitesReply<null>>((resolve) => {
        let blocked = ''
        routes.set(id, {
          pluginId: who.pluginId, top: page.hostname,
          allowed: (host) => !who.signal.aborted && d.allows(who.pluginId, host),
          asked: (host) => { blocked = host; if (!win.isDestroyed()) win.close() },
          topStatus: () => {}, seen: () => {},
        })
        const end = (): void => { if (!win.isDestroyed()) win.destroy() }
        who.signal.addEventListener('abort', end, { once: true })
        win.once('closed', () => {
          who.signal.removeEventListener('abort', end)
          if (!blocked) seat.hosts.add(page.hostname).add(routes.get(id)?.top ?? page.hostname)
          resolve(blocked ? { ok: false, code: 'sites_not_allowed', message: `${blocked} has not been allowed for this plugin`, hosts: [blocked] } : { ok: true, value: null })
        })
        if (d.quiet) win.showInactive(); else win.show()
        wc.loadURL(page.href).catch(() => {}) // the window shows Chromium's own error page
      })
    } catch (e) {
      return { ok: false, code: 'sites_failed', message: e instanceof Error ? e.message : String(e) }
    } finally { checking.delete(who.stamp); if (id) routes.delete(id) }
  }

  return {
    find, check,
    sighting: (who: Activation, id: string): Sighting | null => {
      const s = sightings.get(id)
      return s && s.who.stamp === who.stamp ? s.seen : null
    },
    forgetSightings: (who: Activation): void => { for (const [id, s] of sightings) if (s.who.stamp === who.stamp) sightings.delete(id) },
    /** For the main process's own requests only: the header never reaches the plugin. */
    async cookieFor(who: Activation, url: URL): Promise<string> {
      const ses = await passed.get(who.stamp)?.made.catch(() => null)
      return ses ? (await ses.cookies.get({ url: url.href })).map((c) => `${c.name}=${c.value}`).join('; ') : ''
    },
    /** The cookies above belong to this browser, so a request that carries them says so too. */
    async agentFor(who: Activation, url: URL): Promise<string | undefined> { return (await passedFor(who, url))?.getUserAgent() },
    /**
     * The user's answers changed: close pages on sites that are no longer allowed, and drop the session of a check on one of
     * them. The whole session goes, not single cookies: a request still under way could put them back.
     */
    recheck(pluginId: string): void {
      for (const r of [...routes.values()]) if (r.pluginId === pluginId && !r.allowed(r.top)) r.asked(r.top)
      for (const p of [...passed.values()]) if (p.who.pluginId === pluginId && [...p.hosts].some((x) => !d.allows(pluginId, x))) p.end()
    },
    /** A page of this site loaded a video from this host. */
    foundOn: (who: Activation, site: string, host: string): boolean => [...sightings.values()].some((s) => s.who.stamp === who.stamp && s.seen.site === site && new URL(s.seen.video.url).hostname === host),
    stats: () => ({ pages: total, checks: checking.size }),
  }
}
export type SitePages = ReturnType<typeof createSitePages>

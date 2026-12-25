import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { app, ipcMain, session, webContents, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { taskBrowserPartition, type BrowserControlEvent } from '../shared/browserControl'
import { browserControlPage } from './browserControlPage'
import { startBrowserControlProxy } from './browserControlNetwork'

const WORLD = 1035
const CHANNEL = 'browserControl:change'
const CONTENT_WAIT_MS = 2_500
const CONTENT_POLL_MS = 125
const denied = (status?: number) => status === 403 || status === 429
const DENIED_REASON = 'The website refused or limited this browser session. The requested page content has not been verified.'

export type BrowserControlArgs = {
  owner: string
  action: 'open' | 'observe' | 'click' | 'fill' | 'handoff'
  tab?: string
  url?: string
  state?: string
  ref?: string
  text?: string
  find?: string
}
export type BrowserControlReply = { text: string; error?: boolean }

interface Tab {
  id: string
  owner: string
  origin: string
  host: WebContents
  guest?: WebContents
  ready?: (guest: WebContents | null) => void
  busy: boolean
  handedOff: boolean
  state: string
  researchUrl?: string
  partition: string
  httpStatus?: number
}

const error = (text: string): BrowserControlReply => ({ text, error: true })
const urlOrigin = (value: string): string | undefined => {
  try {
    const u = new URL(value)
    if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) return u.origin
  } catch { /* invalid browser target */ }
}

export function createBrowserControl(main: () => WebContents | null) {
  const tabs = new Map<string, Tab>()
  let proxy: Promise<string> | undefined
  const proxyUrl = () => proxy ??= startBrowserControlProxy(!app.isPackaged && process.env.TANGU_HARNESS_QUIET === '1'
    ? process.env.FORSION_BROWSER_E2E_ORIGIN : undefined).catch(err => { proxy = undefined; throw err })
  function notify(tab: Tab, phase: BrowserControlEvent['phase'], title?: string) {
    if (!tab.host.isDestroyed()) tab.host.send(CHANNEL, { id: tab.id, phase, owner: tab.owner, origin: tab.origin, title } satisfies BrowserControlEvent)
  }
  function releaseResearch(tab:Tab) {
    if(!tab.researchUrl || tab.handedOff || tab.busy || !tabs.has(tab.id))return
    tabs.delete(tab.id)
    notify(tab,'closed')
  }
  function handoff(tab: Tab, reason?: string): BrowserControlReply {
    tab.handedOff = true
    tab.state = ''
    notify(tab, 'handoff')
    return { text: JSON.stringify({ tab: tab.id, status: 'handed_off', origin: tab.origin, httpStatus: tab.httpStatus, reason, next: 'Ask the user to select the Forsion browser tab marked Ready for you. Wait for them to finish and click Return to assistant, then observe this tab. Do not use another browser tool to operate the authentication page.' }) }
  }
  function register(trusted: (event: IpcMainInvokeEvent) => boolean) {
    ipcMain.handle('browserControl:attach', (event, id: unknown, guestId: unknown) => {
      if (!trusted(event) || typeof id !== 'string' || typeof guestId !== 'number') return false
      const tab = tabs.get(id)
      if (!tab?.ready || tab.host !== event.sender) return false
      const guest = webContents.fromId(guestId)
      if (!guest || guest.isDestroyed() || guest.hostWebContents !== tab.host || guest.getType() !== 'webview'
        || guest.session !== session.fromPartition(tab.partition) || guest.getURL() !== 'about:blank') return false
      tab.guest = guest
      const guard = (event: { preventDefault(): void }, url: string) => {
        if (!tab.handedOff && (urlOrigin(url) !== tab.origin || (tab.researchUrl && url !== tab.researchUrl))) {
          event.preventDefault()
          handoff(tab, 'The site needs a cross-site navigation. Continue manually from this tab.')
        }
      }
      guest.on('will-navigate', (e, url) => guard(e, url))
      guest.on('will-redirect', (e, url, _inPlace, mainFrame) => { if (mainFrame) guard(e, url) })
      guest.on('did-start-navigation', (e) => {
        if (e.isMainFrame) { tab.state = ''; if (!e.isSameDocument) tab.httpStatus = undefined }
      })
      guest.on('did-navigate', (_e, _url, httpStatus) => { tab.httpStatus = httpStatus })
      guest.once('destroyed', () => { tabs.delete(id); notify(tab, 'closed') })
      tab.ready(guest)
      return true
    })
    ipcMain.handle('browserControl:take', (event, id: unknown) => {
      if (!trusted(event) || typeof id !== 'string') return false
      const tab = tabs.get(id)
      if (!tab || tab.host !== event.sender || !tab.guest || tab.guest.isDestroyed()) return false
      handoff(tab)
      return true
    })
    ipcMain.handle('browserControl:resume', (event, id: unknown) => {
      if (!trusted(event) || typeof id !== 'string') return false
      const tab = tabs.get(id)
      if (!tab?.handedOff || tab.host !== event.sender || !tab.guest || tab.guest.isDestroyed()) return false
      if (urlOrigin(tab.guest.getURL()) !== tab.origin || (tab.researchUrl && tab.guest.getURL() !== tab.researchUrl)) return false
      tab.handedOff = false
      notify(tab, 'resume')
      if(tab.researchUrl)setTimeout(()=>releaseResearch(tab),5*60_000).unref()
      return true
    })
  }

  async function call(args: BrowserControlArgs, signal?: AbortSignal): Promise<BrowserControlReply> {
    signal?.throwIfAborted()
    if (args.action === 'open') {
      const origin = args.url && urlOrigin(args.url)
      const host = main()
      if (!origin || !host || host.isDestroyed()) return error('Forsion browser unavailable or URL invalid.')
      if(args.owner.startsWith('research-')){
        const research=[...tabs.values()].filter(x=>x.researchUrl)
        if(research.length>=8){
          const oldest=research.find(x=>!x.busy&&!x.handedOff)
          if(!oldest)return error('Research tabs in use.')
          releaseResearch(oldest)
        }
      }
      if ([...tabs.values()].filter(tab => tab.owner === args.owner).length >= 8) return error('Use an existing task tab or close a tab before opening another.')
      const id = randomUUID()
      const tab: Tab = { id, owner: args.owner, origin, host, busy: true, handedOff: false, state: '', partition: taskBrowserPartition(id) }
      if (args.owner.startsWith('research-')) tab.researchUrl = args.url
      tabs.set(id, tab)
      if(tab.researchUrl){
        const expiry=setTimeout(()=>releaseResearch(tab),5*60_000)
        expiry.unref()
      }
      const guest = await new Promise<WebContents | null>((resolve) => {
        const finish = (value: WebContents | null) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancelled)
          tab.ready = undefined
          resolve(value)
        }
        const cancelled = () => finish(null)
        const timer = setTimeout(cancelled, 12_000)
        signal?.addEventListener('abort', cancelled, { once: true })
        tab.ready = finish
        notify(tab, 'open')
      })
      if (!guest) {
        tabs.delete(tab.id)
        notify(tab, 'closed')
        return error('Forsion could not mount a browser tab. Check that the main window is open and Built-in Browser is enabled.')
      }
      const interrupt = () => { if (!guest.isDestroyed()) guest.stop() }
      const timeout = AbortSignal.timeout(28_000)
      const navigation = signal ? AbortSignal.any([signal, timeout]) : timeout
      navigation.addEventListener('abort', interrupt, { once: true })
      try {
        const proxyRules = await proxyUrl()
        navigation.throwIfAborted()
        await guest.session.setProxy({ mode: 'fixed_servers', proxyRules, proxyBypassRules: '<-loopback>' })
        navigation.throwIfAborted()
        await guest.loadURL(args.url!)
        // The initial about:blank guest may still be finishing as its embedder attaches.
        // Wait for the destination document, not the preceding blank page's load event.
        while (!guest.isDestroyed() && (urlOrigin(guest.getURL()) !== origin || guest.isLoadingMainFrame())) {
          await delay(80, undefined, { signal: navigation })
        }
      } catch {
        if (tab.handedOff) return handoff(tab)
        return error(JSON.stringify({ tab: tab.id, error: 'Browser navigation failed. Keep this tab for manual inspection or choose another public source.' }))
      } finally {
        navigation.removeEventListener('abort', interrupt)
        tab.busy = false
      }
      signal?.throwIfAborted()
      return await call({ ...args, tab: tab.id, action: 'observe' }, signal)
    }

    const tab = args.tab ? tabs.get(args.tab) : undefined
    if (!tab || tab.owner !== args.owner || !tab.guest || tab.guest.isDestroyed()) return error('This task tab is unavailable. Open a new tab only if needed.')
    if (tab.researchUrl && (args.action === 'click' || args.action === 'fill')) return error('Read-only research tab.')
    if (tab.busy) return error('A browser operation is still running on this tab.')
    if (tab.handedOff) return error('This tab is with the user. Wait for them to click Return to assistant.')
    const guest = tab.guest
    if (args.action === 'handoff') return handoff(tab)
    if (denied(tab.httpStatus)) return handoff(tab, DENIED_REASON)
    if (urlOrigin(guest.getURL()) !== tab.origin) return error('This tab left its original site. Hand it to the user.')

    tab.busy = true
    const runPage = (input: Parameters<typeof browserControlPage>[0]) => guest.executeJavaScriptInIsolatedWorld(WORLD, [{
      code: '(' + browserControlPage.toString() + ')(' + JSON.stringify(input) + ')',
    }])
    let stopContentWait: AbortController | undefined
    try {
      if (args.action === 'click' || args.action === 'fill') {
        if (guest.isLoadingMainFrame() || !tab.state || args.state !== tab.state) {
          return error('This observation expired. Observe the same tab before acting.')
        }
        tab.state = ''
        const document = guest.mainFrame
        const beforeUrl = guest.getURL()
        const acted = await runPage({ action: args.action, state: args.state!, ref: args.ref, text: args.text })
        if (acted?.handoff || tab.handedOff) return handoff(tab)
        if (acted?.error) return error(String(acted.error))
        if (guest.isLoadingMainFrame() || guest.mainFrame !== document || guest.getURL() !== beforeUrl) {
          tab.state = ''
          notify(tab, 'observed')
          return { text: JSON.stringify({ tab: tab.id, status: 'acted', next: 'Observe this tab after navigation.' }) }
        }
      }
      const deadline = performance.now() + CONTENT_WAIT_MS
      stopContentWait = new AbortController()
      const waitSignal = signal ? AbortSignal.any([signal, stopContentWait.signal]) : stopContentWait.signal
      const waitEnded = delay(CONTENT_WAIT_MS, undefined, { signal: waitSignal }).catch(() => undefined)
      for (;;) {
        signal?.throwIfAborted()
        if (tab.handedOff) return handoff(tab)
        if (denied(tab.httpStatus)) return handoff(tab, DENIED_REASON)
        if (urlOrigin(guest.getURL()) !== tab.origin) return error('This tab left its original site. Hand it to the user.')
        if (!guest.isLoadingMainFrame()) {
          const state = randomUUID()
          const document = guest.mainFrame
          const beforeUrl = guest.getURL()
          tab.state = state
          const sameDocument = () => tab.state === state && guest.mainFrame === document
            && guest.getURL() === beforeUrl && !guest.isLoadingMainFrame()
          let observation
          try {
            observation = await Promise.race([runPage({ action: 'observe', state, find: args.find }), waitEnded])
          } catch (failure) {
            if (!tab.handedOff && !denied(tab.httpStatus) && sameDocument()) throw failure
          }
          signal?.throwIfAborted()
          if (observation?.handoff || tab.handedOff) return handoff(tab)
          if (denied(tab.httpStatus)) return handoff(tab, DENIED_REASON)
          if (tab.researchUrl && beforeUrl !== tab.researchUrl) return handoff(tab)
          if (observation && !observation.pending && sameDocument()) {
            const title = guest.getTitle().slice(0, 240)
            notify(tab, 'observed', title)
            return { text: JSON.stringify({ tab: tab.id, state, status: 'ready', origin: tab.origin,
              ...(tab.researchUrl ? { observedUrl: beforeUrl } : {}),
              httpStatus: tab.httpStatus, title, ...observation }) }
          }
        }
        tab.state = ''
        const remaining = deadline - performance.now()
        if (remaining <= 0) {
          notify(tab, 'observed')
          return { text: JSON.stringify({ tab: tab.id, status: 'content_unavailable', origin: tab.origin,
            httpStatus: tab.httpStatus, reason: 'No readable page content or controls appeared.',
            next: 'Observe this same tab once if the site is still loading. If content remains unavailable, report it or offer manual inspection.' }) }
        }
        await delay(Math.min(CONTENT_POLL_MS, remaining), undefined, { signal })
      }
    } catch {
      signal?.throwIfAborted()
      if (tab.handedOff) return handoff(tab)
      if (denied(tab.httpStatus)) return handoff(tab, DENIED_REASON)
      tab.state = ''
      return error(JSON.stringify({ tab: tab.id, error: 'Page changed during the operation. Observe this tab before deciding whether to retry. Input may already have reached the page.' }))
    } finally {
      stopContentWait?.abort()
      tab.busy = false
    }
  }
  return {
    register,
    call,
    /** Task tabs start with their own in-memory login session. Only the requested blank guest may join it. */
    acceptPartition: (host: WebContents, partition: string, src: string): string | undefined => {
      const pending = [...tabs.values()].find(tab => tab.ready && tab.host === host && tab.partition === partition)
      if (!pending || src !== 'about:blank') return
      const isolated = session.fromPartition(pending.partition)
      isolated.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
      isolated.setPermissionCheckHandler(() => false)
      isolated.setDevicePermissionHandler(() => false)
      isolated.on('will-download', event => event.preventDefault())
      return pending.partition
    },
    interceptPopup: (guest: WebContents, url: string): boolean => {
      const tab = [...tabs.values()].find(task => task.guest === guest)
      if (!tab) return false
      if (!tab.handedOff) handoff(tab, 'The site requested a new window. Continue manually from this tab.')
      else if (urlOrigin(url)) void guest.loadURL(url).catch(() => {})
      return true
    },
  }
}

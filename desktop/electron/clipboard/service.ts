/**
 * `ctx.clipboard`, main-process half: who may listen, who gets each copy, writing back, pasting into the last app.
 *
 *  - Declared and asked: the capability is read from the installed plugin's manifest on disk, never from the renderer.
 *    Listening also needs the user's answer to a dialog drawn here, asked once per plugin and only when the plugin says
 *    the user just asked for it (`ask`). A grants file that cannot be read means "not granted", and is not written over.
 *  - Marked copies (password managers) are dropped by the watcher process before their contents are read; excluded apps
 *    are dropped here, before the contents cross into the renderer. A copy is dropped when any app it may have come from is
 *    excluded or unknown: the list is a promise to the user, a missed copy is not.
 *  - One window per plugin gets each copy. Every Forsion window runs its own instance of a plugin, so delivering to all
 *    of them would record everything twice. The main window wins, otherwise whoever asked first.
 *  - Nothing runs while nobody listens.
 *  - What a plugin writes itself is not reported back to anyone.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  normalizeClipboardItem, normalizeExcludedApps,
  type ClipboardEvent, type ClipboardItem, type ClipboardPasteReply, type ClipboardSourceApp, type ClipboardStatus, type ClipboardWatchReply,
} from '../../shared/pluginClipboard'
import type { PasteLastResult } from '../dictation/macDriver'
import type { ClipboardWatcher, FrontApp, RawChange } from './watcher'

export const GRANTS_FILE = 'plugin-clipboard-grants.json'
const OWN_WRITE_MS = 5_000
/** Long enough for the watcher to notice the last change. Reading it may take longer. */
const BORROW_TAIL_MS = 1_500

interface Lease { senderId: number; pluginId: string }
/** `at`: when the list arrived here, as a counter. 0 = nobody gave one. */
interface Excluded { at: number; apps: string[] }
/** A `watch` that is still looking at the manifest or waiting for the user. Its list concerns nobody until it is let in. */
interface Request { senderId: number; pluginId: unknown; list: Excluded | null; cancelled: boolean }
interface GrantsFile { version: 1; grants: Record<string, 'allow'> }
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export interface ClipboardServiceDeps {
  platform: NodeJS.Platform
  userDataDir: string
  /** Off in plugin sandboxes: they run on demo data and must not see what the user copies. */
  enabled: boolean
  /** Capabilities and name from the plugin's manifest on disk; null = not installed. */
  installed(pluginId: string): Promise<{ name: string; capabilities: string[] } | null>
  /** The first-time question, drawn over the window that asked. Null = that window closed before the user answered. */
  confirm(senderId: number, plugin: { id: string; name: string }): Promise<boolean | null>
  isMainWindow(senderId: number): boolean
  deliver(senderId: number, pluginId: string, event: ClipboardEvent): void
  createWatcher(onChange: (c: RawChange, noticed?: number) => void): ClipboardWatcher
  writeText(text: string): void
  /** Writes the image and returns its size in pixels, or null when the bytes are not an image. */
  writeImage(png: Uint8Array): { width: number; height: number } | null
  writeFiles(paths: string[]): Promise<boolean>
  canPaste(): boolean
  requestPaste(): void
  /** Brings back the app behind the sender's window and presses paste there. `last`: the app in front before Forsion;
   *  when the window behind belongs to another one, nothing is pasted. Null = not known. */
  pasteLast(senderId: number, last: FrontApp | null): Promise<PasteLastResult>
  /** The window underneath is ours: paste into it. False = no text field has the caret there. */
  pasteIntoOwn(nativeWindow: number): Promise<boolean>
  now?: () => number
  log?(m: string): void
}

export function createClipboardService(d: ClipboardServiceDeps) {
  const now = d.now ?? Date.now
  const supported = d.enabled && (d.platform === 'darwin' || d.platform === 'win32')
  const file = path.join(d.userDataDir, GRANTS_FILE)
  const leases: Lease[] = []
  /** One list per plugin, for all of its windows. `watch` can wait for the user for minutes, so lists take effect in the
   *  order they arrived, not the order the calls finish. */
  const excluded = new Map<string, Excluded>()
  const waiting = new Set<Request>()
  let arrivals = 0
  const asking = new Map<string, Promise<boolean | null>>()
  let borrowing = 0, quietUntil = 0
  let own: { match(c: RawChange): boolean; started: number; until?: number } | null = null

  // ── grants ──
  const readGrants = (): GrantsFile | 'missing' | null => {
    let raw: string
    try { raw = fs.readFileSync(file, 'utf8') } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : null }
    try { const v = JSON.parse(raw) as unknown; return isObj(v) && v.version === 1 && isObj(v.grants) ? v as unknown as GrantsFile : null } catch { return null }
  }
  const granted = (pluginId: string): boolean => {
    const g = readGrants()
    return !!g && g !== 'missing' && Object.prototype.hasOwnProperty.call(g.grants, pluginId) && g.grants[pluginId] === 'allow'
  }
  const writeGrant = (pluginId: string, value: 'allow' | null): boolean => {
    const g = readGrants()
    if (!g) { d.log?.('[clipboard] grants file unreadable; leaving it as it is'); return false }
    const grants: GrantsFile['grants'] = g === 'missing' ? {} : { ...g.grants }
    if (value) grants[pluginId] = value
    else delete grants[pluginId]
    const tmp = `${file}.${process.pid}.tmp`
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, grants }, null, 2), { mode: 0o600 })
      fs.renameSync(tmp, file)
      return true
    } catch (e) { d.log?.(`[clipboard] could not save grants: ${e}`); return false }
  }
  const declares = async (pluginId: unknown, capability: string): Promise<{ id: string; name: string } | null> => {
    if (typeof pluginId !== 'string' || !pluginId) return null
    const p = await d.installed(pluginId).catch(() => null)
    return p?.capabilities.includes(capability) ? { id: pluginId, name: p.name } : null
  }

  // ── delivery ──
  const receiver = (pluginId: string): Lease | undefined => {
    const mine = leases.filter((l) => l.pluginId === pluginId)
    return mine.find((l) => d.isMainWindow(l.senderId)) ?? mine[0]
  }
  const setList = (pluginId: string, at: number, apps: string[]): void => {
    const was = excluded.get(pluginId)
    if (!was || at > was.at) excluded.set(pluginId, { at, apps })
  }
  const isExcluded = (pluginId: string, from: ReadonlyArray<ClipboardSourceApp | null>): boolean => {
    const apps = excluded.get(pluginId)!.apps
    return apps.length > 0 && from.some((a) => !a || apps.includes(a.id.toLowerCase()) || apps.includes(a.name.toLowerCase()))
  }
  function onChange(c: RawChange, noticed = now()): void {
    if (own?.until !== undefined && noticed > own.until) own = null
    if (own && noticed >= own.started && own.match(c)) { own = null; return }
    if (borrowing || noticed < quietUntil) return
    const at = now()
    for (const pluginId of new Set(leases.map((l) => l.pluginId))) {
      const to = receiver(pluginId)!
      let event: ClipboardEvent
      if (c.type === 'skipped') {
        if (c.reason !== 'concealed' && c.reason !== 'too-large') continue // transient / generated: not the user's copy
        event = { type: 'skipped', reason: c.reason, at }
      } else if (isExcluded(pluginId, c.from)) event = { type: 'skipped', reason: 'excluded', at }
      else if (c.type === 'text') event = { type: 'text', text: c.text, ...(c.title ? { title: c.title } : {}), app: c.app, at }
      else if (c.type === 'image') event = { type: 'image', png: c.png, width: c.width, height: c.height, app: c.app, at }
      else event = { type: 'files', paths: c.paths, app: c.app, at }
      d.deliver(to.senderId, pluginId, event)
    }
  }
  const watcher = d.createWatcher(onChange)
  const settle = (): void => {
    for (const id of excluded.keys()) if (!leases.some((l) => l.pluginId === id) && ![...waiting].some((w) => w.pluginId === id)) excluded.delete(id)
    if (leases.length) watcher.start(); else watcher.stop()
  }
  const drop = (test: (l: { senderId: number; pluginId: unknown }) => boolean): void => {
    for (const r of waiting) if (test(r)) { r.cancelled = true; waiting.delete(r) }
    for (let i = leases.length - 1; i >= 0; i--) if (test(leases[i])) leases.splice(i, 1)
    settle()
  }

  async function watch(senderId: number, pluginId: unknown, opts: { ask?: unknown; exclude?: unknown } = {}): Promise<ClipboardWatchReply> {
    if (!supported) return { ok: false, reason: 'unsupported' }
    const exclude = normalizeExcludedApps(opts.exclude)
    // Without a list of its own it keeps the one in effect: a second window must not clear what the first one set.
    const at = opts.exclude === undefined || opts.exclude === null ? 0 : ++arrivals
    const me: Request = { senderId, pluginId, list: exclude && { at, apps: exclude }, cancelled: false }
    waiting.add(me)
    try { return await admit(me, opts.ask === true) } finally { waiting.delete(me); settle() }
  }
  async function admit(me: Request, ask: boolean): Promise<ClipboardWatchReply> {
    const { senderId } = me
    const plugin = await declares(me.pluginId, 'clipboard')
    if (me.cancelled) return { ok: false, reason: 'needs-permission' }
    if (!plugin) return { ok: false, reason: 'undeclared' }
    if (!me.list) return { ok: false, reason: 'needs-permission' } // a list we cannot read must not turn into "exclude nothing"
    if (!granted(plugin.id)) {
      if (!ask) return { ok: false, reason: 'needs-permission' }
      let answer: boolean | null
      do {
        let open = asking.get(plugin.id)
        if (!open) {
          const mine = open = d.confirm(senderId, plugin).catch(() => false).finally(() => { if (asking.get(plugin.id) === mine) asking.delete(plugin.id) })
          asking.set(plugin.id, mine)
        }
        answer = await open
        if (me.cancelled) return { ok: false, reason: 'needs-permission' }
      } while (answer === null)
      // "No" is not stored: the plugin only asks when the user pressed its button, and pressing it again is asking again.
      if (!answer) return { ok: false, reason: 'denied' }
      if (!writeGrant(plugin.id, 'allow')) d.log?.('[clipboard] allowed for this run only')
    }
    setList(plugin.id, me.list.at, me.list.apps)
    if (!leases.some((l) => l.senderId === senderId && l.pluginId === plugin.id)) leases.push({ senderId, pluginId: plugin.id })
    return { ok: true }
  }

  // All plugin windows share one clipboard. Reserve it before the manifest lookup and keep it through paste.
  // A queued click could reach a different window once focus moves.
  let writing = false
  async function withClipboard<T>(busy: T, run: () => Promise<T>): Promise<T> {
    if (writing) return busy
    writing = true
    try { return await run() } finally { writing = false }
  }

  async function write(raw: unknown): Promise<ClipboardItem | null> {
    const item = normalizeClipboardItem(raw, path.isAbsolute)
    if (!item) return null
    const started = now()
    try {
      if ('text' in item) {
        own = { started, match: (c) => c.type === 'text' && c.text.replace(/\r\n/g, '\n') === item.text.replace(/\r\n/g, '\n') }
        d.writeText(item.text)
      } else if ('image' in item) {
        const size = d.writeImage(item.image)
        if (!size) return null
        own = { started, match: (c) => c.type === 'image' && c.width === size.width && c.height === size.height }
      } else {
        own = { started, match: (c) => c.type === 'files' && c.paths.length === item.files.length && c.paths.every((p, i) => p === item.files[i]) }
        if (!(await d.writeFiles(item.files))) { own = null; return null }
      }
      // A cold PowerShell worker can take seconds to copy files. The watcher can report the copy before the worker replies.
      if (own) own.until = now() + OWN_WRITE_MS
      return item
    } catch (e) { d.log?.(`[clipboard] write failed: ${e}`); own = null; return null }
  }

  return {
    watch,
    unwatch(senderId: number, pluginId: unknown): void { drop((l) => l.senderId === senderId && l.pluginId === pluginId) },
    /** The window reloaded, crashed or closed. */
    release(senderId: number): void { drop((l) => l.senderId === senderId) },
    setExclude(senderId: number, pluginId: unknown, raw: unknown): boolean {
      const exclude = Array.isArray(raw) ? normalizeExcludedApps(raw) : null
      const mine = (l: { senderId: number; pluginId: unknown }): boolean => l.senderId === senderId && l.pluginId === pluginId
      if (!exclude || typeof pluginId !== 'string') return false
      const list = { at: ++arrivals, apps: exclude }
      if (leases.some(mine)) { setList(pluginId, list.at, list.apps); return true }
      const requests = [...waiting].filter((r) => r.list && mine(r))
      for (const r of requests) r.list = list
      return requests.length > 0
    },
    status(pluginId: unknown): ClipboardStatus {
      return { supported, granted: typeof pluginId === 'string' && granted(pluginId), canPaste: supported && d.canPaste() }
    },
    write(pluginId: unknown, raw: unknown): Promise<boolean> {
      return withClipboard(false, async () => !!(await declares(pluginId, 'clipboard')) && !!(await write(raw)))
    },
    async paste(senderId: number, pluginId: unknown, raw: unknown): Promise<ClipboardPasteReply> {
      if (!supported) return { ok: false, reason: 'unsupported', copied: false }
      return withClipboard<ClipboardPasteReply>({ ok: false, reason: 'failed', copied: false }, async () => {
        const last = watcher.lastFront() // at the click: writing files can take long enough for the user to move on
        if (!(await declares(pluginId, 'pasteToApp'))) return { ok: false, reason: 'undeclared', copied: false }
        if (!(await write(raw))) return { ok: false, reason: 'failed', copied: false }
        if (!d.canPaste()) return { ok: false, reason: 'no-permission', copied: true }
        const r = await d.pasteLast(senderId, last).catch((e): PasteLastResult => { d.log?.(`[clipboard] paste failed: ${e}`); return { outcome: 'paste-failed' } })
        if (r.outcome === 'pasted') return { ok: true, ...(r.app ? { app: r.app } : {}) }
        if (r.outcome === 'self') return (await d.pasteIntoOwn(r.window).catch(() => false)) ? { ok: true } : { ok: false, reason: 'no-field', copied: true }
        return { ok: false, reason: r.outcome === 'paste-failed' ? 'failed' : r.outcome, copied: true }
      })
    },
    requestPaste: () => d.requestPaste(),
    /** Forsion puts something on the clipboard for a moment and then puts back what was there (dictation). The copy put
     *  back looks like a new one made in the app now in front, so one that was left out earlier would get through.
     *  Whatever the user copies in those seconds is missed too: the two can't be told apart. */
    async borrow<T>(run: () => Promise<T>): Promise<T> {
      borrowing++
      try { return await run() } finally { borrowing--; quietUntil = now() + BORROW_TAIL_MS }
    },
    revoke(pluginId: string): boolean {
      asking.delete(pluginId) // a question still on screen is from before; a later request asks anew
      drop((l) => l.pluginId === pluginId)
      return writeGrant(pluginId, null)
    },
    dispose(): void { drop(() => true) },
    _leases: leases,
  }
}
export type ClipboardService = ReturnType<typeof createClipboardService>

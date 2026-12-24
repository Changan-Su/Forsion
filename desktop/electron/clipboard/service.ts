/**
 * `ctx.clipboard`, main-process half: who may listen, who gets each copy, writing back, pasting into the last app.
 *
 *  - Declared and asked: the capability is read from the installed plugin's manifest on disk, never from the renderer.
 *    Listening also needs the user's answer to a dialog drawn here, asked once per plugin and only when the plugin says
 *    the user just asked for it (`ask`). A grants file that cannot be read means "not granted", and is not written over.
 *  - Marked copies (password managers) are dropped by the watcher process before their contents are read; excluded apps
 *    are dropped here, before the contents cross into the renderer.
 *  - One window per plugin gets each copy. Every Forsion window runs its own instance of a plugin, so delivering to all
 *    of them would record everything twice. The main window wins, otherwise whoever asked first.
 *  - Nothing runs while nobody listens.
 *  - What a plugin writes itself is not reported back to anyone.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  normalizeClipboardItem, normalizeExcludedApps,
  type ClipboardEvent, type ClipboardItem, type ClipboardPasteReply, type ClipboardStatus, type ClipboardWatchReply,
} from '../../shared/pluginClipboard'
import type { PasteLastResult } from '../dictation/macDriver'
import type { ClipboardWatcher, RawChange } from './watcher'

export const GRANTS_FILE = 'plugin-clipboard-grants.json'
const OWN_WRITE_MS = 5_000

interface Lease { senderId: number; pluginId: string; exclude: string[] }
interface GrantsFile { version: 1; grants: Record<string, 'allow'> }
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export interface ClipboardServiceDeps {
  platform: NodeJS.Platform
  userDataDir: string
  /** Off in plugin sandboxes: they run on demo data and must not see what the user copies. */
  enabled: boolean
  /** Capabilities and name from the plugin's manifest on disk; null = not installed. */
  installed(pluginId: string): Promise<{ name: string; capabilities: string[] } | null>
  /** The first-time question, drawn over the window that asked. */
  confirm(senderId: number, plugin: { id: string; name: string }): Promise<boolean>
  isMainWindow(senderId: number): boolean
  deliver(senderId: number, pluginId: string, event: ClipboardEvent): void
  createWatcher(onChange: (c: RawChange) => void): ClipboardWatcher
  writeText(text: string): void
  /** Writes the image and returns its size in pixels, or null when the bytes are not an image. */
  writeImage(png: Uint8Array): { width: number; height: number } | null
  writeFiles(paths: string[]): Promise<boolean>
  canPaste(): boolean
  requestPaste(): void
  /** Brings back the app behind the sender's window and presses paste there. */
  pasteLast(senderId: number): Promise<PasteLastResult>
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
  const asking = new Map<string, Promise<boolean>>()
  let own: { match(c: RawChange): boolean; until: number } | null = null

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
  function onChange(c: RawChange): void {
    if (own && now() > own.until) own = null
    if (own?.match(c)) { own = null; return }
    const at = now()
    for (const pluginId of new Set(leases.map((l) => l.pluginId))) {
      const to = receiver(pluginId)!
      let event: ClipboardEvent
      if (c.type === 'skipped') {
        if (c.reason !== 'concealed' && c.reason !== 'too-large') continue // transient / generated: not the user's copy
        event = { type: 'skipped', reason: c.reason, at }
      } else if (c.app && [c.app.id, c.app.name].some((v) => to.exclude.includes(v.toLowerCase()))) event = { type: 'skipped', reason: 'excluded', at }
      else if (c.type === 'text') event = { type: 'text', text: c.text, ...(c.title ? { title: c.title } : {}), app: c.app, at }
      else if (c.type === 'image') event = { type: 'image', png: c.png, width: c.width, height: c.height, app: c.app, at }
      else event = { type: 'files', paths: c.paths, app: c.app, at }
      d.deliver(to.senderId, pluginId, event)
    }
  }
  const watcher = d.createWatcher(onChange)
  const settle = (): void => { if (leases.length) watcher.start(); else watcher.stop() }
  const drop = (test: (l: Lease) => boolean): void => {
    for (let i = leases.length - 1; i >= 0; i--) if (test(leases[i])) leases.splice(i, 1)
    settle()
  }

  async function watch(senderId: number, pluginId: unknown, opts: { ask?: unknown; exclude?: unknown } = {}): Promise<ClipboardWatchReply> {
    if (!supported) return { ok: false, reason: 'unsupported' }
    const plugin = await declares(pluginId, 'clipboard')
    if (!plugin) return { ok: false, reason: 'undeclared' }
    const exclude = normalizeExcludedApps(opts.exclude)
    if (!exclude) return { ok: false, reason: 'needs-permission' } // a list we cannot read must not turn into "exclude nothing"
    if (!granted(plugin.id)) {
      if (opts.ask !== true) return { ok: false, reason: 'needs-permission' }
      const already = asking.get(plugin.id) ?? d.confirm(senderId, plugin).catch(() => false).finally(() => asking.delete(plugin.id))
      asking.set(plugin.id, already)
      // "No" is not stored: the plugin only asks when the user pressed its button, and pressing it again is asking again.
      if (!(await already)) return { ok: false, reason: 'denied' }
      if (!writeGrant(plugin.id, 'allow')) d.log?.('[clipboard] allowed for this run only')
    }
    const mine = leases.find((l) => l.senderId === senderId && l.pluginId === plugin.id)
    if (mine) mine.exclude = exclude
    else leases.push({ senderId, pluginId: plugin.id, exclude })
    settle()
    return { ok: true }
  }

  async function write(raw: unknown): Promise<ClipboardItem | null> {
    const item = normalizeClipboardItem(raw, path.isAbsolute)
    if (!item) return null
    const until = now() + OWN_WRITE_MS
    try {
      if ('text' in item) {
        own = { until, match: (c) => c.type === 'text' && c.text.replace(/\r\n/g, '\n') === item.text.replace(/\r\n/g, '\n') }
        d.writeText(item.text)
      } else if ('image' in item) {
        const size = d.writeImage(item.image)
        if (!size) return null
        own = { until, match: (c) => c.type === 'image' && c.width === size.width && c.height === size.height }
      } else {
        own = { until, match: (c) => c.type === 'files' && c.paths.length === item.files.length && c.paths.every((p, i) => p === item.files[i]) }
        if (!(await d.writeFiles(item.files))) { own = null; return null }
      }
      return item
    } catch (e) { d.log?.(`[clipboard] write failed: ${e}`); own = null; return null }
  }

  return {
    watch,
    unwatch(senderId: number, pluginId: unknown): void { drop((l) => l.senderId === senderId && l.pluginId === pluginId) },
    /** The window reloaded, crashed or closed. */
    release(senderId: number): void { if (leases.some((l) => l.senderId === senderId)) drop((l) => l.senderId === senderId) },
    setExclude(senderId: number, pluginId: unknown, raw: unknown): boolean {
      const exclude = normalizeExcludedApps(raw)
      if (!exclude || !leases.some((l) => l.senderId === senderId && l.pluginId === pluginId)) return false
      // Every window's lease: whichever receives next must follow the same list.
      for (const l of leases) if (l.pluginId === pluginId) l.exclude = exclude
      return true
    },
    status(pluginId: unknown): ClipboardStatus {
      return { supported, granted: typeof pluginId === 'string' && granted(pluginId), canPaste: supported && d.canPaste() }
    },
    async write(pluginId: unknown, raw: unknown): Promise<boolean> {
      return !!(await declares(pluginId, 'clipboard')) && !!(await write(raw))
    },
    async paste(senderId: number, pluginId: unknown, raw: unknown): Promise<ClipboardPasteReply> {
      if (!supported) return { ok: false, reason: 'unsupported', copied: false }
      if (!(await declares(pluginId, 'pasteToApp'))) return { ok: false, reason: 'undeclared', copied: false }
      if (!(await write(raw))) return { ok: false, reason: 'failed', copied: false }
      if (!d.canPaste()) return { ok: false, reason: 'no-permission', copied: true }
      const r = await d.pasteLast(senderId).catch((e): PasteLastResult => { d.log?.(`[clipboard] paste failed: ${e}`); return { outcome: 'paste-failed' } })
      if (r.outcome === 'pasted') return { ok: true, ...(r.app ? { app: r.app } : {}) }
      if (r.outcome === 'self') return (await d.pasteIntoOwn(r.window).catch(() => false)) ? { ok: true } : { ok: false, reason: 'no-field', copied: true }
      return { ok: false, reason: r.outcome === 'paste-failed' ? 'failed' : r.outcome, copied: true }
    },
    requestPaste: () => d.requestPaste(),
    revoke(pluginId: string): boolean { drop((l) => l.pluginId === pluginId); return writeGrant(pluginId, null) },
    dispose(): void { leases.length = 0; watcher.stop() },
    _leases: leases,
  }
}
export type ClipboardService = ReturnType<typeof createClipboardService>

/**
 * Supervises the watcher process: starts it while someone listens, restarts it when it dies, and recycles it now and
 * then (JXA never drains its autorelease pool; reading images grew it from 24 MB to 90 MB in ten copies). Restarts carry
 * the last counter seen, so a copy made in between is still reported.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { CLIPBOARD_MAX_FILES, CLIPBOARD_MAX_IMAGE_BYTES, CLIPBOARD_MAX_TEXT_CHARS, type ClipboardSourceApp } from '../../shared/pluginClipboard'
import { createFrameReader, type WatchFrame } from './frames'
import { macWatchCommand, type WatchArgs } from './macWatch'
import { winWatchCommand } from './winWatch'

/** One change as read from the system, before any per-plugin rule.
 *  `from`: every app the copy may have come from, likeliest first; null = could not be told. Empty = copied on another
 *  device. `app` is what plugins are told: the first of them. */
export type RawChange =
  | ({ type: 'text'; text: string; title: string } & Source)
  | ({ type: 'image'; png: Uint8Array; width: number; height: number } & Source)
  | ({ type: 'files'; paths: string[] } & Source)
  | { type: 'skipped'; reason: 'concealed' | 'transient' | 'generated' | 'too-large' | 'blocked' }

interface Source { app: ClipboardSourceApp | null; from: Array<ClipboardSourceApp | null> }
/** `window`: its window handle (Windows only). */
export interface FrontApp { pid: number; window?: number }

export const RECYCLE_IMAGES = 20
export const RECYCLE_MS = 6 * 60 * 60 * 1000
const BACKOFF_MS = [500, 2_000, 10_000, 60_000]
/** Generous: PowerShell compiles a helper class first, and a loaded computer starts processes slowly. */
export const READY_MS = 60_000
const SKIPS = ['concealed', 'transient', 'generated', 'too-large', 'blocked']

const appOf = (raw: unknown): ClipboardSourceApp | null => {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.slice(0, 256) : '', name = typeof r.name === 'string' ? r.name.slice(0, 256) : ''
  return id || name ? { id: id || name, name: name || id } : null
}

export function frameToChange(f: WatchFrame, data: Uint8Array | null): RawChange | null {
  if (f.t === 'skip') return typeof f.reason === 'string' && SKIPS.includes(f.reason) ? { type: 'skipped', reason: f.reason as 'concealed' } : null
  // A frame that names nobody is "could not be told", never "nobody".
  const from = f.remote === true ? [] : Array.isArray(f.from) && f.from.length ? f.from.map(appOf) : [appOf(f.from)]
  const app = from[0] ?? null
  if (f.t === 'text') return typeof f.text === 'string' && f.text ? { type: 'text', text: f.text, title: typeof f.title === 'string' ? f.title.trim().slice(0, 500) : '', app, from } : null
  if (f.t === 'files') {
    const paths = Array.isArray(f.files) ? f.files.filter((p): p is string => typeof p === 'string' && !!p).slice(0, CLIPBOARD_MAX_FILES) : []
    return paths.length ? { type: 'files', paths, app, from } : null
  }
  if (f.t === 'image' && data) return { type: 'image', png: data, width: Number(f.width) || 0, height: Number(f.height) || 0, app, from }
  return null
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

export interface ClipboardWatcher {
  start(): void
  stop(): void
  running(): boolean
  /** The last app in front that is not Forsion. Null while no process runs, or it has not seen one yet. */
  lastFront(): FrontApp | null
}

export function createClipboardWatcher(d: {
  platform: NodeJS.Platform
  /** `noticed`: when the process saw the change. Reading it may have taken seconds since. */
  onChange(c: RawChange, noticed: number): void
  pasteboard?: string
  /** Forsion's own process id. */
  self?: number
  spawnWatch?: (cmd: string, args: string[]) => ChildProcess
  log?(m: string): void
}): ClipboardWatcher {
  const launch = d.spawnWatch ?? ((cmd, args) => spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }))
  const self = d.self ?? process.pid
  let child: ChildProcess | null = null
  let front: FrontApp | null = null
  let noticed = 0
  let wanted = false
  let since = -1
  let images = 0
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | null = null
  let recycle: ReturnType<typeof setTimeout> | null = null
  let ready: ReturnType<typeof setTimeout> | null = null

  const drop = (): void => {
    if (recycle) { clearTimeout(recycle); recycle = null }
    if (ready) { clearTimeout(ready); ready = null }
    const c = child
    child = null
    front = null
    noticed = 0
    try { c?.kill() } catch { /* already gone */ }
  }
  const again = (): void => {
    if (!wanted || retry) return
    retry = setTimeout(() => { retry = null; open() }, BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)])
    retry.unref?.()
  }
  function open(): void {
    if (!wanted || child) return
    const args: WatchArgs = { since, maxImageBytes: CLIPBOARD_MAX_IMAGE_BYTES, maxTextChars: CLIPBOARD_MAX_TEXT_CHARS, intervalMs: 400, ...(d.pasteboard ? { pasteboard: d.pasteboard } : {}) }
    const [cmd, argv] = d.platform === 'win32' ? winWatchCommand(args) : macWatchCommand(args)
    let c: ChildProcess
    try { c = launch(cmd, argv) } catch (e) { d.log?.(`[clipboard] watcher did not start: ${e}`); again(); return }
    child = c
    images = 0
    const lost = (why: string): void => { if (child !== c) return; d.log?.(`[clipboard] watcher stopped (${why})`); drop(); again() }
    const feed = createFrameReader(CLIPBOARD_MAX_IMAGE_BYTES, (frame, data) => {
      if (child !== c) return
      if (typeof frame.count === 'number' && Number.isFinite(frame.count)) since = frame.count
      if (frame.t === 'ready') { failures = 0; if (ready) { clearTimeout(ready); ready = null } return }
      if (frame.t === 'front') { if (positive(frame.pid) && frame.pid !== self) front = { pid: frame.pid, ...(positive(frame.window) ? { window: frame.window } : {}) }; return }
      if (frame.t === 'noticed') { noticed = Date.now(); return }
      const change = frameToChange(frame, data)
      if (change) d.onChange(change, noticed || Date.now())
      if (data && ++images >= RECYCLE_IMAGES) { drop(); open() }
    }, lost)
    c.stdout?.on('data', feed)
    c.on('error', (e) => lost(String(e)))
    c.on('exit', (code) => lost(`exit ${code}`))
    recycle = setTimeout(() => { if (child === c) { drop(); open() } }, RECYCLE_MS)
    recycle.unref?.()
    ready = setTimeout(() => { ready = null; lost('never became ready') }, READY_MS)
    ready.unref?.()
  }
  return {
    start() { if (!wanted) { wanted = true; since = -1; failures = 0; open() } }, // -1: what was copied while nobody listened is not reported
    stop() { wanted = false; if (retry) { clearTimeout(retry); retry = null } drop() },
    running: () => !!child,
    lastFront: () => front,
  }
}

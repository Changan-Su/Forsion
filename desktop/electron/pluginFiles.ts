/**
 * `ctx.files`, main-process half: look at files the user dropped on a plugin and drag them back out as real files.
 * Dragging goes through webContents.startDrag: HTML5 dataTransfer cannot hand other apps a file.
 */
import { promises as fs, existsSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WINDOWS_DEVICE } from './windowsDeviceName'
import { app, ipcMain, nativeImage, type IpcMainInvokeEvent, type NativeImage, type WebContents } from 'electron'
import { PLUGIN_DRAG_MAX_BYTES, PLUGIN_FILES_CHANNELS, PLUGIN_FILES_MAX, type DragData, type DragPrepared, type DragReply, type HostFileInfo } from '../shared/pluginFiles'

const isHostPath = (p: unknown): p is string => typeof p === 'string' && !!p && !p.includes('\0') && path.isAbsolute(p)

export async function statHostFiles(raw: unknown): Promise<HostFileInfo[]> {
  if (!Array.isArray(raw)) return []
  return Promise.all(raw.slice(0, PLUGIN_FILES_MAX).filter(isHostPath).map(async (p): Promise<HostFileInfo> => {
    try {
      const st = await fs.stat(p)
      return { path: p, state: 'ok', kind: st.isDirectory() ? 'folder' : 'file', size: st.size, mtime: st.mtimeMs }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      return { path: p, state: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown' }
    }
  }))
}

// Data that has no file yet (a picture kept by the plugin) becomes one for the drag. The receiving app may read it well
// after the drop, so it stays for a while; leftovers of an earlier run go at startup.
const DRAG_DIR = 'forsion-drag-'
const DRAG_KEEP_MS = 10 * 60 * 1000
/** Made by this process and not deleted yet. Another Forsion on this computer keeps its own. */
const liveDragDirs = new Set<string>()

function dragNameParts(raw: string): { stem: string; ext: string } {
  const name = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/[\ud800-\udfff]/gu, '\ufffd')
    .replace(/^[.\s]+|[.\s]+$/g, '') || 'file'
  const extension = path.extname(name)
  const ext = extension.length <= 32 ? extension : ''
  const prefix = WINDOWS_DEVICE.test(name) ? '_' : ''
  return { stem: prefix + name.slice(0, name.length - ext.length), ext }
}

function dragName(stem: string, ext: string, index: number): string {
  const suffix = (index === 1 ? '' : ' ' + index) + ext
  // Leave room for the suffix in both UTF-16 and UTF-8. Cutting a surrogate pair can alias two files on disk.
  let bytes = Buffer.byteLength(suffix)
  let head = ''
  for (const ch of stem) {
    bytes += Buffer.byteLength(ch)
    if (head.length + ch.length + suffix.length > 120 || bytes > 255) break
    head += ch
  }
  if (head.length < stem.length) head = head.replace(/[.\s]+$/, '')
  const leaf = head + suffix
  return WINDOWS_DEVICE.test(leaf) ? '_' + leaf : leaf
}

export async function writeDragFiles(data: readonly DragData[], root = os.tmpdir()): Promise<{ dir: string; paths: string[] }> {
  const dir = await fs.mkdtemp(path.join(root, DRAG_DIR))
  const paths: string[] = []
  const used = new Set<string>()
  try {
    for (const item of data) {
      const { stem, ext } = dragNameParts(String(item.name ?? ''))
      for (let index = 1; ; index++) {
        const name = dragName(stem, ext, index)
        if (used.has(name.toLowerCase())) continue
        const p = path.join(dir, name)
        try {
          await fs.writeFile(p, item.bytes, { mode: 0o600, flag: 'wx' })
        } catch (e) {
          // The filesystem can identify more names as equal than JS does.
          if ((e as NodeJS.ErrnoException).code === 'EEXIST' && index <= paths.length) continue
          throw e
        }
        used.add(name.toLowerCase())
        paths.push(p)
        break
      }
    }
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
    throw e
  }
  return { dir, paths }
}

export async function clearStaleDragFiles(root = os.tmpdir(), olderThanMs = DRAG_KEEP_MS, now = Date.now()): Promise<void> {
  for (const name of await fs.readdir(root).catch(() => [] as string[])) {
    if (!name.startsWith(DRAG_DIR)) continue
    const dir = path.join(root, name)
    const st = await fs.lstat(dir).catch(() => null)
    if (st?.isDirectory() && now - st.mtimeMs >= olderThanMs) await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

const FALLBACK_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHElEQVR42mNkoBAwjhoAA0YwGo0GjUajQYMBADaqAQ8E2sQ4AAAAAElFTkSuQmCC'
async function typeIcon(p: string): Promise<NativeImage | null> {
  const icon = await app.getFileIcon(p, { size: 'normal' }).catch(() => null)
  return icon && !icon.isEmpty() ? icon : null
}
async function fileImage(p: string, size: number): Promise<NativeImage | null> {
  if (process.platform !== 'linux') {
    const thumb = await nativeImage.createThumbnailFromPath(p, { width: size, height: size }).catch(() => null)
    if (thumb && !thumb.isEmpty()) return thumb
  }
  return typeIcon(p)
}

/** Every path the plugin asked for ends up in one of the two lists: what is not in `missing` was dragged. */
export function splitDragPaths(raw: unknown[], exists: (p: string) => boolean = existsSync): { paths: string[]; missing: string[] } {
  const asked = [...new Set(raw.filter((p): p is string => typeof p === 'string'))]
  const paths = asked.filter((p) => isHostPath(p) && exists(p)).slice(0, PLUGIN_FILES_MAX)
  return { paths, missing: asked.filter((p) => !paths.includes(p)) }
}

// The icon is decoration: a slow one (Quick Look took over a second for a first CSV) must not hold up the drag.
const DRAG_ICON_MS = 150
const PREPARED_MS = 5_000

interface PreparedDrag { id: number; paths: string[]; missing: string[]; fromData: boolean; icon: NativeImage; released: boolean; drop(): void }
type DragSender = Pick<WebContents, 'id' | 'isDestroyed' | 'startDrag' | 'on' | 'removeListener' | 'once'>

/** One drag at a time per window. See DragPrepared for why it takes two steps. */
export function createDrags(d: { icon(p: string, typeOnly: boolean): Promise<NativeImage>; write?: typeof writeDragFiles; exists?: (p: string) => boolean }) {
  const pending = new Map<number, PreparedDrag>()
  let last = 0
  return {
    async prepare(sender: DragSender, raw: unknown): Promise<DragPrepared> {
      pending.get(sender.id)?.drop()
      const r = raw && typeof raw === 'object' ? raw as { paths?: unknown; data?: unknown; icon?: unknown } : {}
      const id = ++last
      // From here on this process sees the release itself, before anything else can act on it.
      const onInput = (_e: unknown, input: { type: string }): void => { if (input.type === 'mouseUp') job.released = true }
      const timer = setTimeout(() => job.drop(), PREPARED_MS)
      const gone = (): void => job.drop()
      const job: PreparedDrag = {
        id, paths: [], missing: [], fromData: false, icon: nativeImage.createEmpty(), released: false,
        drop: () => {
          clearTimeout(timer)
          if (pending.get(sender.id) === job) pending.delete(sender.id)
          sender.removeListener('destroyed', gone)
          if (!sender.isDestroyed()) sender.removeListener('input-event', onInput)
        },
      }
      pending.set(sender.id, job)
      sender.on('input-event', onInput)
      sender.once('destroyed', gone)
      if (Array.isArray(r.data)) {
        const data = r.data.filter((x): x is DragData => !!x && typeof x === 'object' && (x as DragData).bytes instanceof Uint8Array)
        if (data.length && data.length <= PLUGIN_FILES_MAX && data.reduce((n, x) => n + x.bytes.byteLength, 0) <= PLUGIN_DRAG_MAX_BYTES) {
          job.fromData = true
          const made = await (d.write ?? writeDragFiles)(data)
          job.paths = made.paths
          liveDragDirs.add(made.dir)
          setTimeout(() => { liveDragDirs.delete(made.dir); void fs.rm(made.dir, { recursive: true, force: true }).catch(() => {}) }, DRAG_KEEP_MS).unref()
        }
      } else if (Array.isArray(r.paths)) ({ paths: job.paths, missing: job.missing } = splitDragPaths(r.paths, d.exists))
      if (!job.paths.length) { job.drop(); return { ready: null, missing: job.missing } }
      job.icon = await d.icon(job.paths[0], r.icon === 'type')
      return { ready: id, missing: job.missing }
    },
    begin(sender: DragSender, id: unknown): DragReply {
      const job = pending.get(sender.id)
      if (!job || job.id !== id) return { started: 0, missing: [], released: true }
      job.drop()
      if (job.released) return { started: 0, missing: job.missing, released: true }
      const now = job.fromData ? { paths: job.paths, missing: [] } : splitDragPaths(job.paths, d.exists) // one may have gone meanwhile
      const missing = [...job.missing, ...now.missing]
      if (!now.paths.length) return { started: 0, missing }
      sender.startDrag({ file: now.paths[0], files: now.paths, icon: job.icon }) // Windows: returns when the drag ends
      return { started: now.paths.length, missing }
    },
  }
}

async function dragIcon(p: string, typeOnly: boolean): Promise<NativeImage> {
  const made = await Promise.race([typeOnly ? typeIcon(p) : fileImage(p, 64), new Promise<null>((r) => { setTimeout(() => r(null), DRAG_ICON_MS) })])
  return made ?? nativeImage.createFromDataURL(FALLBACK_ICON)
}

export function registerPluginFiles(h: { isTrustedSender(e: IpcMainInvokeEvent): boolean }): void {
  void clearStaleDragFiles()
  app.on('will-quit', () => { for (const dir of liveDragDirs) try { rmSync(dir, { recursive: true, force: true }) } catch { /* cleared at the next start */ } })
  ipcMain.handle(PLUGIN_FILES_CHANNELS.stat, (e, paths: unknown) => (h.isTrustedSender(e) ? statHostFiles(paths) : []))
  ipcMain.handle(PLUGIN_FILES_CHANNELS.thumbnail, async (e, p: unknown, size: unknown) => {
    if (!h.isTrustedSender(e) || !isHostPath(p)) return null
    const px = Math.max(16, Math.min(512, Math.round(Number(size) || 96)))
    return (await fileImage(p, px))?.toDataURL() ?? null
  })
  const drags = createDrags({ icon: dragIcon })
  ipcMain.handle(PLUGIN_FILES_CHANNELS.dragPrepare, (e, req: unknown) => (h.isTrustedSender(e) ? drags.prepare(e.sender, req) : { ready: null, missing: [] }))
  ipcMain.handle(PLUGIN_FILES_CHANNELS.dragBegin, (e, id: unknown) => (h.isTrustedSender(e) ? drags.begin(e.sender, id) : { started: 0, missing: [] }))
}

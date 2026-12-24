/**
 * `ctx.files`, main-process half: look at files the user dropped on a plugin and drag them back out as real files.
 * Dragging goes through webContents.startDrag: HTML5 dataTransfer cannot hand other apps a file.
 */
import { promises as fs, existsSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, ipcMain, nativeImage, type IpcMainInvokeEvent, type NativeImage, type WebContents } from 'electron'
import { PLUGIN_DRAG_MAX_BYTES, PLUGIN_FILES_CHANNELS, PLUGIN_FILES_MAX, type DragData, type DragReply, type HostFileInfo } from '../shared/pluginFiles'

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
const safeName = (raw: unknown): string => {
  const n = String(raw ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/^[.\s]+/, '').trim().slice(0, 120)
  return n || 'file'
}

export async function writeDragFiles(data: readonly DragData[], root = os.tmpdir()): Promise<{ dir: string; paths: string[] }> {
  const dir = await fs.mkdtemp(path.join(root, DRAG_DIR))
  const paths: string[] = []
  for (const item of data) {
    const base = safeName(item.name), ext = path.extname(base), stem = base.slice(0, base.length - ext.length)
    let name = base
    for (let i = 2; paths.some((p) => path.basename(p).toLowerCase() === name.toLowerCase()); i++) name = `${stem} ${i}${ext}`
    const p = path.join(dir, name)
    await fs.writeFile(p, item.bytes, { mode: 0o600 })
    paths.push(p)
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
async function fileImage(p: string, size: number): Promise<NativeImage | null> {
  if (process.platform !== 'linux') {
    const thumb = await nativeImage.createThumbnailFromPath(p, { width: size, height: size }).catch(() => null)
    if (thumb && !thumb.isEmpty()) return thumb
  }
  const icon = await app.getFileIcon(p, { size: 'normal' }).catch(() => null)
  return icon && !icon.isEmpty() ? icon : null
}

/** Every path the plugin asked for ends up in one of the two lists: what is not in `missing` was dragged. */
export function splitDragPaths(raw: unknown[], exists: (p: string) => boolean = existsSync): { paths: string[]; missing: string[] } {
  const asked = [...new Set(raw.filter((p): p is string => typeof p === 'string'))]
  const paths = asked.filter((p) => isHostPath(p) && exists(p)).slice(0, PLUGIN_FILES_MAX)
  return { paths, missing: asked.filter((p) => !paths.includes(p)) }
}

async function startDrag(sender: WebContents, raw: unknown): Promise<DragReply> {
  const r = raw && typeof raw === 'object' ? raw as { paths?: unknown; data?: unknown } : {}
  let paths: string[] = []
  let missing: string[] = []
  if (Array.isArray(r.data)) {
    const data = r.data.filter((x): x is DragData => !!x && typeof x === 'object' && (x as DragData).bytes instanceof Uint8Array)
    if (!data.length || data.length > PLUGIN_FILES_MAX || data.reduce((n, x) => n + x.bytes.byteLength, 0) > PLUGIN_DRAG_MAX_BYTES) return { started: 0, missing }
    const made = await writeDragFiles(data)
    paths = made.paths
    liveDragDirs.add(made.dir)
    setTimeout(() => { liveDragDirs.delete(made.dir); void fs.rm(made.dir, { recursive: true, force: true }).catch(() => {}) }, DRAG_KEEP_MS).unref()
  } else if (Array.isArray(r.paths)) {
    ({ paths, missing } = splitDragPaths(r.paths))
  }
  if (!paths.length) return { started: 0, missing }
  const icon = await fileImage(paths[0], 64) ?? nativeImage.createFromDataURL(FALLBACK_ICON)
  if (sender.isDestroyed()) return { started: 0, missing }
  if (!Array.isArray(r.data)) { // one may have gone while the icon was being made
    const still = splitDragPaths(paths)
    paths = still.paths
    missing = [...missing, ...still.missing]
    if (!paths.length) return { started: 0, missing }
  }
  sender.startDrag({ file: paths[0], files: paths, icon }) // Windows: returns when the drag ends
  return { started: paths.length, missing }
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
  ipcMain.handle(PLUGIN_FILES_CHANNELS.drag, (e, req: unknown) => (h.isTrustedSender(e) ? startDrag(e.sender, req) : { started: 0, missing: [] }))
}

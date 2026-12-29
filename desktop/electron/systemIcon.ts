/**
 * The chosen app icon, kept after Forsion quits. `dock.setIcon` / `win.setIcon` only last as long as the process:
 *  - macOS: a Finder custom icon on the .app (`Icon\r` beside `Contents/`, outside the signature's seal) — what Finder,
 *    the Dock and Launchpad draw for an app that is not running. Electron has no call for it; AppKit does.
 *  - Windows: the icon of our own Start menu / desktop / taskbar shortcuts.
 * An update replaces the bundle and recreates the shortcuts, so the caller runs this on every launch: both are
 * no-ops when nothing changed. Linux (AppImage) has no install to write to.
 * `key` identifies the picture (null = default artwork); `png` is only asked for when something has to be written.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { writePrivateJson } from './configWrite'

const digest = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 16)

/** A PNG wrapped as a one-image .ico (PNG entries are read since Vista; a size byte of 0 means 256). */
export function icoFromPng(png: Buffer, size: number): Buffer {
  const head = Buffer.alloc(22)
  head.writeUInt16LE(1, 2) // type: icon
  head.writeUInt16LE(1, 4) // one image
  head[6] = head[7] = size >= 256 ? 0 : size
  head.writeUInt16LE(1, 10) // planes
  head.writeUInt16LE(32, 12) // bits per pixel
  head.writeUInt32LE(png.length, 14)
  head.writeUInt32LE(head.length, 18)
  return Buffer.concat([head, png])
}

// After the icon, LaunchServices is asked to read the bundle again: the usual remedy for a Dock that keeps drawing a
// pinned app's old icon. (That the Dock tile follows was not observed when this was written — reading it needs screen recording.)
const SET_ICON = "ObjC.import('AppKit');ObjC.import('CoreServices');function run(a){var ok=$.NSWorkspace.sharedWorkspace.setIconForFileOptions(a[1]?$.NSImage.alloc.initWithContentsOfFile(a[1]):$(),a[0],0);$.LSRegisterURL($.NSURL.fileURLWithPath(a[0]),true);return ok?'ok':'failed'}"
export const setFinderIcon = async (bundle: string, image?: string): Promise<boolean> =>
  (await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SET_ICON, bundle, ...(image ? [image] : [])], { timeout: 20_000 })).stdout.trim() === 'ok'

/** Identifies the custom icon now on the bundle ('' = none), so this app only ever takes back the one it put there. */
async function finderIconMark(bundle: string): Promise<string> {
  const icon = join(bundle, 'Icon\r')
  try {
    const { mtimeMs } = await stat(icon)
    // The picture itself is the file's resource fork (macOS only; elsewhere the timestamp alone).
    const fork = await stat(join(icon, '..namedfork', 'rsrc')).then((s) => s.size, () => 0)
    return `${mtimeMs}:${fork}`
  } catch { return '' }
}

export interface MacIconTarget {
  /** The .app directory. */
  bundle: string
  /** Where the picture and the record of what was applied live (userData). */
  dir: string
  set?: typeof setFinderIcon
}
/** What this app last put on the bundle. A write that failed never replaces it. */
interface Applied { key: string; mark: string }

export async function keepMacIcon(target: MacIconTarget, key: string | null, png: () => Buffer): Promise<void> {
  const { bundle, dir, set = setFinderIcon } = target
  const record = join(dir, 'system-icon.json'), image = join(dir, 'system-icon.png')
  let last: Applied | null = null
  try { last = JSON.parse(await readFile(record, 'utf8')) as Applied } catch { /* nothing applied yet */ }
  const now = await finderIconMark(bundle)
  if (!key) {
    // Only this app's own icon is taken back: one pasted in Finder's Get Info since then (another mark) stays.
    // Not taken back this time → the record stays, and the next launch tries again.
    if (last && now && now === last.mark && !(await set(bundle).catch(() => false))) return
    await Promise.all([rm(record, { force: true }), rm(image, { force: true })])
    return
  }
  const id = digest(key)
  // Already there — or the user pasted an icon of their own over it, which stays until another one is picked here.
  // No custom icon at all means an update replaced the bundle: written again.
  if (last?.key === id && now) return
  await mkdir(dir, { recursive: true })
  await writeFile(image, png())
  // Refused (read-only volume, another user's install): the record keeps describing what is still there; tried again at the next launch.
  if (!(await set(bundle, image).catch(() => false))) return
  await writePrivateJson(record, { key: id, mark: await finderIconMark(bundle) } satisfies Applied)
}

export interface WindowsIconTarget {
  shell: {
    readShortcutLink(path: string): Electron.ShortcutDetails
    writeShortcutLink(path: string, operation: 'update', options: Electron.ShortcutDetails): boolean
  }
  /** Folders that may hold a shortcut to this install. */
  folders: string[]
  exe: string
  appId?: string
  /** Where the .ico is written (userData). */
  dir: string
  refreshShortcuts?: (links: string[]) => Promise<void>
}

const windowsPowerShell = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')

/** Windows can redirect Programs independently of Roaming AppData. */
export async function windowsProgramsFolders(roaming: string): Promise<string[]> {
  const relative = 'Microsoft/Windows/Start Menu/Programs'
  const fallback = [join(roaming, relative), ...(process.env.ProgramData ? [join(process.env.ProgramData, relative)] : [])]
  const command = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath('Programs'); [Environment]::GetFolderPath('CommonPrograms')"
  const paths = await promisify(execFile)(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 2000,
  }).then(({ stdout }) => stdout.split(/\r?\n/).filter(isAbsolute), () => [])
  return paths.length ? paths : fallback
}

export async function windowsTaskbarFolders(roaming: string): Promise<string[]> {
  const pinned = join(roaming, 'Microsoft/Internet Explorer/Quick Launch/User Pinned')
  const implicit = join(pinned, 'ImplicitAppShortcuts')
  const groups = await readdir(implicit, { withFileTypes: true }).catch(() => [])
  return [join(pinned, 'TaskBar'), ...groups.filter(entry => entry.isDirectory()).map(entry => join(implicit, entry.name))]
}

// Updating the .lnk through Chromium only invalidates the global icon cache. Explorer's live
// taskbar groups and folder views also need an update for the actual item whose icon changed.
const NOTIFY_SHORTCUTS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ForsionShortcutIcons {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  private static extern void SHChangeNotify(int eventId, uint flags, string path, IntPtr unused);
  public static void Refresh(string path) {
    const int SHCNE_UPDATEITEM = 0x00002000;
    const uint SHCNF_PATHW = 0x0005, SHCNF_FLUSH = 0x1000;
    SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH, path, IntPtr.Zero);
  }
}
'@
foreach ($link in (ConvertFrom-Json $env:FORSION_ICON_REFRESH_LINKS)) {
  [ForsionShortcutIcons]::Refresh($link)
}
`

async function refreshWindowsShortcuts(links: string[]): Promise<void> {
  await promisify(execFile)(windowsPowerShell(), [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(NOTIFY_SHORTCUTS, 'utf16le').toString('base64'),
  ], { windowsHide: true, timeout: 5000, env: { ...process.env, FORSION_ICON_REFRESH_LINKS: JSON.stringify(links) } })
}

const ICO = /^app-icon-[0-9a-f]{16}\.ico$/i
const LEGACY_APP_ID = 'com.forsion.tangu'
/** Keep recent pictures for shortcuts outside the scanned folders. Never evict a known reference. */
const KEPT_ICONS = 8
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export async function keepWindowsIcon(
  target: WindowsIconTarget, key: string | null, png: () => Buffer, size: number, refreshExisting = false,
): Promise<void> {
  const { shell, folders, exe, dir, appId, refreshShortcuts = refreshWindowsShortcuts } = target
  // Explorer caches icons by path: every picture gets its own file name.
  const file = key ? join(dir, `app-icon-${digest(key)}.ico`) : null
  if (file && !existsSync(file)) {
    await mkdir(dir, { recursive: true })
    // Whole or not at all: a truncated file under the final name would be handed to every shortcut from then on.
    await writeFile(`${file}.tmp`, icoFromPng(png(), size))
    await rename(`${file}.tmp`, file)
  }
  const refresh = new Set<string>()
  const referenced = new Set<string>()
  if (file) referenced.add(basename(file).toLowerCase())
  for (const folder of folders) for (const name of await readdir(folder).catch(() => [] as string[])) {
    if (!/\.lnk$/i.test(name)) continue
    const link = join(folder, name)
    let previous: string | undefined
    try {
      const now = shell.readShortcutLink(link)
      if (now.icon && isAbsolute(now.icon) && same(dirname(resolve(now.icon)), resolve(dir)) && ICO.test(basename(now.icon))) {
        previous = basename(now.icon).toLowerCase()
      }
      if (!same(now.target, exe)) continue
      const id = now.appUserModelId
      const legacyId = !!id && same(id, LEGACY_APP_ID)
      // Space and Unit shortcuts also launch this exe, with their own IDs and artwork.
      if (appId && id && !legacyId && !same(id, appId)) continue
      const ours = !!previous && (now.iconIndex ?? 0) === 0
      // Without a picture only our own icon is taken back: one the user set on a shortcut stays.
      const changeIcon = file ? !same(now.icon ?? '', file) || (now.iconIndex ?? 0) !== 0 : ours
      // NSIS can keep existing links on upgrade. Reconcile the former shared runtime ID,
      // including on taskbar links, while preserving per-window IDs and custom icons.
      const changeAppId = appId && legacyId && !same(appId, LEGACY_APP_ID)
      if (!changeIcon && !changeAppId) {
        // Existing links may already point to this ICO when upgrading or after an earlier notification failed.
        if (refreshExisting && file) refresh.add(link)
        continue
      }
      const written = shell.writeShortcutLink(link, 'update', {
        target: now.target,
        ...(changeIcon ? { icon: file ?? exe, iconIndex: 0 } : {}),
        ...(changeAppId ? { appUserModelId: appId } : {}),
      })
      if (written) {
        refresh.add(link)
        if (changeIcon) previous = undefined
      }
    } catch {
      // Leave unreadable or protected shortcuts alone.
    } finally {
      // A failed write or a skipped shortcut can still point to an old ICO.
      if (previous) referenced.add(previous)
    }
  }
  if (refresh.size) await refreshShortcuts([...refresh]).catch(error => {
    console.warn('[appearance] Windows shortcut icon refresh failed', error)
  })
  const old: { path: string; at: number }[] = []
  let inUse = 0
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!ICO.test(name)) continue
    if (referenced.has(name.toLowerCase())) { inUse++; continue }
    const path = join(dir, name)
    const at = await stat(path).then(s => s.mtimeMs, () => null)
    if (at === null) { inUse++; continue }
    old.push({ path, at })
  }
  old.sort((a, b) => b.at - a.at)
  for (const { path } of old.slice(Math.max(0, KEPT_ICONS - inUse))) await rm(path, { force: true })
}

/**
 * `ctx.clipboard` across the IPC boundary: types, channel names and input checks shared by the main process
 * (electron/clipboard/) and the renderer (amadeus/plugins/clipboardCtx.ts).
 */
export const CLIPBOARD_CHANNELS = {
  status: 'pluginClipboard:status',
  watch: 'pluginClipboard:watch',
  exclude: 'pluginClipboard:exclude',
  unwatch: 'pluginClipboard:unwatch',
  write: 'pluginClipboard:write',
  paste: 'pluginClipboard:paste',
  allowPaste: 'pluginClipboard:allowPaste',
  revoke: 'pluginClipboard:revoke',
  event: 'pluginClipboard:event',
} as const

/** Images above this are never handed over (PNG bytes). */
export const CLIPBOARD_MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const CLIPBOARD_MAX_TEXT_CHARS = 1_000_000
export const CLIPBOARD_MAX_FILES = 200

/** The app that was in front when the copy happened; null in an event = could not be told, or copied on another device. `id`: bundle id on macOS, executable name on Windows. */
export interface ClipboardSourceApp { id: string; name: string }

export type ClipboardEvent =
  | { type: 'text'; text: string; title?: string; app: ClipboardSourceApp | null; at: number }
  | { type: 'image'; png: Uint8Array; width: number; height: number; app: ClipboardSourceApp | null; at: number }
  | { type: 'files'; paths: string[]; app: ClipboardSourceApp | null; at: number }
  /** Something was copied and deliberately not read or not handed over. Carries no contents. `excluded` also covers a copy
   *  whose app could not be told while the list has anything on it. */
  | { type: 'skipped'; reason: 'concealed' | 'too-large' | 'excluded'; at: number }

export type ClipboardItem = { text: string } | { image: Uint8Array } | { files: string[] }

export interface ClipboardStatus {
  /** This computer can watch the clipboard (macOS and Windows desktop). */
  supported: boolean
  /** The user has allowed this plugin to listen. */
  granted: boolean
  /** macOS: whether Forsion may press ⌘V in other apps (Accessibility). Always true on Windows. */
  canPaste: boolean
}
/** `needs-permission`: not allowed yet and `ask` was not set. `denied`: the user just said no; asking again is fine. */
export type ClipboardWatchFailure = 'unsupported' | 'undeclared' | 'needs-permission' | 'denied'
export type ClipboardWatchReply = { ok: true } | { ok: false; reason: ClipboardWatchFailure }

export type ClipboardPasteFailure =
  | 'undeclared' | 'unsupported' | 'no-permission' | 'no-target' | 'no-field' | 'target-changed' | 'failed'
/** `copied`: the item is on the clipboard even though it was not pasted. */
export type ClipboardPasteReply = { ok: true; app?: string } | { ok: false; reason: ClipboardPasteFailure; copied: boolean }

const APP_ID_MAX = 256
/** App ids to leave out (compared case-insensitively). Anything that is not a list of strings → null = "don't know";
 *  so is a list with nothing but blanks in it, which is a damaged list and not an empty one. */
export function normalizeExcludedApps(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 500) return null
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string') return null
    const id = v.trim().toLowerCase().slice(0, APP_ID_MAX)
    if (id && !out.includes(id)) out.push(id)
  }
  if (raw.length && !out.length) return null
  return out
}

export function normalizeClipboardItem(raw: unknown, isAbsolute: (p: string) => boolean): ClipboardItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (typeof r.text === 'string') return r.text && r.text.length <= CLIPBOARD_MAX_TEXT_CHARS ? { text: r.text } : null
  if (r.image instanceof Uint8Array) return r.image.byteLength > 0 && r.image.byteLength <= CLIPBOARD_MAX_IMAGE_BYTES ? { image: r.image } : null
  if (Array.isArray(r.files)) {
    const files = r.files.filter((p): p is string => typeof p === 'string' && !p.includes('\0') && isAbsolute(p))
    return files.length && files.length === r.files.length && files.length <= CLIPBOARD_MAX_FILES ? { files } : null
  }
  return null
}

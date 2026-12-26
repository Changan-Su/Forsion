/** `ctx.handoff` across the IPC boundary (electron/pluginHandoff.ts ↔ frontend/src/amadeus/plugins/handoff.ts). */

/** Where one file comes from. The main process reads it itself: no path on this computer goes in or out. */
export type HandoffSource =
  /** A clip in a chat of the sender's own mode. The engine checks whose chat it is. */
  | { sessionId: string; video: string; clip: number }
  /** A file in the open library. */
  | { path: string }

export interface HandoffStart {
  /** Sender and receiver (plugin ids), and what the button is about (a chat id): only used to tell the user later that this one was cut short. */
  from: string
  to: string
  scope: string
  /** Engine plugins in the sender's own package, from the host's install list. */
  engines: string[]
  files: Array<{ source: HandoffSource; title: string }>
}

/**
 * gone: the file is no longer there · refused: not the sender's to give · changed: something was edited or moved while copying ·
 * full: no space left · no_library: no local library is open · library_changed: another library was opened ·
 * exists: that name is taken · unfinished: not every file was saved · stopped: the window or the plugin went away
 */
export type HandoffCode = 'gone' | 'refused' | 'changed' | 'full' | 'no_library' | 'library_changed' | 'exists' | 'unfinished' | 'busy' | 'stopped' | 'bad_request' | 'failed'
/** `files`: positions of the files it is about. */
export type HandoffReply<T = object> = ({ ok: true } & T) | { ok: false; code: HandoffCode; message: string; files?: number[] }
/** A handoff that ended with the app or its window. `left`: the folder (library path) where something that may not be ours was left. */
export interface HandoffInterrupted { to: string; titles: string[]; left: string | null }

export interface HandoffOps {
  start(id: string, request: HandoffStart): HandoffReply
  /** Make `<parent>/<name>`, or `<name> 2`, `<name> 3` … when it is taken. */
  folder(id: string, parent: string, name: string): HandoffReply<{ path: string; name: string }>
  /** Copy one file to `path` inside the new folder. */
  save(id: string, file: number, path: string): HandoffReply<{ path: string; bytes: number }>
  /** The last step: write the document that uses the files. Refused unless every file is there. */
  finish(id: string, name: string, text: string): HandoffReply<{ path: string }>
  /** Give up: what this handoff wrote is removed. After `finish` it does nothing. */
  stop(id: string, why?: 'library'): { left: string | null }
  /** Handoffs of this sender about `scope` that were cut short. Told once. */
  interrupted(from: string, scope: string): HandoffInterrupted | null
}
export type HandoffCall = <K extends keyof HandoffOps>(op: K, ...args: Parameters<HandoffOps[K]>) => Promise<ReturnType<HandoffOps[K]>>
/** Windows 拿去当设备名的几个词,带不带后缀都不行。 */
export const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i
/** 一句话变成三个系统都能用的文件名或文件夹名;什么都不剩 → ''。按整个字截,不留半个。 */
export function plainName(raw: string, max = 80): string {
  const s = raw.replace(/[\p{Cf}\p{Cs}]/gu, '').replace(/[\p{Cc}\\/:*?"<>|]+/gu, ' ').replace(/\s+/g, ' ').trim()
  const name = [...s].slice(0, max).join('').replace(/^[.\s]+|[.\s]+$/g, '')
  return DEVICE_NAME.test(name) ? `_${name}` : name
}
export const HANDOFF_MAX_FILES = 200

/** `ctx.files` across the IPC boundary (electron/pluginFiles.ts, amadeus/plugins/filesCtx.ts). */
export const PLUGIN_FILES_CHANNELS = { stat: 'pluginFiles:stat', thumbnail: 'pluginFiles:thumbnail', dragPrepare: 'pluginFiles:dragPrepare', dragBegin: 'pluginFiles:dragBegin' } as const
export const PLUGIN_FILES_MAX = 200
export const PLUGIN_DRAG_MAX_BYTES = 64 * 1024 * 1024

/** `missing`: nothing is there (deleted, moved, drive not connected). `unknown`: could not look (permissions, I/O error). */
export type HostFileInfo =
  | { path: string; state: 'ok'; kind: 'file' | 'folder'; size: number; mtime: number }
  | { path: string; state: 'missing' | 'unknown' }

export interface DragData { name: string; bytes: Uint8Array }
/** `icon: 'type'`: under the cursor, the file type's icon instead of a picture of the contents. */
export type DragRequest = { paths: string[]; icon?: 'type' } | { data: DragData[] }
/** `started`: how many items the drag carries. The system does not report whether they were dropped anywhere.
 *  `missing`: every requested path that is not in the drag.
 *  `released`: the user let go before the drag could begin, so nothing was dragged. Not an error, nothing to tell them. */
export interface DragReply { started: number; missing: string[]; released?: true }
/** A drag starts in two steps, because one that begins after the mouse button is up never ends on macOS: AppKit waits for a
 *  button release that has already happened. `ready` goes back to `dragBegin` once the page has seen the button still down;
 *  null = nothing to drag. */
export interface DragPrepared { ready: number | null; missing: string[] }

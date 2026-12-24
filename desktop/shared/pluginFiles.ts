/** `ctx.files` across the IPC boundary (electron/pluginFiles.ts, amadeus/plugins/filesCtx.ts). */
export const PLUGIN_FILES_CHANNELS = { stat: 'pluginFiles:stat', thumbnail: 'pluginFiles:thumbnail', drag: 'pluginFiles:drag' } as const
export const PLUGIN_FILES_MAX = 200
export const PLUGIN_DRAG_MAX_BYTES = 64 * 1024 * 1024

/** `missing`: nothing is there (deleted, moved, drive not connected). `unknown`: could not look (permissions, I/O error). */
export type HostFileInfo =
  | { path: string; state: 'ok'; kind: 'file' | 'folder'; size: number; mtime: number }
  | { path: string; state: 'missing' | 'unknown' }

export interface DragData { name: string; bytes: Uint8Array }
export type DragRequest = { paths: string[] } | { data: DragData[] }
/** `started`: how many items the drag carries. The system does not report whether they were dropped anywhere.
 *  `missing`: every requested path that is not in the drag. */
export interface DragReply { started: number; missing: string[] }

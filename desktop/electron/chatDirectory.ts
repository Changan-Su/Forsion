import { realpath, stat } from 'node:fs/promises'
import { sep } from 'node:path'

function localPath(value: string): boolean {
  if (typeof value !== 'string' || /[\x00-\x1f]/.test(value)) return false
  return process.platform === 'win32'
    ? /^[a-z]:[\\/]/i.test(value) && !/[<>:"|?*]/.test(value.slice(2))
    : /^\/(?![\\/])/.test(value)
}

// A chat link can point at a file with no extension or a directory with one.
// Only the latter may go to the system file manager, never an arbitrary file.
export async function openChatDirectory(value: string, open: (dir: string) => Promise<string>): Promise<'opened' | 'file' | 'unavailable'> {
  if (!localPath(value)) return 'unavailable'
  try {
    const path = await realpath(value)
    if (!localPath(path)) return 'unavailable'
    const entry = await stat(path)
    if (entry.isFile()) return 'file'
    if (!entry.isDirectory() || (process.platform === 'darwin' && /\.(app|workflow|prefPane|plugin|bundle)$/i.test(path))) return 'unavailable'
    const error = await open(path.endsWith(sep) ? path : path + sep)
    return error ? 'unavailable' : 'opened'
  } catch {
    return 'unavailable'
  }
}

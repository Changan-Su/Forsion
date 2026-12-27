import { createRequire } from 'node:module'
import { closeSync, constants, fstatSync, lstatSync, openSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// Node does not expose renameat or directory sharing flags. Use the native
// bridge shipped with the bundled engine, never a downloaded engine overlay.
export type Library = { func(signature: string): (...args: unknown[]) => number | bigint }
export function systemLibrary(windows = 'kernel32.dll'): Library {
  const load = createRequire(import.meta.url)
  const app = process.versions.electron ? (load('electron') as typeof import('electron')).app : undefined
  const root = !app ? '../../tangu-agent' : app.isPackaged
    ? join(process.resourcesPath, 'tangu-server')
    : join(app.getAppPath(), '..', 'tangu-agent')
  const bridge = load(join(root, 'node_modules', 'koffi')) as { load(name: string | null): Library }
  return bridge.load(process.platform === 'win32' ? windows : null)
}

// A check followed by fs.rename can overwrite a directory created in between.
// Pin the destination parent and fail atomically if the final name is occupied.
export function publishNewDirectory(stage: string, dest: string, valid: () => boolean): boolean {
  const lib = systemLibrary()
  const root = dirname(dest)
  const home = dirname(stage)
  if (process.platform === 'win32') {
    const open = lib.func('intptr_t __stdcall CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')
    const close = lib.func('int __stdcall CloseHandle(intptr_t)')
    const move = lib.func('int __stdcall MoveFileW(const char16_t *, const char16_t *)')
    const handles: Array<number | bigint> = []
    try {
      for (const dir of [home, root]) {
        // Deny FILE_SHARE_DELETE and open the directory itself, including reparse points.
        const handle = open(dir, 0x80, 3, null, 3, 0x02200000, null)
        if (Number(handle) === -1) return false
        handles.push(handle)
        if (!lstatSync(dir).isDirectory()) return false
      }
      return valid() && move(stage, dest) !== 0
    } finally { for (const handle of handles.reverse()) close(handle) }
  }
  const mac = process.platform === 'darwin'
  const move = lib.func('int ' + (mac ? 'renameatx_np' : 'renameat2') + '(int, const char *, int, const char *, unsigned int)')
  const flags = constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY
  const opened: number[] = []
  try {
    for (const dir of [home, root]) {
      const fd = openSync(dir, flags)
      opened.push(fd)
      const entry = lstatSync(dir, { bigint: true })
      const actual = fstatSync(fd, { bigint: true })
      if (!entry.isDirectory() || entry.ino !== actual.ino || entry.dev !== actual.dev) return false
    }
    // Darwin RENAME_EXCL, Linux RENAME_NOREPLACE.
    return valid() && move(opened[0], basename(stage), opened[1], basename(dest), mac ? 4 : 1) === 0
  } finally { for (const fd of opened) closeSync(fd) }
}

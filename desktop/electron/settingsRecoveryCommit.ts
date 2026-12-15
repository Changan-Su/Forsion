import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, renameSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'

// Node does not expose renameat or directory sharing flags. Use the native
// bridge shipped with the bundled engine, never a downloaded engine overlay.
type Library = { func(signature: string): (...args: unknown[]) => number | bigint }
function systemLibrary(): Library {
  const load = createRequire(import.meta.url)
  const app = process.versions.electron ? (load('electron') as typeof import('electron')).app : undefined
  const root = !app ? '../../tangu-agent' : app.isPackaged
    ? join(process.resourcesPath, 'tangu-server')
    : join(app.getAppPath(), '..', 'tangu-agent')
  const bridge = load(join(root, 'node_modules', 'koffi')) as { load(name: string | null): Library }
  return bridge.load(process.platform === 'win32' ? 'kernel32.dll' : null)
}

type Verify = (directoryFd?: number) => void
const changed = () => Error('settings_changed')

function sameTemporary(name: string, opened: BigIntStats): boolean {
  const now = lstatSync(name, { bigint: true, throwIfNoEntry: false })
  return opened.ino !== 0n && !!now?.isFile() && now.nlink === 1n && opened.dev === now.dev && opened.ino === now.ino
}

function writeAt(lib: Library, file: string, text: string, verify: Verify): void {
  const create = lib.func('int openat(int, const char *, int, ...)')
  const replace = lib.func('int renameat(int, const char *, int, const char *)')
  const remove = lib.func('int unlinkat(int, const char *, int)')
  const dir = openSync(dirname(file), constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY)
  try {
    verify(dir)
    const name = basename(file)
    const tmp = name + '.tmp-' + randomUUID()
    const flags = constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY
    const fd = Number(create(dir, tmp, flags, 'int', 0o600))
    if (fd < 0) throw changed()
    let published = false
    try {
      verify(dir)
      const opened = fstatSync(fd, { bigint: true })
      if (!sameTemporary(join(dirname(file), tmp), opened)) throw changed()
      writeFileSync(fd, text)
      fsyncSync(fd)
      // Even a swap inside the syscall cannot redirect either name. A
      // post-check also prevents reporting success on a detached partition.
      if (!sameTemporary(join(dirname(file), tmp), opened)) throw changed()
      verify(dir)
      if (replace(dir, tmp, dir, name) !== 0) throw changed()
      published = true
      verify(dir)
    } finally {
      closeSync(fd)
      if (!published) remove(dir, tmp, 0)
    }
  } finally { closeSync(dir) }
}

function writeOnWindows(lib: Library, chain: string[], file: string, text: string, verify: Verify): void {
  const open = lib.func('intptr_t __stdcall CreateFileW(const char16_t *, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')
  const close = lib.func('int __stdcall CloseHandle(intptr_t)')
  const handles: Array<number | bigint> = []
  const tmp = file + '.tmp-' + randomUUID()
  try {
    // OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT. Omit
    // FILE_SHARE_DELETE on each component through the atomic replacement.
    for (const directory of chain) {
      const handle = open(directory, 0x80, 3, null, 3, 0x02200000, null)
      if (Number(handle) === -1) throw changed()
      handles.push(handle)
    }
    verify()
    const fd = openSync(tmp, 'wx', 0o600)
    let opened: BigIntStats | undefined
    let published = false
    try {
      try {
        opened = fstatSync(fd, { bigint: true })
        verify()
        if (!sameTemporary(tmp, opened)) throw changed()
        writeFileSync(fd, text)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      if (!sameTemporary(tmp, opened)) throw changed()
      verify()
      renameSync(tmp, file)
      published = true
      verify()
    } finally { if (!published && opened && sameTemporary(tmp, opened)) unlinkSync(tmp) }
  } finally { for (const handle of handles.reverse()) close(handle) }
}

export function commitSettingsRecovery(base: string, parts: string[], text: string, verify: Verify): void {
  try {
    const lib = systemLibrary()
    const file = join(base, ...parts)
    if (process.platform === 'win32') {
      const chain = parts.map((_, i) => join(base, ...parts.slice(0, i)))
      writeOnWindows(lib, chain, file, text, verify)
    } else writeAt(lib, file, text, verify)
  } catch (error) {
    if ((error as Error).message === 'account_changed') throw error
    throw changed()
  }
}

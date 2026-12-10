/**
 * A public Unit's visitor engine runs plugin scripts as a separate system user when script isolation is on. That user
 * has to pass through every folder above its account folder. The Unit itself creates `<data>/plugins` and
 * `<data>/plugins/<engine>` as 0700, so it lets others pass through exactly those two (search only: they cannot be listed).
 * Passing through makes anything directly inside them reachable by name, so everything there is closed to others
 * (other plugins' data, a single-user engine's leftovers); the engine reopens its own folder for passing through when it
 * starts and closes what is inside it. The data folder and its parents belong to the deployment: when others cannot pass
 * one of them, the Unit says which. Changes go through handles opened without following links. Not on Windows.
 */
import { constants, type Stats } from 'node:fs'
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const NOFOLLOW = constants.O_NOFOLLOW ?? 0, DIRECTORY = constants.O_DIRECTORY ?? 0, NONBLOCK = constants.O_NONBLOCK ?? 0

async function withHandle(path: string, folder: boolean, fn: (handle: FileHandle, st: Stats) => Promise<void>): Promise<void> {
  let handle: FileHandle
  try { handle = await open(path, constants.O_RDONLY | NOFOLLOW | NONBLOCK | (folder ? DIRECTORY : 0)) }
  catch (error: any) { if (error?.code === 'ELOOP' || error?.code === 'ENOTDIR') throw new Error(`${path} is not a ${folder ? 'folder' : 'file'}`); throw error }
  try { await fn(handle, await handle.stat()) } finally { await handle.close() }
}

export async function openEnginePathToScripts(dataDir: string, engineId: string, warn: (message: string) => void): Promise<void> {
  if (process.platform === 'win32') return
  const root = resolve(dataDir), plugins = join(root, 'plugins'), engine = join(plugins, engineId), me = process.getuid?.()
  for (const dir of [plugins, engine]) {
    await withHandle(dir, true, async (handle, st) => {
      if (!st.isDirectory()) throw new Error(`${dir} is not a folder`)
      if (me !== undefined && st.uid !== me) throw new Error(`${dir} does not belong to the Unit`)
      if (!(st.mode & 0o001)) await handle.chmod((st.mode & 0o7777) | 0o001)
    })
  }
  for (const [dir, keep] of [[plugins, engineId], [engine, null]] as const) {
    for (const name of await readdir(dir)) {
      if (name === keep) continue
      const path = join(dir, name), seen = await lstat(path)
      if (seen.isSymbolicLink() || !(seen.isFile() || seen.isDirectory()) || !(seen.mode & 0o007)) continue
      await withHandle(path, seen.isDirectory(), async (handle, st) => {
        if (st.ino !== seen.ino || st.dev !== seen.dev) throw new Error(`${path} changed while it was being closed`)
        await handle.chmod((st.mode & 0o7777) & ~0o007)
      })
    }
  }
  for (let dir = root; ; dir = dirname(dir)) {
    const st = await lstat(dir).catch(() => null)
    if (st && !(st.mode & 0o001)) warn(`[unit] Plugin scripts run as a separate user and cannot pass through ${dir}; allow others to pass through it (o+x) or scripts will fail`)
    if (dirname(dir) === dir) break
  }
}

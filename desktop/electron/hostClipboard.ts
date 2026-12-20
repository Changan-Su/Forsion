import { constants, promises as fs } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'

type Stamp = { path: string; stamp: string; folder: boolean }
export type HostTransfer = { source: Stamp; dest: Stamp; mode: 'copy' | 'cut' }
const within = (base: string, path: string) => {
  const rel = relative(base, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

/** Bind the clipboard to the actual item rather than a name. A directory destination may
 * gain children during a batch, so compare its identity separately from its content stamp. */
export async function inspectHostEntry(path: string, vault: string | null, destination = false): Promise<Stamp> {
  if (!isAbsolute(path) || (!destination && dirname(path) === path)) throw Error('Invalid path')
  const real = await fs.realpath(path)
  if (vault) {
    const root = await fs.realpath(vault)
    if (within(root, real) || (!destination && within(real, root))) throw Error('Use the vault menu')
  }
  const st = await fs.lstat(path, { bigint: true })
  if (!st.isDirectory() && !st.isFile() || destination && !st.isDirectory()) throw Error('Unsupported entry')
  const stamp = [real, st.dev, st.ino, st.birthtimeNs, ...(destination ? [] : [st.mtimeNs, st.size])].join('|')
  return { path, stamp, folder: st.isDirectory() }
}

export async function transferHostEntry({ source, dest, mode }: HostTransfer, getRoot: () => string | null) {
  if (mode !== 'cut' && mode !== 'copy') throw Error('Invalid operation')
  const verify = async () => {
    const root = getRoot()
    const item = await inspectHostEntry(source.path, root)
    const dir = await inspectHostEntry(dest.path, root, true)
    if (item.stamp !== source.stamp || item.folder !== source.folder || dir.stamp !== dest.stamp || getRoot() !== root) throw Error('Entry changed')
  }
  await verify()
  const path = source.path
  const folder = await fs.realpath(dest.path)
  const original = await fs.realpath(path)
  if (within(original, folder) || mode === 'cut' && dirname(original) === folder) throw Error('Invalid destination')
  const ext = source.folder ? '' : extname(path)
  const stem = basename(path, ext)
  // Claim the destination exclusively. A failed cleanup never schedules a second copy.
  for (let n = 1; n <= 9999; n++) {
    const target = join(folder, stem + (n === 1 ? '' : ' (' + n + ')') + ext)
    await verify()
    try {
      if (source.folder) await fs.mkdir(target)
      else if (mode === 'cut') await fs.link(path, target)
      else await fs.copyFile(path, target, constants.COPYFILE_EXCL)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    if (source.folder) {
      if (mode === 'cut') {
        // Only an atomic same-volume move. Never delete a tree after copying it.
        const reserved = await fs.lstat(target, { bigint: true })
        const ownsTarget = async () => {
          const current = await fs.lstat(target, { bigint: true })
          return reserved.isDirectory() && current.dev === reserved.dev && current.ino === reserved.ino &&
            current.birthtimeNs === reserved.birthtimeNs && current.ctimeNs === reserved.ctimeNs
        }
        try {
          await verify()
          if (!await ownsTarget()) throw Error('Destination changed')
          await fs.rename(path, target)
        } catch (error) {
          if (await ownsTarget().catch(() => false)) await fs.rmdir(target).catch(() => {})
          throw error
        }
      } else {
        try {
          for (const name of await fs.readdir(path)) {
            await fs.cp(join(path, name), join(target, name), {
              recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true,
            })
          }
        } catch { return { target, warning: 'partial' as const } }
      }
    } else if (mode === 'cut') {
      try {
        await verify()
        const [a, b] = await Promise.all([fs.lstat(path, { bigint: true }), fs.lstat(target, { bigint: true })])
        if (a.dev !== b.dev || a.ino !== b.ino) throw Error('Entry changed')
        await fs.unlink(path)
      } catch { return { target, warning: 'retained' as const } }
    }
    return { target }
  }
  throw Error('Name conflict')
}

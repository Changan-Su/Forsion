/**
 * A public Unit's visitor engine runs plugin scripts as a separate system user when script isolation is on. That user
 * has to pass through every folder above its account folder. The Unit itself creates `<data>/plugins` and
 * `<data>/plugins/<engine>` as 0700, so it lets others pass through exactly those two (search only: nothing in them can be
 * listed, and their other entries keep their own modes). The engine closes its own folder below (it can be passed, not
 * listed) and each account folder. The data folder and its parents belong to the deployment: when others cannot pass one
 * of them, the Unit says which, and the scripts would fail until it is fixed. Not on Windows.
 */
import { chmod, lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export async function openEnginePathToScripts(dataDir: string, engineId: string, warn: (message: string) => void): Promise<void> {
  if (process.platform === 'win32') return
  const root = resolve(dataDir)
  for (const dir of [join(root, 'plugins'), join(root, 'plugins', engineId)]) {
    const st = await lstat(dir)
    if (!st.isDirectory()) throw new Error(`${dir} is not a folder`)
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${dir} does not belong to the Unit`)
    if (!(st.mode & 0o001)) await chmod(dir, (st.mode & 0o7777) | 0o001)
  }
  for (let dir = root; ; dir = dirname(dir)) {
    const st = await lstat(dir).catch(() => null)
    if (st && !(st.mode & 0o001)) warn(`[unit] Plugin scripts run as a separate user and cannot pass through ${dir}; allow others to pass through it (o+x) or scripts will fail`)
    if (dirname(dir) === dir) break
  }
}

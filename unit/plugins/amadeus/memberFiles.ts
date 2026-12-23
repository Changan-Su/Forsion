import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LocalVault } from '../../localVault'
import { WORK_READ, WORK_WRITE } from '../../../desktop/shared/memberData'
import { UNIT_ACCOUNT_DATA_LIMIT_BYTES } from '../../../desktop/shared/unitPreferences'

// The Unit serializes member requests and exclusively owns this vault. Never accept a
// browser-provided vault root or resolve a link outside the approved work directory.
export async function memberFile(vault: LocalVault, channel: string, args: unknown[], guard: () => Promise<void>) {
  const [plugin, , path, text, base] = args
  const root = vault.root()
  if (!root || typeof plugin !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(plugin) ||
      typeof path !== 'string' || !path.startsWith('Plugins/' + plugin + '/') || path.length > 1024 ||
      !/\.(md|json|txt)$/i.test(path) || /[\\:\x00-\x1f\x7f]/.test(path)) throw Error('Invalid work file')
  const parts = path.split('/')
  if (parts.some(p => !p || p.trim() !== p || p.endsWith('.') || p.toLowerCase() === '.forsion'))
    throw Error('Invalid work file path')
  let file = root
  let exists = true
  for (const [i, part] of parts.entries()) {
    file = join(file, part)
    const stat = await lstat(file).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (!stat) { exists = false; break }
    if (i < parts.length - 1 ? !stat.isDirectory() :
        !stat.isFile() || stat.nlink !== 1 || stat.size > UNIT_ACCOUNT_DATA_LIMIT_BYTES) throw Error('Unsafe work file')
  }
  const json = path.toLowerCase().endsWith('.json')
  const readExisting = async () => {
    const current = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file))
    if (json) JSON.parse(current)
    return current
  }
  if (channel === WORK_READ) {
    await guard()
    if (!exists) return null
    return readExisting()
  }
  if (channel !== WORK_WRITE || typeof text !== 'string' || Buffer.byteLength(text) > UNIT_ACCOUNT_DATA_LIMIT_BYTES ||
      !(base === null || typeof base === 'string')) throw Error('Invalid work file write')
  if (json) {
    JSON.parse(text)
    if (exists && base !== null) await readExisting()
  }
  // Missing baselines authorize exclusive creation only. The existing vault writer
  // rechecks the baseline and the member's permission under its path lock.
  const result = await vault.guardedTextWrite([path, text, { expectedRoot: root,
    ...(base === null ? { create: true } : { base }) }], guard) as { ok: boolean; current?: string | null }
  if (result.ok) return true
  if (base === null && typeof result.current === 'string') return false
  throw Error('Work file changed before save')
}

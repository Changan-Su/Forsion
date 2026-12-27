import { syncMemberEntry } from './memberDurability'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDb } from '../desktop/shared/amadeus/db/schema'
import { UNIT_ACCOUNT_DATA_LIMIT_BYTES } from '../desktop/shared/unitPreferences'
import { CALENDAR_READ, CALENDAR_WRITE } from '../desktop/shared/memberData'

const fingerprint = (bytes: string) => createHash('sha256').update(bytes).digest('hex')

// One host-owned personal calendar per member. It is outside the notes tree.
// The caller holds the member queue and the grant lock through the final rename.
export async function memberCalendar(dir: string, channel: string, args: unknown[], guard: () => Promise<void>, dataDir = dir) {
  const file = join(dir, 'CALENDAR.db')
  let current: string | null = null
  const stat = await lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (stat) {
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > UNIT_ACCOUNT_DATA_LIMIT_BYTES) throw Error('Unsafe calendar')
    current = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file))
    if (!parseDb(current).ok) throw Error('Unreadable calendar')
  }
  const version = current === null ? '' : fingerprint(current)
  if (channel === CALENDAR_READ) {
    await guard()
    return current === null ? { status: 'empty' } : { status: 'ok', data: JSON.parse(current), version }
  }
  if (channel !== CALENDAR_WRITE || typeof args[3] !== 'string') throw Error('Invalid calendar request')
  if (args[3] !== version) return { ok: false }
  const text = JSON.stringify(args[2])
  if (!text || Buffer.byteLength(text) > UNIT_ACCOUNT_DATA_LIMIT_BYTES || !parseDb(text).ok) throw Error('Invalid calendar')
  const temp = file + '.' + randomUUID()
  try {
    await writeFile(temp, text, { flag: 'wx', mode: 0o600, flush: true })
    await guard()
    await rename(temp, file)
    await syncMemberEntry(file, dataDir)
    return { ok: true, version: fingerprint(text) }
  } finally { await rm(temp, { force: true }) }
}

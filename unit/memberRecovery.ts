import { syncMemberEntry } from './memberDurability'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { WORK_READ, WORK_WRITE } from '../desktop/shared/memberData'
import { UNIT_ACCOUNT_DATA_LIMIT_BYTES } from '../desktop/shared/unitPreferences'

type Intent = { id: string; file: string; text: string; base: string | null }
type Receipt = { id: string; hash: string; ok: boolean }
type Journal = { pending?: Intent; receipts: Receipt[] }
type Invoke = (channel: string, args: unknown[], guard: () => Promise<void>) => Promise<unknown>
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
const hash = (intent: Intent) => createHash('sha256').update(JSON.stringify([intent.id, intent.file, intent.text, intent.base])).digest('hex')
const valid = (i: Intent) => i && uuid(i.id) && typeof i.file === 'string' && typeof i.text === 'string' &&
  Buffer.byteLength(i.text) <= UNIT_ACCOUNT_DATA_LIMIT_BYTES && (i.base === null || typeof i.base === 'string')

// Called inside both the plugin generation lock and the member queue. Only the
// submitted file has a known intent. Never guess the next file or undo an earlier one.
export async function recoverableMemberFile(dir: string, channel: string, args: unknown[], guard: () => Promise<void>, invoke: Invoke, active: () => void, dataDir = dir) {
  const [plugin, generation, file, text, base, id] = args
  if (typeof plugin !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(plugin) || !Number.isSafeInteger(generation)) throw Error('Invalid work file scope')
  const path = join(dir, 'work-' + plugin + '.' + generation + '.json')
  const checksum = (record: Journal) => createHash('sha256').update(JSON.stringify([basename(dir), plugin, generation, record])).digest('hex')
  let state: Journal = { receipts: [] }
  const stat = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (stat) {
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Unsafe work journal')
    const stored = JSON.parse(await readFile(path, 'utf8'))
    if (!stored || stored.checksum !== checksum(stored.record)) throw Error('Work journal checksum mismatch')
    state = stored.record
    if (!Array.isArray(state.receipts) || state.receipts.length > 64 ||
        state.receipts.some(r => !r || !uuid(r.id) || typeof r.ok !== 'boolean' || !/^[a-f0-9]{64}$/.test(r.hash)) ||
        ('pending' in state && !valid(state.pending!))) throw Error('Invalid work journal')
  }
  const persist = async (next: Journal) => {
    const temp = path + '.' + randomUUID()
    try {
      await writeFile(temp, JSON.stringify({ record: next, checksum: checksum(next) }), { flag: 'wx', mode: 0o600, flush: true })
      await rename(temp, path)
      await syncMemberEntry(path, dataDir)
      state = next
    } finally { await rm(temp, { force: true }) }
  }
  const pending = state.pending
  if (channel === WORK_READ && file === null) return pending?.id ?? null
  if (channel === WORK_READ || (id === undefined && file !== null)) {
    if (pending) throw Error('Work file needs recovery')
    return invoke(channel, args, guard)
  }
  const resume = file === null
  const request = resume ? text : id
  if (!uuid(request)) throw Error('Invalid work request')
  const intent = resume ? pending : { file, text, base, id: request } as Intent
  const previous = state.receipts.find(item => item.id === request)
  if (previous) {
    if (!resume && (!intent || hash(intent) !== previous.hash)) throw Error('Different work request')
    return previous.ok
  }
  if (!intent || !valid(intent) || intent.id !== request ||
      (pending && (pending.id !== request || hash(pending) !== hash(intent)))) throw Error('Unknown or blocked work request')
  const finish = async (ok: boolean) => {
    // Flush here even when the installed runtime predates durable receipts.
    if (ok) await syncMemberEntry(join(dir, 'notes', intent.file), dataDir, true)
    await persist({ receipts: [{ id: request, hash: hash(intent), ok }, ...state.receipts].slice(0, 64) })
    return ok
  }
  if (pending || intent.base === null) {
    // A legacy runtime can call the guard before discovering a collision. Check
    // here, under the member queue, before persisting any exclusive create.
    // Leave the single-use commit ticket for the write or confirmation.
    const current = await invoke(WORK_READ, [plugin, generation, intent.file], async () => active())
    if (!pending && current !== null) {
      if (typeof current !== 'string') throw Error('Invalid work file response')
      await guard()
      return finish(false)
    }
    if (pending && current === intent.text) {
      await guard()
      return finish(true)
    }
    // A different existing file is not a name collision that the plugin can retry.
    if (intent.base === null && current !== null) throw Error('Work file changed during recovery')
  }
  const ok = await invoke(WORK_WRITE, [plugin, generation, intent.file, intent.text, intent.base], async () => {
    await guard()
    if (!pending) {
      await persist({ pending: intent, receipts: state.receipts })
      try { active() } catch (e) {
        await persist({ receipts: state.receipts })
        throw e
      }
    }
  })
  if (typeof ok !== 'boolean') throw Error('Unconfirmed work file write')
  return finish(ok)
}

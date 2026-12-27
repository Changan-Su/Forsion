import { memberCore } from '../desktop/shared/memberCores'
import { memberCalendar } from './memberCalendar'
import { syncMemberEntry } from './memberDurability'
import { recoverableMemberFile } from './memberRecovery'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { IPC } from '../desktop/shared/amadeus/ipc'
import { memberDataAccess, CALENDAR_READ, CALENDAR_WRITE, WORK_READ, WORK_WRITE } from '../desktop/shared/memberData'
import { UNIT_ACCOUNT_DATA_LIMIT_BYTES, pickUnitPreferences } from '../desktop/shared/unitPreferences'
import type { LocalRuntime } from './runtimeTypes'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Spaces = { memberUi?: Array<{ plugin: string; generation: number; version?: string; webDigest?: string; profile?: { spaces?: string[]; workFolder: boolean } }>; spaces: Array<{ plugin: string; id: string }> }
type Check = (ticket: string, user: string, requested: undefined, signal: AbortSignal, mode: 'read' | 'write') => Promise<Spaces | null>
type Input = { ticket: string; user: string; commit?: string; channel: string; args: unknown[]; revision?: string }
const error = (status: number) => ({ status, body: { error: 'Member data unavailable' } })
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

async function assertLocal(path: string) {
  try {
    if ((await lstat(path)).isSymbolicLink()) throw Error('Unexpected member storage link')
  } catch (e: any) { if (e.code !== 'ENOENT') throw e }
}

// The Unit owns its data directory exclusively. Serialize each member's complete read/modify/commit cycle.
export function memberData(dataDir: string, unit: string, check: Check, notes: () => LocalRuntime | undefined, lifetime?: AbortSignal, market?: ReturnType<typeof import('./memberMarket').memberMarket>, ui?: ReturnType<typeof import('./memberUi').memberUi>) {
  const queue = new Map<string, Promise<unknown>>()
  const processData = async (input: Input, signal: AbortSignal) => {
    if (lifetime) signal = AbortSignal.any([signal, lifetime])
    const { channel, args, ticket, user, commit } = input
    const mode = memberDataAccess(channel)
    if (!mode || !Array.isArray(args) || (mode === 'write' && typeof commit !== 'string')) return error(400)
    if (['market.plan', 'market.change', 'market.operation'].includes(channel)) {
      if (!ui) return error(403)
      return ui.handle(channel, args, user, ticket, commit, signal).catch(() => error(503))
    }
    if (channel === 'market.releases' || channel === 'market.apply') {
      if (!market) return error(403)
      try { return { status: 200, body: { result: await market(channel, args, user, ticket, commit, signal) } } }
      catch { return error(403) }
    }
    const plugin = channel === IPC.pluginDataRead || channel === IPC.pluginDataWrite
    const work = channel === WORK_READ || channel === WORK_WRITE
    const calendar = channel === CALENDAR_READ || channel === CALENDAR_WRITE
    if ((work || calendar) && (!ui || typeof args[0] !== 'string' || !ui.owns(args[0]))) return error(403)
    const prefs = channel === 'preferences.get' || channel === 'preferences.patch'
    const allowed = async (proof: string) => {
      const catalog = await check(proof, user, undefined, signal, mode)
      if (!catalog) return false
      if (prefs) return catalog.spaces.length > 0 || !!catalog.memberUi?.length
      const entry = catalog.memberUi?.find(row => row.plugin === args[0])
      if (work || calendar) return !!entry && entry.generation === args[1] &&
        (calendar ? memberCore(entry)?.capabilities.includes('calendar') === true : entry.profile?.workFolder === true) &&
        catalog.spaces.some(row => row.plugin === 'amadeus' && row.id === 'amadeus')
      if (plugin && entry) return entry.generation === args[channel === IPC.pluginDataWrite ? 2 : 1]
      return catalog.spaces.some(row => plugin ? row.plugin === args[0] : row.plugin === 'amadeus' && row.id === 'amadeus')
    }
    const key = digest(['member', unit, user])
    const dir = join(dataDir, 'accounts', 'members', key)
    const job = (queue.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
      if (!await allowed(ticket)) return error(403)
      signal.throwIfAborted()
      await assertLocal(join(dataDir, 'accounts'))
      await assertLocal(join(dataDir, 'accounts', 'members'))
      await assertLocal(dir)
      if (!plugin && !prefs) {
        await assertLocal(join(dir, 'notes'))
        await assertLocal(join(dir, 'state'))
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const runtime = notes()
        if (!runtime?.memberNotes || (work && !runtime.memberWorkFiles)) return error(503)
        const active = () => {
          signal.throwIfAborted()
          if (runtime !== notes()) throw Error('Runtime changed')
        }
        const guard = async () => {
          if (mode === 'write' && !await allowed(commit!)) throw Error('Permission changed')
          active()
        }
        if (calendar) return { status: 200, body: { result: await memberCalendar(dir, channel, args, guard, dataDir) } }
        const result = work
          ? await recoverableMemberFile(dir, channel, args, guard, (ch, a, check) => runtime.memberNotes!(dir, ch, a, check), active, dataDir)
          : await runtime.memberNotes(dir, channel, args, guard)
        return { status: 200, body: { result } }
      }
      const file = join(dir, prefs ? 'preferences.json' : digest(args[0]) + '.json')
      await assertLocal(file)
      let exists = false
      let previous: unknown = prefs ? {} : null
      try {
        previous = JSON.parse(await readFile(file, 'utf8'))
        exists = true
        if (prefs ? !object(previous) : typeof previous !== 'string') return error(503)
      } catch (e: any) { if (e.code !== 'ENOENT') throw e }
      if (plugin && exists) JSON.parse(previous as string)
      const revision = digest([exists, previous])
      if (prefs) previous = pickUnitPreferences(previous as Record<string, unknown>)
      if (mode === 'read') return { status: 200, body: { result: previous, revision, exists } }
      if (input.revision !== revision) return error(409)
      if (prefs ? !object(args[0]) : typeof args[1] !== 'string') return error(400)
      if (plugin) {
        try { JSON.parse(args[1] as string) } catch { return error(400) }
      }
      const result = prefs ? { ...previous as object, ...pickUnitPreferences(args[0] as Record<string, unknown>) } : args[1]
      const bytes = JSON.stringify(result)
      if (Buffer.byteLength(bytes) > UNIT_ACCOUNT_DATA_LIMIT_BYTES) return error(413)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const temp = file + '.' + randomUUID()
      try {
        await writeFile(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
        if (!await allowed(commit!)) return error(403)
        signal.throwIfAborted()
        await rename(temp, file)
        // The new revision is already authoritative, including for the next queued write.
        await syncMemberEntry(file, dataDir).catch(() => console.warn('[unit] Member data replaced but directory sync failed'))
      } finally { await rm(temp, { force: true }) }
      return { status: 200, body: { result, revision: digest([true, result]) } }
    })
    queue.set(key, job)
    try { return await job } finally { if (queue.get(key) === job) queue.delete(key) }
  }
  return async (input: Input, signal: AbortSignal) => {
    const run = () => processData(input, signal)
    return ui && Array.isArray(input.args) ? ui.guard(input.channel, input.args, run).catch(() => error(503)) : run()
  }
}

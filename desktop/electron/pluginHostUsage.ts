import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { IPC } from '../shared/amadeus/ipc'
import { grantWrites, hostOperations, type HostUsageRow, type HostUsageSummary, type UsageCaller } from '../shared/pluginHostChannels'

const LIMIT = 500
const shortId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(v)
const keyOf = (r: HostUsageRow) => JSON.stringify([r.channel, r.operation, r.caller.kind, r.caller.kind === 'unknown' ? null : r.caller.id, r.claimedId])
const exact = (obj: object, keys: string) => !!obj && Object.keys(obj).sort().join(',') === keys
const valid = (r: HostUsageRow) =>
  exact(r, 'caller,channel,claimedId,count,firstAt,lastAt,operation') &&
  hostOperations.get(r.channel)?.includes(r.operation) &&
  (r.claimedId === null || shortId(r.claimedId)) &&
  (r.caller.kind === 'unknown' ? exact(r.caller, 'kind') :
    (r.caller.kind === 'inferred' || r.caller.kind === 'signed') && shortId(r.caller.id) && exact(r.caller, 'id,kind')) &&
  [r.count, r.firstAt, r.lastAt].every(Number.isSafeInteger) && r.count > 0 && r.firstAt >= 0 && r.lastAt >= r.firstAt

// Never persist raw IPC arguments. In particular, a peek's target is not its caller.
function classify(channel: string, args: unknown[], caller: UsageCaller) {
  const operations = hostOperations.get(channel)
  if (!operations) return
  let operation = operations[0]
  let claim: unknown = args[0]
  if (channel === IPC.pluginStorage) {
    const req = args[0] as { id?: unknown; op?: string } | null
    if (req && Object.hasOwn(req, 'addon')) return
    operation = req?.op && operations.includes(req.op) ? req.op : 'unknown'
    claim = req?.id
  } else if (channel === IPC.pluginDataPeek) claim = args[1]
  else if (channel !== IPC.pluginDataRead && channel !== IPC.pluginDataWrite) {
    const index = Object.values(grantWrites).find(entry => entry.channel === channel)?.claimedIndex
    claim = index == null ? null : args[index]
  }
  if ((channel === IPC.pluginStorage || channel === IPC.pluginDataRead || channel === IPC.pluginDataWrite) &&
      caller.kind !== 'unknown' && caller.id === claim) return
  return { channel, operation, caller, claimedId: shortId(claim) ? claim : null }
}

function read(file: string): string | null {
  try {
    if (!lstatSync(file).isFile()) throw new Error('invalid usage file')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  return readFileSync(file, 'utf8')
}

/** Record per instance in Electron userData. Several instances may share a Forsion home. */
export function createHostUsage(userData: string, changed: (rows: HostUsageSummary) => void = () => {}) {
  const file = join(userData, 'plugin-host-usage.v1.json')
  let previous: string | null | undefined
  let rows = new Map<string, HostUsageRow>()
  let incomplete = false
  try {
    const raw = read(file)
    if (raw !== null) {
      const saved = JSON.parse(raw)
      if (!exact(saved, 'incomplete,rows,v') || saved.v !== 1 || typeof saved.incomplete !== 'boolean' ||
          !Array.isArray(saved.rows) || saved.rows.length > LIMIT || !saved.rows.every(valid)) throw new Error()
      const loaded = new Map<string, HostUsageRow>(saved.rows.map((row: HostUsageRow) => [keyOf(row), row]))
      if (loaded.size !== saved.rows.length) throw new Error()
      rows = loaded
      incomplete = saved.incomplete
    }
    previous = raw
  } catch { /* History unknown. Keep this run in memory only. */ }

  const snapshot = () => ({ v: 1, incomplete, rows: [...rows.values()] })
  const summary = (): HostUsageSummary => {
    const totals = new Map<string, HostUsageSummary[number]>()
    for (const { caller, operation, count } of rows.values()) {
      const k = JSON.stringify([caller, operation])
      const prior = totals.get(k)
      if (prior) prior.count += count
      else totals.set(k, { caller, operation, count })
    }
    return [...totals.values()]
  }
  let queued = false
  let tail = Promise.resolve()
  const persist = async () => {
    if (previous === undefined) return
    const tmp = file + '.' + randomUUID() + '.tmp'
    const text = JSON.stringify(snapshot())
    await fs.mkdir(userData, { recursive: true })
    await fs.writeFile(tmp, text, { flag: 'wx', mode: 0o600 })
    try {
      // Serialize writers in this app and don't clobber externally changed or unreadable history.
      if (read(file) !== previous) { previous = undefined; return }
      await fs.rename(tmp, file)
      previous = text
    } finally { await fs.unlink(tmp).catch(() => {}) }
  }
  function schedule() {
    if (queued) return
    queued = true
    tail = tail.then(() => new Promise<void>(resolve => setImmediate(resolve))).then(async () => {
      queued = false
      try { changed(summary()) } catch { /* a closing window must not affect storage */ }
      await persist()
    }).catch(() => { previous = undefined })
  }
  function note(channel: string, args: unknown[], inferred: unknown) {
    try {
      const caller: UsageCaller = shortId(inferred) ? { kind: 'inferred', id: inferred } : { kind: 'unknown' }
      const entry = classify(channel, args, caller)
      if (!entry) return
      const now = Date.now()
      const row = { ...entry, count: 1, firstAt: now, lastAt: now }
      const key = keyOf(row)
      const old = rows.get(key)
      if (old) {
        old.count++
        old.firstAt = Math.min(old.firstAt, now)
        old.lastAt = Math.max(old.lastAt, now)
      } else if (rows.size < LIMIT) rows.set(key, row)
      else if (!incomplete) incomplete = true
      else return
      schedule()
    } catch { /* observation must never change the original handler */ }
  }
  return { note, snapshot, summary, flush: () => tail }
}

import { DB_VERSION, dbFileSchema, type DbFile } from '@amadeus-shared/db/schema'
import { mergeDbFile } from '../../../../../tangu-agent/src/contracts/dbRowMerge'

export interface DbScope { account: string; root: string }
export interface Snapshot { base: DbFile; mine: DbFile; sent?: DbFile }
export interface DbDraft extends DbScope, Snapshot {
  v: 1; path: string; name: string; tableId?: string; at: number
}
export interface DraftKey extends DbScope { key: string; path: string; owner: string }
export interface Backup { key: string; raw: string | null; at: number; source?: Backup }
export const DB_DRAFT_PREFIX = 'amadeus.dbDraft:account:'
export const sameScope = (a: DbScope, b: DbScope | null) => a.account === b?.account && a.root === b.root
const validPath = (path: string) => /\.db$/i.test(path) && !/[\\\0]/.test(path) &&
  path.split('/').every(part => part && part !== '.' && part !== '..')
const lists = ['rows', 'columns', 'views'] as const

function validTable(value: DbFile): boolean {
  return dbFileSchema.safeParse(value).success && value.version <= DB_VERSION && lists.every(k =>
    new Set(value[k]?.map(item => item.id)).size === (value[k]?.length ?? 0))
}

export function sameTable(base: DbFile, theirs: DbFile): boolean {
  if (base.tableId) return base.tableId === theirs.tableId
  const ids = new Set(theirs.columns.map(c => c.id))
  return base.columns.every(c => ids.has(c.id))
}

const canonical = (data: DbFile) => JSON.stringify(data, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)

// 只比两边都有的编号。单独增删一行不算重排。
function reordered(a: DbFile, b: DbFile, key: typeof lists[number]): boolean {
  const positions = new Map<string, number>()
  a[key]?.forEach((item, i) => positions.set(item.id, i))
  let last = -1
  for (const item of b[key] ?? []) {
    const i = positions.get(item.id)
    if (i === undefined) continue
    if (i < last) return true
    last = i
  }
  return false
}

export type CopyReason = 'gone' | 'cell' | 'conflict'
/** 返回云端原对象表示不必再写。副本落地前，调用方须保留原快照。 */
export function settle({ base, mine, sent }: Snapshot, theirs: DbFile | null): { data: DbFile | null; copy?: CopyReason } {
  if (!theirs) return { data: null, copy: 'gone' }
  const text = JSON.stringify(theirs), remote = canonical(theirs)
  // 没有编号的表删过列以后，和 base 的列对不上。云端正是上次发出的那份，就还是同一张表。
  const landed = !!sent && canonical(sent) === remote
  if (!landed && !sameTable(base, theirs)) return { data: theirs, copy: 'gone' }
  const merge = (data: DbFile) => mergeDbFile(JSON.stringify(data), JSON.stringify(base), text, { cells: true })
  const lostOrder = (local: DbFile, result: DbFile) => lists.some(k => reordered(base, local, k) && reordered(local, result, k))
  if (sent) {
    if (landed) base = sent
    else {
      const check = merge(sent)
      if (check?.content === text && !check.conflict && !check.details?.baseDropped && !lostOrder(sent, theirs)) base = sent
    }
  }
  if (canonical(base) === remote) return { data: canonical(mine) === remote ? theirs : mine }
  const result = merge(mine)
  if (!result || result.details?.baseDropped) return { data: theirs, copy: 'conflict' }
  const data: DbFile = result.content === text ? theirs : JSON.parse(result.content)
  if (!validTable(data)) return { data: theirs, copy: 'conflict' }
  if (result.details?.conflicts.some(c => c.list === 'rows' && c.field.startsWith('cells.'))) return { data, copy: 'cell' }
  return { data, copy: result.conflict || lostOrder(mine, data) ? 'conflict' : undefined }
}

let serial = 0
export const memory = new Map<string, { backup: Backup; draft: DbDraft }>()
const cleaning = new Set<string>()

export function listDrafts(): DraftKey[] {
  const keys = new Set(memory.keys())
  const storage = globalThis.localStorage
  const size = storage?.length ?? 0
  for (let i = 0; i < size; i++) {
    const key = storage.key(i)
    if (key === null || storage.length !== size) throw new Error('Draft list changed')
    if (key.startsWith(DB_DRAFT_PREFIX)) keys.add(key)
  }
  const out: DraftKey[] = []
  for (const key of keys) {
    if (!key.startsWith(DB_DRAFT_PREFIX) || cleaning.has(key)) continue
    try {
      const [account, root, path, owner, n, extra] = key.slice(DB_DRAFT_PREFIX.length).split(':').map(decodeURIComponent)
      if (root && validPath(path) && owner && /^\d+$/.test(n) && extra == null) out.push({ key, account, root, path, owner })
    } catch { /* Not a draft address. */ }
  }
  return out
}

export function readDraft(address: DraftKey) {
  const { key } = address
  const cached = memory.get(key)
  if (cached) return cached
  const raw = localStorage.getItem(key)
  if (!raw) return
  try {
    const d: DbDraft = JSON.parse(raw)
    if (d?.v === 1 && d.account && sameScope(address, d) && address.path === d.path && typeof d.name === 'string' &&
        Number.isSafeInteger(d.at) && d.at >= 0 && d.at <= 8.64e15 && d.tableId === d.base.tableId &&
        [d.base, d.mine, ...('sent' in d ? [d.sent!] : [])].every(t => validTable(t) && t.tableId === d.tableId)) {
      return { draft: d, backup: { key, raw, at: d.at } }
    }
  } catch { /* Leave malformed records untouched. */ }
}

// 删除失败只重试清理。没有 Web Locks 时，同一个键可能已经指向来源窗口的新版本。
export function discard(backup?: Backup): void {
  if (!backup) return
  const { key, raw } = backup
  discard(backup.source)
  memory.delete(key)
  try {
    if (raw !== null && localStorage.getItem(key) === raw) localStorage.removeItem(key)
    cleaning.delete(key)
  } catch {
    cleaning.add(key)
    setTimeout(() => discard({ ...backup, source: undefined }), 3000)
  }
}

export function saveDraft(scope: DbScope, owner: string, path: string, snapshot: Snapshot, previous?: Backup): Backup {
  const prefix = DB_DRAFT_PREFIX + [scope.account, scope.root, path, owner].map(encodeURIComponent).join(':') + ':'
  const backup: Backup = previous?.key.startsWith(prefix) ? previous :
    { key: prefix + ++serial, raw: null, at: previous?.at ?? Date.now(), source: previous }
  const draft: DbDraft = { v: 1, account: scope.account, root: scope.root, path, at: backup.at,
    name: snapshot.mine.name, tableId: snapshot.base.tableId, ...snapshot }
  try {
    if (!scope.account || !validPath(path)) throw new Error('Unknown database address')
    const raw = JSON.stringify(draft)
    if (backup.raw !== raw || localStorage.getItem(backup.key) !== raw) localStorage.setItem(backup.key, raw)
    backup.raw = raw
    memory.delete(backup.key)
    discard(backup.source)
    backup.source = undefined
  } catch { memory.set(backup.key, { backup, draft }) }
  return backup
}

/** Connecting a Unit's vault to the account's cloud notes, when `unit.json` says `cloud.vaultConnect: 'ask'`.
 *  Until the owner connects from the page there is no sync engine and no note request. Afterwards the engine syncs both ways.
 *  The binding record (vault-account.json) decides; a record that cannot be trusted is unknown: no sync, no rewrite, no connecting. */
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, sep } from 'node:path'

export type VaultConnect = 'ask'
export type VaultLinkState = 'connected' | 'disconnected' | 'unknown'
export interface NotesLinkStatus {
  state: VaultLinkState
  /** Files already in this vault that a first sync would bring along (disconnected only). */
  localFiles?: number
  /** Present only when asked for. null = could not be read. */
  cloud?: { files: number; bytes: number } | null
  /** The first sync has not finished yet. */
  merging?: true
  progress?: { done: number; total: number | null } | null
  error?: 'offline' | 'sign-in' | 'failed' | null
}
export type NotesLinkResult = { ok: true; status: NotesLinkStatus } | { ok: false; code: 'UNKNOWN_STATE' | 'UNAVAILABLE' | 'FAILED' }
export interface NotesLink {
  /** null = nothing to show here (not signed in, no vault). */
  status(details?: boolean): Promise<NotesLinkStatus | null>
  connect(): Promise<NotesLinkResult>
}

/** Any value that was written but is not understood means "ask": not syncing is the side that loses nothing. */
export const vaultConnectOf = (cloud: { vaultConnect?: unknown } | undefined): VaultConnect | undefined =>
  cloud?.vaultConnect === undefined ? undefined : 'ask'

type Saved = { account: string; root: string; merging?: true }
function readLink(file: string, root: string, account: string): { state: VaultLinkState; saved?: Saved } {
  let text: string
  try { text = readFileSync(file, 'utf8') }
  catch (error) { return { state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'disconnected' : 'unknown' } }
  let saved: Saved
  try { saved = JSON.parse(text) } catch { return { state: 'unknown' } }
  if (!saved || typeof saved !== 'object' || saved.account !== account || saved.root !== root
    || (saved.merging !== undefined && saved.merging !== true)) return { state: 'unknown' }
  return { state: 'connected', saved }
}
/** Read only. Unlike boundVaultRoot it never creates the binding. */
export const vaultLink = (file: string, root: string, account: string): VaultLinkState => readLink(file, root, account).state

function syncDirectory(dir: string): void {
  if (process.platform === 'win32') return
  try {
    const fd = openSync(dir, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* Directory sync is best effort after the rename. */ }
}
/** Returns after flushing and renaming the file. Directory sync is best effort.
 * If writing or renaming fails, we try to remove our temp file without masking the error. */
export function writeDurable(file: string, value: unknown, setPermissions?: (temp: string) => void): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomUUID()}.tmp`
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(value, null, 2))
      setPermissions?.(temp)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, file)
  } catch (error) {
    try { rmSync(temp, { force: true }) }
    catch { console.warn('[unit] Could not remove the temporary file after a failed write') }
    throw error
  }
  syncDirectory(dirname(file))
}

/** A baseline left by an earlier connection to this folder would turn notes deleted here since then into cloud deletions.
 *  Set aside, the next sync is a first one: it only adds. */
function setAsideBaselines(home: string, root: string): void {
  const names = readdirSync(home), stamp = Date.now()
  for (const name of names.filter((n) => /^amadeus-sync.*\.json$/.test(n))) {
    const kept = JSON.parse(readFileSync(join(home, name), 'utf8'))?.vaultRoot
    if (typeof kept !== 'string') throw new Error(`${name} has no folder`)
    if (kept !== root && !kept.startsWith(root + sep)) continue
    const bases = name.replace(/\.json$/, '.bases')
    // The folder goes first: if the second rename fails, the file is still here and the next click finishes the job.
    if (names.includes(bases)) renameSync(join(home, bases), join(home, `${bases}.${stamp}.before-connect`))
    renameSync(join(home, name), join(home, `${name}.${stamp}.before-connect`))
  }
}

// The sync engine's own rule for files it never uploads, as far as it matters for a count.
const skipped = (name: string) => name === '.DS_Store' || name === 'Icon\r' || name === '.sync-trash' || name === '.forsion-sync-id.json' || /\.tmp-\d+-\d+-\d+$/.test(name) || /^\..+\.lock$/.test(name)
async function countFiles(dir: string): Promise<number> {
  let n = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skipped(entry.name)) continue
    if (entry.isDirectory()) n += await countFiles(join(dir, entry.name))
    else if (entry.isFile()) n++
  }
  return n
}

const CLOUD_TIMEOUT_MS = 8000
async function cloudSize(creds: { cloudUrl: string; token: string }, vaultId: string | undefined): Promise<{ files: number; bytes: number } | null> {
  const signal = AbortSignal.timeout(CLOUD_TIMEOUT_MS), api = `${creds.cloudUrl.replace(/\/+$/, '')}/api/amadeus/vaults`
  const get = async (url: string) => {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${creds.token}` }, signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json() as Promise<any>
  }
  try {
    // Same choice as the engine: the vault it remembered, else the first one.
    const id = vaultId ?? (await get(api)).vaults?.[0]?.id
    if (!id) return null
    const { entries } = await get(`${api}/${encodeURIComponent(id)}/tree`)
    if (!Array.isArray(entries)) return null
    return { files: entries.length, bytes: entries.reduce((n: number, e: { size?: unknown }) => n + (Number(e.size) || 0), 0) }
  } catch { return null }
}

interface EngineStatus {
  state: string; pending: number; held?: Array<{ path: string }>; skipped?: Array<{ path: string }>
  round?: { files: { done: number; total: number | null } } | null; lastRound?: { completed: boolean } | null
  binding?: string; shareKey?: string
}
const TICK_MS = 1000, RETRY_MIN_MS = 5000, RETRY_MAX_MS = 60_000

export function createNotesLink(o: {
  ask: boolean
  home: string
  marker: string
  account: () => string | null
  root: () => string | null
  creds: () => { cloudUrl: string; token: string }
  vaultId: (account: string) => Promise<string | undefined>
  transition: <T>(work: () => Promise<T>) => Promise<T>
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  closed: () => boolean
  /** false also when this account's note sync was switched off here: connecting must not override that. */
  canBegin: (account: string) => Promise<boolean>
  begin: (account: string) => Promise<void>
  stop: () => Promise<void>
  log: (message: string) => void
}) {
  const read = () => {
    const account = o.account(), root = o.root()
    return account && root ? { account, root, ...readLink(o.marker, root, account) } : null
  }
  const engines = async () => ((await o.invoke('amadeus:sync:get-all')) as { engines?: EngineStatus[] } | null)?.engines ?? []

  // First sync: files that differ on both sides wait for a choice, and this Unit has no page to make it.
  // Both copies are kept until one full round ends with nothing waiting; after that the engine's normal rules apply.
  let timer: ReturnType<typeof setInterval> | null = null, busy = false, wait = RETRY_MIN_MS, next = 0
  const stopMerge = () => { if (timer) clearInterval(timer); timer = null }
  const retry = async (work: () => Promise<unknown>) => {
    if (Date.now() < next) return
    next = Date.now() + wait
    wait = Math.min(wait * 2, RETRY_MAX_MS)
    await work()
  }
  const mergeTick = async () => {
    const link = read()
    if (o.closed() || link?.state !== 'connected' || !link.saved?.merging) { stopMerge(); return }
    // Only the account's own notes: the dialog says nothing about vaults others share, so conflicts there keep waiting.
    const own = (await engines()).find((e) => !e.binding && !e.shareKey)
    if (own?.state !== 'idle' || own.pending) return
    if (own.held?.length) {
      await retry(() => o.invoke('amadeus:sync:resolve-held', { binding: null, shareKey: null, paths: own.held!.map((h) => h.path), choice: 'both' }))
      return
    }
    if (!own.lastRound?.completed) return
    // A round whose listing request was refused also ends as idle; only this entry tells it apart from a finished one.
    if (own.skipped?.some((s) => s.path === '(op)')) { await retry(() => o.invoke('amadeus:sync:now')); return }
    // The binding may have changed while the engines were being asked.
    const now = read()
    if (now?.state !== 'connected' || now.account !== link.account || now.root !== link.root) return
    const { merging: _done, ...rest } = now.saved!
    writeDurable(o.marker, rest)
    stopMerge()
  }
  const resumeMerge = () => {
    stopMerge()
    const link = read()
    if (o.closed() || link?.state !== 'connected' || !link.saved?.merging) return
    wait = RETRY_MIN_MS; next = 0
    timer = setInterval(() => {
      if (busy) return
      busy = true
      void mergeTick().catch((error) => o.log(`[unit-cloud] first note sync: ${error instanceof Error ? error.message : error}`)).finally(() => { busy = false })
    }, TICK_MS)
    timer.unref()
  }

  const status: NotesLink['status'] = async (details = false) => {
    const link = o.ask ? read() : null
    if (!link) return null
    if (link.state === 'unknown') return { state: 'unknown' }
    if (link.state === 'disconnected') return {
      state: 'disconnected',
      localFiles: await countFiles(link.root).catch(() => undefined),
      ...(details ? { cloud: await o.vaultId(link.account).then((id) => cloudSize(o.creds(), id), () => null) } : {}),
    }
    if (!link.saved?.merging) return { state: 'connected' }
    const own = (await engines()).find((e) => !e.binding && !e.shareKey)
    return {
      state: 'connected', merging: true,
      progress: own?.round ? { done: own.round.files.done, total: own.round.files.total } : null,
      error: own?.state === 'offline' ? 'offline' : own?.state === 'auth-required' ? 'sign-in' : own?.state === 'error' ? 'failed' : null,
    }
  }
  /** The binding was saved but the engine did not come up: the next click has to start it, not just report "connected". */
  let unstarted = false
  const connect: NotesLink['connect'] = async () => {
    const asked = o.account()
    try {
      return await o.transition(async (): Promise<NotesLinkResult> => {
        const link = o.ask && !o.closed() ? read() : null
        if (!link || link.account !== asked) return { ok: false, code: 'UNAVAILABLE' }
        if (link.state === 'unknown') return { ok: false, code: 'UNKNOWN_STATE' }
        if (link.state === 'disconnected') {
          if (!await o.canBegin(link.account)) return { ok: false, code: 'UNAVAILABLE' }
          await o.stop()
          setAsideBaselines(o.home, link.root)
          writeDurable(o.marker, { account: link.account, root: link.root, merging: true } satisfies Saved)
          unstarted = true
        }
        if (unstarted) { await o.begin(link.account); unstarted = false }
        return { ok: true, status: (await status())! }
      })
    } catch (error) {
      o.log(`[unit-cloud] connecting the notes failed: ${error instanceof Error ? error.message : error}`)
      return { ok: false, code: 'FAILED' }
    }
  }
  return { status, connect, resumeMerge, close: stopMerge, maySync: () => !o.ask || read()?.state === 'connected' }
}

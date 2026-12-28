/**
 * Undo journal for Tangu's whiteboard writes (board_edit), per (run, board) — what the chat card's "Undo this change" uses.
 * Design: scratchpad DESIGN.md "Undo" / contract tangu-agent/src/contracts/board.ts.
 *
 * For every element the agent touched in a run: the pre-image at first touch (null = the agent added it) and the
 * version + nonce the agent last wrote. Undo re-reads the board and, per element: still the agent's version → restore
 * the pre-image (or tombstone what it added) with version+1; anything else → the user changed it since → skip.
 * Applied through the same confirmed write as the agent's own edits (drawingStore.writeDrawingConfirmed).
 *
 * Kept in memory + localStorage (last JOURNAL_RUNS entries, size-capped), scoped by vault root, so it survives a reload
 * on this device and never touches a same-named board in another vault. No window / localStorage access at module load:
 * the chat (EditorialMessage → BoardCards) imports this and is loaded by node-env tests.
 * Element ids are arbitrary strings ("constructor", "__proto__"): every id-keyed object here has a null prototype,
 * including the ones rebuilt from localStorage.
 */
import type { SceneElement, SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { usePageStore } from '../store/pageStore'
import { writeDrawingConfirmed } from '../store/drawingStore'

export const JOURNAL_RUNS = 50
const STORAGE_KEY = 'forsion.boardAgent.journal.v1'
/** localStorage budget for the whole journal (chars); runs over it stay in memory only. */
const STORAGE_BUDGET = 1_500_000
/** In-memory budget (chars of JSON): oldest runs are dropped first; a single run larger than this is not kept at all. */
export const JOURNAL_MEMORY_BUDGET = 3_000_000
/** Runs dropped from the journal (keys), remembered so a later write in the same run does not start a partial journal
 *  whose undo would silently restore only the run's tail. Small and memory-only. */
const EVICTED_MAX = 200

interface JournalItem {
  /** Element before the agent first touched it in this run; null = the agent added it. */
  pre: SceneElement | null
  /** What the agent last wrote: undo only acts while the element is still exactly this. */
  version: number
  nonce: number
}

export interface UndoOutcome {
  restored: number
  skipped: number
  tombstoned: number
}

export interface BoardJournal {
  root: string | null
  runId: string
  path: string
  at: number
  /** Revisions this run wrote (the head line of each board_edit result carries one): the chat card finds its run by them. */
  revisions: string[]
  items: Record<string, JournalItem>
  /** Bytes (scene.files entries) of images this run deleted, as they were before: the open board's autosave drops the
   *  file of a deleted image, so undo puts back the ones the board no longer has. Left out when they would push the run
   *  over JOURNAL_MEMORY_BUDGET (undo then restores the element alone, as before), and from localStorage when they do
   *  not fit its budget. */
  files?: Record<string, unknown>
  undone?: UndoOutcome & { at: number }
}

const entries = new Map<string, BoardJournal>()
const evicted = new Set<string>()
let loaded = false
let version = 0
const listeners = new Set<() => void>()

const keyOf = (root: string | null, runId: string, path: string): string => `${root ?? ''}\n${runId}\n${path}`
const currentRoot = (): string | null => usePageStore.getState().vaultRoot ?? null
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
/** Id-keyed record without a prototype: `items.constructor` is undefined unless an element is called that. */
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function ensureLoaded(): void {
  if (loaded) return
  loaded = true
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    const list = raw ? (JSON.parse(raw) as BoardJournal[]) : []
    for (const j of Array.isArray(list) ? list : []) {
      if (!j || typeof j.runId !== 'string' || typeof j.path !== 'string' || !j.items || typeof j.items !== 'object' || !Array.isArray(j.revisions)) continue
      const items = dict<JournalItem>()
      for (const [id, it] of Object.entries(j.items as Record<string, JournalItem>)) {
        if (it && typeof it === 'object' && (it.pre === null || (typeof it.pre === 'object' && !Array.isArray(it.pre)))) {
          items[id] = { pre: it.pre, version: num(it.version), nonce: num(it.nonce) }
        }
      }
      const files = dict<unknown>()
      if (j.files && typeof j.files === 'object' && !Array.isArray(j.files)) {
        for (const [fid, f] of Object.entries(j.files)) if (f && typeof f === 'object') files[fid] = f
      }
      const root = typeof j.root === 'string' ? j.root : null
      entries.set(keyOf(root, j.runId, j.path), {
        ...j, root, at: num(j.at), revisions: j.revisions.filter((r) => typeof r === 'string'), items, files: Object.keys(files).length ? files : undefined,
      })
    }
  } catch {
    /* unreadable journal = no undo on this device, never a reason to fail a write */
  }
}

function evict(j: BoardJournal): void {
  const key = keyOf(j.root, j.runId, j.path)
  entries.delete(key)
  evicted.delete(key)
  evicted.add(key)
  while (evicted.size > EVICTED_MAX) evicted.delete(evicted.values().next().value!)
}

function persist(): void {
  // Oldest first; each run serialized once, its size counted against both budgets.
  let list = [...entries.values()].sort((a, b) => a.at - b.at)
  let jsons = list.map((j) => JSON.stringify(j))
  // A run that alone exceeds the memory budget can never be kept: drop just it, not everything older.
  if (jsons.some((t) => t.length > JOURNAL_MEMORY_BUDGET)) {
    list.forEach((j, i) => { if (jsons[i].length > JOURNAL_MEMORY_BUDGET) evict(j) })
    const keep = jsons.map((t) => t.length <= JOURNAL_MEMORY_BUDGET)
    list = list.filter((_, i) => keep[i])
    jsons = jsons.filter((_, i) => keep[i])
  }
  let total = jsons.reduce((n, t) => n + t.length + 1, 1)
  while (list.length && (list.length > JOURNAL_RUNS || total > JOURNAL_MEMORY_BUDGET)) {
    evict(list.shift()!)
    total -= jsons.shift()!.length + 1
  }
  const store = storage()
  if (!store) return
  // Image bytes are the first thing localStorage goes without: one big picture must not push every other run out.
  if (total > STORAGE_BUDGET && list.some((j) => j.files)) {
    jsons = list.map((j, i) => (j.files ? JSON.stringify({ ...j, files: undefined }) : jsons[i]))
    total = jsons.reduce((n, t) => n + t.length + 1, 1)
  }
  while (jsons.length && total > STORAGE_BUDGET) total -= jsons.shift()!.length + 1
  try {
    store.setItem(STORAGE_KEY, `[${jsons.join(',')}]`)
  } catch {
    try {
      store.setItem(STORAGE_KEY, `[${jsons.slice(Math.ceil(jsons.length / 2)).join(',')}]`)
    } catch {
      /* quota: memory only */
    }
  }
}

function changed(): void {
  version++
  persist()
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      /* a card's listener never breaks the journal */
    }
  }
}

export function subscribeJournal(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export const journalVersion = (): number => version

/** Record one confirmed agent write: `before` = the scene the edit was computed on (as read from disk), `after` = what was written. */
export function recordAgentWrite(runId: string, path: string, before: SceneLike, after: SceneLike, revision: string): void {
  ensureLoaded()
  const prior = new Map((before.elements ?? []).map((e) => [e.id, e]))
  const touched = (after.elements ?? []).filter((a) => {
    const b = prior.get(a.id)
    return !b || num(b.version) !== num(a.version) || num(b.versionNonce) !== num(a.versionNonce) || !!b.isDeleted !== !!a.isDeleted
  })
  if (!touched.length) return
  const root = currentRoot()
  const key = keyOf(root, runId, path)
  // This run's journal was dropped (budget): journaling only its tail would make "undo" restore part of the change.
  if (evicted.has(key)) return
  const j = entries.get(key) ?? { root, runId, path, at: 0, revisions: [], items: dict<JournalItem>() }
  for (const a of touched) {
    const b = prior.get(a.id)
    const item = j.items[a.id]
    // Touched again in the same run after the user changed it in between (the agent re-read after a stale answer):
    // the user's version becomes the pre-image, so undo does not wipe that edit. Absent from the pre-write scene
    // (the user removed it for good, the agent re-added the id) → added in this write: undo tombstones it, never
    // resurrects an older pre-image.
    if (!item || !b || num(b.version) !== item.version || num(b.versionNonce) !== item.nonce) {
      j.items[a.id] = { pre: b ? clone(b) : null, version: num(a.version), nonce: num(a.versionNonce) }
    } else {
      item.version = num(a.version)
      item.nonce = num(a.versionNonce)
    }
  }
  journalDeletedImages(j, touched, before)
  if (!j.revisions.includes(revision)) j.revisions.push(revision)
  j.at = Date.now()
  delete j.undone
  entries.delete(key) // re-insert = newest
  entries.set(key, j)
  changed()
}

/** Images this write deleted whose pre-image undo would restore: keep their bytes from the pre-write scene. */
function journalDeletedImages(j: BoardJournal, touched: readonly SceneElement[], before: SceneLike): void {
  const had = before.files && typeof before.files === 'object' ? before.files : null
  if (!had) return
  const add = dict<unknown>()
  for (const a of touched) {
    const fid = a.isDeleted ? j.items[a.id]?.pre?.fileId : undefined
    if (typeof fid === 'string' && Object.hasOwn(had, fid) && !(j.files && Object.hasOwn(j.files, fid))) add[fid] = clone(had[fid])
  }
  if (!Object.keys(add).length) return
  const files = Object.assign(dict<unknown>(), j.files, add)
  // Counted against the memory cap like the rest of the run; bytes that would push it over stay out (the run stays).
  if (JSON.stringify({ ...j, files }).length <= JOURNAL_MEMORY_BUDGET) j.files = files
}

/** The journal of the run that wrote one of these revisions to this board (this vault, this device), newest first. */
export function findBoardJournal(path: string, revisions: readonly string[]): BoardJournal | null {
  ensureLoaded()
  if (!revisions.length) return null
  const root = currentRoot()
  let hit: BoardJournal | null = null
  for (const j of entries.values()) {
    if (j.root !== root || j.path !== path || !j.revisions.some((r) => revisions.includes(r))) continue
    if (!hit || j.at > hit.at) hit = j
  }
  return hit
}

export function getBoardJournal(runId: string, path: string): BoardJournal | null {
  ensureLoaded()
  return entries.get(keyOf(currentRoot(), runId, path)) ?? null
}

const randomNonce = (): number => Math.floor(Math.random() * 2 ** 31)

/** Undo plan against the board as it is now (pure; exported for tests). A journaled container and its journaled bound
 *  text are one unit: undone together or, if the user changed either since, left together (never a box without its
 *  label). Counted once per unit, so the numbers match what the user sees. */
export function planUndo(j: BoardJournal, scene: SceneLike, now = Date.now()): { elements: SceneElement[]; files?: Record<string, unknown>; outcome: UndoOutcome } {
  const current = new Map((scene.elements ?? []).map((e) => [e.id, e]))
  const replaced = new Map<string, SceneElement>()
  const outcome: UndoOutcome = { restored: 0, skipped: 0, tombstoned: 0 }
  const unitOf = (id: string): string => {
    const el = current.get(id) ?? j.items[id]?.pre
    const container = typeof el?.containerId === 'string' ? el.containerId : null
    return container && j.items[container] ? container : id
  }
  const units = new Map<string, string[]>()
  for (const id of Object.keys(j.items)) units.set(unitOf(id), [...(units.get(unitOf(id)) ?? []), id])
  for (const [unit, ids] of units) {
    const intact = ids.every((id) => {
      const cur = current.get(id)
      return !!cur && num(cur.version) === j.items[id].version && num(cur.versionNonce) === j.items[id].nonce
    })
    if (!intact) {
      outcome.skipped++
      continue
    }
    for (const id of ids) {
      const cur = current.get(id)!
      const pre = j.items[id].pre
      if (pre === null) {
        if (cur.isDeleted) continue // added and deleted again within the run: nothing to undo
        replaced.set(id, { ...cur, isDeleted: true, version: num(cur.version) + 1, versionNonce: randomNonce(), updated: now })
        if (id === unit) outcome.tombstoned++
      } else {
        replaced.set(id, { ...clone(pre), version: num(cur.version) + 1, versionNonce: randomNonce(), updated: now })
        if (id === unit) outcome.restored++
      }
    }
  }
  const restored = new Set([...replaced].filter(([id, e]) => !e.isDeleted && j.items[id]?.pre != null).map(([id]) => id))
  reconcileBindings(scene, current, replaced, restored, now)
  const elements = (scene.elements ?? []).map((e) => replaced.get(e.id) ?? e)
  const files = missingFiles(j, scene, elements)
  return { elements, outcome, ...(files ? { files } : {}) }
}

/** scene.files with the journaled bytes of live images put back where the board lost them (null = nothing missing). */
function missingFiles(j: BoardJournal, scene: SceneLike, elements: readonly SceneElement[]): Record<string, unknown> | null {
  if (!j.files) return null
  const have = scene.files && typeof scene.files === 'object' ? scene.files : {}
  let out: Record<string, unknown> | null = null
  for (const e of elements) {
    const fid = e.fileId
    if (e.isDeleted || typeof fid !== 'string' || !Object.hasOwn(j.files, fid) || Object.hasOwn(have, fid)) continue
    out ??= Object.assign(dict<unknown>(), have)
    out[fid] = j.files[fid]
  }
  return out
}

type BoundRef = { id: string; type?: unknown }
const bindingTarget = (b: unknown): string | null => {
  const id = b && typeof b === 'object' ? (b as { elementId?: unknown }).elementId : undefined
  return typeof id === 'string' ? id : null
}
const boundRefs = (v: unknown): BoundRef[] =>
  Array.isArray(v) ? v.filter((r): r is BoundRef => !!r && typeof r === 'object' && typeof (r as BoundRef).id === 'string') : []
/** Does `t` hang on `id` (label in a container, or an arrow end bound to it)? */
const pointsAt = (t: SceneElement, id: string): boolean => t.containerId === id || bindingTarget(t.startBinding) === id || bindingTarget(t.endBinding) === id

/** Both sides of every binding the undo touches agree afterwards (the undo acts per unit, the user may have changed
 *  one side since):
 *  1. a live arrow (restored, or kept because the user changed it) no longer binds to an element this undo tombstones;
 *     a kept arrow changed here gets version+1 and a new nonce like any other edit;
 *  2. a restored pre-image's boundElements lists exactly the elements that are live afterwards and still hang on it —
 *     e.g. the arrow the agent drew between two boxes, kept because the user recoloured it, stays listed on both;
 *  3. a restored arrow is listed on both its live ends and unbound from an end that is gone (see below). */
function reconcileBindings(
  scene: SceneLike,
  current: Map<string, SceneElement>,
  replaced: Map<string, SceneElement>,
  restored: ReadonlySet<string>,
  now: number,
): void {
  const final = (id: string): SceneElement | undefined => replaced.get(id) ?? current.get(id)
  const killed = new Set<string>()
  for (const [id, e] of replaced) if (e.isDeleted && !current.get(id)?.isDeleted) killed.add(id)
  if (killed.size) {
    for (const { id } of scene.elements ?? []) {
      const el = final(id)
      if (!el || el.isDeleted) continue
      const start = bindingTarget(el.startBinding)
      const end = bindingTarget(el.endBinding)
      const dropStart = start !== null && killed.has(start)
      const dropEnd = end !== null && killed.has(end)
      if (!dropStart && !dropEnd) continue
      const next: SceneElement = { ...el, ...(dropStart ? { startBinding: null } : {}), ...(dropEnd ? { endBinding: null } : {}) }
      if (!replaced.has(id)) Object.assign(next, { version: num(el.version) + 1, versionNonce: randomNonce(), updated: now })
      replaced.set(id, next)
    }
  }
  for (const id of restored) {
    const el = replaced.get(id)!
    const had = boundRefs(el.boundElements)
    const seen = new Set<string>()
    const keep: BoundRef[] = []
    for (const r of [...had, ...boundRefs(current.get(id)?.boundElements)]) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      const t = final(r.id)
      if (t && !t.isDeleted && pointsAt(t, id)) keep.push(r)
    }
    if (keep.length !== had.length || keep.some((r, i) => r.id !== had[i].id)) replaced.set(id, { ...el, boundElements: keep })
  }
  // 3. a restored arrow and its ends agree: every live end lists the arrow — also an end the user changed since, which
  //    the undo otherwise leaves alone (only its boundElements changes, with version+1 and a new nonce); an end whose
  //    element is deleted or no longer on the board is unbound.
  for (const id of restored) {
    const arrow = replaced.get(id)!
    let next = arrow
    for (const end of ['startBinding', 'endBinding'] as const) {
      const target = bindingTarget(next[end])
      if (target === null) continue
      const t = final(target)
      if (!t || t.isDeleted) {
        next = { ...next, [end]: null }
        continue
      }
      if (boundRefs(t.boundElements).some((r) => r.id === id)) continue
      const linked: SceneElement = { ...t, boundElements: [...(Array.isArray(t.boundElements) ? t.boundElements : []), { id, type: 'arrow' }] }
      if (!replaced.has(target)) Object.assign(linked, { version: num(t.version) + 1, versionNonce: randomNonce(), updated: now })
      replaced.set(target, linked)
    }
    if (next !== arrow) replaced.set(id, next)
  }
}

export type UndoResult = { ok: true; outcome: UndoOutcome } | { ok: false; reason: 'nothing' | 'missing' | 'busy' | 'error'; error?: string }

/** "Undo this change" for one run on one board. Works with the board closed (drawingStore loads it). */
export async function undoAgentRun(runId: string, path: string): Promise<UndoResult> {
  ensureLoaded()
  const j = getBoardJournal(runId, path)
  if (!j || j.undone) return { ok: false, reason: 'nothing' }
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await writeDrawingConfirmed<UndoOutcome>(path, async ({ scene }) => {
      const plan = planUndo(j, scene)
      return plan.outcome.restored || plan.outcome.tombstoned
        ? { scene: { ...scene, elements: plan.elements, ...(plan.files ? { files: plan.files } : {}) }, value: plan.outcome }
        : { value: plan.outcome }
    }, { hint: { agentTurn: `${runId}:undo` } })
    if (r.status === 'written' || r.status === 'declined') {
      j.undone = { ...r.value, at: Date.now() }
      // Consumed: a later write in the same run journals afresh instead of reviving these (now outdated) items.
      j.items = dict<JournalItem>()
      delete j.files
      changed()
      return { ok: true, outcome: r.value }
    }
    // The user drew while the undo was computed / another writer won the race: plan again on the fresh board.
    if (r.status === 'changed' || (r.status === 'failed' && r.reason === 'conflict')) continue
    if (r.status === 'missing') return { ok: false, reason: 'missing' }
    return { ok: false, reason: 'error', error: r.status === 'failed' ? r.error ?? r.reason : r.status }
  }
  return { ok: false, reason: 'busy' }
}

/** Tests only. */
export function __resetJournalForTest(): void {
  entries.clear()
  evicted.clear()
  listeners.clear()
  loaded = false
  version = 0
}

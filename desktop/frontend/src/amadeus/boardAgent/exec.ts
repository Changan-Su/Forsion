/**
 * Runs one whiteboard client command (contract tangu-agent/src/contracts/board.ts) on this device:
 * - `edit`: Xuan's agent core computes the new scene, drawingStore.writeDrawingConfirmed writes it (stale writes refused,
 *   never merged), the journal keeps pre-images for the chat card's undo. Answer = BoardEditReply in `text`.
 * - `look`: renders the board (as it is now, pending canvas edits flushed) to a PNG. Answer = BoardLookReply + `image`.
 *
 * Domain answers (ok / stale / invalid / missing / empty) are `ok: true` with the reply JSON in `text`; `ok: false` + code
 * only when the action itself could not run (unsupported Xuan, bad args, wrong vault, write error, timeout).
 * Wrong vault: the engine names its vault root (args.vault); this window must have that vault open, and must not have
 * switched vaults since it claimed the command (drawingStore generation pinned by ./surface at claim time), or nothing
 * is read / written (`wrong_vault`).
 * Every text here is model-facing (English).
 */
import { BOARD_REPLY_MAX_IDS, boardRevision, type BoardEditReply, type BoardLookReply, type BoardClientOp, type BoardGraph, type BoardOp } from '../../../../../tangu-agent/src/contracts/board'
import { isDrawingPath, parseDrawing } from '@amadeus-shared/excalidraw/format'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { amadeus } from '../api'
import { loadXuanAgent, type XuanAgentCore } from '../blocks/excalidraw/xuanRuntime'
import { drawingGeneration, useDrawStore, writeDrawingConfirmed } from '../store/drawingStore'
import { usePageStore } from '../store/pageStore'
import { rememberTurnScene } from './turnScenes'
import { recordAgentWrite } from './journal'

export interface BoardExecResult {
  ok: boolean
  code?: string
  error?: string
  text?: string
  image?: string
}

/** Engine-side caps (tangu-agent routes/runs.ts normalizeClientResult): anything above is dropped / cut, so stay below. */
const MAX_TEXT = 47_000
const MAX_IMAGE = 2.5 * 1024 * 1024
const IMAGE_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/
/** Leave the surface time to post the answer before the engine's deadline. */
const POST_MARGIN_MS = 1_500

const UNSUPPORTED: BoardExecResult = { ok: false, code: 'unsupported', error: 'The whiteboard editor on this device cannot run board actions (update Forsion-Xuan).' }
const WRONG_VAULT: BoardExecResult = { ok: false, code: 'wrong_vault', error: 'The app has another library open, not the one this board belongs to; nothing was done.' }
const reply = (r: BoardEditReply | BoardLookReply, image?: string): BoardExecResult => ({ ok: true, text: JSON.stringify(r), ...(image ? { image } : {}) })
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

/** Vault-relative, forward slashes, no `..` / absolute paths: the engine resolves it; anything else is refused. */
export function boardPath(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const p = v.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.split('/').some((s) => s === '..' || s === '')) return null
  return isDrawingPath(p) ? p : null
}

/** Same vault root on both sides: duplicate / trailing slashes dropped, Unicode NFC. Windows-style roots (drive letter
 *  or UNC) also fold `\` into `/` and compare case-insensitively, as their file systems do; on a POSIX root a backslash
 *  is an ordinary character of a folder name, so `/v/a\b` and `/v/a/b` are two different vaults. */
export function sameVaultRoot(a: string, b: string): boolean {
  const norm = (p: string): string => {
    let s = p.trim().normalize('NFC')
    const windows = /^[a-zA-Z]:([\\/]|$)/.test(s) || s.startsWith('\\\\') || s.startsWith('//')
    if (windows) s = s.replace(/\\/g, '/')
    const unc = s.startsWith('//')
    s = (unc ? '//' : '') + s.slice(unc ? 2 : 0).replace(/\/{2,}/g, '/')
    s = s.replace(/\/+$/, '') || '/'
    return windows ? s.toLowerCase() : s
  }
  return norm(a) === norm(b)
}

/** The command's vault check. `pinned` = drawingStore generation when the command was claimed (or now). */
function vaultRefusal(raw: Record<string, unknown>, pinned: number): BoardExecResult | null {
  if (pinned !== drawingGeneration()) return WRONG_VAULT
  if (raw.vault === undefined) return null // older engine: no vault named, nothing to compare
  if (typeof raw.vault !== 'string' || !raw.vault.trim()) return { ok: false, code: 'invalid_args', error: 'vault must be the absolute root of the engine\'s vault' }
  const root = usePageStore.getState().vaultRoot
  return root && sameVaultRoot(raw.vault, root) ? null : WRONG_VAULT
}

/** Keep the reply JSON under the engine's text cap: a cut JSON would read as a failed action although the board was written.
 *  `counts` stay exact; `changed` lists are capped at BOARD_REPLY_MAX_IDS each (Xuan's `updated` also lists shapes whose
 *  only change was arrow-binding bookkeeping, so it grows fast). Under pressure the lists go first (the engine only needs
 *  the counts), then issues, then idMap entries; the last resort is status + revision + counts (+ a few clipped errors). */
export function fitReply(r: BoardEditReply): string {
  const out: BoardEditReply = { ...r }
  const arr = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : [])
  if (r.changed) {
    const c = { added: arr(r.changed.added), updated: arr(r.changed.updated), deleted: arr(r.changed.deleted) }
    out.counts = r.counts ?? { added: c.added.length, updated: c.updated.length, deleted: c.deleted.length }
    if ([c.added, c.updated, c.deleted].some((l) => l.length > BOARD_REPLY_MAX_IDS)) out.truncated = true
    out.changed = { added: c.added.slice(0, BOARD_REPLY_MAX_IDS), updated: c.updated.slice(0, BOARD_REPLY_MAX_IDS), deleted: c.deleted.slice(0, BOARD_REPLY_MAX_IDS) }
  }
  const fits = (): string | null => {
    const text = JSON.stringify(out)
    return text.length <= MAX_TEXT ? text : null
  }
  let text = fits()
  if (text) return text
  out.truncated = true
  delete out.changed
  if ((text = fits())) return text
  // From here on the model loses something it reads: `totals` tells the engine how much there was.
  const issueCount = r.issues?.length ?? 0
  const idCount = r.idMap ? Object.keys(r.idMap).length : 0
  const clipErr = (e: unknown): string => String(e).slice(0, 300)
  if (out.issues && issueCount > 20) {
    out.issues = out.issues.slice(0, 20)
    out.totals = { ...out.totals, issues: issueCount }
  }
  if (out.errors) out.errors = out.errors.slice(0, 20).map(clipErr)
  if ((text = fits())) return text
  if (out.issues) {
    delete out.issues
    if (issueCount) out.totals = { ...out.totals, issues: issueCount }
  }
  if ((text = fits())) return text
  if (out.idMap) {
    const ids = Object.entries(out.idMap)
    out.totals = { ...out.totals, idMap: idCount }
    while ((ids.length >>= 1)) {
      out.idMap = Object.fromEntries(ids)
      if ((text = fits())) return text
    }
    delete out.idMap
  }
  const bare: BoardEditReply = { status: out.status, truncated: true }
  if (typeof out.revision === 'string' && out.revision.length <= 64) bare.revision = out.revision
  if (out.counts) bare.counts = out.counts
  if (issueCount || idCount) bare.totals = { ...(idCount ? { idMap: idCount } : {}), ...(issueCount ? { issues: issueCount } : {}) }
  if (r.errors?.length) bare.errors = r.errors.slice(0, 5).map(clipErr)
  return JSON.stringify(bare)
}

export interface BoardCtx {
  runId: string
  deadline: number
  /** drawingStore generation pinned when the command was claimed (./surface); absent = now. */
  generation?: number
}

type Built =
  | { kind: 'stale'; revision: string }
  | { kind: 'invalid'; errors: string[] }
  | { kind: 'ok'; before: SceneLike; edit: Awaited<ReturnType<XuanAgentCore['edit']>> }

export async function runBoardEdit(raw: Record<string, unknown>, ctx: BoardCtx, core?: XuanAgentCore | null): Promise<BoardExecResult> {
  const pinned = ctx.generation ?? drawingGeneration()
  const path = boardPath(raw.path)
  const expected = typeof raw.expectedRevision === 'string' ? raw.expectedRevision : ''
  if (!path || !expected) return { ok: false, code: 'invalid_args', error: 'board edit needs a vault-relative .excalidraw.md path and expectedRevision' }
  const refused = vaultRefusal(raw, pinned)
  if (refused) return refused
  const runId = typeof raw.runId === 'string' && raw.runId ? raw.runId : ctx.runId
  const agent = core === undefined ? await loadXuanAgent() : core
  if (!agent) return UNSUPPORTED
  const req = {
    ops: Array.isArray(raw.ops) ? (raw.ops as BoardOp[]) : undefined,
    mermaid: typeof raw.mermaid === 'string' && raw.mermaid.trim() ? raw.mermaid : undefined,
    graph: obj(raw.graph) as BoardGraph | undefined,
    at: obj(raw.at) as Parameters<XuanAgentCore['edit']>[1]['at'],
  }
  if (!req.ops?.length && !req.mermaid && !req.graph) return reply({ status: 'invalid', errors: ['Nothing to do: give ops, mermaid or graph.'] })

  // generation: pinned at claim time, so a vault switched to while Xuan loaded / the edit was computed fails as `root`.
  const r = await writeDrawingConfirmed<Built>(path, async ({ scene }) => {
    const current = boardRevision(scene.elements)
    if (current !== expected) return { value: { kind: 'stale', revision: current } }
    const edit = await agent.edit(scene, req)
    if (edit.errors?.length) return { value: { kind: 'invalid', errors: edit.errors } }
    return { scene: edit.scene, value: { kind: 'ok', before: scene, edit } }
  }, { hint: { agentTurn: runId }, deadline: ctx.deadline - POST_MARGIN_MS, generation: pinned })

  switch (r.status) {
    case 'written': {
      if (r.value.kind !== 'ok') break
      const revision = boardRevision(r.scene.elements)
      try {
        recordAgentWrite(runId, path, r.value.before, r.scene, revision)
      } catch {
        /* the write stands; only this device's undo is lost */
      }
      rememberTurnScene(path, revision, r.scene) // the chat card's thumbnail of this turn
      const { idMap, changed, issues } = r.value.edit
      return { ok: true, text: fitReply({ status: 'ok', revision, idMap, changed, issues }) }
    }
    case 'declined':
      return r.value.kind === 'stale'
        ? reply({ status: 'stale', revision: r.value.revision })
        : r.value.kind === 'invalid' ? { ok: true, text: fitReply({ status: 'invalid', errors: r.value.errors }) } : reply({ status: 'invalid', errors: ['Nothing was written.'] })
    case 'missing':
      return reply({ status: 'missing' })
    case 'corrupt':
      return reply({ status: 'invalid', errors: ['The board file could not be read as a drawing; it was left unchanged.'] })
    case 'changed':
      // The user changed elements while the edit was computed: their edit is on its way to disk, re-read and re-plan.
      return reply({ status: 'stale' })
    case 'failed':
      if (r.reason === 'conflict') return reply({ status: 'stale' })
      if (r.reason === 'deadline') return { ok: false, code: 'timeout', error: 'The edit took too long and was not written.' }
      // Lost the vault before writing (no error text) = nothing written; after the write was sent it stays "unknown" below.
      if (r.reason === 'root' && !r.error) return WRONG_VAULT
      return { ok: false, code: 'write_failed', error: `The board was not written${r.error ? `: ${r.error}` : '.'}` }
  }
  return { ok: false, code: 'write_failed', error: 'The board was not written.' }
}

export async function runBoardLook(raw: Record<string, unknown>, core?: XuanAgentCore | null, ctx: Pick<BoardCtx, 'generation'> = {}): Promise<BoardExecResult> {
  const pinned = ctx.generation ?? drawingGeneration()
  const path = boardPath(raw.path)
  if (!path) return { ok: false, code: 'invalid_args', error: 'board look needs a vault-relative .excalidraw.md path' }
  const refused = vaultRefusal(raw, pinned)
  if (refused) return refused
  const agent = core === undefined ? await loadXuanAgent() : core
  if (!agent) return UNSUPPORTED
  // What the user sees: pending canvas strokes first (no-op when the board is not open here).
  await useDrawStore.getState().flush(path).catch(() => {})
  const fresh = await amadeus.readDrawing(path, path)
  if (pinned !== drawingGeneration()) return WRONG_VAULT // read from a vault switched to meanwhile: not the engine's board
  if (fresh.status !== 'ok' || fresh.path.replace(/\\/g, '/') !== path) return reply({ status: 'missing' })
  const parsed = parseDrawing(fresh.source)
  let scene: SceneLike | null = null
  try {
    scene = parsed ? (JSON.parse(parsed.sceneJson) as SceneLike) : null
  } catch {
    scene = null
  }
  if (!scene) return { ok: false, code: 'unreadable', error: 'The board file could not be read as a drawing.' }
  const frame = typeof raw.frame === 'string' && raw.frame ? raw.frame : undefined
  const ids = Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string').slice(0, 500) : undefined
  let maxSize = Math.min(2400, Math.max(256, typeof raw.maxSize === 'number' && Number.isFinite(raw.maxSize) ? Math.round(raw.maxSize) : 1600))
  for (let i = 0; i < 4; i++) {
    const shot = await agent.render(scene, { frame, ids: ids?.length ? ids : undefined, maxSize, theme: 'light' })
    if (!shot) return reply({ status: 'empty' })
    if (shot.dataUrl.length <= MAX_IMAGE && IMAGE_RE.test(shot.dataUrl)) return reply({ status: 'ok', width: shot.width, height: shot.height }, shot.dataUrl)
    if (!/^data:image\/(png|jpeg);base64,/.test(shot.dataUrl)) break
    maxSize = Math.floor(maxSize * 0.7)
  }
  return { ok: false, code: 'too_large', error: 'The board could not be rendered small enough to send.' }
}

export function runBoardOp(op: BoardClientOp, args: Record<string, unknown>, ctx: BoardCtx): Promise<BoardExecResult> {
  return op === 'edit' ? runBoardEdit(args, ctx) : runBoardLook(args, undefined, ctx)
}

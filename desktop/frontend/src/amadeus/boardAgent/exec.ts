/**
 * Runs one whiteboard client command (contract tangu-agent/src/contracts/board.ts) on this device:
 * - `edit`: Xuan's agent core computes the new scene, drawingStore.writeDrawingConfirmed writes it (stale writes refused,
 *   never merged), the journal keeps pre-images for the chat card's undo. Answer = BoardEditReply in `text`.
 * - `look`: renders the board (as it is now, pending canvas edits flushed) to a PNG. Answer = BoardLookReply + `image`.
 *
 * Domain answers (ok / stale / invalid / missing / empty) are `ok: true` with the reply JSON in `text`; `ok: false` + code
 * only when the action itself could not run (unsupported Xuan, bad args, write error, timeout).
 * Every text here is model-facing (English).
 */
import { boardRevision, type BoardEditReply, type BoardLookReply, type BoardClientOp, type BoardGraph, type BoardOp } from '../../../../../tangu-agent/src/contracts/board'
import { isDrawingPath, parseDrawing } from '@amadeus-shared/excalidraw/format'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { amadeus } from '../api'
import { loadXuanAgent, type XuanAgentCore } from '../blocks/excalidraw/xuanRuntime'
import { useDrawStore, writeDrawingConfirmed } from '../store/drawingStore'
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
const reply = (r: BoardEditReply | BoardLookReply, image?: string): BoardExecResult => ({ ok: true, text: JSON.stringify(r), ...(image ? { image } : {}) })
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

/** Vault-relative, forward slashes, no `..` / absolute paths: the engine resolves it; anything else is refused. */
export function boardPath(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const p = v.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!p || p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.split('/').some((s) => s === '..' || s === '')) return null
  return isDrawingPath(p) ? p : null
}

/** Keep the reply JSON under the engine's text cap: a cut JSON would read as a failed action although the board was written. */
export function fitReply(r: BoardEditReply): string {
  let text = JSON.stringify(r)
  if (text.length <= MAX_TEXT) return text
  const slim: BoardEditReply = { ...r, issues: r.issues?.slice(0, 20), errors: r.errors?.slice(0, 20) }
  text = JSON.stringify(slim)
  if (text.length <= MAX_TEXT) return text
  delete slim.issues
  text = JSON.stringify(slim)
  if (text.length <= MAX_TEXT || !slim.idMap) return text
  const ids = Object.entries(slim.idMap)
  while (ids.length && JSON.stringify({ ...slim, idMap: Object.fromEntries(ids) }).length > MAX_TEXT) ids.length >>= 1
  return JSON.stringify({ ...slim, idMap: Object.fromEntries(ids) })
}

type Built =
  | { kind: 'stale'; revision: string }
  | { kind: 'invalid'; errors: string[] }
  | { kind: 'ok'; before: SceneLike; edit: Awaited<ReturnType<XuanAgentCore['edit']>> }

export async function runBoardEdit(raw: Record<string, unknown>, ctx: { runId: string; deadline: number }, core?: XuanAgentCore | null): Promise<BoardExecResult> {
  const path = boardPath(raw.path)
  const expected = typeof raw.expectedRevision === 'string' ? raw.expectedRevision : ''
  if (!path || !expected) return { ok: false, code: 'invalid_args', error: 'board edit needs a vault-relative .excalidraw.md path and expectedRevision' }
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

  const r = await writeDrawingConfirmed<Built>(path, async ({ scene }) => {
    const current = boardRevision(scene.elements)
    if (current !== expected) return { value: { kind: 'stale', revision: current } }
    const edit = await agent.edit(scene, req)
    if (edit.errors?.length) return { value: { kind: 'invalid', errors: edit.errors } }
    return { scene: edit.scene, value: { kind: 'ok', before: scene, edit } }
  }, { hint: { agentTurn: runId }, deadline: ctx.deadline - POST_MARGIN_MS })

  switch (r.status) {
    case 'written': {
      if (r.value.kind !== 'ok') break
      const revision = boardRevision(r.scene.elements)
      try {
        recordAgentWrite(runId, path, r.value.before, r.scene, revision)
      } catch {
        /* the write stands; only this device's undo is lost */
      }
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
      return { ok: false, code: 'write_failed', error: `The board was not written${r.error ? `: ${r.error}` : '.'}` }
  }
  return { ok: false, code: 'write_failed', error: 'The board was not written.' }
}

export async function runBoardLook(raw: Record<string, unknown>, core?: XuanAgentCore | null): Promise<BoardExecResult> {
  const path = boardPath(raw.path)
  if (!path) return { ok: false, code: 'invalid_args', error: 'board look needs a vault-relative .excalidraw.md path' }
  const agent = core === undefined ? await loadXuanAgent() : core
  if (!agent) return UNSUPPORTED
  // What the user sees: pending canvas strokes first (no-op when the board is not open here).
  await useDrawStore.getState().flush(path).catch(() => {})
  const fresh = await amadeus.readDrawing(path, path)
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

export function runBoardOp(op: BoardClientOp, args: Record<string, unknown>, ctx: { runId: string; deadline: number }): Promise<BoardExecResult> {
  return op === 'edit' ? runBoardEdit(args, ctx) : runBoardLook(args)
}

/**
 * Client surface for the whiteboard tools (ns `board`, capability `board.agent`; contract tangu-agent/src/contracts/board.ts).
 * Modelled on services/pluginSandboxSurface.ts: the engine's board_edit / board_look send a `client_cmd`, this window
 * claims it (digest + claimant → nonce), runs it through Xuan's agent core (./exec) and answers `result` before the deadline.
 * The engine's pending table stays the only authority: no nonce, nothing runs.
 *
 * capabilities() must be synchronous and must not load the 6 MB engine at startup, so it decides cheaply:
 * - a renderer already loaded in this window is the truth (it stays for the window's life, see xuanRuntime);
 * - otherwise the Xuan version this window would load right now (xuanSource.currentXuanSource: a synchronous read, so the
 *   first run after launch sees the installed build as soon as plugin discovery has found it) ≥ AGENT_MIN_XUAN.
 * exec still verifies `agent` and answers `unsupported` when it is not there (e.g. the installed build failed and the
 * packaged one loaded instead).
 */
import { registerClientSurface } from '../../services/clientSurfaces'
import { postClientAction } from '../../services/agentRunService'
import { targetForSession } from '../../services/engine/targets'
import { BOARD_CAPABILITY, BOARD_NS, isBoardClientOp } from '../../../../../tangu-agent/src/contracts/board'
import { currentXuanSource } from '../blocks/excalidraw/xuanSource'
import { loadedXuanAgent } from '../blocks/excalidraw/xuanRuntime'
import { amadeus } from '../api'
// Static on purpose: the vault-switch subscriber that bumps the generation must be installed before a command is claimed.
import { drawingGeneration } from '../store/drawingStore'

/** First Forsion-Xuan release whose renderer exposes `agent` (v1). */
export const AGENT_MIN_XUAN = '0.2.0'

/** Numeric major.minor.patch comparison; a pre-release tag counts as its base version (exec re-checks anyway). */
export function versionAtLeast(version: string, min: string): boolean {
  const parse = (v: string): number[] => (v.split('-')[0] ?? '').split('.').map((x) => Number.parseInt(x, 10) || 0)
  const a = parse(version)
  const b = parse(min)
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return true
}

export function boardAgentCapabilities(): string[] {
  if (!amadeus) return []
  const core = loadedXuanAgent()
  if (core !== undefined) return core ? [BOARD_CAPABILITY] : []
  try {
    return versionAtLeast(currentXuanSource().version, AGENT_MIN_XUAN) ? [BOARD_CAPABILITY] : []
  } catch {
    return []
  }
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const claimantId = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')

export async function execBoardCommand({ runId, ackId, body }: { runId: string; ackId: string; body: string }): Promise<void> {
  let cmd: { runId?: unknown; sessionId?: unknown; ackId?: unknown; ns?: unknown; op?: unknown; args?: unknown }
  try { cmd = JSON.parse(body) } catch { return }
  // Early filter only (a body for another run / ack would 410 on claim).
  if (cmd.runId !== runId || cmd.ackId !== ackId || cmd.ns !== BOARD_NS) return
  const sessionId = typeof cmd.sessionId === 'string' ? cmd.sessionId : undefined
  const target = targetForSession(sessionId)
  // Pinned at claim time: exec refuses (wrong_vault) if this window switches vaults before the write.
  const generation = drawingGeneration()
  const claim = await postClientAction(target, runId, ackId, { phase: 'claim', digest: await sha256Hex(body), claimant: claimantId() })
  const nonce = typeof claim?.nonce === 'string' ? claim.nonce : ''
  if (!nonce) return
  const deadline = Date.now() + Math.min(typeof claim?.execMs === 'number' ? claim.execMs : 20_000, 120_000)
  const args = cmd.args && typeof cmd.args === 'object' && !Array.isArray(cmd.args) ? (cmd.args as Record<string, unknown>) : {}
  const op = cmd.op
  const r = isBoardClientOp(op)
    ? await import('./exec')
      .then((m) => m.runBoardOp(op, args, { runId, deadline, generation }))
      .catch((e: unknown) => ({ ok: false, code: 'error', error: e instanceof Error ? e.message : String(e) }))
    : { ok: false, code: 'unsupported', error: `unknown board action "${String(op)}"` }
  // Past the engine's deadline it has already settled the call (no_report); a late answer would only 410.
  if (Date.now() > deadline) return
  await postClientAction(target, runId, ackId, { phase: 'result', nonce, ...r })
}

export function installBoardAgentSurface(): void {
  registerClientSurface(BOARD_NS, { capabilities: boardAgentCapabilities, exec: execBoardCommand })
}

import type { OnlineVaultRef } from './ipc'

export const ONLINE_LANDING_CHECK_MS = 120_000

export const ONLINE_LANDING_IPC = {
  mounted: 'amadeus:landing-mounted',
  track: 'amadeus:landing-track',
  tracked: 'amadeus:landing-tracked',
  seal: 'amadeus:landing-seal',
  stop: 'amadeus:landing-stop',
  wait: 'amadeus:landing-wait',
  release: 'amadeus:landing-release',
  prepare: 'amadeus:landing-prepare',
  prepared: 'amadeus:landing-prepared',
  released: 'amadeus:landing-released',
} as const

export interface OnlineWriteReceipt {
  path: string
  fileId: string
  seq: number
  hash: string
}

export interface OnlineLandingSeal {
  id: string
  sealedAt: number
  receipts: OnlineWriteReceipt[]
  uncertain: string[]
  hidden: string[]
}

export interface OnlineLandingDownload {
  libraryId: string
  bindingId: string
  root: string
}

export type OnlineLandingSealOptions = Partial<Pick<OnlineLandingDownload, 'bindingId' | 'root'>> & { deadlineAt?: number }

export type LandingScope = { kind: 'online'; ref: OnlineVaultRef } | { kind: 'local'; root: string }

export type OnlineLandingPrepare = LandingScope & { id: string }

export interface OnlineLandingWait {
  state: 'waiting'
  id: string
}

export interface OnlineLandingRound {
  startedAt: number
  endedAt: number
}

export interface OnlineLandingCommit {
  id: string
  ref: OnlineVaultRef
  binding: { id: string; root: string; generation: number }
  round: OnlineLandingRound
}

const ROUND_START_BLOCKERS: ReadonlySet<unknown> = new Set([
  'root_missing', 'root_renamed', 'double_engine',
  'vault_moving', 'vault_moved_duplicate', 'move_in_progress', 'cloud_deleted',
])

export function isOnlineLandingBlocked(reason: unknown): boolean {
  return ROUND_START_BLOCKERS.has(reason)
}

export function parseOnlineLandingRound(raw: unknown): OnlineLandingRound | null {
  const round = raw as Partial<OnlineLandingRound> | null
  if (typeof round?.startedAt !== 'number' || !Number.isSafeInteger(round.startedAt) ||
    typeof round.endedAt !== 'number' || !Number.isSafeInteger(round.endedAt) || round.endedAt < round.startedAt) return null
  return { startedAt: round.startedAt, endedAt: round.endedAt }
}

export function sameOnlineLandingRound(a: Partial<OnlineLandingRound> | null | undefined, b: OnlineLandingRound): boolean {
  return a?.startedAt === b.startedAt && a.endedAt === b.endedAt
}

export function sameOnlineLibrary(a: OnlineVaultRef | null | undefined, b: OnlineVaultRef): boolean {
  return !!a && a.account === b.account && a.vaultId === b.vaultId && a.libraryId === b.libraryId && a.prefix === b.prefix
}

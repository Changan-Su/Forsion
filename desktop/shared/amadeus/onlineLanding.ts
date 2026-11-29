import type { OnlineVaultRef } from './ipc'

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

export type LandingScope = { kind: 'online'; ref: OnlineVaultRef } | { kind: 'local'; root: string }

export type OnlineLandingPrepare = LandingScope & { id: string }

export interface OnlineLandingWait {
  state: 'waiting'
  id: string
}

export interface OnlineLandingCommit {
  id: string
  ref: OnlineVaultRef
  binding: { id: string; root: string; generation: number }
}

export function sameOnlineLibrary(a: OnlineVaultRef | null | undefined, b: OnlineVaultRef): boolean {
  return !!a && a.account === b.account && a.vaultId === b.vaultId && a.libraryId === b.libraryId && a.prefix === b.prefix
}

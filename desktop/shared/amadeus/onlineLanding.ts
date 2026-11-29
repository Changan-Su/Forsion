import type { OnlineVaultRef } from './ipc'

export const ONLINE_LANDING_IPC = {
  mounted: 'amadeus:landing-mounted',
  track: 'amadeus:landing-track',
  tracked: 'amadeus:landing-tracked',
  seal: 'amadeus:landing-seal',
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

export interface OnlineLandingPrepare {
  id: string
  ref: OnlineVaultRef
}

export function sameOnlineLibrary(a: OnlineVaultRef | null | undefined, b: OnlineVaultRef): boolean {
  return !!a && a.account === b.account && a.vaultId === b.vaultId && a.libraryId === b.libraryId && a.prefix === b.prefix
}

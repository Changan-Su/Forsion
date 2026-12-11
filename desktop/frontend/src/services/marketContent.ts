/**
 * Content add-ons in this vault (plugin add-ons phase 3, C7): the renderer half. The main process does the checking,
 * copying and removing (electron/marketContentIpc.ts); this file only says which item, which folder, and which vault
 * the user was looking at.
 *
 * Where the files go: the work folder of the item's effective id `market-<item id>`, read the same way as a plugin's
 * `ctx.app.workFolder()` (the user's custom folder first, else `Plugins/market-<item id>`). Never built by hand.
 * Files are only touched after a click in this vault on this device: restoring subscriptions never places content, and
 * an unreadable subscription list or a missing record never removes anything.
 */
import { setActiveSpace, useSpaceStore } from '@lcl/engine'
import { pluginWorkFolder } from '@amadeus/plugins/pluginStore'
import { locateInSidebar, sidebarHasNoteTree } from '../amadeusLocate'
import type { ContentInstallResult, ContentItemState, ContentRemovePlan, ContentRemoveResult, ContentStateAnswer } from '../../../shared/marketContent'
import type { AmadeusSyncStatus } from '../types'
import { windowKind } from '../windowKind'

/** The work folder this item's files go into (relative to the vault). */
export const contentFolderOf = (itemId: string): string => pluginWorkFolder(`market-${itemId}`)

/** Placing content exists on the desktop only (phones and the web cannot write into a local vault). */
export const canPlaceContent = (): boolean => !window.tangu?.mobile && !!window.tangu?.marketContentInstall && !!window.tangu?.marketContentState

/** This vault and these items as they stand; null = could not be asked (no bridge, or the call failed). */
export async function readContentState(itemIds: readonly string[]): Promise<ContentStateAnswer | null> {
  const ask = window.tangu?.marketContentState
  if (!ask) return null
  try { return await ask(itemIds.map((itemId) => ({ itemId, folder: contentFolderOf(itemId) }))) } catch { return null }
}

/** What an item looks like here: placed (this device has a record), there (the folder is there without a record), absent. */
export type ContentHere = 'placed' | 'there' | 'absent' | 'unknown' | 'noVault'
export function contentHere(state: ContentStateAnswer | null, itemId: string): ContentHere {
  if (!state) return 'unknown'
  if (!state.vault) return 'noVault'
  const it: ContentItemState | undefined = state.items[itemId]
  if (!state.ledger || !it || it.unclear || it.folder === 'unknown') return 'unknown'
  // placed = a copy this device recorded is still there (one moved away or trashed in the tree no longer counts)
  if (it.records.some((r) => r.present === 'present')) return 'placed'
  if (it.records.some((r) => r.present === 'unknown')) return 'unknown'
  return it.folder === 'present' ? 'there' : 'absent'
}

/** Copy the item's files into the vault the user looked at (`state`). `copy` = beside the existing folder, never over it. */
export async function placeContentFiles(itemId: string, state: ContentStateAnswer, opts: { version?: string; copy?: boolean } = {}): Promise<ContentInstallResult> {
  const place = window.tangu?.marketContentInstall
  if (!place || !state.vault) return { ok: false, code: state.reason ?? 'no-vault' }
  return place(itemId, { folder: contentFolderOf(itemId), vault: state.vault.root, ...(opts.version ? { version: opts.version } : {}), ...(opts.copy ? { copy: true } : {}) })
}

export async function contentRemovePlan(itemId: string, state: ContentStateAnswer | null): Promise<ContentRemovePlan> {
  const ask = window.tangu?.marketContentRemovePlan
  if (!ask || !state?.vault) return { vault: false, reason: state?.reason ?? 'no-vault', records: [] }
  return ask(itemId, state.vault.root)
}

export async function removeContentFiles(itemId: string, state: ContentStateAnswer | null): Promise<ContentRemoveResult> {
  const run = window.tangu?.marketContentRemove
  if (!run || !state?.vault) return { vault: false, reason: state?.reason ?? 'no-vault', trashed: 0, kept: 0, folders: [] }
  return run(itemId, state.vault.root)
}

export const dismissContentVersion = (itemId: string, version: string): Promise<boolean> =>
  window.tangu?.marketContentDismiss?.(itemId, version).catch(() => false) ?? Promise.resolve(false)

/** A newer release than every copy placed in this vault, not dismissed: offered as "save a new copy" / "leave it". */
export function newerContent(it: ContentItemState | undefined, latest: string | null | undefined, compare: (a: string, b: string) => number | null): string | null {
  const here = it?.records.filter((r) => r.present === 'present') ?? []
  if (!it || !latest || !here.length || it.dismissed === latest) return null
  return here.every((r) => !r.version || (compare(latest, r.version) ?? 0) > 0) ? latest : null
}

/**
 * The per-file limit of the vault sync that covers `root`, as the sync engine (Forsion Extend) reports it for this
 * account (`maxFileBytes`, by plan); null = it does not say (an older engine, the new sync, not read yet). Text notes
 * have their own limit inside the engine that it does not report: they are not counted here.
 */
export function syncFileLimit(statuses: Record<string, AmadeusSyncStatus>, root: string, same: (a: string, b: string) => boolean): number | null {
  const limits = Object.values(statuses)
    .filter((s) => s && s.enabled && (!s.binding || same(s.binding, root)))
    .map((s) => s.maxFileBytes)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0)
  return limits.length ? Math.min(...limits) : null
}
const TEXT_NOTE = /\.(md|markdown)$/i
/** How many of the placed files are over the sync's per-file limit (text notes not counted: see syncFileLimit). */
export const overSyncLimit = (sizes: ReadonlyArray<{ path: string; bytes: number }>, limit: number | null): number =>
  limit ? sizes.filter((f) => !TEXT_NOTE.test(f.path) && f.bytes > limit).length : 0

/**
 * Show a folder in the notes tree: in the main window, switch to Notes when the current Space has no note tree and
 * locate it; from the Store's own window, the main window does it ('reveal-in-tree').
 */
export function revealInTree(path: string): void {
  if (windowKind() !== 'main' && window.tangu?.requestMainAction) { window.tangu.requestMainAction('reveal-in-tree', path); return }
  revealHere(path)
}
export function revealHere(path: string): void {
  if (!sidebarHasNoteTree() && useSpaceStore.getState().spaces.some((x) => x.id === NOTES_SPACE)) setActiveSpace(NOTES_SPACE)
  locateInSidebar(path)
}
const NOTES_SPACE = 'amadeus'

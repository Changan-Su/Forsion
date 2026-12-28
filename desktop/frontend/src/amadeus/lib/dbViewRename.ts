import { contentStorageKey } from '@lcl/engine/contentStorageScope'
import { resolveViewSelector, selectorForView, viewsOf } from '@amadeus-shared/db/schema'
import { mapViewEmbeds } from '@amadeus-shared/db/viewEmbeds'
import { textFingerprint } from '@amadeus-shared/writeConflict'
import { amadeus } from '../api'
import { pluginNoteOwnership } from '../plugins/pluginStore'
import { useDbStore } from '../store/dbStore'
import { flushNoteForReplace, holdLegacyForReplace, usePageStore } from '../store/pageStore'
import { announceUnifiedWrite, hasDirtyUnifiedPath, holdUnifiedPath } from '../unified/lifecycle'
import { readNoteLocked } from '../unified/viewMemory'
import { readDraft } from '../unified/writeSafety'
import { isReplaceNotePath } from './noteReplaceMatches'
import { toastRenameRewriteFailed } from './renameLinksToast'

/** Persist updated Markdown even in closed pages. The table also remembers legacy selectors for
 * offline copies, dirty editors and concurrently changed notes that the guarded write skips. */
export async function propagateDbViewRename(root: string, dbPath: string, id: string, oldName: string): Promise<void> {
  const scope = contentStorageKey(root)
  const sameScope = () => usePageStore.getState().vaultRoot === root && contentStorageKey(root) === scope
  const failed: string[] = []
  try {
    await useDbStore.getState().flushAll(true)
    if (!sameScope()) return
    await flushNoteForReplace()
    if (!sameScope()) return
    const paths = amadeus.noteReplaceCandidates ? await amadeus.noteReplaceCandidates(oldName) : await amadeus.listPages()
    notes: for (const path of new Set(paths)) {
      if (!sameScope()) return
      if (!isReplaceNotePath(path) || readNoteLocked(root, path) || pluginNoteOwnership(root)(path)) continue
      let held: Awaited<ReturnType<typeof holdLegacyForReplace>> | undefined
      let releaseUnified: Awaited<ReturnType<typeof holdUnifiedPath>> | undefined
      let wrote = false
      try {
        held = await holdLegacyForReplace(path)
        if (!sameScope()) return
        const snapshot = amadeus.readNoteReplaceSource ? await amadeus.readNoteReplaceSource(path) : { source: await amadeus.readTextFile(path), fileId: undefined }
        if (!snapshot?.source || !sameScope()) continue
        const targets = new Set<string>()
        mapViewEmbeds(snapshot.source, oldName, ref => { targets.add(ref); return undefined })
        const selectors = new Map<string, string>()
        for (const ref of targets) {
          if (!sameScope()) return
          const entry = await amadeus.readDatabase(path, ref)
          if (entry.status === 'missing' && entry.reason === 'unknown') {
            failed.push(path)
            continue notes
          }
          if (entry.status !== 'ok' || entry.path !== dbPath) continue
          const views = viewsOf(entry.data)
          const view = resolveViewSelector(views, oldName)
          if (view?.id === id) selectors.set(ref, selectorForView(views, view))
        }
        const next = mapViewEmbeds(snapshot.source, oldName, ref => selectors.get(ref))
        if (next === snapshot.source || !sameScope()) continue
        releaseUnified = await holdUnifiedPath(path)
        if (!sameScope()) return
        if (held.dirty() || hasDirtyUnifiedPath(path) || readDraft(root, path, undefined, () => false)) { failed.push(path); continue }
        const result = await amadeus.writeTextFile(path, next, { base: textFingerprint(snapshot.source), expectedRoot: root, expectedFileId: snapshot.fileId, strictExisting: true })
        wrote = !!result?.ok
        if (!wrote) failed.push(path)
      } catch { failed.push(path) }
      finally {
        await releaseUnified?.(null)
        await held?.release(wrote && sameScope())
        if (wrote && sameScope()) announceUnifiedWrite(path, {})
      }
    }
  } catch { failed.push(dbPath) }
  if (sameScope()) toastRenameRewriteFailed(failed)
}

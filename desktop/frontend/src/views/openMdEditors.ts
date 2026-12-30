/** Workspace `.md` tabs (MdFileEditor) and stores with unsaved changes in this window.
 *
 *  An editor holds the last ~1s of typing (the editor's 200ms listener window, then an 800ms save debounce). Closing
 *  the tab saves it on unmount, but React cleanup never runs when the whole page goes away:
 *   - app quit: the host asks first (`onQuitSave`) and waits (capped) — the usual exit is app.exit, which destroys the
 *     windows without unload events (check:wsfileflush, quit phase);
 *   - window reload (renderer recovery, Cmd+R) / window close: `pagehide` (and `beforeunload`) save synchronously, so
 *     a reloaded page never reads the file before the write landed;
 *   - reloadWindow(): saves first, then asks the host to reload.
 *  Stores handle their own unload events. Quit and reloadWindow() wait for both tabs and stores.
 *  No imports: reloadWindow.ts loads this early. */

/** In-flight writes by path: MdFileEditor's saves register here and readers wait for the write to land first,
 *  so a remount / reload never reads the file before the outgoing editor's save is on disk. */
export const pendingWrites = new Map<string, Promise<unknown>>()

/** Registers a write on `path`. Readers wait for every write still outstanding on the path (two tabs of the same file
 *  each have their own), not only the latest one; the entry goes once all of them settled. */
export function trackWrite(path: string, write: Promise<unknown>): void {
  const settled = write.then(() => {}, () => {})
  const prev = pendingWrites.get(path)
  const all = prev ? Promise.all([prev, settled]).then(() => {}) : settled
  pendingWrites.set(path, all)
  void all.then(() => { if (pendingWrites.get(path) === all) pendingWrites.delete(path) })
}

export interface OpenMdEditor {
  /** Hand over what the editor holds and save it (CAS; conflict / failure → sidecar). The write starts synchronously. */
  save(): Promise<void>
  /** Same for a page that is going away: returns once the host wrote it (or the sidecar). */
  saveSync(): void
  /** The latest text still needs to reach the file or a sidecar. */
  unsaved?(): boolean
}

/** All participants share at most three save rounds. Each round waits for every save before rechecking. */
interface QuitSaveParticipant {
  /** Host reloads use the normal leave handlers for note editors. */
  quitOnly?: boolean
  /** On retry, count pending writes and edits, excluding idle ink holders. */
  unsaved(retry?: boolean): boolean
  save(): Promise<void>
}

const editors = new Set<OpenMdEditor>()
const dirty = new Set<QuitSaveParticipant>()
let installed = false

function install(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const onLeave = (): void => {
    for (const e of [...editors]) {
      try { e.saveSync() } catch { /* the next editor still saves */ }
    }
  }
  window.addEventListener('pagehide', onLeave)
  // Never sets returnValue: in Electron that silently keeps the window from closing.
  window.addEventListener('beforeunload', onLeave)
  window.tangu?.onQuitSave?.(async () => {
    // A closing tab unregisters as soon as its last save attempt settles, even on failure.
    const tabs = [...editors]
    await saveInRounds('quit')
    // A notebook can keep an idle pen holder registered even after all strokes reached disk.
    return !pendingWrites.size && !tabs.some(e => e.unsaved?.()) && ![...dirty].some(p => p.unsaved(true))
  })
}

// The host keeps only the last count from each window.
function report(): void {
  if (typeof window !== 'undefined') window.tangu?.reportOpenEditors?.(editors.size + dirty.size)
}

/** Call the returned function synchronously when the store may have gained or finished work. */
export function registerQuitSave(participant: QuitSaveParticipant): () => void {
  install()
  const changed = (): void => {
    const active = participant.unsaved()
    if (active === dirty.has(participant)) return
    if (active) dirty.add(participant)
    else dirty.delete(participant)
    report()
  }
  changed()
  return changed
}

export function registerOpenMdEditor(e: OpenMdEditor): () => void {
  install()
  editors.add(e)
  report()
  return () => {
    if (editors.delete(e)) report()
  }
}

async function saveInRounds(reason: 'quit' | 'reload'): Promise<void> {
  const tabs = [...editors].map(async (e) => e.save())
  for (let round = 0; round < 3; round++) {
    const saves: Promise<unknown>[] = []
    for (const p of [...dirty]) {
      if (reason === 'reload' && p.quitOnly) continue
      try {
        if (p.unsaved(round > 0)) saves.push(p.save())
      } catch (error) { saves.push(Promise.reject(error)) }
    }
    if (round === 0) saves.push(...tabs, ...pendingWrites.values())
    if (!saves.length) return
    await Promise.allSettled(saves)
  }
}

/** Includes writes still in flight from a recently closed tab. Returns null when callers can proceed
 *  synchronously. A failed save must not prevent another save or the quit acknowledgement. */
export function saveOpenMdEditors(): Promise<void> | null {
  if (!editors.size && !pendingWrites.size && ![...dirty].some(p => !p.quitOnly)) return null
  return saveInRounds('reload')
}

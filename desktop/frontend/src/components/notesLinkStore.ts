import { create } from 'zustand'
import type { UnitNotesLink } from '../types'

const POLL_MS = 2000
interface NotesLinkState {
  /** null = nothing to show: not such a page, or the Unit has no answer. */
  link: UnitNotesLink | null
  load(details?: boolean): Promise<void>
  connect(): Promise<void>
}
let timer: ReturnType<typeof setTimeout> | null = null
let changes = 0
let entered = false

export const useNotesLink = create<NotesLinkState>((set, get) => {
  // Polls only while the first sync runs. A failed read keeps the last answer and tries again.
  const poll = (): void => {
    if (timer) clearTimeout(timer)
    timer = get().link?.merging ? setTimeout(() => { void get().load().finally(poll) }, POLL_MS) : null
  }
  return {
    link: null,
    load: async (details = false) => {
      const read = window.tangu?.notesLink
      if (!read) return
      const at = changes
      try {
        const link = await read(details)
        if (at !== changes) return // answered before the click that has since changed it
        const cloud = link?.cloud ?? get().link?.cloud
        set({ link: link && link.state === 'disconnected' && cloud ? { ...link, cloud } : link })
        if (!timer) poll()
      } catch { /* keep what is shown */ }
    },
    connect: async () => {
      const go = window.tangu?.connectNotes
      if (!go) throw new Error('UNAVAILABLE')
      changes++
      try { set({ link: await go() }) }
      catch (error) {
        // The answer may have been lost after the Unit connected.
        await get().load()
        if (get().link?.state !== 'connected') throw error
      } finally { changes++ }
      poll()
    },
  }
})

/** Read once per page entry, however many entries are on it. */
export function notesLinkEntry(): void {
  if (entered || !window.tangu?.notesLink) return
  entered = true
  void useNotesLink.getState().load()
}
export const notesLinkError = (error: unknown): string => (error as { code?: string } | null)?.code ?? 'FAILED'
/** Tests only: a fresh page. */
export function resetNotesLink(): void {
  if (timer) clearTimeout(timer)
  timer = null; entered = false; changes++
  useNotesLink.setState({ link: null })
}

/** What an interface page still holds, for whoever wants to drop it while nobody looks at it
 *  (desktop/frontend/src/services/pageRelease.ts asks; the account's own cloud Unit in the background is why).
 *
 *  Anything that lives only in the page registers here: `holdPageRelease` for what cannot be saved or cut short
 *  (unsent text, a call, an upload), `savePageBeforeRelease` for what can. Not sure = the page stays.
 *  The Agent interface can be a bundle of its own with its own copy of this file: the lists live on globalThis. */

export type PageHold = () => boolean | Promise<boolean>
export type PageSave = () => unknown

interface PageReleaseState {
  holds: Set<PageHold>
  saves: Set<PageSave>
  /** Whether an Agent is running. null = the Agent interface has not said yet: nobody knows. */
  runs: PageHold | null
}

export function pageReleaseState(): PageReleaseState {
  const at = globalThis as { __forsionPageRelease?: PageReleaseState }
  return at.__forsionPageRelease ??= { holds: new Set(), saves: new Set(), runs: null }
}

/** `held` returns true while the page must stay. A throw counts as true. */
export function holdPageRelease(held: PageHold): () => void {
  const { holds } = pageReleaseState()
  holds.add(held)
  return () => { holds.delete(held) }
}

/** `save` writes what the page still holds and rejects when it could not. */
export function savePageBeforeRelease(save: PageSave): () => void {
  const { saves } = pageReleaseState()
  saves.add(save)
  return () => { saves.delete(save) }
}

/** The one hold that must be there before the page may go. */
export function reportRunsForRelease(running: PageHold): void {
  pageReleaseState().runs = running
}

/** The account's own cloud Unit stays loaded in the background after its owner goes back to this computer, so a quick
 *  return finds the page as it was. An open page keeps an event stream open and the Unit can then never go to sleep:
 *  after a while away the page is let go. Other devices and shared Units are not on a sleep schedule and stay loaded.
 *
 *  The page itself says whether it can go (services/pageRelease.ts, running inside it). No answer, an older page without
 *  the question, an error or anything but `true` = keep it. */

/** Away this long, with nothing keeping the page, before it is let go. */
export const CLOUD_UNIT_RELEASE_MS = 5 * 60_000
/** Something kept it: how often to look again. Once that is over the full wait starts anew. */
export const CLOUD_UNIT_RECHECK_MS = 60_000
/** Saving goes through the relay; an answer slower than this counts as no. */
export const CLOUD_UNIT_ASK_MS = 30_000

/** Runs while the page is in the background; the returned function stops it (the owner came back). */
export function watchIdleCloudPage({ ask, release }: { ask: () => Promise<unknown>; release: () => void }): () => void {
  let stopped = false
  let kept = false
  let timer: ReturnType<typeof setTimeout>
  let limit: ReturnType<typeof setTimeout> | undefined
  const wait = (ms: number): void => { timer = setTimeout(() => { void check() }, ms) }
  const check = async (): Promise<void> => {
    const late = new Promise<unknown>((done) => { limit = setTimeout(() => done(false), CLOUD_UNIT_ASK_MS) })
    const answer = await Promise.race([Promise.resolve().then(ask), late]).catch(() => false)
    clearTimeout(limit)
    if (stopped) return
    if (answer !== true) { kept = true; wait(CLOUD_UNIT_RECHECK_MS); return }
    if (kept) { kept = false; wait(CLOUD_UNIT_RELEASE_MS); return }
    release()
  }
  wait(CLOUD_UNIT_RELEASE_MS)
  return () => { stopped = true; clearTimeout(timer); clearTimeout(limit) }
}

export interface CloudPage {
  executeJavaScript?: (code: string) => Promise<unknown>
  isCurrentlyAudible?: () => boolean
}

/** One yes / no from the page; nothing else is read out of it. Sound still playing there counts as in use. */
export async function askCloudPage(page: CloudPage | null): Promise<boolean> {
  if (!page?.executeJavaScript || page.isCurrentlyAudible?.()) return false
  return await page.executeJavaScript('window.__forsionPreparePageRelease ? window.__forsionPreparePageRelease() : false') === true
}

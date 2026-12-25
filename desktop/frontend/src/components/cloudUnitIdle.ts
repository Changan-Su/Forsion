/** The account's own cloud Unit stays loaded in the background after its owner goes back to this computer, so whatever was
 *  typed there is still there on return. Its page keeps polling and keeps an event stream open, and the Unit could then
 *  never go to sleep. So once the owner has been away for a while and nothing is running there, the main process marks
 *  that page's requests as background; the service does not count those as use. Coming back removes the mark at once.
 *  The page itself is never unloaded. Other devices and shared Units are not on a sleep schedule and are left alone. */

/** Away this long before the page may be marked. */
export const CLOUD_UNIT_AWAY_MS = 5 * 60_000
/** How often to look at what is running there, marked or not. */
export const CLOUD_UNIT_CHECK_MS = 60_000
/** Taking the mark off is tried again after this long, then twice as long each time, up to the limit. */
export const CLOUD_UNIT_RETRY_MS = 1000
export const CLOUD_UNIT_RETRY_MAX_MS = 30_000
/** An answer slower than this counts as unknown. */
export const CLOUD_UNIT_ASK_MS = 45_000

/** idle: nothing running. asleep: the service says the Unit is asleep. offline: the request never got an answer.
 *  busy also stands for everything we could not make out: it is then treated as running. */
export type CloudPageState = 'idle' | 'busy' | 'asleep' | 'offline'

export interface BackgroundCloudPage {
  ask: () => Promise<CloudPageState>
  /** Sets or removes the mark; false or an error = it did not happen. */
  mark: (background: boolean) => Promise<boolean>
  /** Whether the page is still there; a page that is gone has no mark left to remove. */
  alive: () => boolean
}

/** Runs while the page is out of sight; the returned function stops it (the owner came back, or the page is gone).
 *  Marking that fails is tried again at the next look. Removing the mark on return is tried until it works, so a failure
 *  delays waking the Unit but cannot leave the page marked for good. */
export function watchBackgroundCloudPage({ ask, mark, alive }: BackgroundCloudPage): () => void {
  let stopped = false
  let maybeMarked = false // set before asking for the mark: a failed call may still have set it
  let timer: ReturnType<typeof setTimeout>
  let limit: ReturnType<typeof setTimeout> | undefined
  const put = async (background: boolean): Promise<boolean> => { try { return await mark(background) === true } catch { return false } }
  const clear = async (): Promise<boolean> => {
    if (maybeMarked && !await put(false)) return false
    maybeMarked = false
    return true
  }
  const clearUntilDone = async (wait: number): Promise<void> => {
    if (await clear() || !alive()) return
    setTimeout(() => { void clearUntilDone(Math.min(wait * 2, CLOUD_UNIT_RETRY_MAX_MS)) }, wait)
  }
  const wait = (ms: number): void => { timer = setTimeout(() => { void check() }, ms) }
  const check = async (): Promise<void> => {
    const late = new Promise<CloudPageState>((done) => { limit = setTimeout(() => done('busy'), CLOUD_UNIT_ASK_MS) })
    const state = await Promise.race([Promise.resolve().then(ask), late]).catch((): CloudPageState => 'busy')
    clearTimeout(limit)
    if (stopped) return
    // Asked for again at every look: the last call may have failed, and a page that was bound again has lost its mark.
    if (state === 'idle') { maybeMarked = true; void put(true) }
    else if (state === 'busy') void clear()
    // Asleep: nothing runs there, and removing the mark would only wake it. Offline: unknown, so leave it as it is.
    wait(CLOUD_UNIT_CHECK_MS)
  }
  wait(CLOUD_UNIT_AWAY_MS)
  return () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(limit)
    void clearUntilDone(CLOUD_UNIT_RETRY_MS)
  }
}

export interface CloudPage {
  executeJavaScript?: (code: string) => Promise<unknown>
  isCurrentlyAudible?: () => boolean
}

const STATES: readonly unknown[] = ['idle', 'busy', 'asleep', 'offline']

/** Runs inside the page: only it carries the sign-in for that Unit. Works with the page versions already out there, so it
 *  uses nothing of theirs but the engine's own routes. Must stay self-contained (it is sent over as source). */
async function probe(base: string): Promise<CloudPageState> {
  const get = async (path: string): Promise<{ status: number; body: any }> => {
    const res = await fetch(base + path, { cache: 'no-store', signal: AbortSignal.timeout(20_000) })
    return { status: res.status, body: await res.json().catch(() => null) }
  }
  const asleep = (r: { status: number; body: any }): boolean => r.status === 503 && r.body?.code === 'UNIT_WAKING'
  try {
    // Everything this engine is doing, in one answer. An engine may keep it to its own computer; then ask part by part:
    // conversations, background commands, and Muse, which works outside the conversation list.
    const all = await get('remote/restart-status')
    if (asleep(all)) return 'asleep'
    if (all.status === 200) return all.body?.tasks === 0 && all.body?.processes === 0 ? 'idle' : 'busy'
    for (const archived of [false, true]) {
      const list = await get(`sessions?limit=500&archived=${archived}`)
      if (asleep(list)) return 'asleep'
      if (list.status !== 200 || !Array.isArray(list.body?.sessions)) return 'busy'
      if (list.body.sessions.some((s: any) => s?.busy !== false)) return 'busy'
    }
    const commands = await get('processes')
    if (asleep(commands)) return 'asleep'
    if (commands.status !== 200 || !Array.isArray(commands.body?.processes)) return 'busy'
    if (commands.body.processes.some((p: any) => !p?.status || p.status === 'running')) return 'busy'
    const muse = await get('special/muse/status')
    if (asleep(muse)) return 'asleep'
    return muse.status === 200 && muse.body?.status?.running === false ? 'idle' : 'busy'
  } catch (e) {
    return e instanceof TypeError ? 'offline' : 'busy'
  }
}

/** pageUrl = the address the page was loaded from (…/proxy/web/). */
const engineBase = (pageUrl: string): string => new URL('../engine/agent/', pageUrl).href

/** What the Unit behind this page is doing. Sound still playing there (a call) counts as running. */
export async function askCloudPage(page: CloudPage | null, pageUrl: string): Promise<CloudPageState> {
  if (!page?.executeJavaScript || page.isCurrentlyAudible?.()) return 'busy'
  const state = await page.executeJavaScript(`(${probe.toString()})(${JSON.stringify(engineBase(pageUrl))})`)
  return STATES.includes(state) ? state as CloudPageState : 'busy'
}

/** The owner is back: one plain request from the page wakes the Unit and makes its open streams count again, even if the
 *  page itself has nothing to ask for right now. */
export function nudgeCloudPage(page: CloudPage | null, pageUrl: string): void {
  void page?.executeJavaScript?.(`void fetch(${JSON.stringify(`${engineBase(pageUrl)}sessions?limit=1`)}, { cache: 'no-store' }).catch(() => {})`)?.catch(() => {})
}

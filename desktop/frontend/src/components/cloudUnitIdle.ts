/** The account's own cloud Unit stays loaded in the background after its owner goes back to this computer, so whatever was
 *  typed there is still there on return. Its page keeps polling and keeps an event stream open, and the Unit could then
 *  never go to sleep. So once the owner has been away for a while and nothing is running there, the main process marks
 *  that page's requests as background; the service does not count those as use. Coming back removes the mark at once.
 *  The page itself is never unloaded. Other devices and shared Units are not on a sleep schedule and are left alone. */

/** Away this long before the page may be marked. */
export const CLOUD_UNIT_AWAY_MS = 5 * 60_000
/** How often to look at what is running there, marked or not. */
export const CLOUD_UNIT_CHECK_MS = 60_000
/** An answer slower than this counts as unknown. */
export const CLOUD_UNIT_ASK_MS = 45_000

/** idle: nothing running. asleep: the service says the Unit is asleep. offline: the request never got an answer.
 *  busy also stands for everything we could not make out: it is then treated as running. */
export type CloudPageState = 'idle' | 'busy' | 'asleep' | 'offline'

/** Runs while the page is out of sight; the returned function stops it (the owner came back, or the page is gone). */
export function watchBackgroundCloudPage({ ask, mark }: { ask: () => Promise<CloudPageState>; mark: (background: boolean) => void }): () => void {
  let stopped = false
  let marked = false
  let timer: ReturnType<typeof setTimeout>
  let limit: ReturnType<typeof setTimeout> | undefined
  const set = (next: boolean): void => { if (marked !== next) { marked = next; mark(next) } }
  const wait = (ms: number): void => { timer = setTimeout(() => { void check() }, ms) }
  const check = async (): Promise<void> => {
    const late = new Promise<CloudPageState>((done) => { limit = setTimeout(() => done('busy'), CLOUD_UNIT_ASK_MS) })
    const state = await Promise.race([Promise.resolve().then(ask), late]).catch((): CloudPageState => 'busy')
    clearTimeout(limit)
    if (stopped) return
    if (state === 'idle') set(true)
    // Asleep, or no way to reach it: nothing new can have started there, and taking the mark off would only wake it.
    else if (state === 'busy') set(false)
    wait(CLOUD_UNIT_CHECK_MS)
  }
  wait(CLOUD_UNIT_AWAY_MS)
  return () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(limit)
    set(false)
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

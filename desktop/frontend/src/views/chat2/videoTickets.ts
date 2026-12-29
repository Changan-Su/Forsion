/**
 * 视频单子在界面这一端的一份(引擎 services/videoTickets.ts 是真相)。
 *   - 按会话存;整表来自 GET,单张来自每个动作的回包。同一张单子按 rev 取新的,晚到的旧列表盖不掉刚点出来的结果。
 *   - 报价另存,记着它是按哪个 rev 报的:单子被别处改过(Agent 改参数、另一台设备)就对不上,卡上重新报。
 *   - 有片子在拍时勤问,只有没点的卡时慢问(别的设备可能点了),都没有就不问。
 */
import { useEffect, useSyncExternalStore } from 'react'
import { VIDEO_TICKET_ID_RE, VIDEO_TICKET_TTL_MS, type VideoModel, type VideoParams, type VideoQuote, type VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import type { StoryboardView } from '../../../../../tangu-agent/src/contracts/storyboard'
import type { ToolEvent, UiMessage } from '../../../../../tangu-agent/src/contracts/clientTypes'
import { actOnVideoTicket, deriveVideoTicket, listVideoTickets, quoteVideoTicket, shootVideoTicket, type VideoTicketPatch } from '../../services/backendService'
import { targetForSession } from '../../services/engine/targets'
import type { TanguHost } from '../../amadeus/plugins/tanguSeam'
import { kept } from './kept'

/** Agent 看和改分镜的工具(tangu-agent/src/tools/builtin/storyboardTool.ts)。 */
export const STORYBOARD_TOOL = 'edit_storyboard'
export interface SessionVideos {
  tickets: VideoTicket[]
  models: VideoModel[]
  /** false = 这台设备只能看。还没读到时按只能看算。 */
  canShoot: boolean
  /** 单子 → 画在哪条消息下面(ChatView 按已加载的消息算)。 */
  places: ReadonlyMap<string, string>
  /** 这条对话的分镜。没有 = null。 */
  board: StoryboardView | null
  /** 列表读到过。没有 = 还不知道有没有单子,不等于没有。 */
  listed?: true
}
const NONE: SessionVideos = { tickets: [], models: [], canShoot: false, places: new Map(), board: null }
const bySession = new Map<string, SessionVideos>()
const quotes = new Map<string, { rev: number; at: number; quote: VideoQuote }>()
const listeners = new Set<() => void>()
let version = 0
const emit = (): void => { version++; for (const f of listeners) f() }
const subscribe = (f: () => void): (() => void) => { listeners.add(f); return () => { listeners.delete(f) } }

export const videosOf = (sessionId: string | null | undefined): SessionVideos => (sessionId && bySession.get(sessionId)) || NONE
export const useSessionVideos = (sessionId: string | null | undefined): SessionVideos => useSyncExternalStore(subscribe, () => videosOf(sessionId))
/** 这张单子现在这个版本的报价;没有 = 要重新报。 */
export function quoteOf(ticket: VideoTicket): VideoQuote | null {
  const q = quotes.get(ticket.id)
  return q && q.rev === ticket.rev ? q.quote : null
}
export const useTicketQuote = (ticket: VideoTicket): VideoQuote | null => useSyncExternalStore(subscribe, () => quoteOf(ticket))
/** 最近一次没问到价的单子(卡上有「再算一次」)。 */
const unpriced = new Set<string>()
export const quoteFailed = (ticket: VideoTicket): boolean => unpriced.has(ticket.id) && !quoteOf(ticket)
/** 一次要看好几张单子的报价时用:什么变了都重画。 */
export const useVideosVersion = (): number => useSyncExternalStore(subscribe, () => version)
/** 报价云端认 10 分钟,提前 1 分钟换新的。按收到的时刻数,不拿本机的钟去比云端写的到期时间。 */
export const quoteFreshMs = (ticket: VideoTicket): number => Math.max(0, (quotes.get(ticket.id)?.at ?? 0) + 9 * 60_000 - Date.now())

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** 整表进来:同一张取 rev 大的。引擎没再给的(会话删了)跟着去掉。 */
export function mergeTickets(have: VideoTicket[], got: VideoTicket[]): VideoTicket[] {
  const old = new Map(have.map((t) => [t.id, t]))
  const next = got.map((t) => { const h = old.get(t.id); return h && (h.rev > t.rev || same(h, t)) ? h : t })
  return next.length === have.length && next.every((t, i) => t === have[i]) ? have : next
}
/** 动作的回包:换掉列表里那一张;新派生的接在后面。`from` 只有列表接口知道(按你从哪条对话看)。 */
function absorb(sessionId: string, ticket: VideoTicket, quote?: VideoQuote): void {
  const s = videosOf(sessionId)
  const h = s.tickets.find((t) => t.id === ticket.id)
  if (!h || h.rev <= ticket.rev) {
    const merged = { ...ticket, from: h ? h.from : ticket.from }
    bySession.set(sessionId, { ...s, tickets: h ? s.tickets.map((t) => (t === h ? merged : t)) : [...s.tickets, merged] })
    if (quote) { quotes.set(ticket.id, { rev: ticket.rev, at: Date.now(), quote }); unpriced.delete(ticket.id) }
  }
  emit()
  // 引擎只在对话里有单子时才给模型列表:第一张单子进来时手上还是空的,画幅改不了、模型只有 id
  if (!h && !s.models.length) void freshVideoTickets(sessionId)
}

/** 晚到的旧一版分镜(连着改两步、回包次序颠倒)不盖新的。 */
const olderBoard = (got: StoryboardView | null, have: StoryboardView | null): boolean => !!got && !!have && 'rev' in got && 'rev' in have && got.rev < have.rev
/** 分镜换过几次。问列表的工夫里自己刚改过的,那份列表里的分镜是旧的。 */
const boardTurn = new Map<string, number>()
/** 改分镜的回包、插件列表里的分镜。`asked` = 问列表那时的 boardTurn。 */
export function takeBoard(sessionId: string, board: StoryboardView | null, asked?: number): void {
  const s = videosOf(sessionId), turn = boardTurn.get(sessionId) ?? 0
  if (asked !== undefined && asked !== turn) return
  if (asked === undefined) boardTurn.set(sessionId, turn + 1)
  if (same(s.board, board) || olderBoard(board, s.board)) return
  bySession.set(sessionId, { ...s, board }); emit()
}
export const boardTurnOf = (sessionId: string): number => boardTurn.get(sessionId) ?? 0

const loading = new Map<string, Promise<void>>()
/** 没有这组接口的引擎(老版本、网页版的多账号引擎):几分钟内不再问。 */
const unsupported = new Map<string, number>()
export function refreshVideoTickets(sessionId: string): Promise<void> {
  const running = loading.get(sessionId)
  if (running) return running
  const run = (async () => {
    const t = targetForSession(sessionId)
    if (Date.now() - (unsupported.get(t.key) ?? -Infinity) < 5 * 60_000) return
    try {
      const before = new Set(videosOf(sessionId).tickets.map((x) => x.id)), turn = boardTurnOf(sessionId)
      const got = await listVideoTickets(t, sessionId)
      const s = videosOf(sessionId)
      // 问的工夫里刚建的:这份列表里可能还没有,不当成删掉了
      const late = s.tickets.filter((x) => !before.has(x.id) && !got.tickets.some((g) => g.id === x.id))
      const next = { tickets: mergeTickets(s.tickets, [...got.tickets, ...late]), models: same(s.models, got.models) ? s.models : got.models, canShoot: got.canShoot === true, places: s.places, listed: true as const,
        board: turn !== boardTurnOf(sessionId) || same(s.board, got.storyboard ?? null) || olderBoard(got.storyboard ?? null, s.board) ? s.board : got.storyboard ?? null }
      if (next.tickets !== s.tickets || next.models !== s.models || next.canShoot !== s.canShoot || next.board !== s.board || !s.listed) { bySession.set(sessionId, next); emit() }
    } catch (e) {
      const { status, code } = e as { status?: number; code?: string }
      if ((status === 404 && !code) || status === 405 || status === 501 || (status === 403 && (code === 'LOCAL_ONLY' || !code))) unsupported.set(t.key, Date.now())
      // 其余 = 这一次没读到:留着手上的,下次再问
    }
  })().catch(() => { /* 会话所在的目标解析不出来 */ }).finally(() => { loading.delete(sessionId) })
  loading.set(sessionId, run)
  return run
}

/** 要的是从现在起读到的那份:正在路上的那次可能是改之前问的,等它完了再问一次。 */
export async function freshVideoTickets(sessionId: string): Promise<void> {
  await loading.get(sessionId)
  await refreshVideoTickets(sessionId)
}

/** 同时最多问这么多张的价:分镜页一打开每个镜头都要问。 */
const PRICING = 3
let pricing = 0
const inLine: Array<() => void> = []
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (pricing >= PRICING) await new Promise<void>((go) => { inLine.push(go) })
  else pricing++
  try { return await run() } finally { const next = inLine.shift(); if (next) next(); else pricing-- }
}

/** 单子 → 有几处改动还在路上。改完之前手上的版本和报价都是旧的,「拍剩下的」不能照它拍。 */
const changing = new Map<string, number>()
export const isChanging = (id: string): boolean => changing.has(id)
export function startsChanging(id: string): () => void {
  changing.set(id, (changing.get(id) ?? 0) + 1); emit()
  return () => { const n = (changing.get(id) ?? 1) - 1; if (n > 0) changing.set(id, n); else changing.delete(id); emit() }
}

// ── 动作。都会抛(带 code),由点的那张卡写原因 ──
/** 改参数 / 改描述 / 什么都不带 = 只重新报价。plugins = 替插件改(ctx.media),引擎按它核归属。
 *  untouched = 单子上的参数现在拍不了时也不替用户挪档,抛 params_gone(收起的镜头用:没人打开它)。 */
export async function quoteTicket(sessionId: string, id: string, patch: VideoTicketPatch = {}, plugins?: readonly string[], untouched = false): Promise<VideoTicket> {
  const target = targetForSession(sessionId)
  if (!Object.keys(patch).length && !plugins) {
    const { ticket, quote } = await inTurn(() => quoteVideoTicket(target, id, { look: true })).catch((e) => { unpriced.add(id); emit(); throw e })
    if (quote) { absorb(sessionId, ticket, quote); return ticket }
    // 单子上的参数现在拍不了(模型少了一档):往下走,让引擎挪到能拍的那一档
    if (untouched) { unpriced.add(id); emit(); throw Object.assign(new Error('These settings are not available now.'), { code: 'params_gone' }) }
  }
  const { ticket, quote } = await quoteVideoTicket(target, id, plugins ? { ...patch, plugins } : patch).finally(startsChanging(id))
  absorb(plugins ? ticket.sessionId : sessionId, ticket, quote ?? undefined)
  return ticket
}
/** 用户按下的那一下。只在 useUserPress 的处理函数里同步领得到;这一下要拍的每一张,发请求前各签一张凭证。
 *  过几分钟就失效,只当参数往下传,别存进状态或 props。 */
export type Press = NonNullable<ReturnType<NonNullable<TanguHost['takeShootPress']>>>
let host: TanguHost | undefined
export function installShootPress(from: TanguHost): void { host = from }
export const takePress = (): Press => host?.takeShootPress?.() ?? (async () => null)
/** 开拍。只有两处调:卡上的按钮(VideoCards.tsx)和分镜页的主按钮(videoBoard.ts),都要真人按。引擎侧由 videoShootGate 那条测试盯着。 */
export async function shootTicket(press: Press, sessionId: string, id: string, rev: number, quoteId: string | null): Promise<VideoTicket> {
  const target = targetForSession(sessionId)
  // 单子在账号下另一台电脑上(unit)时凭证由那台签,这边只登记按过,中转口凭它放行。
  // 签不成就不带:引擎要凭证的会答 press_required,不要的(外接的引擎)照拍
  const permit = target.via === 'local' || target.via === 'unit'
    ? await press(id, rev, quoteId).catch((e) => { console.warn('[video] could not sign the press:', e); return null }) : null
  const { ticket, quote } = await shootVideoTicket(target, id, rev, quoteId, target.via === 'local' ? permit : null)
  absorb(sessionId, ticket, quote)
  return ticket
}
export async function actOnTicket(sessionId: string, id: string, act: 'cancel' | 'dismiss' | 'reopen', plugins?: readonly string[]): Promise<void> {
  const { ticket } = await actOnVideoTicket(targetForSession(sessionId), id, act, plugins)
  if (act === 'reopen') focused = id
  absorb(plugins ? ticket.sessionId : sessionId, ticket)
}
/** 别处拿到的一张(插件刚建的、插件列表里的)并进来,界面不用等下一次轮询。 */
export const takeTicket = (ticket: VideoTicket): void => absorb(ticket.sessionId, ticket)
/** 再来一条 / 改一改 / 接着拍:都只出一张新卡,并让卡片堆翻到它。 */
export async function deriveTicket(sessionId: string, id: string, kind: 'again' | 'edit' | 'next', lastFrame?: string): Promise<void> {
  const { ticket } = await deriveVideoTicket(targetForSession(sessionId), id, kind, lastFrame)
  if (kind !== 'again') writeFirst = ticket.id
  focused = ticket.id
  // 分镜里的片子:新单子已经跟着进了镜头,和分镜一起读回来,别让它先当成一张零散的单子露一下
  const { board } = videosOf(sessionId)
  if (board && 'shots' in board && board.shots.some((s) => s.cards.includes(id))) await freshVideoTickets(sessionId)
  absorb(sessionId, ticket)
}

// ── 插件输入区里(look: 'form')用户自己写的字 ──
/** 记到这张单子拍掉或收掉为止:换会话、放大、没存上都不丢;Agent 又改了同一张,据此知道要先问。
 *  seen = 单子上的描述看到哪一版,flying = 正在存的几版(旧的在前),acked = 最近存上的一版,theirs = Agent 改的、还没选的那版。 */
export interface Mine { text: string; seen: string; flying: string[]; acked: string | null; theirs: string | null }
export const mineOf = kept<Mine>()
export function writeMine(ticket: VideoTicket, text: string): void {
  mineOf.set(ticket.id, { ...(mineOf.get(ticket.id) ?? { seen: ticket.prompt, flying: [], acked: null, theirs: null }), text })
}
/** 单子上的描述变了。自己存的回来了不算;剩下的就是 Agent 改的:用户写着字就把它那版放在旁边,没写字就跟着换。 */
export function mineSees({ id, prompt }: VideoTicket): void {
  const m = mineOf.get(id)
  if (!m || prompt === m.seen) return
  if (m.flying.includes(prompt) || m.acked === prompt) mineOf.set(id, { ...m, seen: prompt })
  else if (!m.text.trim()) mineOf.set(id, undefined)
  else mineOf.set(id, { ...m, seen: prompt, acked: null, theirs: prompt === m.text.trim() ? null : prompt })
}
/** 换成 Agent 那版。自己的还在路上时,等它到了再把这版存回去。 */
export function takeTheirs(id: string): void {
  const m = mineOf.get(id)
  if (m?.theirs != null) mineOf.set(id, m.flying.length || m.seen !== m.theirs ? { ...m, text: m.theirs, theirs: null } : undefined)
}
export const keepMine = (id: string): void => { const m = mineOf.get(id); if (m) mineOf.set(id, { ...m, theirs: null }) }
/** 用户写的还没存到单子上(正在存的算存了)。 */
export const mineUnsaved = (m: Mine | undefined, prompt: string): boolean => !!m && m.text.trim() !== (m.flying[m.flying.length - 1] ?? prompt)
/** 存下用户写的;没有要存的也算存上了。 */
export async function saveMine(sessionId: string, id: string, send: (prompt: string) => Promise<boolean>): Promise<boolean> {
  const m = mineOf.get(id), ticket = videosOf(sessionId).tickets.find((x) => x.id === id)
  if (!m || !ticket || !mineUnsaved(m, ticket.prompt)) return true
  const next = m.text.trim()
  mineOf.set(id, { ...m, flying: [...m.flying, next] })
  const ok = await send(next), after = mineOf.get(id)
  if (after) {
    const flying = [...after.flying], i = flying.indexOf(next)
    if (i >= 0) flying.splice(i, 1)
    mineOf.set(id, { ...after, flying, ...(ok ? { acked: next } : {}) })
  }
  return ok
}

let focused: string | null = null
/** 刚派生出来 / 刚放回来、要翻到最上面的那张。 */
export const useFocusedTicket = (): string | null => useSyncExternalStore(subscribe, () => focused)
let writeFirst: string | null = null
/** 「改一改」「接着拍」出的卡:第一次画出来就把光标放进描述里。只给一次。 */
export function takeWriteFirst(id: string): boolean {
  if (writeFirst !== id) return false
  writeFirst = null
  return true
}

// ── 单子画在哪 ──
/** 一条消息里 generate_video 写过 / 改过的单子。 */
export function ticketIdsIn(events: ToolEvent[] | undefined): string[] {
  const ids = (events || []).flatMap((e) => (e.name === 'generate_video' && e.done && !e.isError ? [VIDEO_TICKET_ID_RE.exec(e.result || '')?.[0] || ''] : []))
  return [...new Set(ids.filter(Boolean))]
}
/** 「画在对话最前面」的位置名(不是哪条消息的 id)。对话还没翻到头时不画,ChatView 判。 */
export const CHAT_TOP = ':top'
/** 单子 → 消息。Agent 后来又改过同一张的,跟着最近那条走;子会话要的,画在派出它的那条下面。
 *  哪条消息都没提过的(在插件视图里建的),两种才画:拍过的,和有内容、过了期、又不在分镜里的草稿(它已经不进卡片堆)。
 *  画在建它之前最近的那条回答下面,那之前没有回答就画在对话最前面。 */
export function placeTickets(rows: UiMessage[], tickets: VideoTicket[], childIdsOf: (events: ToolEvent[] | undefined) => string[], board: StoryboardView | null = null, now = Date.now()): Map<string, string> {
  const at = new Map<string, string>(), child = new Map<string, string>()
  for (const m of rows) {
    if (m.role !== 'assistant' || !m.toolEvents?.length) continue
    for (const id of ticketIdsIn(m.toolEvents)) at.set(id, m.id)
    for (const id of childIdsOf(m.toolEvents)) child.set(id, m.id)
  }
  const inBoard = new Set(board && 'shots' in board ? board.shots.flatMap((x) => x.cards) : [])
  const left = (t: VideoTicket): boolean => t.state === 'draft' && !isOpen(t, now) && !isBlank(t) && !inBoard.has(t.id)
  const out = new Map<string, string>()
  for (const t of tickets) {
    const m = at.get(t.id) ?? at.get(t.anchorId) ?? (t.from ? child.get(t.from.sessionId) : t.clips.length || left(t) ? [...rows].reverse().find((r) => r.role === 'assistant' && r.timestamp <= t.createdAt)?.id ?? CHAT_TOP : undefined)
    if (m) out.set(t.id, m)
  }
  return out
}

export const isShooting = (t: VideoTicket): boolean => t.state === 'shooting'
/** 还在等你点、没过 7 天的,进卡片堆。 */
export const isOpen = (t: VideoTicket, now = Date.now()): boolean => t.state === 'draft' && now - t.openedAt <= VIDEO_TICKET_TTL_MS
/** 什么都没写、也没放首帧。对话里没有哪条消息提过的(插件为了画一张空单子建的)哪儿都不出:拍不了,也没人在等它。 */
export const isBlank = (t: VideoTicket): boolean => !t.prompt && !t.frames.first
export interface PendingVideo { kind: 'video'; id: string; messageId: string; ticket: VideoTicket }
export const pendingVideoCardsOf = (v: SessionVideos, now = Date.now()): PendingVideo[] =>
  v.tickets.filter((t) => isOpen(t, now) && (!isBlank(t) || v.places.has(t.id))).map((ticket) => ({ kind: 'video', id: `video:${ticket.id}`, messageId: v.places.get(ticket.id) ?? '', ticket }))

// ── 单子正摆在插件的视图里 ──
/** 会话 → 有几处正看得见地摆着它没拍的单子(ctx.media.mountVideo)。 */
const inView = new Map<string, number>()
export function holdInView(sessionId: string): () => void {
  inView.set(sessionId, (inView.get(sessionId) ?? 0) + 1)
  emit()
  let done = false
  return () => {
    if (done) return
    done = true
    const n = (inView.get(sessionId) ?? 1) - 1
    if (n > 0) inView.set(sessionId, n); else inView.delete(sessionId)
    emit()
  }
}
/** 没拍的单子 → 分镜页里宿主画着它的那块(look: 'shot')。「拍剩下的」只拍这里有的:没画出来的,用户看不见要拍什么。 */
interface Shown { el: HTMLElement; hold: boolean }
/** 同一张可能画在两处(侧栏和主区都开着)。 */
const onScreen = new Map<string, Set<Shown>>()
export function showsShot(id: string, el: HTMLElement, hold: boolean): () => void {
  const it = { el, hold }
  onScreen.set(id, new Set([...(onScreen.get(id) ?? []), it])); emit()
  return () => { const rest = [...(onScreen.get(id) ?? [])].filter((x) => x !== it); if (rest.length) onScreen.set(id, new Set(rest)); else onScreen.delete(id); emit() }
}
/** 没画出来 = undefined。hold = 有一处还在往它上面放首帧。 */
export function shotOnScreen(id: string): { els: HTMLElement[]; hold: boolean } | undefined {
  const at = [...(onScreen.get(id) ?? [])]
  return at.length ? { els: at.map((x) => x.el), hold: at.some((x) => x.hold) } : undefined
}
export const useInView = (sessionId: string | null | undefined): boolean => useSyncExternalStore(subscribe, () => !!sessionId && inView.has(sessionId))

const SHOOTING_MS = 3_000
const OPEN_MS = 30_000
/** 看着这条对话的那个视图调一次:打开时读,Agent 出了 / 改了单子、一轮跑完再读,在拍的时候勤问;顺带算出每张单子画在哪。 */
export function useVideoTicketDriver(sessionId: string | null, rows: UiMessage[], running: boolean, childIdsOf: (events: ToolEvent[] | undefined) => string[]): SessionVideos {
  const videos = useSessionVideos(sessionId)
  // 一条结果只算一次:流式里消息对象每帧都换,不能每帧都去问引擎
  const wrote = rows.reduce((n, m) => n + (m.toolEvents || []).filter((e) => (e.name === 'generate_video' || e.name === STORYBOARD_TOOL) && e.done).length, 0)
  useEffect(() => {
    if (!sessionId) return
    // 工具写完时，上一份列表可能还在路上。等它回来再读一次，只让当前对话的最后一次变化补读。
    const pending = loading.get(sessionId)
    if (!pending) { void refreshVideoTickets(sessionId); return }
    let current = true
    void pending.then(() => { if (current) void refreshVideoTickets(sessionId) })
    return () => { current = false }
  }, [sessionId, wrote, running])
  // 对话一直开着、单子在这期间过了期:从卡片堆里出去的同时要画进对话
  const waiting = videos.tickets.filter((t) => isOpen(t)).length
  useEffect(() => {
    if (!sessionId || !videos.tickets.length) return
    const places = placeTickets(rows, videos.tickets, childIdsOf, videos.board)
    const s = videosOf(sessionId)
    if (places.size !== s.places.size || [...places].some(([k, v]) => s.places.get(k) !== v)) { bySession.set(sessionId, { ...s, places }); emit() }
  }, [sessionId, rows, videos.tickets, videos.board, childIdsOf, waiting])
  const every = videos.tickets.some(isShooting) ? SHOOTING_MS : waiting ? OPEN_MS : 0
  useEffect(() => {
    if (!sessionId || !every) return
    const ask = (): void => { if (document.visibilityState !== 'hidden') void refreshVideoTickets(sessionId) }
    const timer = setInterval(ask, every)
    window.addEventListener('focus', ask)
    document.addEventListener('visibilitychange', ask)
    return () => { clearInterval(timer); window.removeEventListener('focus', ask); document.removeEventListener('visibilitychange', ask) }
  }, [sessionId, every])
  return videos
}

/** 对话视图之外盯着一条会话的单子(插件界面里的生成单、插件的订阅):变了叫 cb;有片子在拍时勤问,平时隔一会儿问一次。
 *  同一条会话盯几次都只有一个钟。返回停止。 */
const WATCH_IDLE_MS = 10_000
const watching = new Map<string, { users: number; timer: ReturnType<typeof setInterval>; asked: number }>()
export function watchVideos(sessionId: string, cb?: () => void): () => void {
  const off = cb ? subscribe(cb) : null
  let w = watching.get(sessionId)
  if (!w) {
    const mine = { users: 0, asked: Date.now(), timer: setInterval(() => {
      const every = videosOf(sessionId).tickets.some(isShooting) ? SHOOTING_MS : WATCH_IDLE_MS
      if (document.visibilityState === 'hidden' || Date.now() - mine.asked < every - 50) return
      mine.asked = Date.now()
      void refreshVideoTickets(sessionId)
    }, SHOOTING_MS) }
    watching.set(sessionId, w = mine)
    void refreshVideoTickets(sessionId)
  }
  w.users++
  let done = false
  return () => {
    if (done) return
    done = true
    off?.()
    if (--w!.users === 0) { clearInterval(w!.timer); watching.delete(sessionId) }
  }
}

/** 仅测试用。 */
export function resetVideoTickets(): void {
  for (const w of watching.values()) clearInterval(w.timer)
  watching.clear()
  bySession.clear(); quotes.clear(); unpriced.clear(); changing.clear(); loading.clear(); unsupported.clear(); inView.clear(); onScreen.clear(); boardTurn.clear(); mineOf.clear(); inLine.length = 0; pricing = 0; focused = null; writeFirst = null
}

/**
 * 分镜页的主按钮(「先拍第 1 个」「拍剩下的 N 个」)拍哪几张、一共要花多少、按下去以后怎么一张张交。
 * 界面在 VideoCards.tsx 的 VideoBoardBar;拍哪几张只从宿主自己手上的分镜算,插件传不进来。
 *
 * 必须一直成立:
 *   - 按一下只在当时花钱。逐张交,交不了的留着待拍,要用户再按一次。这里没有队列,也没有「等有空位接着拍」;
 *     整轮有时限(BATCH_MS),电脑合上盖子几小时后醒来不会接着交。
 *   - 按下那一刻就定死每张的版本和报价(Pressed)。之后变了的那张跳过,其余照拍。用户正在改的也算变了:字还没存好、参数在路上、首帧在上传。
 *   - 轮到哪张时它得还画在页上:换了对话、关了视图就不接着交。
 *   - 每张用引擎现成的开拍接口单独交,各有各的结果。结果没问明白的那张由引擎用同一个请求号接着问,这里停手,不重发。
 */
import type { Storyboard, StoryboardView } from '../../../../../tangu-agent/src/contracts/storyboard'
import type { VideoEstimate, VideoQuote, VideoTicket } from '../../../../../tangu-agent/src/contracts/videoTickets'
import { freshVideoTickets, isChanging, isShooting, mineOf, mineUnsaved, shootTicket, shotOnScreen, videosOf, type Press } from './videoTickets'
import { kept } from './kept'

export interface ShotPlan { /** 第几个镜头,从 1 数。 */ n: number; ticket: VideoTicket }
/** first = 一条都还没拍出来,先拍一个定调子;wait = 那一个正在拍;rest = 剩下的;null = 没有能拍的。 */
export interface BoardPlan { kind: 'first' | 'wait' | 'rest'; shots: ShotPlan[] }
export const boardShots = (board: StoryboardView | null): Storyboard['shots'] => (board && 'shots' in board ? board.shots : [])

/** 拍过(有拍好的)或在拍的镜头不算;没写描述的拍不了,也不算。一个镜头里有几张没拍的,只看最近那张(页上画的也是它)。 */
export function planBoard(board: StoryboardView | null, tickets: VideoTicket[]): BoardPlan | null {
  const at = new Map(tickets.map((t) => [t.id, t]))
  const rows = boardShots(board).map((s, i) => {
    const cards = s.cards.flatMap((id) => at.get(id) ?? [])
    return { n: i + 1, filmed: cards.some((t) => t.clips.some((c) => c.state === 'ready')), busy: cards.some(isShooting), ticket: [...cards].reverse().find((t) => t.state === 'draft') }
  })
  const shots = rows.flatMap((r) => (!r.filmed && !r.busy && r.ticket?.prompt ? [{ n: r.n, ticket: r.ticket }] : []))
  if (!shots.length) return null
  if (rows.some((r) => r.filmed)) return { kind: 'rest', shots }
  return rows.some((r) => r.busy) ? { kind: 'wait', shots } : { kind: 'first', shots: shots.slice(0, 1) }
}

/** 几张加起来的预计。parts = 按扣法和周期分开、各自加好的;each = 加不成数(有一张要先用完额度再扣积分:后面的会全扣积分)。 */
export type Total = { parts: VideoEstimate[] } | { each: true }
export function totalOf(all: VideoEstimate[]): Total {
  if (all.length > 1 && all.some((e) => e.source === 'quota_points')) return { each: true }
  const sums = new Map<string, VideoEstimate>()
  for (const e of all) {
    if (e.source === 'own_key' || e.source === 'unlimited') continue // 不写
    const key = e.source === 'quota' ? `quota:${e.period}` : e.source, had = sums.get(key)
    // 每张的百分比是往上取过整的(不到 1% 记 1),加起来只会多写不会少写
    if (had?.source === 'quota' && e.source === 'quota') sums.set(key, { ...had, percent: Math.max(1, had.percent) + Math.max(1, e.percent), underOne: false })
    else if (had?.source === 'points' && e.source === 'points') sums.set(key, { source: 'points', points: had.points + e.points })
    else sums.set(key, e)
  }
  return { parts: [...sums.values()] }
}

/** 按下去那一刻的一张:拍的就是这一版、照这份报价。 */
export interface Pressed { id: string; rev: number; quoteId: string | null }
export const pressed = ({ ticket, quote }: { ticket: VideoTicket; quote: VideoQuote | null }): Pressed => ({ id: ticket.id, rev: ticket.rev, quoteId: quote?.quote?.id ?? null })
/** 这一轮的结果,记的都是单子 id。at = 正在交的那张;left = 没交、还留着待拍的,各带原因;unsure = 交了没回音的那张,后面的就没再交。 */
export interface Batch { running: boolean; sent: number; at?: string; left: Array<{ id: string; code: string; message: string }>; unsure?: string }
/** 会话 → 最近一轮。离开分镜页再回来还看得到。 */
export const batchOf = kept<Batch>()

const BATCH_MS = 3 * 60_000
/** 交出去没回音的那张,等它这么久再决定要不要接着交后面的。 */
const UNSURE_MS = 20_000
/** 这几种和单子无关,换一张也一样交不了:停下。满 8 条不在这里:云端按条数算,条数更少的那张可能还放得下。 */
const STOPS = new Set(['signed_out', 'unauthorized', 'forbidden', 'not_allowed', 'quota_unknown', 'storage_unavailable', 'unreachable', 'press_required', 'app_outdated'])
const nap = (ms: number): Promise<void> => new Promise((go) => { setTimeout(go, ms) })

/** 逐张交。只从 VideoBoardBar 上真人按的那一下调。 */
export async function shootBoard(press: Press, sessionId: string, all: Pressed[]): Promise<void> {
  if (batchOf.get(sessionId)?.running) return
  const until = Date.now() + BATCH_MS
  const b: Batch = { running: true, sent: 0, left: [] }
  const now = (id: string): VideoTicket | undefined => videosOf(sessionId).tickets.find((t) => t.id === id)
  let stop = '', room = Infinity // room = 上一次说放不下的是几条
  const leave = (p: Pressed, code: string, message = ''): void => {
    b.left.push({ id: p.id, code, message })
    if (STOPS.has(code)) stop = code
    if (code === 'too_many_active') room = Math.min(room, now(p.id)?.params.count ?? 1)
  }
  const same = (p: Pressed): boolean => {
    const t = now(p.id), m = mineOf.get(p.id)
    return t?.state === 'draft' && t.rev === p.rev && !isChanging(p.id) && !(m && (m.theirs !== null || m.flying.length || mineUnsaved(m, t.prompt)))
  }
  const went = (t: VideoTicket | undefined): boolean => !!t && ['shooting', 'done', 'failed'].includes(t.state)
  batchOf.set(sessionId, { ...b })
  try {
    for (const p of all) {
      if (went(now(p.id))) { b.sent++; continue } // 途中单独点了它的「只拍这个」
      if (stop || Date.now() > until) { leave(p, stop || 'late'); continue }
      const shown = shotOnScreen(p.id)
      if (!shown) { leave(p, 'away'); continue }
      if (shown.hold || !same(p)) { leave(p, 'changed'); continue }
      if (now(p.id)!.params.count >= room) { leave(p, 'too_many_active'); continue }
      batchOf.set(sessionId, { ...b, at: p.id })
      let t: VideoTicket | undefined
      try { t = await shootTicket(press, sessionId, p.id, p.rev, p.quoteId) } catch (e) {
        const { code, status, message } = e as { code?: string; status?: number; message?: string }
        await freshVideoTickets(sessionId)
        t = now(p.id)
        // 引擎答了「不行」:这张没拍。没答上来的(断线、超时)只看单子现在的样子
        if (status && status < 500 && t?.state !== 'shooting') { leave(p, code ?? '', message); continue }
        if (t?.state === 'draft') { leave(p, 'unreachable'); continue } // 引擎没收到;万一其实收到了,再按一次引擎给回的是同一次拍摄
      }
      for (const end = Date.now() + UNSURE_MS; t?.state === 'shooting' && t.unconfirmed && Date.now() < end;) { await nap(1500); await freshVideoTickets(sessionId); t = now(p.id) }
      if (t?.state === 'draft') { // 云端没收:退回来了,原因写在单子上
        leave(p, t.notice?.code ?? '', t.notice?.message)
        continue
      }
      if (t?.state === 'shooting' && t.unconfirmed) { b.unsure = p.id; stop = 'unsure'; continue }
      if (went(t)) b.sent++
    }
  } finally { batchOf.set(sessionId, { ...b, left: [...b.left], running: false }) }
}

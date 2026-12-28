/**
 * 在「个人」(默认那台)和组织的 Unit 之间原地切换 · 两个进程怎么交接。
 *
 *   源:写请求(谁给谁、窗口在哪、外观和语言)→ 对方在跑就由它的目录监视收到,没跑或没应就拉起一份 → 等回执 → 收起自己的窗口。
 *   目标:取走请求 → 换上外观 → 内容好了 → 接手(删掉这次的凭证)→ 摆到同一个位置、显示出来 → 写回执。
 *   源收起之前再问一次(.ask 文件):对方删掉它,当场看一眼自己的窗口,把 seen 写进回执。
 *
 * 规矩:
 *   · 对方回说窗口此刻看得见才收起。启动被拒、进程退出、没显示出来、问的时候已经看不见,都留在原地;
 *   · 每次切换有一个凭证文件。对方露面之前要删掉它,这边反悔、超时也是删它:只有一边删得成,删成的说了算。
 *     这边撤成了,对方后来准备好也不露面。接手和露面之间没有等待,所以对方接手了就算切成:它卡住时这边不报失败,
 *     也不收起,在后台接着等它露完再收;
 *   · 两边同时要切到对方:收到对方请求的那份留下来,不再等自己的回执,不然会两边都收起。显示和收起排队做,不交错;
 *   · 收起的那一份盯着对方的进程,对方退出或崩了就把窗口放回来:文件夹 Unit 没有托盘,收起后没别的入口。
 *     和个人那份通着本机通道的组织 Unit 不盯进程(watchPeer = false):它留在后台,个人没了它也跟着退(unitCompanion.ts);
 *   · 进程还在、窗口却坏了(白屏救不回来、窗口被销毁),那一份自己写 LOST,收起的这份看到就放回来。用户关窗不算;
 *   · 请求和回执放在名册旁边(默认那台的 userData)。里面是 Unit id、窗口位置、白名单里的外观键,没有路径和登录;不进启动参数。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, rmSync, statSync, unlinkSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseUnitLook, parseUnitWindowPlace, type UnitLook, type UnitWindowPlace } from '../shared/unitSwitch'
import { isLocalUnitId, pidAlive, writeAtomicSync } from './localUnits'

const REQUEST = 'unit-switch.json'
const REPLY = 'unit-switch-reply.json'
const LOST = 'unit-switch-lost.json'
/** 请求过了这么久就作废:冷启动最多等 SHOW_TIMEOUT_MS,更早的是上次没人收的。 */
const REQUEST_TTL_MS = 90_000
const SHOW_TIMEOUT_MS = 60_000
/** 对方在跑的话这么久内会应;没应就再拉起一份(第二份把参数交给它再退出,也会让它来取请求)。 */
const NUDGE_MS = 1_200
const POLL_MS = 80
/** 对方接手以后这么久还没露完(进全屏要几秒):这次先算切成,剩下的在后台等。 */
const TAKEN_MS = 8_000
/** 等对方回话、对方等着被问的时候看得勤一点。 */
const ASK_POLL_MS = 20
const LATE_POLL_MS = 400
/** 露面以后看了这么多次还没被问(约一分钟):不等了。数次数,不看钟点:中间电脑睡着不算。 */
const ASK_TRIES = 3_000
const TICKET = /^unit-switch-[0-9a-f-]{36}\.(?:go|ask)$/

/** Unit id,默认那台 = 'default'。 */
export type UnitRef = string
const isRef = (v: unknown): v is UnitRef => v === 'default' || isLocalUnitId(v)

export interface UnitSwitchRequest {
  nonce: string
  from: UnitRef
  to: UnitRef
  /** null = 只带外观(另开窗口),不动窗口、不用回执。 */
  place: UnitWindowPlace | null
  look: UnitLook | null
  /** 带凭证:露面之前要先删掉它。 */
  ticket: boolean
}

const readJson = (file: string): Record<string, unknown> | null => {
  try { const j: unknown = JSON.parse(readFileSync(file, 'utf8')); return j && typeof j === 'object' ? (j as Record<string, unknown>) : null } catch { return null }
}

export interface UnitSwitchDeps {
  registryFile: string
  self: UnitRef
  /** 拉起对方。onExit = 那个进程退出(交给已在跑的那份时也会退,码 0)。 */
  spawn(to: UnitRef, onExit: (code: number | null) => void): boolean
  /** 对方肯定没在跑(true)就不用先等它应。 */
  stopped(to: UnitRef): boolean
  /** 自己的窗口现在在哪;没有窗口 = null。 */
  place(): UnitWindowPlace | null
  /** 收起自己所有看得见的窗口。 */
  hide(): void | Promise<void>
  /** 内容好了先调 claim:回 false = 对方反悔了,什么都不动就返回;回 true 就当场摆到这个位置并显示出来,中间不能再等别的。显示好了才 resolve。 */
  show(place: UnitWindowPlace, claim: () => boolean): Promise<void>
  /** 自己的窗口此刻看得见、有画面。 */
  seen?(): boolean
  /** 对方要留在原地了:把自己的窗口收回去(白屏的、最小化的)。 */
  retract?(): void
  /** 对方反悔了,这一份从启动到现在没露过面,也没有别的那份盯着它。 */
  keptHidden?(): void
  /** 对方没了:把收起的窗口放回来。 */
  reappear(): void
  /** 正在跑的窗口换上这套外观。 */
  applyLook(look: UnitLook): void
  /** 收起以后要不要盯着对方的进程;缺省要。 */
  watchPeer?(): boolean
  alive?(pid: number): boolean
  now?(): number
  log(message: string): void
}

export type SwitchOutcome = { ok: true } | { ok: false; reason: 'busy' | 'io' | 'refused' | 'timeout' | 'cancelled' }

export function createUnitSwitch(d: UnitSwitchDeps) {
  const dir = dirname(d.registryFile)
  const requestFile = join(dir, REQUEST)
  const replyFile = join(dir, REPLY)
  const alive = d.alive ?? pidAlive
  const now = d.now ?? Date.now
  /** 正在进行的这次切换。late = 对方接手后迟迟没露完,结果已经报过,在后台接着等。 */
  interface Run { nonce: string; cancelled: boolean; tornHere: boolean; late: boolean; dropped: boolean; wake(): void }
  let run: Run | null = null
  /** 把窗口交给这一份的那次切换;null = 不是交过来的,或者又交出去了。 */
  let handedBy: string | null = null
  let arriving = 0
  /** 等回执的时候对方先切了过来:这边留下。 */
  let crossed = false
  /** 窗口交出去了,还没回来。 */
  let away = false
  let tail: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(run: () => T | Promise<T>): Promise<T> => {
    const p = tail.then(run)
    tail = p.catch(() => {})
    return p
  }
  let peer: ReturnType<typeof setInterval> | null = null
  let watcher: FSWatcher | null = null
  let answering: ReturnType<typeof setTimeout> | null = null

  const ticketFile = (nonce: string): string => join(dir, `unit-switch-${nonce}.go`)
  /** 只有一边删得成。删不掉(没有了、没权限)= 不归这边说了算。 */
  const tear = (nonce: string): boolean => { try { unlinkSync(ticketFile(nonce)); return true } catch { return false } }
  const askFile = (nonce: string): string => join(dir, `unit-switch-${nonce}.ask`)
  const tearAsk = (nonce: string): boolean => { try { unlinkSync(askFile(nonce)); return true } catch { return false } }
  const reply = (nonce: string, state: { shown: boolean | null; asks?: true; seen?: boolean }): void =>
    writeAtomicSync(replyFile, `${JSON.stringify({ schema: 1, nonce, pid: process.pid, ...state })}\n`, undefined, 0o600)
  const dropReply = (nonce: string): void => { if (readJson(replyFile)?.nonce === nonce) try { rmSync(replyFile, { force: true }) } catch { /* 编号对不上,不会被当成别的那次 */ } }
  const lostFile = join(dir, LOST)
  const lost = (nonce: string): boolean => readJson(lostFile)?.nonce === nonce
  const waiting = (nonce: string): boolean => { try { return statSync(ticketFile(nonce)).isFile() } catch { return false } }
  /** 切到一半崩掉留下的凭证:过期的清掉。 */
  const sweep = (): void => {
    try {
      for (const f of readdirSync(dir)) if (TICKET.test(f) && Date.now() - statSync(join(dir, f)).mtimeMs > REQUEST_TTL_MS) rmSync(join(dir, f), { force: true })
    } catch { /* 下次再清 */ }
  }
  const post = (to: UnitRef, place: UnitWindowPlace | null, look: unknown): string => {
    const nonce = randomUUID()
    if (place) { sweep(); writeAtomicSync(ticketFile(nonce), '', undefined, 0o600) }
    try {
      writeAtomicSync(requestFile, `${JSON.stringify({ schema: 1, nonce, from: d.self, to, at: now(), place, look: parseUnitLook(look), ...(place ? { ticket: true } : {}) })}\n`, undefined, 0o600)
    } catch (e) { tear(nonce); throw e }
    return nonce
  }
  /** 给自己的请求,取走即删;别人的、过期的、看不懂的 = null(别人的不删)。 */
  const take = (): UnitSwitchRequest | null => {
    const r = readJson(requestFile)
    if (!r || r.schema !== 1 || r.to !== d.self || typeof r.nonce !== 'string' || !isRef(r.from) || typeof r.at !== 'number') return null
    try { rmSync(requestFile, { force: true }) } catch { return null } // 删不掉就会反复收到:当没有
    if (Math.abs(now() - r.at) > REQUEST_TTL_MS || r.ticket === true && !waiting(r.nonce)) return null // 过期,或者对方已经反悔
    return { nonce: r.nonce, from: r.from, to: d.self, place: parseUnitWindowPlace(r.place), look: parseUnitLook(r.look), ticket: r.ticket === true }
  }
  const stay = (): void => { if (peer) clearInterval(peer); peer = null; away = false }
  const stopAnswering = (): void => { if (answering) clearTimeout(answering); answering = null }
  /** 露面以后等对方来问:问到的那一刻再看一眼自己的窗口。 */
  const answer = (nonce: string): void => {
    stopAnswering()
    let left = ASK_TRIES
    const look = (): void => {
      answering = null
      if (!tearAsk(nonce)) { if (--left > 0) { answering = setTimeout(look, ASK_POLL_MS); answering.unref?.() } return }
      const seen = d.seen?.() !== false
      if (!seen) { handedBy = null; d.retract?.() }
      try { reply(nonce, { shown: true, asks: true, seen }) } catch (e) { d.log(`[unit-switch] could not answer: ${(e as Error)?.message || e}`) }
      if (!seen && !away) d.keptHidden?.()
    }
    look()
  }
  const arrive = async (r: UnitSwitchRequest): Promise<void> => {
    const { place } = r
    if (!place) return
    if (run) crossed = true
    let withdrawn = false
    /** 先留下进程号再接手:接手以后没了,对方查得到。 */
    const claim = (): boolean => {
      if (!r.ticket) return true
      withdrawn = true
      if (!waiting(r.nonce)) return false
      reply(r.nonce, { shown: null })
      if (!tear(r.nonce)) { dropReply(r.nonce); return false }
      withdrawn = false
      return true
    }
    arriving++
    try {
      await inTurn(() => d.show(place, claim))
      if (withdrawn) { if (!away) d.keptHidden?.(); return }
      stay() // 露面以后才不用再盯着对方:没露成的话,窗口还得靠它放回来
      handedBy = r.nonce
      reply(r.nonce, { shown: true, asks: true })
      answer(r.nonce)
    } catch (e) {
      if (!withdrawn) reply(r.nonce, { shown: false })
      throw e
    } finally { arriving-- }
  }
  /** 取一次请求。回 true = 有人要切过来(窗口由 arrive 摆好再显示,别的路不用再显示)。 */
  const receive = (): boolean => {
    const r = take()
    if (!r) return false
    if (r.look) d.applyLook(r.look)
    void arrive(r).catch((e) => d.log(`[unit-switch] could not take over: ${(e as Error)?.message || e}`))
    return !!r.place
  }

  /** 收起自己,接着盯对方。回 false = 对方的进程刚没,没收。 */
  const giveWay = (pid: number, nonce: string): Promise<boolean> => inTurn(async () => {
    if (!alive(pid) || lost(nonce)) return false
    // 收起的当口对方又切了回来也照样盯着:那次要是没露成,窗口还得放回来(露成了 arrive 会停掉)
    await d.hide()
    stay()
    stopAnswering()
    handedBy = null
    away = true
    const watchPid = d.watchPeer?.() !== false
    const gone = (): boolean => watchPid && !alive(pid) || lost(nonce)
    const back = (): void => { stay(); try { rmSync(lostFile, { force: true }) } catch { /* 编号对不上就没人理它 */ } d.reappear() }
    if (!alive(pid) || lost(nonce)) { back(); return true } // 收起的当口对方没了
    peer = setInterval(() => { if (gone()) back() }, 1000)
    peer.unref?.()
    return true
  })
  const hand = async (me: Run, to: UnitRef, place: UnitWindowPlace, look: unknown, late: () => void): Promise<SwitchOutcome> => {
    try {
      const nonce = me.nonce = post(to, place, look)
      const start = Date.now()
      let spawned = false
      let asked = false
      let takenAt = 0
      let exit: { code: number | null } | null = null
      for (;;) {
        if (me.dropped) return { ok: true }
        if (me.tornHere) return { ok: false, reason: 'cancelled' }
        if (crossed) return { ok: true }
        const r = readJson(replyFile)
        if (r?.nonce === nonce && typeof r.pid === 'number') {
          if (r.shown === false || r.seen === false || !alive(r.pid)) return { ok: false, reason: 'refused' } // 没露成、露过又没了:这边还看得见,留下
          if (r.shown === true && (r.seen === true || r.asks !== true)) return await giveWay(r.pid, nonce) ? { ok: true } : { ok: false, reason: 'refused' }
          if (r.shown === true && !asked) try { writeAtomicSync(askFile(nonce), '', undefined, 0o600); asked = true } catch { /* 下一轮再问 */ }
        }
        const waited = Date.now() - start
        const open = waiting(nonce)
        if (open && (me.cancelled || waited > SHOW_TIMEOUT_MS)) {
          const reason = me.cancelled ? 'cancelled' : 'timeout'
          if (tear(nonce) || waited > SHOW_TIMEOUT_MS + TAKEN_MS) return { ok: false, reason } // 后一种:凭证一直删不掉
        }
        if (!open && !me.late) {
          takenAt ||= Date.now()
          if (Date.now() - takenAt > TAKEN_MS) {
            if (readJson(replyFile)?.nonce !== nonce) return { ok: false, reason: 'refused' } // 接手的会先留下进程号:没有就是没人接手
            late()
          }
        }
        if (!spawned && open && (d.stopped(to) || waited > NUDGE_MS)) {
          spawned = true
          if (!d.spawn(to, (code) => { exit = { code } })) return { ok: false, reason: 'io' }
        }
        // 非 0 = 它拒绝启动(自己会弹框说原因)或崩了;0 = 参数交给了已在跑的那份,或者没人要它露面
        if (exit && (exit as { code: number | null }).code !== 0 && tear(nonce)) return { ok: false, reason: 'refused' }
        await new Promise<void>((done) => { me.wake = done; setTimeout(done, me.late ? LATE_POLL_MS : asked ? ASK_POLL_MS : POLL_MS) })
      }
    } catch (e) {
      d.log(`[unit-switch] failed: ${(e as Error)?.message || e}`)
      return { ok: false, reason: 'io' }
    } finally {
      if (run === me) run = null
      const { nonce } = me
      if (nonce) {
        tear(nonce); tearAsk(nonce); dropReply(nonce)
        if (readJson(requestFile)?.nonce === nonce) try { rmSync(requestFile, { force: true }) } catch { /* 过期后自然作废 */ }
      }
    }
  }

  return {
    /** 启动时有没有人正等着切过来。有 = 主窗先别自己显示,渲染层好了再调 arrive。 */
    takeAtLaunch: take,
    /** 启动时有人等着切过来,但这一份开不了:马上回,别让对方等满一分钟。回 false = 没人在等(没人要切,或者反悔了)。 */
    refuseAtLaunch(): boolean {
      const r = take()
      if (!r?.place || r.ticket && !tear(r.nonce)) return false
      reply(r.nonce, { shown: false })
      return true
    },
    arrive,
    /** 主窗建好以后开始收请求。 */
    listen(): void {
      receive()
      try {
        watcher = watch(dir, { persistent: false }, (_ev, f) => { if (!f || String(f) === REQUEST) receive() })
        watcher.on('error', () => { watcher?.close(); watcher = null })
      } catch { /* 监视不了:对方等不到就会再拉起一份,second-instance 那条路也会来取 */ }
    },
    receive,
    /** 另开窗口:只把外观带过去。 */
    sendLook(to: UnitRef, look: unknown): void {
      if (run && !run.late) return // 只有一份请求文件:别盖掉正在等的那次切换
      try { post(to, null, look) } catch (e) { d.log(`[unit-switch] look not sent: ${(e as Error)?.message || e}`) }
    },
    switchTo(to: UnitRef, look: unknown): Promise<SwitchOutcome> {
      if (run && !run.late || arriving) return Promise.resolve({ ok: false, reason: 'busy' })
      if (run) run.dropped = true
      const place = d.place()
      if (!place) return Promise.resolve({ ok: false, reason: 'io' })
      crossed = false
      const mine: Run = { nonce: '', cancelled: false, tornHere: false, late: false, dropped: false, wake() {} }
      run = mine
      return new Promise((resolve) => { void hand(mine, to, place, look, () => { mine.late = true; resolve({ ok: true }) }).then(resolve) })
    },
    /** 不去了。当场撤凭证:撤成了,对方不会再露面;对方已经接手(正在露面)就收不回来,照常切过去。 */
    cancel(): void {
      if (!run || run.late) return
      run.cancelled = true
      if (run.nonce && tear(run.nonce)) run.tornHere = true
      run.wake()
    },
    /** 还在等对方(没在切、或者对方已经接手 = false)。 */
    waiting: (): boolean => !!run?.nonce && !run.cancelled && waiting(run.nonce),
    /** 自己的窗口没了,进程还在(白屏救不回来、窗口被销毁)。用户关窗不走这里。 */
    lost(): void {
      if (!handedBy) return
      const nonce = handedBy
      handedBy = null
      try { writeAtomicSync(lostFile, `${JSON.stringify({ schema: 1, nonce })}\n`, undefined, 0o600) } catch (e) { d.log(`[unit-switch] could not report the lost window: ${(e as Error)?.message || e}`) }
    },
    /** 正在准备露面。 */
    arriving: (): boolean => arriving > 0,
    handed: (): boolean => !!handedBy,
    away: (): boolean => away,
    /** 自己的窗口又出来了(托盘、Dock、通知、对方切回来):不用再盯着对方。 */
    stay,
    dispose(): void { stay(); stopAnswering(); if (run) run.dropped = true; watcher?.close(); watcher = null },
  }
}
export type UnitSwitch = ReturnType<typeof createUnitSwitch>

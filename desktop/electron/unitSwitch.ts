/**
 * 在「个人」(默认那台)和组织的 Unit 之间原地切换 · 两个进程怎么交接。
 *
 *   源:写请求(谁给谁、窗口在哪、外观和语言)→ 对方在跑就由它的目录监视收到,没跑或没应就拉起一份 → 等回执 → 收起自己的窗口。
 *   目标:取走请求 → 换上外观 → 内容好了 → 接手(删掉这次的凭证)→ 摆到同一个位置、显示出来 → 写回执。
 *
 * 规矩:
 *   · 收到回执才收起。没收到(超时、启动被拒、进程退出、对方回执说没显示出来)就留在原地;
 *   · 每次切换有一个凭证文件。对方露面之前要删掉它,这边反悔、超时也是删它:只有一边删得成,删成的说了算。
 *     这边撤成了,对方后来准备好也不露面;对方先接手了,这边就等它露完;
 *   · 两边同时要切到对方:收到对方请求的那份留下来,不再等自己的回执,不然会两边都收起。显示和收起排队做,不交错;
 *   · 收起的那一份盯着对方的进程,对方退出或崩了就把窗口放回来:文件夹 Unit 没有托盘,收起后没别的入口。
 *     和个人那份通着本机通道的组织 Unit 不盯(watchPeer = false):它留在后台,个人没了它也跟着退(unitCompanion.ts);
 *   · 请求和回执放在名册旁边(默认那台的 userData)。里面是 Unit id、窗口位置、白名单里的外观键,没有路径和登录;不进启动参数。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, rmSync, statSync, unlinkSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseUnitLook, parseUnitWindowPlace, type UnitLook, type UnitWindowPlace } from '../shared/unitSwitch'
import { isLocalUnitId, pidAlive, writeAtomicSync } from './localUnits'

const REQUEST = 'unit-switch.json'
const REPLY = 'unit-switch-reply.json'
/** 请求过了这么久就作废:冷启动最多等 SHOW_TIMEOUT_MS,更早的是上次没人收的。 */
const REQUEST_TTL_MS = 90_000
const SHOW_TIMEOUT_MS = 60_000
/** 对方在跑的话这么久内会应;没应就再拉起一份(第二份把参数交给它再退出,也会让它来取请求)。 */
const NUDGE_MS = 1_200
const POLL_MS = 80
/** 对方已经接手、正在露面:反悔或超时以后最多再等这么久(进出全屏各要几秒)。 */
const TAKEN_MS = 8_000
const TICKET = /^unit-switch-[0-9a-f-]{36}\.go$/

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
  /** 内容好了先调 claim:回 false = 对方反悔了,什么都不动就返回;回 true 才摆到这个位置并显示出来,显示好了才 resolve。 */
  show(place: UnitWindowPlace, claim: () => boolean): Promise<void>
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
  let switching = false
  /** 正在进行的这次切换的凭证;null = 没在切。 */
  let current: string | null = null
  let cancelled = false
  /** 反悔时凭证是这边撤掉的:对方接不了手了。 */
  let tornHere = false
  let wake = (): void => {}
  let arriving = 0
  /** 等回执的时候对方先切了过来:这边留下。 */
  let crossed = false
  /** 窗口是别的那份原地交过来的(不是自己单独打开的)。 */
  let handed = false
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

  const ticketFile = (nonce: string): string => join(dir, `unit-switch-${nonce}.go`)
  /** 只有一边删得成。删不掉(没有了、没权限)= 不归这边说了算。 */
  const tear = (nonce: string): boolean => { try { unlinkSync(ticketFile(nonce)); return true } catch { return false } }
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
  const arrive = async (r: UnitSwitchRequest): Promise<void> => {
    const { place } = r
    if (!place) return
    if (switching) crossed = true
    let withdrawn = false
    const claim = (): boolean => { withdrawn = r.ticket && !tear(r.nonce); return !withdrawn }
    const reply = (shown: boolean): void => writeAtomicSync(replyFile, `${JSON.stringify({ schema: 1, nonce: r.nonce, pid: process.pid, shown })}\n`, undefined, 0o600)
    arriving++
    try {
      await inTurn(() => d.show(place, claim))
      if (withdrawn) { if (!away) d.keptHidden?.(); return }
      stay() // 露面以后才不用再盯着对方:没露成的话,窗口还得靠它放回来
      handed = true
      reply(true)
    } catch (e) {
      reply(false)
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

  return {
    /** 启动时有没有人正等着切过来。有 = 主窗先别自己显示,渲染层好了再调 arrive。 */
    takeAtLaunch: take,
    /** 启动时有人等着切过来,但这一份开不了:马上回,别让对方等满一分钟。回 false = 没人在等(没人要切,或者反悔了)。 */
    refuseAtLaunch(): boolean {
      const r = take()
      if (!r?.place || r.ticket && !tear(r.nonce)) return false
      writeAtomicSync(replyFile, `${JSON.stringify({ schema: 1, nonce: r.nonce, pid: process.pid, shown: false })}\n`, undefined, 0o600)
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
      if (switching) return // 只有一份请求文件:别盖掉正在等的那次切换
      try { post(to, null, look) } catch (e) { d.log(`[unit-switch] look not sent: ${(e as Error)?.message || e}`) }
    },
    async switchTo(to: UnitRef, look: unknown): Promise<SwitchOutcome> {
      if (switching || arriving) return { ok: false, reason: 'busy' }
      const place = d.place()
      if (!place) return { ok: false, reason: 'io' }
      switching = true
      crossed = false
      cancelled = false
      tornHere = false
      let nonce = ''
      let end: { reason: 'cancelled' | 'timeout'; by: number } | null = null
      try {
        current = nonce = post(to, place, look)
        const start = Date.now()
        let spawned = false
        let exit: { code: number | null } | null = null
        for (;;) {
          if (tornHere) return { ok: false, reason: 'cancelled' }
          if (crossed) return { ok: true }
          const reply = readJson(replyFile)
          if (reply?.nonce === nonce && typeof reply.pid === 'number') {
            const pid = reply.pid
            rmSync(replyFile, { force: true })
            if (reply.shown !== true) return { ok: false, reason: 'refused' }
            if (!alive(pid)) return { ok: false, reason: 'refused' } // 露过面又没了:这边还看得见,留下
            // 收起的当口对方又切了回来也照样盯着:那次要是没露成,窗口还得放回来(露成了 arrive 会停掉)
            await inTurn(async () => {
              await d.hide()
              stay()
              handed = false
              away = true
              if (!alive(pid)) { stay(); d.reappear(); return } // 收起的当口对方没了
              if (d.watchPeer?.() !== false) peer = setInterval(() => { if (!alive(pid)) { stay(); d.reappear() } }, 1000)
              peer?.unref?.()
            })
            return { ok: true }
          }
          const waited = Date.now() - start
          if (!end && (cancelled || waited > SHOW_TIMEOUT_MS)) {
            const reason = cancelled ? 'cancelled' : 'timeout'
            if (tear(nonce)) return { ok: false, reason }
            if (!waiting(nonce)) end = { reason, by: Date.now() + TAKEN_MS } // 对方已经接手:等它露完再收起,不留两个窗口
            else if (waited > SHOW_TIMEOUT_MS + TAKEN_MS) return { ok: false, reason } // 凭证一直删不掉
          }
          if (end && Date.now() > end.by) return { ok: false, reason: end.reason }
          if (!spawned && waiting(nonce) && (d.stopped(to) || waited > NUDGE_MS)) {
            spawned = true
            if (!d.spawn(to, (code) => { exit = { code } })) return { ok: false, reason: 'io' }
          }
          // 非 0 = 它拒绝启动(自己会弹框说原因)或崩了;0 = 参数交给了已在跑的那份
          if (exit && (exit as { code: number | null }).code !== 0) return { ok: false, reason: 'refused' }
          await new Promise<void>((r) => { wake = r; setTimeout(r, POLL_MS) })
        }
      } catch (e) {
        d.log(`[unit-switch] failed: ${(e as Error)?.message || e}`)
        return { ok: false, reason: 'io' }
      } finally {
        switching = false
        current = null
        if (nonce) tear(nonce)
        if (nonce && readJson(requestFile)?.nonce === nonce) try { rmSync(requestFile, { force: true }) } catch { /* 过期后自然作废 */ }
      }
    },
    /** 不去了。当场撤凭证:撤成了,对方不会再露面;对方已经接手(正在露面)就收不回来,照常切过去。 */
    cancel(): void {
      if (!switching) return
      cancelled = true
      if (current && tear(current)) tornHere = true
      wake()
    },
    /** 还在等对方(没在切、或者对方已经接手 = false)。 */
    waiting: (): boolean => !!current && !cancelled && waiting(current),
    /** 正在准备露面。 */
    arriving: (): boolean => arriving > 0,
    handed: (): boolean => handed,
    away: (): boolean => away,
    /** 自己的窗口又出来了(托盘、Dock、通知、对方切回来):不用再盯着对方。 */
    stay,
    dispose(): void { stay(); watcher?.close(); watcher = null },
  }
}
export type UnitSwitch = ReturnType<typeof createUnitSwitch>

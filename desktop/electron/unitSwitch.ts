/**
 * 在「个人」(默认那台)和组织的 Unit 之间原地切换 · 两个进程怎么交接。
 *
 *   源:写请求(谁给谁、窗口在哪、外观和语言)→ 对方在跑就由它的目录监视收到,没跑或没应就拉起一份 → 等回执 → 收起自己的窗口。
 *   目标:看到请求 → 换上外观 → 内容好了 → 把请求拿走 → 摆到同一个位置、显示出来 → 写回执。
 *
 * 规矩:
 *   · 对方回说显示好了、而且进程还在,才收起。没有这句话就留着:宁可两个窗口都在,不能一个都没有;
 *   · 请求文件就是凭据。对方开始露面的前一刻把它拿走,这边反悔、超时也是拿走它(claim):只有一边拿得到。
 *     这边拿到了,对方就不露面,这次才算没切成;对方拿到了就算切成,反悔不起作用,也不报失败;
 *   · 两边同时要切到对方:收到对方请求的那份留下来,不再等自己的回执,不然会两边都收起。显示和收起排队做,不交错;
 *   · 收起的那一份盯着对方的进程,对方退出或崩了就把窗口放回来:文件夹 Unit 没有托盘,收起后没别的入口。
 *     和个人那份通着本机通道的组织 Unit 不盯(watchPeer = false):它留在后台,个人没了它也跟着退(unitCompanion.ts)。
 *     进程还在、窗口却没了,由那一份自己重建(main.ts);
 *   · 请求和回执放在名册旁边(默认那台的 userData)。里面是 Unit id、窗口位置、白名单里的外观键,没有路径和登录;不进启动参数。
 */
import { randomUUID } from 'node:crypto'
import { linkSync, readFileSync, renameSync, rmSync, watch, type FSWatcher } from 'node:fs'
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
/** 请求被对方拿走以后看得勤一点。 */
const TAKEN_POLL_MS = 20
/** 请求被拿走以后这么久还没有回执:不再等,也不收起。进、退全屏各要几秒。 */
const TAKEN_MS = 8_000

/** Unit id,默认那台 = 'default'。 */
export type UnitRef = string
const isRef = (v: unknown): v is UnitRef => v === 'default' || isLocalUnitId(v)

export interface UnitSwitchRequest {
  nonce: string
  from: UnitRef
  to: UnitRef
  at: number
  /** null = 只带外观(另开窗口),不动窗口、不用回执。 */
  place: UnitWindowPlace | null
  look: UnitLook | null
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
  /** 内容好了先调 claim:回 false = 对方不等了,什么都不动就返回;回 true 就摆到这个位置并显示出来。显示好了才 resolve。 */
  show(place: UnitWindowPlace, claim: () => boolean): Promise<void>
  /** 对方不等了,这一份没有露面,也没有别的那份盯着它。 */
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
  /** 正在等的那次切换。 */
  let current = ''
  let cancelled = false
  let wake = (): void => {}
  /** 上一次看到的带窗口的请求:它要留到露面前一刻才拿走,同一份会看到好几次。 */
  let seen = ''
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

  const post = (to: UnitRef, place: UnitWindowPlace | null, look: unknown): string => {
    const nonce = randomUUID()
    writeAtomicSync(requestFile, `${JSON.stringify({ schema: 1, nonce, from: d.self, to, at: now(), place, look: parseUnitLook(look) })}\n`, undefined, 0o600)
    return nonce
  }
  const expired = (at: number): boolean => Math.abs(now() - at) > REQUEST_TTL_MS
  const pending = (nonce: string): boolean => readJson(requestFile)?.nonce === nonce
  /** 把这次的请求拿走。两边都用它,只有一边拿得到。改名以后再核一遍编号:读和改名之间文件可能换成了别的请求,那就放回去。 */
  const claim = (nonce: string): boolean => {
    if (!pending(nonce)) return false
    const mine = `${requestFile}.${process.pid}`
    try { renameSync(requestFile, mine) } catch { return false }
    const got = readJson(mine)?.nonce === nonce
    if (!got) try { linkSync(mine, requestFile) } catch { /* 又有更新的一份:以它为准 */ }
    try { rmSync(mine, { force: true }) } catch { /* 名字带进程号,没人会当成请求 */ }
    return got
  }
  /** 给自己的请求;别人的、过期的、看不懂的 = null。只带外观的看到就拿走,要切过来的留着(见 claim)。 */
  const take = (): UnitSwitchRequest | null => {
    const r = readJson(requestFile)
    if (!r || r.schema !== 1 || r.to !== d.self || typeof r.nonce !== 'string' || !isRef(r.from) || typeof r.at !== 'number') return null
    const place = parseUnitWindowPlace(r.place)
    const old = expired(r.at)
    if ((old || !place) && !claim(r.nonce) || old) return null // 拿不走就会反复收到:当没有
    if (place) { if (seen === r.nonce) return null; seen = r.nonce }
    return { nonce: r.nonce, from: r.from, to: d.self, at: r.at, place, look: parseUnitLook(r.look) }
  }
  const stay = (): void => { if (peer) clearInterval(peer); peer = null; away = false }
  const arrive = async (r: UnitSwitchRequest): Promise<void> => {
    const { place } = r
    if (!place) return
    if (switching) crossed = true
    const reply = (shown: boolean): void => writeAtomicSync(replyFile, `${JSON.stringify({ schema: 1, nonce: r.nonce, pid: process.pid, shown })}\n`, undefined, 0o600)
    let took: boolean | null = null
    arriving++
    try {
      await inTurn(() => d.show(place, () => (took = !expired(r.at) && claim(r.nonce))))
      if (took === false) {
        if (pending(r.nonce)) throw new Error('could not take the request') // 对方还在等:回它没显示
        if (!away) d.keptHidden?.()
        return
      }
    } catch (e) {
      reply(false)
      throw e
    } finally { arriving-- }
    stay() // 露面以后才不用盯着对方:没露成的话,收着的窗口还得靠它放回来
    handed = true
    reply(true)
  }
  /** 取一次请求。回 true = 有人要切过来(窗口由 arrive 摆好再显示,别的路不用再显示)。 */
  const receive = (): boolean => {
    const r = take()
    if (!r) return arriving > 0 && pending(seen)
    if (r.look) d.applyLook(r.look)
    void arrive(r).catch((e) => d.log(`[unit-switch] could not take over: ${(e as Error)?.message || e}`))
    return !!r.place
  }

  return {
    /** 启动时有没有人正等着切过来。有 = 主窗先别自己显示,渲染层好了再调 arrive。 */
    takeAtLaunch: take,
    /** 要这边露面的请求还在,写它的那份却没在跑了:没人撤过,也没有别的窗口。反悔、超时都会把请求拿走,不会落到这里。只看,不动文件。 */
    deserted(): boolean {
      const r = readJson(requestFile)
      return !!r && r.schema === 1 && r.to === d.self && isRef(r.from) && !!parseUnitWindowPlace(r.place) && d.stopped(r.from)
    },
    /** 启动时有人等着切过来,但这一份开不了:马上回,别让对方等满一分钟。回 false = 没人在等。 */
    refuseAtLaunch(): boolean {
      const r = take()
      if (!r?.place || !claim(r.nonce)) return false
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
      if (switching || arriving) return // 只有一份请求文件:别盖掉正在等的那次切换
      try { post(to, null, look) } catch (e) { d.log(`[unit-switch] look not sent: ${(e as Error)?.message || e}`) }
    },
    async switchTo(to: UnitRef, look: unknown): Promise<SwitchOutcome> {
      if (switching || arriving) return { ok: false, reason: 'busy' }
      const place = d.place()
      if (!place) return { ok: false, reason: 'io' }
      switching = true
      crossed = false
      cancelled = false
      let nonce = ''
      try {
        nonce = current = post(to, place, look)
        const start = Date.now()
        let spawned = false
        let cold = false
        let takenAt = 0
        let exit: { code: number | null } | null = null
        for (;;) {
          if (crossed) return { ok: true }
          const reply = readJson(replyFile)
          if (reply?.nonce === nonce && typeof reply.pid === 'number') {
            const pid = reply.pid
            try { rmSync(replyFile, { force: true }) } catch { /* 编号对不上,不会被当成别的那次 */ }
            if (reply.shown !== true) return { ok: false, reason: 'refused' }
            return await inTurn(async (): Promise<SwitchOutcome> => {
              if (!alive(pid)) return { ok: false, reason: 'refused' } // 露过面又没了:这边还看得见,留下
              await d.hide()
              // 收起的当口对方又切了回来也照样盯着:那次可能反悔,窗口还得放回来;露成了 arrive 会停掉
              stay()
              handed = false
              away = true
              if (d.watchPeer?.() !== false) peer = setInterval(() => { if (!alive(pid)) { stay(); d.reappear() } }, 1000)
              peer?.unref?.()
              return { ok: true }
            })
          }
          const waited = Date.now() - start
          const reason = cancelled ? 'cancelled' : 'timeout'
          if ((cancelled || waited > SHOW_TIMEOUT_MS) && claim(nonce)) return { ok: false, reason }
          const open = pending(nonce)
          if (open && waited > REQUEST_TTL_MS + TAKEN_MS) return { ok: false, reason } // 文件一直拿不走;请求已经过期,对方也不会认
          takenAt = open ? 0 : takenAt || Date.now()
          const overdue = !!takenAt && Date.now() - takenAt > TAKEN_MS
          if (!spawned && open && (d.stopped(to) || waited > NUDGE_MS)) {
            spawned = true
            cold = d.stopped(to)
            if (!d.spawn(to, (code) => { exit = { code } }) && claim(nonce)) return { ok: false, reason: 'io' }
          }
          // 非 0 = 它拒绝启动(自己会弹框说原因)或崩了;0 = 参数交给了已在跑的那份,或者没人要它露面。
          // 请求已被拿走时:对方本来没在跑,拿走的就是它;不然可能是在跑的那份拿的,再等等
          const failed = !!exit && (exit as { code: number | null }).code !== 0
          if (failed && (claim(nonce) || takenAt && (cold || overdue))) return { ok: false, reason: 'refused' }
          if (overdue) return d.stopped(to) ? { ok: false, reason: 'refused' } : { ok: true } // 进程没了 = 没切成;不然对方已经开始露面,算切成。这边都留着
          await new Promise<void>((done) => { wake = done; setTimeout(done, takenAt ? TAKEN_POLL_MS : POLL_MS) })
        }
      } catch (e) {
        d.log(`[unit-switch] failed: ${(e as Error)?.message || e}`)
        return { ok: false, reason: 'io' }
      } finally {
        switching = false
        current = ''
        if (nonce) claim(nonce)
      }
    },
    /** 不去了。拿走了请求,对方就不会露面;对方已经开始露面则照常切过去。 */
    cancel(): void { if (switching) { cancelled = true; wake() } },
    /** 还在等对方(没在切、或者对方已经开始露面 = false)。 */
    waiting: (): boolean => !!current && !cancelled && pending(current),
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

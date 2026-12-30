/**
 * 在「个人」(默认那台)和组织的 Unit 之间原地切换 · 两个进程怎么交接。
 *
 *   源:写请求(谁给谁、窗口在哪、外观和语言)→ 对方在跑就由它的目录监视收到,没跑或没应就拉起一份 → 等回执 → 收起自己的窗口。
 *   目标:取走请求 → 换上外观、摆到同一个位置 → 显示出来 → 写回执。
 *
 * 规矩:
 *   · 收到回执才收起。没收到(超时、启动被拒、进程退出、对方回执说没显示出来)就留在原地;
 *   · 两边同时要切到对方:收到对方请求的那份留下来,不再等自己的回执,不然会两边都收起。显示和收起排队做,不交错;
 *   · 收起的那一份盯着对方的进程,对方退出或崩了就把窗口放回来:文件夹 Unit 没有托盘,收起后没别的入口。
 *     和个人那份通着本机通道的组织 Unit 不盯(watchPeer = false):它留在后台,个人没了它也跟着退(unitCompanion.ts);
 *   · 盯着的是组织的 Unit、它露着的时候自己重启:它没了也先不放回来,规矩在 unitCompanion.ts;
 *   · 请求和回执放在名册旁边(默认那台的 userData)。里面是 Unit id、窗口位置、白名单里的外观键,没有路径和登录;不进启动参数。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync, watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseUnitLook, parseUnitWindowPlace, type UnitLook, type UnitWindowPlace } from '../shared/unitSwitch'
import { isLocalUnitId, pidAlive, writeAtomicSync, type LocalUnitBack } from './localUnits'

const REQUEST = 'unit-switch.json'
const REPLY = 'unit-switch-reply.json'
/** 请求过了这么久就作废:冷启动最多等 SHOW_TIMEOUT_MS,更早的是上次没人收的。 */
const REQUEST_TTL_MS = 90_000
const SHOW_TIMEOUT_MS = 60_000
/** 对方在跑的话这么久内会应;没应就再拉起一份(第二份把参数交给它再退出,也会让它来取请求)。 */
const NUDGE_MS = 1_200
const POLL_MS = 80
/** 对方在跑着,平常 0.3 秒内就换好:过了这么久才算要等。 */
const QUICK_MS = 400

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
  /** 摆到这个位置并显示出来,显示好了才 resolve。 */
  show(place: UnitWindowPlace): Promise<void>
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

export type SwitchOutcome = { ok: true } | { ok: false; reason: 'busy' | 'io' | 'refused' | 'timeout' }

export function createUnitSwitch(d: UnitSwitchDeps) {
  const dir = dirname(d.registryFile)
  const requestFile = join(dir, REQUEST)
  const replyFile = join(dir, REPLY)
  const alive = d.alive ?? pidAlive
  const now = d.now ?? Date.now
  let switching = false
  let askedAt = 0
  /** 这次切换把对方拉起来了。 */
  let spawned = false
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
  /** peer 盯着的进程。 */
  let watched = 0
  let watcher: FSWatcher | null = null

  const post = (to: UnitRef, place: UnitWindowPlace | null, look: unknown): string => {
    const nonce = randomUUID()
    writeAtomicSync(requestFile, `${JSON.stringify({ schema: 1, nonce, from: d.self, to, at: now(), place, look: parseUnitLook(look) })}\n`, undefined, 0o600)
    return nonce
  }
  /** 给自己的请求,取走即删;别人的、过期的、看不懂的 = null(别人的不删)。 */
  const take = (): UnitSwitchRequest | null => {
    const r = readJson(requestFile)
    if (!r || r.schema !== 1 || r.to !== d.self || typeof r.nonce !== 'string' || !isRef(r.from) || typeof r.at !== 'number') return null
    try { rmSync(requestFile, { force: true }) } catch { return null } // 删不掉就会反复收到:当没有
    if (Math.abs(now() - r.at) > REQUEST_TTL_MS) return null
    return { nonce: r.nonce, from: r.from, to: d.self, place: parseUnitWindowPlace(r.place), look: parseUnitLook(r.look) }
  }
  const unwatch = (): void => { if (peer) clearInterval(peer); peer = null }
  const stay = (): void => { unwatch(); away = false }
  const follow = (pid: number): void => {
    unwatch()
    watched = pid
    peer = setInterval(() => { if (!alive(pid)) { stay(); d.reappear() } }, 1000)
    peer.unref?.()
  }
  const arrive = async (r: UnitSwitchRequest): Promise<void> => {
    const { place } = r
    if (!place) return
    stay()
    if (switching) crossed = true
    const reply = (shown: boolean): void => { if (r.nonce) writeAtomicSync(replyFile, `${JSON.stringify({ schema: 1, nonce: r.nonce, pid: process.pid, shown })}\n`, undefined, 0o600) }
    arriving++
    try {
      await inTurn(() => d.show(place))
      handed = r.from !== d.self
      reply(true)
    } catch (e) {
      reply(false)
      throw e
    } finally { arriving-- }
  }
  /** 取一次请求。回 true = 有人要切过来(窗口由 arrive 摆好再显示,别的路不用再显示)。 */
  const receive = (): boolean => {
    const r = take()
    if (!r) return arriving > 0 // 已经取走、正在准备:又启动了一次也等它摆好,不提前放出开屏图
    if (r.look) d.applyLook(r.look)
    void arrive(r).catch((e) => { d.log(`[unit-switch] could not take over: ${(e as Error)?.message || e}`); d.reappear() })
    return !!r.place
  }

  return {
    /** 启动时有没有人正等着切过来。有 = 主窗先别自己显示,渲染层好了再调 arrive。
     *  back = 这一份是露着的时候重启的:没人等着就摆回原来的位置,走同一条路。这时 nonce 是空的,不写回执。 */
    takeAtLaunch(back?: LocalUnitBack): UnitSwitchRequest | null {
      const r = take()
      return r?.place || !back ? r : { nonce: '', from: back.handed ? 'default' : d.self, to: d.self, place: back.place, look: r?.look ?? null }
    },
    /** 启动时有人等着切过来,但这一份开不了:马上回,别让对方等满一分钟。 */
    refuseAtLaunch(): void {
      const r = take()
      if (r?.place) writeAtomicSync(replyFile, `${JSON.stringify({ schema: 1, nonce: r.nonce, pid: process.pid, shown: false })}\n`, undefined, 0o600)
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
      let nonce = ''
      try {
        nonce = post(to, place, look)
        const start = askedAt = Date.now()
        spawned = false
        let exit: { code: number | null } | null = null
        for (;;) {
          if (crossed) return { ok: true }
          const reply = readJson(replyFile)
          if (reply?.nonce === nonce && typeof reply.pid === 'number') {
            const pid = reply.pid
            rmSync(replyFile, { force: true })
            if (reply.shown !== true) return { ok: false, reason: 'refused' }
            stay()
            await inTurn(d.hide)
            if (crossed) return { ok: true } // 收起的当口对方又切了回来
            handed = false
            away = true
            if (d.watchPeer?.() !== false) follow(pid)
            return { ok: true }
          }
          const waited = Date.now() - start
          // 请求被取走以后对方没了,或者拉起来的那份正常退出、又没有别的在跑:不会有回执了
          if ((exit || readJson(requestFile)?.nonce !== nonce) && d.stopped(to)) return { ok: false, reason: 'refused' }
          if (!spawned && (d.stopped(to) || waited > NUDGE_MS)) {
            spawned = true
            if (!d.spawn(to, (code) => { exit = { code } })) return { ok: false, reason: 'io' }
          }
          // 非 0 = 它拒绝启动(自己会弹框说原因)或崩了;0 = 参数交给了已在跑的那份
          if (exit && (exit as { code: number | null }).code !== 0) return { ok: false, reason: 'refused' }
          if (waited > SHOW_TIMEOUT_MS) return { ok: false, reason: 'timeout' }
          await new Promise((r) => setTimeout(r, POLL_MS))
        }
      } catch (e) {
        d.log(`[unit-switch] failed: ${(e as Error)?.message || e}`)
        return { ok: false, reason: 'io' }
      } finally {
        switching = false
        if (nonce && readJson(requestFile)?.nonce === nonce) try { rmSync(requestFile, { force: true }) } catch { /* 过期后自然作废 */ }
      }
    },
    /** 要让用户等:对方是刚拉起来的,或者在跑着却没有马上换好。 */
    waiting: (): boolean => switching && (spawned || Date.now() - askedAt > QUICK_MS),
    /** 取走了请求、还没露面:这时窗口看不见,但有人正等着看。 */
    takingOver: (): boolean => arriving > 0,
    handed: (): boolean => handed,
    away: (): boolean => away,
    /** 自己的窗口又出来了(托盘、Dock、通知、对方切回来):不用再盯着对方。 */
    stay,
    /** 正盯着这个进程就不盯了,回 true;盯的不是它就什么也不动。窗口仍算交出去了,什么时候放回来由调用方管。 */
    unwatch(pid: number): boolean {
      if (!peer || watched !== pid) return false
      unwatch()
      return true
    },
    /** 改盯这个进程;窗口没交出去(away 为 false)就不盯。 */
    follow(pid: number): void { if (away) follow(pid) },
    dispose(): void { stay(); watcher?.close(); watcher = null },
  }
}
export type UnitSwitch = ReturnType<typeof createUnitSwitch>

/**
 * 个人(默认那台)和组织的 Unit 平时怎么配合:后台跑着、消息提醒、关窗、一起退出。
 * 通道在 unitLink.ts,起停在 orgBackground.ts,窗口交接在 unitSwitch.ts;这里把它们接起来。无 Electron 依赖,vitest 直测。
 *
 *   · 系统通知都由个人那份发。几份进程是同一个应用,组织那份自己发的话,点一下系统会交给哪个进程说不准;
 *   · 点了哪边的通知,就把窗口交给哪边(原地切换),不会冒出第二个窗口;
 *   · 组织那份:通道通着,关窗只是收起;个人退出它跟着退;个人崩了,收着的退、正看着的和正在接手的留下。
 *   · 组织那份露着的时候自己重启:退出前告诉个人,新进程按原来的位置自己露面。个人从收到起等 RESTART_MS,这段时间不露面、
 *     也不另拉一份;到点它的窗口还没摆好,个人就露面。它晚了才回来也照样露面。消息没送到 = 照它没了处理。
 */
import { createOrgBackground, type OrgBackgroundDeps } from './orgBackground'
import { createUnitLinkClient, createUnitLinkHost } from './unitLink'
import { localUnitRelaunchArgs } from './localUnits'
import { LOCAL_UNIT_BACKGROUND_ARG, type UnitUnread } from '../shared/localUnits'
import type { UnitLook, UnitWindowPlace } from '../shared/unitSwitch'
import type { UnitSwitch } from './unitSwitch'

export interface AppNotice { title: string; body: string; /** 一直留着,不自己消失。 */ sticky?: boolean; onClick?: () => void }
export interface NoticeHandle { close(): void }

export interface UnitCompanion {
  start(): void
  /** 发一条系统通知;系统不支持 = null。 */
  notify(n: AppNotice): NoticeHandle | null
  /** 主窗露出来 / 收起了。 */
  windowChanged(): void
  /** 主窗要关:true = 已经处理(收起或切回个人),别退出。 */
  closing(): boolean
  /** 自己现在的外观和语言;个人那份转给收着的组织 Unit,它们的提醒才是同一种语言。 */
  setLook(look: UnitLook): void
  /** 商业版在这一份里能不能用了(组织那份报给个人)。 */
  setBusinessReady(ready: boolean): void
  /** 有几条等着看(组织那份报给个人)。 */
  setUnread(unread: UnitUnread | 0): void
  /** 组织列表可能变了:由个人那份去查、去建。 */
  orgsChanged(minGapMs?: number): Promise<void>
  /** 窗口收起以后这一份还留着、有人管(组织那份连着个人时)。 */
  staysInBackground(): boolean
  /** 要登记重启时调:回新进程该用的参数,null = 照原来的。这时不告诉个人,到 quitting 才说。 */
  relaunching(argv: readonly string[]): string[] | null
  /** 应用真的要退出了。 */
  quitting(): void
}

interface Common {
  registryFile: string
  /** 直接发系统通知。 */
  post(n: AppNotice): NoticeHandle | null
  mainVisible(): boolean
  showMain(): void
  /** 叫自己的渲染层把窗口交给 to(它带上外观再调 switchTo)。 */
  handOver(to: string): void
  log(message: string): void
}

export function createOwnerCompanion(d: Common & {
  address: string
  unitSwitch: UnitSwitch
  /** 组织的名字,给通知标题用。 */
  nameOf(unitId: string): string
  background: Omit<OrgBackgroundDeps, 'retire' | 'log'>
  /** 问一次组织列表并补建(orgUnits.ts 的 check)。 */
  checkOrgs(minGapMs?: number): Promise<void>
  /** 自己露面;主窗要重建时不等它载入。 */
  reappear(): void
  restartMs?: number
}): UnitCompanion & {
  /** 登录、组织列表或名册变了。retry = 之前没起来的也再试。 */
  sync(retry?: boolean): void
  failed(unitId: string): boolean
  /** 要装更新:先不拉起后台那些。askIdle = 没人在电脑前,收着又闲着的自己退出让路,等它们退完(最多 12 秒)。 */
  makeWayForUpdate(askIdle: boolean): Promise<void>
  /** 连着、商业版也能用的组织 Unit。 */
  businessReady(): ReadonlySet<string>
  /** 这个组织的 Unit 里有几条等着看;没连着 = 0。 */
  unread(unitId: string): UnitUnread | 0
} {
  const notices = new Map<string, NoticeHandle>()
  let look: UnitLook | null = null
  let looked = ''
  const told = new Set<string>()
  /** 没告诉过的补上;看着的不动(用户可能正在那边改)。 */
  const tellLook = (): void => {
    for (const id of told) if (!link.peers().has(id)) told.delete(id)
    if (look) for (const [id, p] of link.peers()) if (!p.visible && !told.has(id) && link.send(id, { t: 'look', look })) told.add(id)
  }
  let stopping = false
  let timer: ReturnType<typeof setTimeout> | null = null
  /** 露着的时候重启、还没回来的组织,各等各的。watched = 本来盯着它的进程(窗口是直接交给它的);show = 到点要不要露面。 */
  const restarts = new Map<string, { watched: boolean; show: boolean; timer: ReturnType<typeof setTimeout> }>()
  /** 连上还不算回来:卡在加载的、正在淡入的都可能一直没有看得见的窗口。 */
  const isBack = (id: string): boolean => { const p = link.peers().get(id); return !!p?.pid && p.visible && !p.arriving }
  const restartOver = (id: string): void => {
    const r = restarts.get(id)
    if (!r) return
    clearTimeout(r.timer)
    restarts.delete(id)
    if (r.show && !d.mainVisible()) {
      if (isBack(id)) { if (r.watched) d.unitSwitch.follow(link.peers().get(id)!.pid) }
      // 盯着的没了就露面,不看别的组织:它们最小化了也可能还报着看得见
      else if (r.watched || ![...link.peers().values()].some((p) => p.visible)) d.reappear()
    }
    settle()
  }
  /** 把 to 叫到前面:现在谁露着就由谁交出窗口;谁都没露着(收在托盘里)就自己出来。 */
  const bringForward = (to: string): void => {
    const target = link.peers().get(to)
    if (to === 'default' ? d.mainVisible() : target?.visible) { if (to === 'default') d.showMain(); else link.send(to, { t: 'show' }); return }
    if (to !== 'default' && d.mainVisible()) { d.handOver(to); return }
    const front = [...link.peers()].find(([id, p]) => id !== to && p.visible)
    if (front) link.send(front[0], { t: 'pull', to })
    else if (to === 'default') d.showMain()
    else link.send(to, { t: 'show' })
  }
  const settle = (): void => {
    if (stopping || timer) return
    // 收起、显示、断开是几份进程分头报来的,等它们都到了再看
    timer = setTimeout(() => {
      timer = null
      for (const id of link.peers().keys()) background.connected(id)
      if (![...restarts.values()].some((r) => r.show) && d.unitSwitch.away() && !d.mainVisible() && ![...link.peers().values()].some((p) => p.visible)) d.showMain() // 看着的那份没了
      background.sync()
    }, 1_500)
    timer.unref?.()
  }
  const link = createUnitLinkHost({
    registryFile: d.registryFile, address: d.address, log: d.log,
    onChange: () => {
      d.background.onChange(); tellLook(); settle()
      for (const id of [...restarts.keys()]) if (isBack(id)) restartOver(id)
    },
    onMessage: (unitId, m) => {
      if (m.t === 'orgs') { void d.checkOrgs(); return }
      if (m.t === 'restarting') {
        if (stopping || restarts.has(unitId)) return // 上一次还没回来又重启:时限不重新算
        const show = !d.mainVisible()
        const watched = show && d.unitSwitch.unwatch(link.peers().get(unitId)?.pid ?? 0)
        restarts.set(unitId, { watched, show, timer: setTimeout(() => restartOver(unitId), d.restartMs ?? RESTART_MS) })
        return
      }
      const key = `${unitId}:${m.id}`
      if (m.t === 'dismiss') { notices.get(key)?.close(); notices.delete(key); return }
      const peer = link.peers().get(unitId)
      if (!peer) return
      const sender = new WeakRef(peer)
      const name = d.nameOf(unitId)
      const h = d.post({ title: name ? `${name} · ${m.title}` : m.title, body: m.body, sticky: m.sticky, onClick: () => {
        const current = link.peers().get(unitId)
        if (!current || current !== sender.deref()) return
        notices.delete(key)
        bringForward(unitId)
        link.send(unitId, { t: 'clicked', id: m.id })
      } })
      if (!h) return
      notices.set(key, h) // 不是一直留着的也要能收走(任务已经批了)
      if (notices.size > 200) notices.delete(notices.keys().next().value!)
    },
  })
  const background = createOrgBackground({
    ...d.background, log: d.log,
    stopped: (id) => !restarts.has(id) && d.background.stopped(id),
    retire: (id, locked) => {
      if (locked) link.send(id, { t: 'recheck' })
      else if (link.peers().get(id)?.visible === false) link.send(id, { t: 'quit' })
    },
  })
  return {
    start() { void link.listen().then((ok) => { if (ok) background.sync() }) }, // 通道没起来就不在后台拉:起来了也没人叫它退
    notify: (n) => d.post({ ...n, onClick: () => { bringForward('default'); n.onClick?.() } }),
    windowChanged() { if (d.mainVisible()) for (const r of restarts.values()) r.show = false }, // 已经露面了:到点不用再管
    closing: () => false,
    setLook(next) {
      const sig = JSON.stringify(next)
      if (sig === looked) return
      look = next
      looked = sig
      told.clear()
      tellLook()
    },
    setBusinessReady() {},
    setUnread() {},
    orgsChanged: (gap) => d.checkOrgs(gap),
    staysInBackground: () => false,
    relaunching: () => null,
    quitting() { stopping = true; if (timer) clearTimeout(timer); for (const r of restarts.values()) clearTimeout(r.timer); restarts.clear(); background.stop(); link.quitAll() },
    sync(retry) { if (stopping) return; if (retry) background.retry(); else background.sync() },
    async makeWayForUpdate(askIdle) {
      background.pause(UPDATE_PAUSE_MS)
      if (!askIdle) return
      const asked = [...link.peers()].filter(([id, p]) => !p.visible && link.send(id, { t: 'leave' })).map(([id]) => id)
      for (let i = 0; i < 48 && asked.some((id) => link.peers().has(id) || !d.background.stopped(id)); i++) await new Promise((r) => setTimeout(r, 250))
    },
    failed: (id) => background.failed(id),
    businessReady: () => new Set([...link.peers()].filter(([, p]) => p.business).map(([id]) => id)),
    unread: (id) => link.peers().get(id)?.unread ?? 0,
  }
}

/** 装更新前后这么久不在后台拉起;装成了应用早就重启了。 */
const UPDATE_PAUSE_MS = 120_000
/** 收着窗口起来、却一直没连上个人那份:没人管它,退出。 */
const ORPHAN_MS = 5_000
/** 组织重启,个人从收到消息起最多等这么久。 */
const RESTART_MS = 10_000

export function createUnitSideCompanion(d: Common & {
  unitId: string
  unitSwitch: UnitSwitch
  background: boolean
  hideMain(): void
  /** 主窗现在在哪;没有主窗 = null。 */
  place(): UnitWindowPlace | null
  /** 应用切到有 / 没有 Dock 图标(macOS)。 */
  dock(shown: boolean): void
  applyLook(look: UnitLook): void
  /** 引擎没在干活,也没有「还没做完」的事。 */
  idle(): Promise<boolean>
  /** 个人那份说这一份该锁了:核对,是就锁上(orgLock.ts)。 */
  recheckOrg(): void
  quit(): void
}): UnitCompanion {
  const clicks = new Map<number, () => void>()
  let seq = 0
  let business = false
  let unread: UnitUnread | 0 = 0
  let stopping = false
  /** 断着的时候组织列表变过:连上再说。 */
  let orgsDue = false
  /** 登记过重启,那时露着或正在接手:quitting 时告诉个人。 */
  let returning = false
  /** 露着,或者正在接手、马上要露面。 */
  const wanted = (): boolean => d.mainVisible() || d.unitSwitch.takingOver()
  const report = (): void => { client.send({ t: 'state', visible: d.mainVisible(), arriving: d.unitSwitch.takingOver(), business, unread }) }
  const dock = (): void => d.dock(d.mainVisible() || !client.up())
  const client = createUnitLinkClient({
    registryFile: d.registryFile, unitId: d.unitId,
    onUp: () => { stopping = false; report(); dock(); if (orgsDue) orgsDue = !client.send({ t: 'orgs' }) }, // 上次叫退时用户取消了,个人又回来了:照常跟着它
    onDown: (asked) => {
      if (stopping) return
      if (asked || !wanted()) { stopping = true; d.quit() } else dock()
    },
    onMessage: (m) => {
      if (m.t === 'show') d.showMain()
      else if (m.t === 'look') d.applyLook(m.look)
      else if (m.t === 'leave') void d.idle().catch(() => false).then((idle) => { if (idle && !stopping && !wanted()) { stopping = true; d.quit() } })
      else if (m.t === 'recheck') { if (!stopping) d.recheckOrg() }
      else if (m.t === 'pull') d.handOver(m.to)
      else { clicks.get(m.id)?.(); clicks.delete(m.id) }
    },
  })
  return {
    start() {
      if (d.background) {
        d.dock(false)
        const t = setTimeout(() => { if (!stopping && !client.up() && !wanted()) { d.log('[unit-link] the default Forsion is gone; quitting'); stopping = true; d.quit() } }, ORPHAN_MS)
        t.unref?.()
      }
      client.start()
    },
    notify(n) {
      const id = ++seq
      if (!client.send({ t: 'notify', id, title: n.title, body: n.body, sticky: n.sticky === true })) return d.post({ ...n, onClick: () => { d.showMain(); n.onClick?.() } })
      if (n.onClick) clicks.set(id, n.onClick)
      if (clicks.size > 200) clicks.delete(clicks.keys().next().value!)
      return { close: () => { clicks.delete(id); client.send({ t: 'dismiss', id }) } }
    },
    windowChanged() { report(); dock() },
    closing() {
      if (stopping || !client.up()) return false
      if (d.unitSwitch.handed()) d.handOver('default')
      else d.hideMain()
      return true
    },
    setLook() {},
    async orgsChanged(gap) { if (!gap) orgsDue = !client.send({ t: 'orgs' }) },
    staysInBackground: () => client.up(),
    relaunching(argv) {
      returning = wanted()
      const place = returning ? d.place() : null
      // 收着又没连着个人的不新加 background:那样起来没人管,会自己退掉
      return localUnitRelaunchArgs(argv, { background: !returning && (client.up() || argv.includes(LOCAL_UNIT_BACKGROUND_ARG)), back: place && { place, handed: d.unitSwitch.handed() } })
    },
    setBusinessReady(ready) { if (ready !== business) { business = ready; report() } },
    setUnread(next) { if (next !== unread) { unread = next; report() } },
    quitting() { stopping = true; if (returning) client.send({ t: 'restarting' }); client.dispose() },
  }
}

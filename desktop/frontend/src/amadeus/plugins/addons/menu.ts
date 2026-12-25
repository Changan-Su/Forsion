/**
 * `ctx.base.menu(…)`:往原插件请宿主弹的菜单里加一项(方案 4.2 第二圈;第 1 期第 4 步)。
 *
 * 菜单条目今天只有文字和回调,没有固定的名字,所以按菜单里已有的条目文字认菜单。定下来的(别改回):
 *  - **整条文字相等**才算对上(去掉首尾空白、连续空白并成一个、末尾的 … / ... 不算、不分大小写),不按「含有」:
 *    「导出」不会认成「导出设置」。条目和小节标题都算。
 *  - 中英两种都认:条目是 `{ zh, en }` 的,按语言逐对比(zh 对 zh、en 对 en),和当前界面语言无关;
 *    条目是插件自己按语言给的纯文字的,和 `has` 的 zh、en 都比。
 *  - **唯一对上才加**:`has` 的每一段都要在这个菜单里恰好对上一条;有一段对上两条以上 = 认不准,不加。
 *    「同一个菜单」= 条目(和小节标题)的文字集合和第一次对上的那个**完全一样**(不按「大部分一样」:两个只差一项的菜单
 *    也是两个菜单)。同一种界面语言下先后对上过两个不一样的 = 认不准(两个菜单都有这几个字):从那一刻起这次装载里
 *    哪个菜单都不加,状态标 'mismatch'。条目会变的菜单(列着卡组名之类)变了之后也会认成「不一样」、不再加 —— 宁可不加,
 *    不加错。要认得更准,`has` 给几段。
 *  - 换了界面语言:和第一次对上的那个完全一样才加,不一样就这一次不加(不算认不准,换回来照常)。条目是 `{ zh, en }` 的,
 *    样子和语言无关,照样加在原来那个菜单上;插件自己按语言给纯文字的那种,换了语言样子全变、不加 ——
 *    要么仍加在对的菜单上,要么不加,不会加到别的菜单上(检查第 12 条)。
 *  - 菜单 `update(items)` 换行时只按已经认定的那个菜单判断加不加,不再学新样子、不标认不准(菜单关了之后迟到的
 *    update 不会把一条好好的挂接弄坏)。
 *  - 拓展的 label 是函数的,宿主画的那一刻经 `callAddonStep` 求值,抛错记到拓展头上、那一行显示空。
 *  - 加在菜单最后,前面补一条分隔线;原插件那几条的位置和顺序不动。菜单 `update(items)` 换行时再加一遍。
 *  - 点了拓展那一项经 `callAddonStep` 调(出错记到拓展与那一条头上,拓展已停用的作废)。拓展停用时,
 *    开着的那份菜单当场重画、去掉它那一项。
 *  - 别处(第 5 步的体检 / 熔断)标成 'paused' 的 = 不生效:不加、不认菜单、状态不由这里改;开着的菜单在下一个微任务里
 *    跟着重画(只按认定过的菜单放回:从没认定过的等下次打开);已画出来的那一项点了 / 求 label 时再看一眼状态。
 *    换行(update / 重画)时别处标了 'mismatch' 的也不加,新打开的菜单照样重新判。
 *    换了语言没对上(other-locale)体检判不了(`unknown`),不拿它停掉拓展的其余挂接。几个拓展的项按挂接表 byBase 的先后。
 *
 * 调用点(host.ts 经开关转到这里):`contextMenuSurface.tsx` 打开菜单那一刻(`menuOpen`);只管插件开的菜单(`owner` 有值)。
 */
import { currentLocale } from '../../../i18n'
import type { PluginText } from '../types'
import type { PluginMenuEntry } from '../contextMenuSurface'
import { addonHooks } from './hookTable'
import { bindPointMenu, pointMenuRows, type PointMenu } from './points'
import { callAddonStep } from './attribution'
import type { AddonFacadeEnv, AddonHookRecord, AddonHookStatus, AddonPresence } from './types'

/** 认菜单用的一段文字:纯文字(各种语言都比),或 `{ zh, en }`(中文比中文、英文比英文)。 */
export type AddonMenuText = string | { zh: string; en: string }

/** 认菜单:菜单里有条目(或小节标题)的整条文字就是 `has`;给一个数组 = 这几段都要有、各恰好一条。 */
export interface AddonMenuMatch {
  has: AddonMenuText | readonly AddonMenuText[]
}

export interface AddonMenuItem {
  id: string
  label: PluginText
  icon?: string
  run(): void | Promise<void>
}

export interface AddonMenuMembers {
  /** 认一个原插件的菜单。认得准才加,认不准什么都不做(状态里写明)。 */
  menu(match: AddonMenuMatch): { add(item: AddonMenuItem, opts?: { optional?: boolean }): () => void }
}

/** 一条挂接最近一次的结果(设置页第 5 步看)。 */
export interface AddonMenuHookInfo {
  /** never = 还没见过对得上的菜单;added = 上次对上并加了;ambiguous-in-menu = 一段字在一个菜单里对上了几条;
   *  ambiguous-menus = 同一种界面语言下对上过两个样子不同的菜单(这次装载里不再加);
   *  other-locale = 换了界面语言,菜单的样子和第一次对上的那个对不上,这一次没加 */
  outcome: 'never' | 'added' | 'ambiguous-in-menu' | 'ambiguous-menus' | 'other-locale'
  /** 对上过几个样子不同的菜单 */
  menus: number
  /** 上次认不准时,那段字在菜单里对上了几条 */
  matches?: number
}

interface MenuReg {
  hookId: string
  addonId: string
  baseId: string
  texts: AddonMenuText[]
  item: AddonMenuItem
  /** 第一次对上的那个菜单的样子(条目文字集合)和当时的界面语言;之后对上的要和它重合过半才算同一个菜单 */
  pinned: Set<string> | null
  pinnedLocale: string
  info: AddonMenuHookInfo
}

const NOOP = (): void => {}
const regs = new Map<string, MenuReg>()
const revokers = new Map<string, () => void>()
let subscribed = false
/** 被别处(第 5 步的体检 / 熔断)标成 'paused' 的:这一条不生效 —— 不加、不认菜单、不改它的状态,标回别的状态时开着的菜单重画。 */
const pausedIds = new Set<string>()
const isPaused = (hookId: string): boolean => addonHooks.get(hookId)?.status === 'paused'
const writeStatus = (hookId: string, status: AddonHookStatus): void => {
  if (!isPaused(hookId)) addonHooks.setStatus(hookId, status)
}
/** 同一时刻只开一份宿主菜单(同一窗口):记下最后打开的那份,拓展停用时让它重画。 */
let lastOpen: { owner: string; point?: PointMenu; items: readonly PluginMenuEntry[]; repaint(items: readonly PluginMenuEntry[]): void } | null = null

const norm = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/(…|\.\.\.)$/, '').trim().toLowerCase()

const isZhEn = (v: unknown): v is { zh?: unknown; en?: unknown } => !!v && typeof v === 'object'

/** 条目的文字:函数先求值;`{ zh, en }` 留着两种;纯文字一种。读不出来 → null。 */
function labelForms(label: unknown): { zh?: string; en?: string; plain?: string } | null {
  let v = label
  try { if (typeof v === 'function') v = (v as () => unknown)() } catch { return null }
  if (typeof v === 'string') return { plain: norm(v) }
  if (isZhEn(v)) {
    const zh = typeof v.zh === 'string' ? norm(v.zh) : undefined
    const en = typeof v.en === 'string' ? norm(v.en) : undefined
    return zh || en ? { zh, en } : null
  }
  return null
}

function textMatches(has: AddonMenuText, label: unknown): boolean {
  const f = labelForms(label)
  if (!f) return false
  if (typeof has === 'string') {
    const h = norm(has)
    return !!h && (f.plain === h || f.zh === h || f.en === h)
  }
  const hz = norm(has.zh ?? ''), he = norm(has.en ?? '')
  if (f.plain !== undefined) return (!!hz && f.plain === hz) || (!!he && f.plain === he)
  return (!!hz && f.zh === hz) || (!!he && f.en === he)
}

/** 菜单的样子:条目与小节标题的文字集合。`{ zh, en }` 的按两种合成一个键(和当前语言无关)。 */
function fingerprint(entries: readonly PluginMenuEntry[]): Set<string> {
  const out = new Set<string>()
  for (const e of entries) {
    if (e.kind === 'sep') continue
    const f = labelForms(e.label)
    if (!f) continue
    out.add(f.plain !== undefined ? `s:${f.plain}` : `o:${f.zh ?? ''}\u0001${f.en ?? ''}`)
  }
  return out
}

const sameMenu = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((k) => b.has(k))

/** 这个菜单要不要加这一条。`learn`(新打开的菜单)才改记账:第一次对上记下样子、认不准标状态;
 *  `update` 换行时只按已经认定的样子判断,什么都不记。 */
function decide(reg: MenuReg, list: readonly PluginMenuEntry[], learn: boolean): boolean {
  if (reg.info.outcome === 'ambiguous-menus') return false
  const entries = list.filter((e) => e.kind === 'item' || e.kind === 'head')
  let worst = 1
  for (const t of reg.texts) {
    const n = entries.filter((e) => textMatches(t, (e as { label: unknown }).label)).length
    if (n === 0) return false // 不是这个菜单
    worst = Math.max(worst, n)
  }
  if (worst > 1) {
    if (!learn) return false
    reg.info = { ...reg.info, outcome: 'ambiguous-in-menu', matches: worst }
    writeStatus(reg.hookId, 'mismatch')
    return false
  }
  const fp = fingerprint(list)
  if (!learn) return !!reg.pinned && sameMenu(reg.pinned, fp)
  const locale = currentLocale()
  if (!reg.pinned) {
    reg.pinned = fp
    reg.pinnedLocale = locale
    reg.info = { outcome: 'added', menus: 1 }
  } else if (sameMenu(reg.pinned, fp)) {
    reg.info = { outcome: 'added', menus: reg.info.menus }
  } else if (locale !== reg.pinnedLocale) {
    reg.info = { ...reg.info, outcome: 'other-locale' }
    return false
  } else {
    reg.info = { outcome: 'ambiguous-menus', menus: reg.info.menus + 1 }
    writeStatus(reg.hookId, 'mismatch')
    return false
  }
  writeStatus(reg.hookId, 'ok')
  return true
}

/** 这一条此刻生效吗:停住的不算;换行(不学)时别处标了 'mismatch' 的也不算(新打开的菜单照样重新判)。 */
const inEffect = (hookId: string, learn: boolean): boolean => {
  const st = addonHooks.get(hookId)?.status
  return st !== undefined && st !== 'paused' && (learn || st !== 'mismatch')
}

function augment(owner: string, list: readonly PluginMenuEntry[], learn: boolean, point?: PointMenu): readonly PluginMenuEntry[] {
  let adds: MenuReg[] = []
  // 按挂接表 byBase 的先后(第 5 步设了用户排序后跟着它)
  for (const hook of addonHooks.byBase(owner, 'menu-add')) {
    const reg = regs.get(hook.id)
    if (reg && inEffect(hook.id, learn) && decide(reg, list, learn)) adds.push(reg)
  }
  // 学的时候改了状态,别处的订阅可能当场停了前面已经收下的那条:按此刻的状态再筛一遍
  adds = adds.filter((reg) => regs.get(reg.hookId) === reg && addonHooks.get(reg.hookId)?.status !== 'paused')
  const named = point ? pointMenuRows(point) : undefined
  if (!adds.length && !named?.size) return list
  const out: PluginMenuEntry[] = [...list]
  if (out.length && out[out.length - 1].kind !== 'sep') out.push({ kind: 'sep' })
  for (const reg of adds) {
    const ref = { addonId: reg.addonId, hookId: reg.hookId, alive: () => addonHooks.get(reg.hookId) !== undefined }
    const item = reg.item
    const label = typeof item.label === 'function'
      ? () => {
        if (addonHooks.get(reg.hookId)?.status === 'paused') return ''
        const r = callAddonStep(ref, () => (item.label as () => unknown)())
        return r.ok ? r.value : ''
      }
      : item.label
    const row: PluginMenuEntry = {
      kind: 'item',
      label,
      ...(typeof item.icon === 'string' ? { icon: item.icon } : {}),
      // 菜单画出来之后才被停住的(还没来得及重画):点了也不调
      run: () => { if (addonHooks.get(reg.hookId)?.status !== 'paused') callAddonStep(ref, () => item.run()) },
    }
    if (named) named.set(reg.hookId, row)
    else out.push(row)
  }
  if (named) {
    // Both kinds follow the user's order. Only the base rows participate in text matching.
    for (const hook of addonHooks.byBase(owner)) {
      const row = named.get(hook.id)
      if (row) out.push(row)
    }
  }
  return out
}

let repaintQueued = false

/** 最后打开的那份菜单是 owner 的就重画(换行规则:只按认定的菜单判断,不学)。 */
function repaintOpen(owner: string): void {
  if (!lastOpen || lastOpen.owner !== owner) return
  try { lastOpen.repaint(augment(lastOpen.owner, lastOpen.items, false, lastOpen.point)) } catch (e) { console.error('[amadeus] add-on menu repaint failed', e) }
}

function ensureSubscribed(): void {
  if (subscribed) return
  subscribed = true
  addonHooks.subscribe((change) => {
    const id = change.hook.id
    if (change.hook.kind !== 'menu-add') return
    if (change.type === 'status') {
      // 只在跨过 'paused' 那道线时重画(自己改状态也经这里回来)。登记那一刻(表的 add 通知里)就被标停住的,
      // 这时还没进 regs:照样记下。重画排到微任务里:通知当中别处可能还在改状态,当场重画会用到一半的结果
      const paused = change.hook.status === 'paused'
      if (paused === pausedIds.has(id)) return
      if (paused) pausedIds.add(id)
      else pausedIds.delete(id)
      if (!repaintQueued) {
        repaintQueued = true
        // 同一时刻只开一份菜单:到时候开着的是谁的就重画谁的(几次通知合成一次)
        queueMicrotask(() => { repaintQueued = false; if (lastOpen) repaintOpen(lastOpen.owner) })
      }
      return
    }
    if (change.type !== 'remove') return
    pausedIds.delete(id)
    revokers.delete(id)
    const reg = regs.get(id)
    if (!reg) return
    regs.delete(id)
    // 撤销:开着的那份菜单当场去掉它那一项(只会变少;关了的 update 是空操作)
    repaintOpen(reg.baseId)
  })
}

const asTexts = (has: unknown): AddonMenuText[] => {
  const list = Array.isArray(has) ? has : [has]
  const ok = list.filter((t): t is AddonMenuText => (typeof t === 'string' && !!t.trim())
    || (isZhEn(t) && ((typeof t.zh === 'string' && !!t.zh.trim()) || (typeof t.en === 'string' && !!t.en.trim()))))
  if (!ok.length || ok.length !== list.length) throw new TypeError('ctx.base.menu(): `has` must be a text, { zh, en }, or a list of them')
  return ok
}

const describe = (texts: readonly AddonMenuText[]): string => texts.map((t) => (typeof t === 'string' ? t : [t.zh, t.en].filter(Boolean).join(' / '))).join(' + ')

export function createMenuMembers(env: AddonFacadeEnv): AddonMenuMembers {
  const { addonId, base, scope } = env
  return {
    menu(match) {
      const texts = asTexts(match?.has)
      return {
        add(item, opts = {}) {
          // 那次装载已经关了(重载后迟到的续体):什么都不做,尤其不能顶掉新那次装载里同 id 的那一项
          if (!scope.alive()) return NOOP
          if (!item || typeof item.id !== 'string' || !item.id) throw new TypeError('ctx.base.menu().add(): item.id is required')
          if (typeof item.run !== 'function') throw new TypeError('ctx.base.menu().add(): item.run must be a function')
          if (item.label == null) throw new TypeError('ctx.base.menu().add(): item.label is required')
          ensureSubscribed()
          // 同一个拓展、同一个 id 再加一次 = 换掉旧的
          for (const r of [...regs.values()]) if (r.addonId === addonId && r.item.id === item.id) revokers.get(r.hookId)?.()
          const { hook, revoke } = addonHooks.register({
            addonId, baseId: base.id, kind: 'menu-add', target: { name: describe(texts) }, label: item.id,
            ...(opts.optional ? { optional: true } : {}),
          }, scope)
          if (addonHooks.get(hook.id) !== hook) return NOOP
          regs.set(hook.id, { hookId: hook.id, addonId, baseId: base.id, texts, item: { ...item }, pinned: null, pinnedLocale: '', info: { outcome: 'never', menus: 0 } })
          revokers.set(hook.id, revoke)
          return () => { revokers.get(hook.id)?.() }
        },
      }
    },
  }
}

/** 打开菜单那一刻:按挂接表往 `owner` 的菜单里加项,并包住返回的句柄(`update` 换行时也要再加一遍)。 */
export function menuOpen<H>(owner: string, items: readonly PluginMenuEntry[], open: (items: readonly PluginMenuEntry[]) => H, point?: PointMenu, signal?: AbortSignal): H {
  let hasRegs = false
  for (const reg of regs.values()) if (reg.baseId === owner) { hasRegs = true; break }
  if (!hasRegs && !point) return open(items)
  const handle = open(augment(owner, items, true, point))
  const h = handle as unknown as { update?: (next: readonly PluginMenuEntry[]) => void }
  if (h && (typeof h === 'function' || typeof h === 'object') && typeof h.update === 'function') {
    const orig = h.update.bind(h)
    const entry = { owner, items, repaint: orig, point }
    if (signal?.aborted) return handle
    h.update = (next) => {
      if (lastOpen !== entry || signal?.aborted) return
      entry.items = next
      orig(augment(owner, next, false, point))
    }
    lastOpen = entry
    const release = () => { if (lastOpen === entry) lastOpen = null }
    signal?.addEventListener('abort', release, { once: true })
    if (point) bindPointMenu(point, () => repaintOpen(owner), release)
  }
  return handle
}

/** 「菜单还在不在」:菜单要原插件弹出来才看得见。上次对上了 = present;认不准 = absent;还没见过 = 判不了。
 *  换了界面语言后原插件的条目没跟着换(other-locale)也判不了:切回去就又对得上,不能拿它停掉拓展的其余挂接。 */
export function checkMenuTarget(hook: AddonHookRecord): AddonPresence {
  const reg = regs.get(hook.id)
  if (!reg || reg.info.outcome === 'never' || reg.info.outcome === 'other-locale') return 'unknown'
  return reg.info.outcome === 'added' ? 'present' : 'absent'
}

/** 设置页(第 5 步)看的细节。 */
export function menuHookInfo(hookId: string): AddonMenuHookInfo | undefined {
  const reg = regs.get(hookId)
  return reg ? { ...reg.info } : undefined
}

/** 只给测试用。 */
export function resetMenuAddonsForTest(): void {
  regs.clear()
  revokers.clear()
  pausedIds.clear()
  lastOpen = null
}

/**
 * 已并入原版(插件拓展第 3 期 C5,2026-12-11;方案 4.5 状态表最后一行、4.7「合并」):原插件的新版在 manifest 里写
 * `"absorbs": [{ "addon": "<拓展包名>", "digest": "ft1:…" }]`,本机装着的那份拓展**没改过**(文件夹摘要和声明的相同)→ 宿主停用它
 * (addonHoldReason 'merged';不卸载、不删文件、不拨用户的开关),设置页那一行和体检汇总信里说「已做进这一版，已停用，可以移除」,
 * 给「移除」和「仍然启用」。改过(摘要不同)→ 不动,只提示「原版这一版已经有类似的功能」。算不出来 / 前缀不认识 / 原插件清单读不到
 * → 不知道:什么都不做(不停用,也不提示「不同」)。这一期只做整个拓展并入(方案 7.3)。
 *
 * 谁判:只有主窗、只在体检那一刻(probeAddonAbsorbs,control.ts 调)经 IPC `addons:absorbs` 问主进程(electron/addonAbsorbs.ts:
 * 现读原插件的 manifest、现读拓展的包名、现算拓展文件夹的 ft1 摘要 —— 渲染层只交两个安装目录名)。主进程回来的原插件 / 拓展版本
 * 要和此刻装载的一致才记,不一致(读的当中换了版)= 这一次不记,下一轮再问。
 *
 * 落盘(两把 key,各管各的,和样例那一对同一个分法):
 *   `forsion.pluginAddons.absorbed.v1.<记录 key>`    { v: 1, base, baseVersion, addonVersion, verdict, declared?, local?, sameBefore?, told?, at }
 *                                                     **只主窗写**。verdict = same / different / none / unknown(主进程看过但认不准、
 *                                                     问不到、超时)。sameBefore = 同一对版本之前判出过 same(后来本机改过 / 认不准了);
 *                                                     told = 汇总信**发成功**、信里说了它「已做进这一版」(markAddonAbsorbedTold)。
 *                                                     同一对版本重写时这两个记号都带着走。control.ts 只凭 told 认「这一次换版说过了」
 *                                                     (不按时间推断:判出来之后、信发出去之前退出了,下次启动照样要说,独立评审 12-11)。
 *                                                     记录 key = 拓展的运行身份;适配拓展按原插件各一份 `<拓展>~<原插件>`(adapter.ts)。
 *   `forsion.pluginAddons.absorbedOk.v1.<记录 key>`  { v: 1, base, waived: { "<原插件版本>#<声明的摘要>": { at } } },留 3 条。
 *                                                     用户点「仍然启用」,**哪个窗口点的哪个窗口写**。
 * 停不停只看这两份:verdict 是 same、记下的原插件 / 拓展版本就是此刻装着的、没放行过这一对 → 停。所以:
 *   · 退回到不带 absorbs 的旧版:记录的原插件版本对不上,自然不停(只恢复宿主停的;用户自己关的开关宿主从来没碰过,照旧关着)。
 *   · 本机改了一个字节:下一次判(每次启动、插件表重载后)得到 different / unknown,写回去就不停了。
 *   · 每次启动先按上次的记录停(不让拓展先起来再被停),体检时再判一遍;判出来变了才改。
 * 读失败:记录读不出来 = 不停(不知道不停用);放行读不出来 = 不知道(unsure,Codex 12-12):不当成用户放行过、也不自动停用,
 * 设置页说清楚并给「仍然启用」重新确认(写之前照旧先另存读不出来的原文)。
 * 换包(同版本换上 / 换回适配副本,control.ts):invalidateAddonAbsorbs 让这个拓展的旧结论立刻失效(same / different → unknown,
 * sameBefore / told 带着走),在问的那一次回来也不作数;同版本重装(插件表换了新对象)同理 —— 回来时插件对象、换包代次、
 * 记录的时刻有一样变了就不写,下一轮按此刻的文件重新问。普通的同版本重装(不经适配副本换上)也让旧结论立刻失效:主窗体检时
 * 认出这个拓展装载的代码换了(noteAddonLoad,同一版、setup 换了新的)就走同一个口径,不等新的探测回来(C5 复核)。
 * 主窗这一轮判出来的结论先在内存里作数(谁新用谁:按记录的 at),再落盘;落盘失败(存储满)另行重试,不因为写不进去
 * 继续扣着拓展(Codex 12-12)。
 * 主进程问不到(桥抛错、ADDON_ABSORBS_TIMEOUT_MS 内不回、回的形状不对、读不到 manifest)= 按此刻装载的版本记 unknown:
 * 不知道就不停 —— 上一次的 same 不能因为这一次没看成就一直停着(独立评审 12-11)。
 * 开发副本(拓展或原插件)、沙箱里、开关关着:一律不判、不停。
 */
import type { AmadeusPlugin } from '../types'
import { addonPairKey, installedAddonBases } from './adapter'
import { addonsEnabled } from './flag'
import { getRaw, readAddonRecord, setRaw } from './surface'

export const ADDON_ABSORBED_PREFIX = 'forsion.pluginAddons.absorbed.v1.'
export const ADDON_ABSORBED_OK_PREFIX = 'forsion.pluginAddons.absorbedOk.v1.'
export const ADDON_ABSORBED_OK_KEEP = 3

export type AbsorbedVerdict = 'same' | 'different' | 'none' | 'unknown'
export interface AbsorbedRecord {
  v: 1
  base: string
  baseVersion: string
  addonVersion: string
  verdict: AbsorbedVerdict
  declared?: string
  local?: string
  restored?: true
  sameBefore?: true
  told?: true
  at: number
}
interface AbsorbedOkRecord { v: 1; base: string; waived: Record<string, { at: number }> }

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const isStr = (x: unknown): x is string => typeof x === 'string'
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const VERDICTS: readonly AbsorbedVerdict[] = ['same', 'different', 'none', 'unknown']
const FT1 = /^ft1:[0-9a-f]{64}$/
const dict = <T>(src?: Record<string, T>): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, src ?? {})

/** 只认整份都对得上形状的(哪一项不对就整份当读不出来 = 不停)。same / different 必须带两份认得的摘要。 */
export function parseAbsorbedRecord(v: unknown): AbsorbedRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.base) || !isStr(v.baseVersion) || !isStr(v.addonVersion) || !isTime(v.at)) return null
  if (!VERDICTS.includes(v.verdict as AbsorbedVerdict)) return null
  const verdict = v.verdict as AbsorbedVerdict
  if ((verdict === 'same' || verdict === 'different') && (!isStr(v.declared) || !FT1.test(v.declared) || !isStr(v.local) || !FT1.test(v.local))) return null
  if (verdict === 'same' && v.declared !== v.local) return null
  if ((v.sameBefore !== undefined && v.sameBefore !== true) || (v.told !== undefined && v.told !== true)) return null
  return {
    v: 1, base: v.base, baseVersion: v.baseVersion, addonVersion: v.addonVersion, verdict, at: v.at,
    ...(isStr(v.declared) ? { declared: v.declared } : {}), ...(isStr(v.local) ? { local: v.local } : {}),
    ...(v.restored === true && verdict === 'same' ? { restored: true as const } : {}),
    ...(v.sameBefore === true ? { sameBefore: true as const } : {}),
    ...(v.told === true ? { told: true as const } : {}),
  }
}
function parseOk(v: unknown): AbsorbedOkRecord | null {
  if (!isObj(v) || v.v !== 1 || !isStr(v.base) || !isObj(v.waived)) return null
  const waived = dict<{ at: number }>()
  for (const [k, x] of Object.entries(v.waived)) {
    if (!isObj(x) || !isTime(x.at)) return null
    waived[k] = { at: x.at }
  }
  return { v: 1, base: v.base, waived }
}

const inSandbox = (): boolean => {
  try { return typeof window !== 'undefined' && !!window.tangu?.sandbox?.self } catch { return false }
}
type AbsorbsBridge = (req: { base: string; addon: string }) => Promise<unknown>
const bridge = (): AbsorbsBridge | null => {
  try { const fn = typeof window !== 'undefined' ? window.tangu?.addonsAbsorbs : undefined; return typeof fn === 'function' ? fn : null } catch { return null }
}

/** 这一对宿主管不管:开关开着、不在沙箱、拓展和原插件都不是开发副本、都知道装在哪个目录。不管的一个 key 都不读。 */
export function addonAbsorbsApply(a: AmadeusPlugin, base: AmadeusPlugin): boolean {
  return !!a.extends?.length && !a.dev && !base.dev && !!a.dir && !!base.dir && !base.extends?.length && addonsEnabled() && !inSandbox()
}

const waiveKey = (baseVersion: string, declared: string): string => `${baseVersion}#${declared}`

/** 一个拓展在一个原插件上「已并入」这件事此刻是什么情况。 */
export type AddonAbsorbedView =
  | { kind: 'none' }
  /** 原插件这一版说已含它、它没改过,宿主停着它。 */
  | { kind: 'merged'; base: AmadeusPlugin }
  /** 同上,但用户点了「仍然启用」。 */
  | { kind: 'waived'; base: AmadeusPlugin }
  /** 原插件这一版说已含它,本机这份改过:照常跑,只提示「原版这一版已经有类似的功能」。 */
  | { kind: 'similar'; base: AmadeusPlugin }
  /** 原插件这一版说已含它、本机这份没改过,但「仍然启用」那份记录读不出来:不知道用户放没放行 —— 不停,设置页请用户重新确认。 */
  | { kind: 'unsure'; base: AmadeusPlugin }

/** 这个窗口里还没落盘(或刚判出来、比盘上新)的结论(记录 key → 结论)。谁新用谁(at 大的):别的窗口后来写的(换包让旧结论失效)盖过这里。 */
const mem = new Map<string, AbsorbedRecord>()
/** 落盘失败、等重试的(记录 key)。 */
const unsaved = new Set<string>()

/** 这一对此刻作数的那份结论(内存里的和盘上的谁新用谁;盘上读不出来 = 只看内存)。 */
function effective(key: string): AbsorbedRecord | null {
  const r = readAddonRecord(`${ADDON_ABSORBED_PREFIX}${key}`, parseAbsorbedRecord)
  const disk = r.kind === 'ok' ? r.value : null
  const m = mem.get(key)
  if (m && (!disk || m.at >= disk.at)) return m
  if (m && disk) { mem.delete(key); unsaved.delete(key) } // 盘上的更新(别的窗口写的):内存那份作废
  return disk
}
/** 记录在这一刻作数吗:同一个原插件、版本都是此刻装着的。 */
function current(a: AmadeusPlugin, base: AmadeusPlugin): AbsorbedRecord | null {
  const v = effective(addonPairKey(a, base.id))
  return v && v.base === base.id && v.baseVersion === base.version && v.addonVersion === a.version ? v : null
}
/** 用户放行过这一对吗:yes / no / unknown(那份记录读不出来:不当放行过,也不据此停用,Codex 12-12)。 */
function waivedState(a: AmadeusPlugin, base: AmadeusPlugin, rec: AbsorbedRecord): 'yes' | 'no' | 'unknown' {
  const r = readAddonRecord(`${ADDON_ABSORBED_OK_PREFIX}${addonPairKey(a, base.id)}`, parseOk)
  if (r.kind === 'unknown') return 'unknown'
  return r.kind === 'ok' && r.value.base === base.id && Object.prototype.hasOwnProperty.call(r.value.waived, waiveKey(base.version, rec.declared ?? '')) ? 'yes' : 'no'
}

/** 这一对此刻版本上的「已并入」已经在汇总信里说过了吗:记录是此刻的版本、判过 same(现在也许改过 / 认不准了,sameBefore)、
 *  记着 told(那封信发成功了)、不比上次体检旧(比体检旧的是更早一轮留下的,这一次换版还没说过)。
 *  control.ts 用它别为同一次换版再记一条(用户「仍然启用」/ 本机改过之后拓展跑起来、上次体检还停在旧版本,独立评审 12-11),
 *  也用它判「扣着的这一个要不要记进这一轮」(没说过的才记)。`lastAt` = 这一对上次体检的时刻(没有 = undefined)。 */
export function addonAbsorbedSettledBefore(a: AmadeusPlugin, base: AmadeusPlugin, lastAt: number | undefined): boolean {
  if (!addonAbsorbsApply(a, base)) return false
  const rec = current(a, base)
  if (!rec || (rec.verdict !== 'same' && !rec.sameBefore) || !rec.told) return false
  return !(lastAt !== undefined && rec.at < lastAt)
}

/** 汇总信发成功、信里说了这一对「已做进这一版」→ 记上 told(只主窗;读不出来 / 不是此刻的版本 / 早记过了 = 不写)。 */
export function markAddonAbsorbedTold(a: AmadeusPlugin, base: AmadeusPlugin): boolean {
  if (!addonAbsorbsApply(a, base)) return false
  const key = addonPairKey(a, base.id)
  const v = effective(key)
  if (!v || v.base !== base.id || v.baseVersion !== base.version || v.addonVersion !== a.version || v.told || (v.verdict !== 'same' && !v.sameBefore)) return false
  save(key, { ...v, told: true })
  return true
}

/** 一个拓展在一个原插件上的情况(纯读:不判、不写)。 */
export function addonAbsorbedOn(a: AmadeusPlugin, base: AmadeusPlugin): AddonAbsorbedView {
  if (!addonAbsorbsApply(a, base)) return { kind: 'none' }
  const rec = current(a, base)
  if (!rec) return { kind: 'none' }
  if (rec.verdict === 'different') return { kind: 'similar', base }
  if (rec.verdict !== 'same') return { kind: 'none' }
  const w = waivedState(a, base, rec)
  return w === 'yes' ? { kind: 'waived', base } : w === 'unknown' ? { kind: 'unsure', base } : { kind: 'merged', base }
}

/** 一个拓展此刻的情况:适配拓展两边里任何一边并入了(没放行)就算并入(写明是哪一边);否则放行记录读不出来的那一边(要用户重新确认)、
 *  放行过 / 有类似功能的那一边。 */
export function addonAbsorbedView(a: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AddonAbsorbedView {
  if (!a.extends?.length || a.dev) return { kind: 'none' }
  const views = installedAddonBases(a, plugins).map((b) => addonAbsorbedOn(a, b))
  return views.find((v) => v.kind === 'merged') ?? views.find((v) => v.kind === 'unsure') ?? views.find((v) => v.kind === 'waived') ?? views.find((v) => v.kind === 'similar') ?? { kind: 'none' }
}

/** 宿主此刻因为「已并入原版」停着它吗:停着 = 那个原插件。 */
export function addonMergedInto(a: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AmadeusPlugin | undefined {
  const v = addonAbsorbedView(a, plugins)
  return v.kind === 'merged' ? v.base : undefined
}

/** 「仍然启用」:记下用户放行这一对(原插件这一版 + 声明的摘要;任何窗口写)。原文读不出来 → 先另存再写;另存不成 / 写不进去 → false(照旧停着)。 */
export function waiveAddonAbsorbed(a: AmadeusPlugin, base: AmadeusPlugin, now = Date.now()): boolean {
  const rec = current(a, base)
  if (!rec || rec.verdict !== 'same') return false
  const k = `${ADDON_ABSORBED_OK_PREFIX}${addonPairKey(a, base.id)}`
  const raw = getRaw(k)
  if (raw === undefined) return false
  let cur: AbsorbedOkRecord | null = null
  if (raw !== null) {
    try { cur = parseOk(JSON.parse(raw)) } catch { cur = null }
    if (!cur && !setRaw(`${k}.unreadable.${now}`, raw)) {
      console.warn(`[amadeus] ${k} is unreadable and could not be backed up; left as it is`)
      return false
    }
  }
  const next: AbsorbedOkRecord = cur && cur.base === base.id ? cur : { v: 1, base: base.id, waived: dict() }
  next.waived[waiveKey(base.version, rec.declared ?? '')] = { at: now }
  next.waived = dict(Object.fromEntries(Object.entries(next.waived).sort((x, y) => x[1].at - y[1].at).slice(-ADDON_ABSORBED_OK_KEEP)))
  return setRaw(k, JSON.stringify(next))
}

// ── 判(只主窗,体检时) ───────────────────────────────────────────────────────────

/** 每个插件对象一个号:插件表重载(换版 / 重装 / 换上适配副本)会换新对象,号跟着变 → 再判一次。 */
const objIds = new WeakMap<AmadeusPlugin, number>()
let nextObjId = 1
const objId = (p: AmadeusPlugin): number => {
  let n = objIds.get(p)
  if (!n) { n = nextObjId++; objIds.set(p, n) }
  return n
}
/** 问主进程最多等多久:过了按「不知道」记(不停),汇总信和第 1 期那封不再等它(control.ts)。 */
export const ADDON_ABSORBS_TIMEOUT_MS = 60_000
let absorbsTimeoutMs = ADDON_ABSORBS_TIMEOUT_MS
/** 这次运行里判过的(记录 key → 判的那一对插件对象);同一对不再问。 */
const probed = new Map<string, string>()
/** 正在问主进程的(记录 key)。汇总信等它们回来(control.ts)。 */
const inFlight = new Map<string, symbol>()
/** 换包代次(拓展 id → 次数):换上 / 换回适配副本时加一,在问的那一次回来时对不上就不作数。 */
const gens = new Map<string, number>()
/** 主进程回的「不知道」里这几种是确定的(文件不变就一直这样):这次运行里不再问。其余的(拿不到文件夹锁 'folder busy'、读不到清单 / 文件、
 *  算不出本机摘要、没写原因)和桥抛错算暂时的:不记成这次运行判过,隔一阵再问,最多 ADDON_ABSORBS_REASK_LIMIT 次(F2 追加:一次锁忙
 *  就让本该「已并入」的拓展整场照跑)。超时、回的形状不对不再问(主进程卡住 / 协议对不上,再问也一样)。 */
const DEFINITE_UNKNOWN = new Set(['absorbs is malformed', 'unknown digest prefix', 'bad folder'])
export const ADDON_ABSORBS_REASK_LIMIT = 3
/** 第一次再问隔多久(之后翻倍)。 */
export const ADDON_ABSORBS_REASK_MS = 5_000
let absorbsReaskMs = ADDON_ABSORBS_REASK_MS
/** 记录 key → 判的那一对插件对象 + 已经再问了几次(换了对象从头数)。 */
const reasks = new Map<string, { sig: string; n: number }>()
const reaskTimers = new Set<ReturnType<typeof setTimeout>>()
/** 暂时性的「不知道」:隔一阵把这一对从「判过」里拿掉、再体检一次(体检里重新问)。到上限就不再问(照旧按「不知道」照跑)。 */
function reaskLater(key: string, sig: string, done: () => void): void {
  const prev = reasks.get(key)
  const n = prev && prev.sig === sig ? prev.n : 0
  if (n >= ADDON_ABSORBS_REASK_LIMIT) return
  reasks.set(key, { sig, n: n + 1 })
  const t = setTimeout(() => {
    reaskTimers.delete(t)
    if (probed.get(key) !== sig || inFlight.has(key)) return // 已经换了对象 / 失效过 / 又在问了:那边自己会问
    probed.delete(key)
    done()
  }, absorbsReaskMs * 2 ** n)
  reaskTimers.add(t)
}
/** 落盘失败后多久再试。 */
export const ADDON_ABSORBS_RETRY_MS = 30_000
let absorbsRetryMs = ADDON_ABSORBS_RETRY_MS
let retryTimer: ReturnType<typeof setTimeout> | null = null

export function addonAbsorbsInFlight(key?: string): boolean {
  return key ? inFlight.has(key) : inFlight.size > 0
}

/** 主进程回来的东西 → 结论;形状不对 = null(当没问到)。 */
function parseCheck(r: unknown): { baseVersion: string; addonVersion: string; verdict: AbsorbedVerdict; declared?: string; local?: string; reason?: string } | null {
  if (!isObj(r) || !isStr(r.baseVersion) || !isStr(r.addonVersion) || !isObj(r.verdict)) return null
  const kind = r.verdict.kind
  if (kind === 'none') return { baseVersion: r.baseVersion, addonVersion: r.addonVersion, verdict: kind }
  if (kind === 'unknown') return { baseVersion: r.baseVersion, addonVersion: r.addonVersion, verdict: kind, ...(isStr(r.verdict.reason) ? { reason: r.verdict.reason } : {}) }
  if ((kind === 'same' || kind === 'different') && isStr(r.verdict.declared) && FT1.test(r.verdict.declared) && isStr(r.verdict.local) && FT1.test(r.verdict.local)) {
    if (kind === 'same' && r.verdict.declared !== r.verdict.local) return null
    return { baseVersion: r.baseVersion, addonVersion: r.addonVersion, verdict: kind, declared: r.verdict.declared, local: r.verdict.local }
  }
  return null
}

/** 主窗,体检时:这一对还没在这次运行里判过(或插件表重载换了对象)→ 问主进程一次。回来以后版本还对得上才记;
 *  问不到(桥抛错、ADDON_ABSORBS_TIMEOUT_MS 内不回、回的形状不对、主进程读不到 manifest 回了空版本的 unknown)→ 按此刻装载的版本记 unknown
 *  (不知道 = 不停;上一次的 same 不能因为这一次没看成就一直停着)。
 *  记录变了 → `changed()`(control.ts:设置页重画、对齐);问完(不管结论)→ `done()`(再体检一次:汇总信在等它)。回 true = 这一次发起了。 */
export function probeAddonAbsorbs(a: AmadeusPlugin, base: AmadeusPlugin, opts: { now: () => { a?: AmadeusPlugin; base?: AmadeusPlugin }; changed: () => void; done: () => void; restoring?: boolean }): boolean {
  if (!addonAbsorbsApply(a, base)) return false
  const ask = bridge()
  if (!ask) return false
  const key = addonPairKey(a, base.id)
  const sig = `${objId(a)}|${objId(base)}`
  if (!opts.restoring && (inFlight.has(key) || probed.get(key) === sig)) return false
  probed.set(key, sig)
  const request = Symbol()
  inFlight.set(key, request)
  // 问的这一刻是哪一份:插件对象(重装 / 换版换新对象)、换包代次、这一对记录的时刻。回来时有一样变了 = 文件可能已经不是问的那份
  const gen0 = gens.get(a.id) ?? 0
  const at0 = effective(key)?.at ?? 0
  let over = false
  let timer: ReturnType<typeof setTimeout> | null = null
  /** `r` = null:问不到 / 形状不对 / 超时(当 unknown 记)。`thrown` = 桥抛错(暂时的,隔一阵再问)。 */
  const finish = (r: ReturnType<typeof parseCheck>, thrown = false): void => {
    if (over) return
    over = true
    if (timer) clearTimeout(timer)
    try {
      if (inFlight.get(key) !== request) return
      const now = opts.now()
      // 问的当中卸了 / 换了版 / 重装(新对象)/ 换上或换回了适配副本 / 别的窗口让旧结论失效了:这一次不作数,
      // 下一轮按此刻的文件重新问(Codex 12-12:同版本换包不能套用旧文件的结论)
      if (!now.a || !now.base || now.a !== a || now.base !== base || (gens.get(a.id) ?? 0) !== gen0 || (effective(key)?.at ?? 0) > at0) {
        probed.delete(key)
        return
      }
      // 主进程读到的不是此刻装载的那一版(读的当中换了版):这一次不记。没读到版本的 unknown(读不到 manifest)按此刻的版本记
      if (r && (r.baseVersion !== base.version || r.addonVersion !== a.version) && (r.verdict !== 'unknown' || (r.baseVersion && r.addonVersion))) return
      const verdict: AbsorbedVerdict = r?.verdict ?? 'unknown'
      if (commitVerdict(key, { v: 1, base: base.id, baseVersion: base.version, addonVersion: a.version, verdict, ...(opts.restoring && verdict === 'same' ? { restored: true as const } : {}), ...(r?.declared ? { declared: r.declared } : {}), ...(r?.local ? { local: r.local } : {}), at: Date.now() })) {
        opts.changed()
      }
      // 暂时性的「不知道」:记下了(不知道 = 不停),但不算这次运行判过,隔一阵再问
      if (verdict === 'unknown' && (thrown || (r !== null && !DEFINITE_UNKNOWN.has(r.reason ?? '')))) reaskLater(key, sig, opts.done)
    } finally {
      if (inFlight.get(key) === request) inFlight.delete(key)
      opts.done()
    }
  }
  timer = setTimeout(() => { console.warn(`[amadeus] add-on absorbs check timed out (${key}); treated as unknown`); finish(null) }, absorbsTimeoutMs)
  let asked: Promise<unknown>
  try { asked = ask({ base: base.dir!, addon: a.dir! }) } catch (e) { asked = Promise.reject(e) }
  void Promise.resolve(asked).then(
    (raw) => finish(parseCheck(raw)),
    (e) => { console.warn(`[amadeus] add-on absorbs check failed (${key}); treated as unknown`, e); finish(null, true) },
  )
  return true
}

/** 这一轮判出来的结论(只主窗)。和此刻作数的那份同一个结论 → 不动(别的窗口收 storage 事件会重新对齐,无条件写就是白折腾)。
 *  同一对版本之前判出过 same(或带着 sameBefore)、这次不是 same → 带上 sameBefore;记过 told 的带着 told。
 *  变了 → 先在内存里作数、再落盘(save);回 true = 变了(调用方重新对齐,不管落没落盘)。 */
function commitVerdict(key: string, next: AbsorbedRecord): boolean {
  const prev = effective(key)
  if (prev && prev.base === next.base && prev.baseVersion === next.baseVersion && prev.addonVersion === next.addonVersion) {
    if (next.verdict !== 'same' && (prev.verdict === 'same' || prev.sameBefore)) next.sameBefore = true
    if (prev.told) next.told = true
    if ((!next.restored || prev.restored) && prev.verdict === next.verdict && prev.declared === next.declared && prev.local === next.local && !!prev.sameBefore === !!next.sameBefore) return false
  }
  next.at = Math.max(next.at, (prev?.at ?? 0) + 1) // 谁新用谁按 at 比:同一毫秒里也要比旧的新
  save(key, next)
  return true
}

/** 先在内存里作数,再落盘;落不了盘(存储满、原文读不出来又另存不了)→ 留在内存里,另行重试。 */
function save(key: string, rec: AbsorbedRecord): void {
  mem.set(key, rec)
  if (persist(key, rec)) { mem.delete(key); unsaved.delete(key); return }
  unsaved.add(key)
  armRetry()
}
/** 落盘:原来那份读不出来 → 先原样另存(另存不成就不写)。 */
function persist(key: string, rec: AbsorbedRecord): boolean {
  const k = `${ADDON_ABSORBED_PREFIX}${key}`
  const raw = getRaw(k)
  if (raw === undefined) return false
  if (raw !== null) {
    let cur: AbsorbedRecord | null = null
    try { cur = parseAbsorbedRecord(JSON.parse(raw)) } catch { cur = null }
    if (!cur && !setRaw(`${k}.unreadable.${rec.at}`, raw)) {
      console.warn(`[amadeus] ${k} is unreadable and could not be backed up; left as it is`)
      return false
    }
  }
  return setRaw(k, JSON.stringify(rec))
}
function armRetry(): void {
  if (retryTimer) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    for (const key of [...unsaved]) {
      const m = mem.get(key)
      if (!m || effective(key) !== m) { unsaved.delete(key); continue } // 盘上已经有更新的(别的窗口写的)
      if (persist(key, m)) { mem.delete(key); unsaved.delete(key) }
    }
    if (unsaved.size) armRetry()
  }, absorbsRetryMs)
}

/** 换上 / 换回适配副本之后(同版本换了代码,control.ts;任何一个窗口都可能点):这个拓展的旧结论立刻失效 ——
 *  same / different → unknown(sameBefore / told 带着走:同一次换版说过的不再说),在问的那一次回来也不作数(换包代次加一),
 *  下一轮体检按此刻的文件重新判。`keys` = 这个拓展的记录 key(适配拓展每个原插件一份)。 */
export function invalidateAddonAbsorbs(addonId: string, keys: readonly string[]): void {
  gens.set(addonId, (gens.get(addonId) ?? 0) + 1)
  quietLoads.delete(addonId)
  for (const k of [...probed.keys()]) if (k === addonId || k.startsWith(`${addonId}~`)) probed.delete(k)
  for (const k of [...reasks.keys()]) if (k === addonId || k.startsWith(`${addonId}~`)) reasks.delete(k)
  for (const key of new Set(keys)) {
    const v = effective(key)
    if (!v || (v.verdict !== 'same' && v.verdict !== 'different')) continue
    const { declared: _declared, local: _local, ...rest } = v
    save(key, { ...rest, verdict: 'unknown', ...(v.verdict === 'same' || v.sameBefore ? { sameBefore: true as const } : {}), at: Math.max(Date.now(), v.at + 1) })
  }
}

/** 换回换上前那份之后(control.ts restoreAddonRebaseRecords 已按换上前的原文写回结论,F2 返修第二轮):不改盘上的结论(换回来的就是
 *  那份文件夹),只让在问的那一次不作数、这次运行判过的 / 再问的计数 / 内存里没落盘的结论作废,下一轮按此刻的文件重新问;
 *  接下来那一次装载换了代码(换回来的旧包重载)不当成「同版本换了代码」(noteAddonLoad),不然刚写回的结论又被它弄失效。 */
export function forgetAddonAbsorbs(addonId: string): void {
  gens.set(addonId, (gens.get(addonId) ?? 0) + 1)
  const mine = (k: string): boolean => k === addonId || k.startsWith(`${addonId}~`)
  for (const m of [probed, reasks, mem] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (mine(k)) m.delete(k)
  for (const k of [...unsaved]) if (mine(k)) unsaved.delete(k)
  quietLoads.add(addonId)
}
// Manual restore can happen after restart. The old swap snapshot is gone.
// Ask about the restored files before loading them, even if a probe of the
// adapted copy is still outstanding. Never infer a match from history.
export async function checkRestoredAbsorbs(a: AmadeusPlugin, plugins: () => readonly AmadeusPlugin[]): Promise<void> {
  // Even a newly upgraded base can declare the digest of the original.
  const bases = installedAddonBases(a, plugins())
  if (!bases.length) return
  await Promise.all(bases.map((base) => new Promise<void>((resolve) => {
    const started = probeAddonAbsorbs(a, base, {
      restoring: true,
      now: () => {
        const ps = plugins()
        return { a: ps.find((p) => p.id === a.id), base: ps.find((p) => p.id === base.id) }
      },
      changed: () => {},
      done: resolve,
    })
    if (!started) resolve()
  })))
  // The next setup is for the bytes just checked. The normal post-load probe
  // still runs and can supersede the verdict.
  if (plugins().includes(a) && addonMergedInto(a, plugins())) quietLoads.add(a.id)
}

// An ordinary check never requires a fresh load on waiver. Only a restore can
// leave another window holding the adapted setup while the disk has changed.
export function restoredMatch(a: AmadeusPlugin, base: AmadeusPlugin): boolean {
  return current(a, base)?.restored === true
}

// When local storage cannot be written, send only the matching hold alongside
// the existing reload notification. The receiver never persists or grants it.
export function pendingRestoreHolds(id: string): AbsorbedRecord[] {
  const records: AbsorbedRecord[] = []
  for (const key of unsaved) {
    if (key !== id && !key.startsWith(`${id}~`)) continue
    const rec = effective(key)
    if (rec?.verdict === 'same' && rec.restored) records.push(rec)
  }
  return records
}

export function receiveRestoreHolds(a: AmadeusPlugin, raw: unknown): void {
  if (!Array.isArray(raw) || !a.extends?.length) return
  for (const entry of raw) {
    const rec = parseAbsorbedRecord(entry)
    if (!rec?.restored || rec.verdict !== 'same' || rec.addonVersion !== a.version) continue
    const key = addonPairKey(a, rec.base)
    if ((effective(key)?.at ?? 0) < rec.at) mem.set(key, rec)
  }
}

/** 下一次换了代码的装载不让结论失效的拓展(forgetAddonAbsorbs;显式失效时作罢)。 */
const quietLoads = new Set<string>()

/** 主窗体检时见过的每个拓展装载的那一份代码(setup 函数:插件表只刷元数据时原样留着,重载了代码才换新的 = 安装代次)和版本。 */
const seenLoads = new Map<string, { setup: unknown; version: string }>()

/** 主窗体检时(问主进程之前):同一个拓展、同一版,装载的代码换了(普通的同版本重装,不经适配副本换上;换上 / 换回也算)→ 旧结论立刻失效,
 *  口径同 invalidateAddonAbsorbs(same / different → unknown,sameBefore / told 带着走),不等新的探测回来(C5 复核 P1-3 余下)。
 *  只看代码换没换:插件表只刷元数据(装了别的插件、reloadExternal)会换对象、不换代码,不算 —— 不然停着的拓展每次都先起来再被停。
 *  这次运行里头一回见(刚启动)不算:每次启动先按上次的记录停。换了版本不在这里管(记录的版本自然对不上)。回 true = 失效了(调用方重新对齐)。 */
export function noteAddonLoad(a: AmadeusPlugin, keys: readonly string[]): boolean {
  if (!a.extends?.length || a.dev || !addonsEnabled()) return false
  const prev = seenLoads.get(a.id)
  seenLoads.set(a.id, { setup: a.setup, version: a.version })
  if (!prev || prev.setup === a.setup || prev.version !== a.version) return false
  if (quietLoads.delete(a.id)) return false // 换回换上前那份之后的那次重载:结论已按换上前的原文写回
  invalidateAddonAbsorbs(a.id, keys)
  return true
}

/** 只给测试用。 */
export function resetAddonAbsorbsForTest(timeoutMs = ADDON_ABSORBS_TIMEOUT_MS, retryMs = ADDON_ABSORBS_RETRY_MS, reaskMs = ADDON_ABSORBS_REASK_MS): void {
  absorbsTimeoutMs = timeoutMs
  absorbsRetryMs = retryMs
  absorbsReaskMs = reaskMs
  for (const t of reaskTimers) clearTimeout(t)
  reaskTimers.clear()
  reasks.clear()
  seenLoads.clear()
  quietLoads.clear()
  probed.clear()
  inFlight.clear()
  gens.clear()
  mem.clear()
  unsaved.clear()
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
}

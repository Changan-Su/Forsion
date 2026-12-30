/**
 * 拓展的宿主控制(插件拓展第 1 期第 5 步,2026-12-05):设置 › 插件 › 详情页「拓展」一节背后的四件事。
 *
 *  · 熔断:一个拓展(这一版)60 秒内明确算到它头上的错(attribution.ts 记的账)满 3 次 → 宿主**停住**这个拓展(不拨用户的开关,
 *    设置里写「已暂停 · 连续出错」),发一条通知;「重新启用」或用户亲手把它打开(flipPlugin)解开。停住按拓展版本记:
 *    拓展换了版本自动解开,错账也按版本数。开发副本照 `ctx.internals` 的口径**不熔断**(作者正对着它调,调到一半被宿主停掉
 *    反而碍事),只在控制台说一句;同 id 同版本的安装版留下的停住记录也不作用于开发副本。
 *    原插件自己的错不经 attribution,不会算到拓展头上;拓展自己起的定时器里的错归属说不清,也不计数(4.4)。
 *  · 「只跑原版」:按原插件记。打开 = 宿主停住它上面的全部拓展;关掉 = 各自回到原来的开关状态(开关一个没动过)。
 *  · 排序:按原插件记拓展的先后。挂接表的 byBase 按它排(派发、听事、详情页都读 byBase),改了顺序不用重起谁。
 *  · 最小体检:任何会改变核对结果的时刻(挂接表变了、原插件起停 / 换版 / setup 落定、命令表变了)逐条按 presence.ts 核对。
 *    只认确定的结果:'present' / 'absent';'not-yet'、'unknown' 一律不动(读不到 ≠ 没有)。没对上的那条记 'mismatch';
 *    它是必需的那条(没标 optional)→ 这个拓展的其余挂接记 'paused'(只停它对原插件的挂接,不拆它)。只改自己设过的状态,
 *    别的步设的('waiting' / 'not-shown' / 'faulted' …)不碰。结果**不落盘**:对上了自动复原,退回旧版自然恢复。
 *    主窗发一封收件箱信(同一原插件版本、同一结果只发一次;发成功了才记下)。
 *    点名的活动信号(`ctx.base.on('activity:<名字>')`)的判法见 signals.ts checkSignalTarget:`ctx.activity.log` 不查声明,
 *    所以只有「这一版没声明、本机也没见这一版记过、以前却见它声明过」才算没了;要用的两样本机记录(以前声明过的名字、
 *    这一版记过的名字)由这里在体检时传进去。核对前先把原插件这一版声明的名字并进记录。
 *    证据只为「判得出结论的名字」收,由这里说了算(signals.ts 的探针 AddonActivityProbe):「待证实」= 记录里以前见它声明过、
 *    这一版没声明、这一版也还没见它记过。原插件记一条待证实的名字(原函数没同步抛错就算,不看 detail)→ 同步记下「这一版记过」
 *    (内存 + 本机记录)、排一次体检,被判没对上的挂接在发信(宏任务)前复原;别的名字一概不记,原插件记活动照旧走原样那条路。
 *    待证实按此刻装着的版本现算(记录在内存里留一份,体检、storage 事件、起动时刷新),所以原插件换版后在 setup 里记的、
 *    拓展的挂接还没登记时记的也算。信号挂接没对上之后记录读不出来 / 被清掉(核对变成 'unknown')→ 放开这一条(只信号这一类)。
 *
 * 存在 localStorage(各窗口共用,storage 事件跟上),设置浮窗看得到主窗里熔断的结果。分四处存,谁写谁的,互不覆盖
 * (Codex 评审 12-05:合成一份时,设置里拖一下排序和主窗熔断同时写,后写的会把停住记录盖掉):
 *    `forsion.pluginAddons.v1`              只跑原版、排序(用户在设置里改)
 *    `forsion.pluginAddons.hold.<拓展 id>`  熔断停住(一个拓展一条:写 / 删都不用先读整份)
 *    `forsion.pluginAddons.checkupLetter.v1.<原插件@版本|结果>`  逐插件信的待补键，发过信的记号落盘后清掉
 *    `forsion.pluginAddons.notified`        体检发过信的记号(只主窗写)
 *    `forsion.pluginAddons.events`          见过的活动名:原插件(运行身份)→ `{ declared: 见它声明过的名字(只增不删,
 *                                           满 200 个不再加), logged: { 名字: 最近一次记成功时的原插件版本 } }`
 *                                           (体检和原插件记待证实的名字时写,只在集合长了 / 某个名字的版本变了才写:
 *                                           别的窗口收到 storage 事件会重新体检,无条件写就是跨窗口死循环;
 *                                           读不出来的同一份原文只另存一次)
 *    `forsion.pluginAddons.surface.v1.<原插件>`  原插件「拓展面」按版本的快照(第 2 期第 1 步,surface.ts;体检核对前并,只增不减)
 *    `forsion.pluginAddons.checked.v1.<拓展>`    拓展上次体检时原插件的版本和整体状态(第 2 期第 1 步,surface.ts;只主窗写)
 *                                           这两份读不出来 = 不知道:不写、不覆盖,只报一条开发日志(不另存原文)。
 *    `forsion.pluginAddons.upgrades.v1`         这次启动的汇总信还没写进去的换版:拓展 → `{ base, from, to, at }`(第 2 期第 2 步;只主窗写)。
 *                                           覆盖上次体检之前先记在这里,记不进去就不覆盖(下次体检再试);发信前同存这轮的幂等键,发成功才清。
 *    `forsion.pluginAddons.data.v1.<拓展>` / `dataOk.v1.<拓展>`  数据格式变了的基线与判定 / 用户点「仍然启用」的那几版(dataCheck.ts)
 *    `forsion.pluginAddons.preswap.v1.<原插件>`  商店暂存了新版、还没换上时的核对结论与发过信的记号(第 2 期第 3 步,preswap.ts;只主窗写)
 *    `forsion.pluginAddons.samples.v1.<拓展>` / `samplesOk.v1.<拓展>`  拓展自带的样例按「拓展版本 @ 原插件版本」跑出的结果(只主窗写)/
 *                                           用户点「仍然启用」的那几对(任何窗口写)(第 2 期第 4 步,samples.ts)
 *    `forsion.pluginAddons.absorbed.v1.<记录 key>` / `absorbedOk.v1.<记录 key>`  原插件这一版写的 absorbs 和本机这份拓展比出来的结论(只主窗写)/
 *                                           用户点「仍然启用」的那几对(任何窗口写)(第 3 期 C5「已并入原版」,absorbs.ts)
 *
 * 汇总信(第 2 期第 2 步,方案 4.5「汇总一条通知」):主窗见拓展上次体检记下的原插件版本和此刻不同(刚升级或刚退回)→ 记进 upgrades;
 * 换了版的原插件和它上面的拓展都落定、数据核对的探测都回来后(体检是一轮轮微任务,再等 ADDON_SUMMARY_SETTLE_MS 没有新动静)合成一封
 * (summary.ts):跨原插件一封,**同一次启动只发一封**(这次运行内存里记着;发过之后再换版不进 upgrades,照第 1 期按原插件发「有拓展对不上」)。
 * 和第 1 期那封「有拓展对不上」的关系:汇总信还能发的这段时间里,换版这一轮的原插件(upgrades 里有它 / 上面还有没落定、上次体检版本不同的拓展)
 * 那封让位;汇总发成功后把那个原插件此刻的核对结果记进 `notified`,之后同一结果不再单发 —— 只有新的结果(比如界面锚点三次打开后才判没对上)
 * 才另发一封。数据核对的探测在路上时那封也先不发(别发半截的)。熔断照旧是当场的提示,不进收件箱,所以和汇总信不重复。
 * 补发(12-11 走查):启动那一下(落定后约 1.5 秒)托管引擎往往还没起来,渲染层的连接配置也还是初值,汇总信发出去就被拒;原来发失败的
 * 这次运行不再试,下次启动又是同一个时序,信永远不来。现在发失败(汇总信、第 1 期那封都算)→ 按退避补发(ADDON_INBOX_RETRY_MS 起翻倍,
 * 封顶 ADDON_INBOX_RETRY_MAX_MS),引擎连上(就绪边沿)时不等、立刻补;汇总信补发时照那一刻的状态重新合成,待写的发成功才清,
 * 读不出来 = 不知道(不发、不清,接着等)。等补发期间换版这一轮的原插件接着让位,不按上限放行第 1 期那封(不然两封说同一件事)。
 * 汇总信、第 1 期那封有期限(ADDON_INBOX_TIMEOUT_MS,覆盖到回包读完;R3 P1-6 → F2 返修第二轮):过了期限不算发失败、不补发同一封
 * (兼容还不认幂等键的引擎),只放开汇总信没有覆盖的原插件的排队;
 * 原请求最后失败了才进补发,成功了就算发了。原请求一直不落定 = 这次运行不再发,待发留着下次启动发。
 * 样例(第 2 期第 4 步,samples.ts):原插件换了版 / 拓展换了版、拓展带样例 → addonHoldReason 先扣着('sample-checking'),主窗体检时发起
 * (startSamples,主进程排队);跑完记下结果、对齐:过了 / 跑不起来 → 放开,没过 → 'sample-failed' 接着扣着,「仍然启用」放开。
 * 扣着的拓展起不来、不落定:noteCheckups 另走一支只把换版记进 upgrades(不写上次体检),只记这次运行里正在核对 / 跑出没过的;
 * 汇总信和第 1 期那封让位的上限在这一轮有样例要等时放长到 ADDON_SUMMARY_SAMPLE_WAIT_MS(summaryCap,三处共用),
 * 样例没跑完不写信;等到上限还在核对的写「还在核对」、不核销。没过的原插件即使没有挂接也走一遍第 1 期那封(只有拓展换版时靠它)。
 * 体检结果每个窗口自己算(各窗口有各自的插件实例和挂接表)。整体状态(拓展照常 / 少一处 / 没对上 / 停住 …)由 `addonStatus`
 * 按 state.ts 的优先级表推,设置页、提示、信、上次体检的记录都读它。
 *
 * 读失败:某一份读不出来时当「不知道」—— 不停住任何拓展(停住是宿主替用户做的临时决定,不是用户的数据),也不拿空的覆盖:
 * 要写之前先把读不出来的原文原样另存到 `<key>.unreadable.<时间>`,另存不成就不写。停住记录写不进去(存储满)时,
 * 这个窗口照样停住它(只记在内存,别的窗口看不到)。见过的活动名读不出来 = 没见过(没声明的活动名一律判不了,照常送达);
 * 「这一版记过」写不进去时这个窗口照样认(内存里一份)。
 *
 * ⚠️ 开关关着:这里一个 key 不写、一个监听不挂。pluginStore 只在创建时 `attachAddonStoreHost` 存一个引用,
 * 真正订阅要等开关开着时第一次走到 host.ts 的入口(`startAddonControl`);设置页的组件开关关着时不挂载订阅的那一层。
 */
import { dataFor } from '../hostRuntime'
import { nanoid } from 'nanoid'
import { pluginDependencyIndex } from '../../../../../shared/pluginAliases'
import { amadeus } from '../../api'
import { currentLocale, translate } from '../../../i18n'
import { readLocalPluginData } from '../pluginLocalData'
import { pluginDisplayName } from '../display'
import { readTangu } from '../tanguSeam'
import type { AmadeusPlugin } from '../types'
import { addonFaults, clearAddonFaults, onAddonFault, type AddonFault } from './attribution'
import { FORSION_BASE_ID, isForsionAddon } from '../../../../../shared/builtinAddon'
import { readDisabledPreference } from '../pluginDisabled'
import { subscribeBuiltinUiStatus } from './builtinUiStatus'
import { addonPointsEnabled, addonsEnabled } from './flag'
import { startPointSuggestions, refreshPointSuggestions } from './pointSuggestions'
import { checkCommandTarget } from './commands'
import { addonBaseDataAllowed, addonDataFieldsAt, baseSealed } from './data'
import { addonDataChoicesState, loadAddonDataChoices, subscribeAddonDataChoices } from './dataAccess'
import { MARKET_ITEM_ID } from '../../../../../shared/products'
import { ADDON_DATA_OK_PREFIX, ADDON_DATA_PREFIX, addonDataBaseline, addonDataPaused, confirmAddonData, judgeAddonData, onAddonDataJudged, type AddonDataChange } from './dataCheck'
import { requiredHookBaseline } from '../../../../../../tangu-agent/src/contracts/addonRebase'
import { sameDeepPair, type DeepCheckEvidence, type DeepPair } from '../../../../../shared/addonDeep'
import { ADDON_DEEP_OK_PREFIX, prepareDeepEvidence, deepCheck, forgetDeepTrial, installedTrial, resetDeepTrialsForTest, setDeepDecision, type DeepCheck } from './deepCheck'
import { addonHooks } from './hookTable'
import { runtimePoints, subscribePointRuntime } from './points'
import { checkHookTarget, checkPointTarget, type AddonPresenceEnv } from './presence'
import { setActivityProbe } from './signals'
import { ADDON_RUNNING_STATES, deriveAddonState, splitMismatches, type AddonStateResult } from './state'
import { ADDON_SURFACE_NAME_CAP, pointChange, priorPoints, ADDON_CHECKED_PREFIX, ADDON_SURFACE_PREFIX, addonLastCheckup, getRaw, noteAddonCheckup, noteAddonSurface, removeRaw, resetAddonSurfaceForTest, setRaw } from './surface'
import { addonSummaryBucket, composeAddonSummary, type AddonSummaryAddon, type AddonSummaryBase } from './summary'
import { addonBaseToolsFor, addonBaseToolsOn, addonBaseToolsPending, addonToolUses, probeAddonBaseTools, type AddonBaseToolsWant } from './engineTools'
import { ADDON_PRESWAP_PREFIX, resetAddonPreswapForTest, retryAddonPreswapLetters, runAddonPreswap, startAddonPreswap } from './preswap'
import {
  ADDON_SAMPLES_OK_PREFIX, ADDON_SAMPLES_PREFIX, addonSampleBase, addonSampleFailedHere, addonSampleHold, addonSampleSettledBefore, addonSampleView, addonSamplesInFlight,
  forgetAddonSampleMemory, recordAddonSampleResultForRebase, resetAddonSamplesForTest, startAddonSampleRun, waiveAddonSamples, type AddonSampleBase, type AddonSampleGrant, type AddonSampleView,
} from './samples'
import type { AddonHookRecord, AddonHookStatus, AddonPresence, AddonState } from './types'
import { addonExtendsEntryFor, addonIdOfPairKey, addonPairKey, installedAddonBases, isAdapterAddon, resolveAddonBases } from './adapter'
import type { AddonSampleRun } from '../../../../../shared/addonSamples'
import {
  ADDON_ABSORBED_OK_PREFIX, ADDON_ABSORBED_PREFIX, addonAbsorbedOn, addonAbsorbedSettledBefore, markAddonAbsorbedTold, addonAbsorbedView, addonAbsorbsInFlight, addonMergedInto, forgetAddonAbsorbs, invalidateAddonAbsorbs, noteAddonLoad, probeAddonAbsorbs, restoredMatch,
  resetAddonAbsorbsForTest, waiveAddonAbsorbed, type AddonAbsorbedView,
} from './absorbs'
import './messages'

export const ADDON_FAULT_WINDOW_MS = 60_000
export const ADDON_FAULT_LIMIT = 3
const PREFIX = 'forsion.pluginAddons.'
/** 只跑原版、排序。 */
export const BUILTIN_ADDONS_KEY = `${PREFIX}builtin.v1`
export const ADDON_CONTROL_KEY = `${PREFIX}v1`
/** 一个拓展一条的熔断停住记录。 */
export const ADDON_HOLD_PREFIX = `${PREFIX}hold.`
const ADDON_ENABLE_INTENT_PREFIX = `${PREFIX}enableIntent.`
const CHECKUP_LETTER_PREFIX = `${PREFIX}checkupLetter.v1.`
const NOTIFIED_KEY = `${PREFIX}notified`
/** 见过的活动名(体检判点名的活动信号用,见文件头)。 */
export const ADDON_EVENTS_KEY = `${PREFIX}events`
/** 每个原插件最多记这么多个声明过的名字 / 记过的名字(满了不再加:只增不删,几个窗口来回并也不会翻来覆去)。 */
export const ADDON_EVENTS_CAP = 200
/** 汇总信还没写进去的换版(只主窗写,见文件头)。 */
export const ADDON_UPGRADES_KEY = `${PREFIX}upgrades.v1`
/** 换版这一轮落定之后再等多久没有新动静才合成汇总信。 */
export const ADDON_SUMMARY_SETTLE_MS = 1500
/** 等这一轮落定最多等多久(有插件的 async setup 一直不回,也照这一刻的状态写)。 */
export const ADDON_SUMMARY_MAX_WAIT_MS = 20_000
/** 这一轮有拓展在跑样例时,汇总信最多等多久(第 2 期第 4 步:样例一个拓展最多 180 秒、排队一个个跑;等不到就照这一刻写,
 *  还在核对的那几个不核销,留给下次启动的那封)。汇总、第 1 期那封让位多久、合成的计时都用同一个上限(summaryCap)。 */
export const ADDON_SUMMARY_SAMPLE_WAIT_MS = 10 * 60_000
/** 收件箱信发失败后第一次补发等多久(之后每次翻倍,封顶 ADDON_INBOX_RETRY_MAX_MS;引擎重新连上时不等,立刻补)。见文件头「补发」。 */
export const ADDON_INBOX_RETRY_MS = 5_000
export const ADDON_INBOX_RETRY_MAX_MS = 5 * 60_000
/** 一封收件箱信最多等多久(R3 P1-6):host.inbox 读完回包才落定,所以这个期限覆盖到响应体读完。过了只记为慢，原请求失败才进补发。 */
export const ADDON_INBOX_TIMEOUT_MS = 30_000

/** 熔断停住的记录。 */
export interface AddonHold {
  reason: 'faulted'
  /** 停住时拓展的版本:换了版本这条不再生效。 */
  version: string
  at: number
  /** 最近几次的报错(只给「看报错」)。 */
  errors: string[]
}

export interface AddonControlState {
  /** 开着「只跑原版」的原插件(运行身份)。 */
  originalOnly: string[]
  /** 被熔断停住的拓展(运行身份 → 记录)。 */
  holds: Record<string, AddonHold>
  /** 原插件(运行身份)→ 拓展的先后(运行身份)。 */
  order: Record<string, string[]>
}

/** 体检发过信的记号:原插件(运行身份)→ 这一版发过的那几种结果。 */
type Notified = Record<string, { version: string; sent: string[] }>

/** 见过的活动名:原插件(运行身份)→ 见它声明过的名字、每个名字最近一次记成功时的原插件版本。 */
type SeenEvents = Record<string, { declared: string[]; logged: Record<string, string> }>

/** pluginStore 交来的那一面:读快照、对齐、发通知。这里不 import store(store 经 host.ts import 这里,别成环)。 */
export interface AddonStoreHost {
  snapshot(): {
    plugins: readonly AmadeusPlugin[]
    activeIds: readonly string[]
    commands: readonly { pluginId: string; item: { id: string } }[]
    /** 第 2 期第 1 步加:拓展面快照记原插件登记的视图。 */
    views: readonly { pluginId: string; item: { id: string } }[]
    /** 第 2 期第 1 步加:整体状态的「加载失败」。 */
    lastSetupError: Readonly<Record<string, string | undefined>>
  }
  /** 用户的开关开着吗(pluginWanted;第 2 期第 1 步加)。 */
  wanted(p: AmadeusPlugin): boolean
  /** 还差哪些前置(unmetPluginDeps;第 2 期第 1 步加)。 */
  unmet(p: AmadeusPlugin): readonly { reason: string }[]
  /** 重新对齐「哪些插件该跑」(desiredIds 会经 host.ts 的 addonHeld 问这里)。 */
  reconcile(): void
  /** 插件表 / 在跑的 / 命令表变了。返回退订。 */
  subscribe(listener: () => void): () => void
  /** 只在另一个窗口重新确认同一份深改时允许重试。 */
  clearDeepFailure?(id: string): void
  /** 某个插件这一代的 setup 落定了。返回退订。 */
  onSettled(listener: (id: string) => void): () => void
  settled(id: string): boolean
  /** 主窗(收件箱信只主窗发)。 */
  isMain(): boolean
  toast(input: { title: string; text: string; event: string; dedupeKey: string }): void
  /** 发一封收件箱信;发成功了才 resolve true。`senderPluginId` = null:不是哪一个插件发的(跨原插件的汇总信)。 */
  inbox(senderPluginId: string | null, title: string, body: string, idempotencyKey: string): Promise<boolean>
  /** 重跑一个加载失败的插件的 setup(第 2 期第 2 步:用户对 setup 里读数据被停的拓展点了「仍然启用」)。 */
  retry(id: string, ifSetup?: AmadeusPlugin['setup']): void
}

const isStr = (x: unknown): x is string => typeof x === 'string'
const strList = (x: unknown): string[] => (Array.isArray(x) ? x.filter(isStr) : [])
const record = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {})
const parseJson = (raw: string): unknown => { try { return JSON.parse(raw) } catch { return undefined } }

type Prefs = Pick<AddonControlState, 'originalOnly' | 'order'>
const emptyPrefs = (): Prefs => ({ originalOnly: [], order: {} })
/** null = 读不出来(不是「没有」)。 */
function parsePrefs(raw: string): Prefs | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const order: Record<string, string[]> = {}
  for (const [id, list] of Object.entries(record(o.order))) order[id] = strList(list)
  return { originalOnly: strList(o.originalOnly), order }
}
function parseHold(raw: string): AddonHold | null {
  const r = record(parseJson(raw))
  return r.reason === 'faulted' && isStr(r.version)
    ? { reason: 'faulted', version: r.version, at: typeof r.at === 'number' ? r.at : 0, errors: strList(r.errors).slice(-ADDON_FAULT_LIMIT) }
    : null
}
/** 只为「发没发过」读(不写回):坏的那一条当没发过,别的条照认 —— 不因为另一个原插件的记号坏了就把这一个已经发过的信重发一遍。 */
function readNotifiedLenient(): Notified {
  let v: unknown
  try { v = parseJson(localStorage.getItem(NOTIFIED_KEY) ?? '{}') } catch { return {} }
  const out: Notified = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [id, x] of Object.entries(v as Record<string, unknown>)) {
    const r = record(x)
    if (isStr(r.version)) out[id] = { version: r.version, sent: strList(r.sent) }
  }
  return out
}
/** 只认整份都对得上形状的(第 2 期第 2 步起:哪一条不对就整份当读不出来 —— 写之前另存原文,不悄悄丢掉坏的那条和别的去重记号)。 */
function parseNotified(raw: string): Notified | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out: Notified = {}
  for (const [id, x] of Object.entries(v as Record<string, unknown>)) {
    const r = record(x)
    if (!isStr(r.version) || !Array.isArray(r.sent) || !r.sent.every(isStr)) return null
    out[id] = { version: r.version, sent: [...r.sent] }
  }
  return out
}
/** 只认整份都对得上形状的(哪一条不对就整份当读不出来:写之前另存原文,不悄悄丢掉其中一条)。 */
function parseSeenEvents(raw: string): SeenEvents | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out: SeenEvents = {}
  for (const [id, x] of Object.entries(v as Record<string, unknown>)) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null
    const { declared, logged } = x as Record<string, unknown>
    if (!Array.isArray(declared) || !declared.every(isStr)) return null
    if (!logged || typeof logged !== 'object' || Array.isArray(logged) || !Object.values(logged).every(isStr)) return null
    out[id] = { declared: [...declared], logged: { ...(logged as Record<string, string>) } }
  }
  return out
}

/** 汇总信还没写进去的换版。 */
interface PendingUpgrade { base: string; from: string; to: string; at: number }
type Upgrades = {
  v: 1
  items: Record<string, PendingUpgrade>
  /** 一轮内的结论可能来回变化，每种结论的键保留到它关联的换版项全部核销。 */
  letters?: { scope: string; idempotencyKey: string; sender?: string | null }[]
}
const emptyUpgrades = (): Upgrades => ({ v: 1, items: {} })
/** 只认整份都对得上形状的(哪一条不对就整份当读不出来)。 */
function parseUpgrades(raw: string): Upgrades | null {
  const v = parseJson(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (o.v !== 1 || !o.items || typeof o.items !== 'object' || Array.isArray(o.items)) return null
  const items: Record<string, PendingUpgrade> = {}
  for (const [id, x] of Object.entries(o.items as Record<string, unknown>)) {
    const r = record(x)
    if (!isStr(r.base) || !isStr(r.from) || !isStr(r.to) || typeof r.at !== 'number') return null
    items[id] = { base: r.base, from: r.from, to: r.to, at: r.at }
  }
  if (o.letters === undefined) return { v: 1, items }
  if (!Array.isArray(o.letters)) return null
  const letters = []
  for (const entry of o.letters) {
    const { scope, idempotencyKey, sender } = record(entry)
    if (!isStr(scope) || !isStr(idempotencyKey) || !/^addon\.summary\.[A-Za-z0-9_-]{21}$/.test(idempotencyKey)) return null
    if (sender !== undefined && sender !== null && !isStr(sender)) return null
    letters.push({ scope, idempotencyKey, sender })
  }
  return { v: 1, items, letters }
}
/** 读一遍(只读):没有 = 空的;读不出来 / 存储用不了 = null(不知道)。 */
function readUpgrades(): Upgrades | null {
  try {
    const raw = localStorage.getItem(ADDON_UPGRADES_KEY)
    return raw == null ? emptyUpgrades() : parseUpgrades(raw)
  } catch { return null }
}

let cache: AddonControlState | null = null
let rev = 0
/** 这个窗口停住了、但没能写进存储的(存储满 / 用不了):照样停住,只在这个窗口。重新启用时一并清。 */
const memHolds = new Map<string, AddonHold>()
const localOriginalOnly = new Set<string>()
const viewListeners = new Set<() => void>()

/** 从存储读一遍(读不出来的那份当没有:不停住任何拓展)。存储本身用不了 = 全空。 */
function readAll(): AddonControlState {
  const out: AddonControlState = { ...emptyPrefs(), holds: {} }
  try {
    const raw = localStorage.getItem(ADDON_CONTROL_KEY)
    const prefs = raw == null ? null : parsePrefs(raw)
    if (prefs) Object.assign(out, prefs)
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(ADDON_HOLD_PREFIX)) continue
      const hold = parseHold(localStorage.getItem(key) ?? '')
      if (hold) out.holds[key.slice(ADDON_HOLD_PREFIX.length)] = hold
    }
  } catch { /* 存储用不了:只认这个窗口自己记下的 */ }
  for (const id of localOriginalOnly) if (!out.originalOnly.includes(id)) out.originalOnly.push(id)
  for (const [id, hold] of memHolds) out.holds[id] ??= hold
  return out
}

/** 此刻的记录。 */
export function addonControlState(): AddonControlState {
  if (!cache) cache = readAll()
  return cache
}

/** 记录每变一次加一(设置页用 useSyncExternalStore 订阅)。 */
export function addonControlRevision(): number {
  return rev
}

export function subscribeAddonControl(listener: () => void): () => void {
  viewListeners.add(listener)
  return () => { viewListeners.delete(listener) }
}

function changed(): void {
  cache = null
  addonHooks.orderChanged()
  bumpViews()
}

/** 只让设置页重画(数据核对的两份记录变了:不重读停住 / 排序,不对齐)。 */
function bumpViews(): void {
  rev++
  for (const l of [...viewListeners]) {
    try { l() } catch (e) { console.error('[amadeus] add-on control listener failed', e) }
  }
}

/** `backupOnce` 时记下的「这份原文已经另存成功过」(key → 原文)。 */
const backedUp = new Map<string, string>()

/** 读新的、改、写回一份 JSON。读不出来的原文先原样另存到 `<key>.unreadable.<时间>`,另存不成就不写(返回 false)。
 *  `mutate` 回 false = 没改:什么都不写(不另存、不写回;读不出来的原文也原样留着),返回 true。
 *  `backupOnce`:同一份读不出来的原文另存成功过一次就不再另存(主记录一直写不进去时,不是每次都多存一份),照样试着写回。 */
function updateJson<T>(key: string, parse: (raw: string) => T | null, empty: () => T, mutate: (v: T) => void | boolean, opts?: { backupOnce?: boolean }): boolean {
  let raw: string | null
  try { raw = localStorage.getItem(key) } catch { return false }
  const cur = raw == null ? empty() : parse(raw)
  const next = cur ?? empty()
  if (mutate(next) === false) return true
  if (cur == null && !(opts?.backupOnce && backedUp.get(key) === raw)) {
    try {
      localStorage.setItem(`${key}.unreadable.${Date.now()}`, raw!)
      if (opts?.backupOnce) backedUp.set(key, raw!)
    } catch (e) {
      console.warn(`[amadeus] ${key} is unreadable and could not be backed up; left as it is`, e)
      return false
    }
  }
  try {
    localStorage.setItem(key, JSON.stringify(next))
    return true
  } catch (e) {
    console.warn(`[amadeus] ${key} not saved`, e)
    return false
  }
}

/** 写 / 删一条停住记录。原来那条读不出来时先原样另存(同 updateJson),另存不成就不动它。写成了回 true。 */
function setHold(addonId: string, hold: AddonHold | null): boolean {
  const key = `${ADDON_HOLD_PREFIX}${addonId}`
  try {
    const raw = localStorage.getItem(key)
    if (raw != null && !parseHold(raw)) localStorage.setItem(`${key}.unreadable.${Date.now()}`, raw)
    if (hold) localStorage.setItem(key, JSON.stringify(hold))
    else localStorage.removeItem(key)
    return true
  } catch (e) {
    console.warn('[amadeus] add-on hold not saved', e)
    return false
  }
}

// ── 谁是谁的拓展 ───────────────────────────────────────────────────────────────

/** 拓展叠在哪个插件上(按别名表对到运行身份;原插件没装 = undefined)。不是拓展 = undefined。
 *  适配拓展(叠在两个插件上,第 2 期第 5 步)这里只给 extends 第一项那个:按原插件算的地方一律用 `basesOfAddon`。 */
export function baseOfAddon(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AmadeusPlugin | undefined {
  const ext = p.extends?.[0]
  if (!ext) return undefined
  const base = pluginDependencyIndex(plugins).get(ext.id)
  return base && base.id !== p.id ? base : undefined
}

/** 拓展此刻装着的原插件(顺序同 extends,没装的不在里面;单原插件的拓展最多一个,适配拓展最多两个)。不是拓展 = []。 */
export function basesOfAddon(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AmadeusPlugin[] {
  return installedAddonBases(p, plugins)
}

/** 按用户排的先后排(没排过的跟在后面,保持原来的先后)。 */
export function sortByAddonOrder<T>(list: readonly T[], order: readonly string[] | undefined, idOf: (x: T) => string): T[] {
  if (!order?.length || list.length < 2) return [...list]
  const at = (x: T): number => { const i = order.indexOf(idOf(x)); return i < 0 ? order.length : i }
  return list.map((x, i) => [x, i] as const).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([x]) => x)
}

/** 叠在 `baseId` 上的拓展(含被门禁挡下的),按用户排的先后。适配拓展在它两个原插件下面都算。 */
export function addonsOf(baseId: string, plugins: readonly AmadeusPlugin[]): AmadeusPlugin[] {
  const index = pluginDependencyIndex(plugins)
  const list = plugins.filter((p) => !!p.extends?.length && p.id !== baseId && p.extends.some((ext) => index.get(ext.id)?.id === baseId))
  return sortByAddonOrder(list, addonControlState().order[baseId], (p) => p.id)
}

/** 卸载原插件 `base` 时,叠在它上面的适配拓展各怎么办(第 2 期第 5 步):另一个原插件还装着 → 留着(变成「等它装上」);
 *  另一个也不在了 → 跟着进回收站(goes)。开发副本永远留着(宿主不删用户项目里的东西)。单原插件的拓展不在这里(它们卸载时
 *  一向不连带,第 1 期方案里「问一句、缺省一起进回收站」没做,这一步也不改)。「插件拓展」关着 = 空(一个 key 都不读)。 */
export function adapterUninstallPlan(base: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): { addon: AmadeusPlugin; goes: boolean; other?: AmadeusPlugin }[] {
  if (!addonsEnabled() || base.extends?.length) return []
  return addonsOf(base.id, plugins).filter(isAdapterAddon).map((addon) => {
    const other = adapterOtherInstall(addon, plugins, base.id)
    return { addon, goes: !other && !addon.dev, ...(other ? { other } : {}) }
  })
}

/** 适配拓展除了 `exceptId` 之外还叠着的、此刻装着的原插件。认不准时宁可算还在:别名表因为两份商店安装同一个包名而不认的、
 *  对得上 extends 里写的 id / 包名的任何一份(挡下的也算)都算 —— 卸载时据此决定它留不留,误判成「不在了」就会把它挪进回收站。 */
export function adapterOtherInstall(addon: AmadeusPlugin, plugins: readonly AmadeusPlugin[], exceptId?: string): AmadeusPlugin | undefined {
  const resolved = basesOfAddon(addon, plugins).find((b) => b.id !== exceptId)
  if (resolved) return resolved
  const except = exceptId ? plugins.find((p) => p.id === exceptId) : undefined
  const names = (addon.extends ?? []).map((x) => x.id).filter((id) => !except || (id !== except.id && id !== except.packageId))
  return plugins.find((p) => p.id !== exceptId && p.id !== addon.id && !p.extends?.length && names.some((n) => p.id === n || p.packageId === n))
}

/** 熔断那条记录(只认这一版的;开发副本不熔断,同 id 同版本的安装版留下的记录也不算)。 */
export function addonHold(p: AmadeusPlugin): AddonHold | undefined {
  if (p.dev) return undefined
  const hold = addonControlState().holds[p.id]
  return hold && hold.version === p.version ? hold : undefined
}

export function addonClosedByAuthor(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): boolean {
  return addonsEnabled() && basesOfAddon(p, plugins).some((base) => base.extensible === false)
}

function unreadableBase(b: AmadeusPlugin): boolean {
  return !!b.manifestUnreadable || (addonPointsEnabled() && !!b.extensionPointProblems?.length)
}

/** 宿主为什么停住一个拓展(不看用户的开关)。 */
export type AddonHoldReason = 'unreadable' | 'confirm' | 'author-closed' | 'original-only' | 'merged' | 'faulted' | 'sample-failed' | 'sample-checking'

/** 宿主此刻为什么停住这个拓展:'author-closed'(任一原插件的作者禁止拓展,优先于已有的暂停记录) / 'original-only'(原插件开着只跑原版)/ 'faulted'(熔断)/
 *  'sample-failed'(自带的样例没过、用户没点「仍然启用」)/ 'sample-checking'(原插件换了版,样例跑完之前先不启用;第 2 期第 4 步,samples.ts)/
 *  'merged'(已并入原版:原插件这一版声明已含它、它没改过;第 3 期 C5,absorbs.ts)/
 *  null(没停住)。先后:用户在原插件上的选择 > 已并入原版 > 熔断 > 样例(并入了就不再为这一版熔断 / 跑样例)。
 *  适配拓展(第 2 期第 5 步):**任何一边**开着「只跑原版」都整个停 —— 少了一边适配拓展就没有意义,而且两边的挂接是一起写的,
 *  只停一边会让另一边做一半的事(比如只记不同步);设置页那一行写明是哪一边开的(`originalOnlyBy`)。 */
export function addonHoldReason(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AddonHoldReason | null {
  if (!p.extends?.length) return null
  if (p.manifestUnreadable || p.deepProblem || basesOfAddon(p, plugins).some(unreadableBase)) return 'unreadable'
  if (isForsionAddon(p)) {
    if (originalOnly(FORSION_BASE_ID)) return 'original-only'
    if (readDisabledPreference() === null) return 'unreadable'
    try {
      // Another window can rescan before the storage event invalidates the cached holds.
      const raw = localStorage.getItem(ADDON_HOLD_PREFIX + p.id)
      if (raw !== null) {
        const hold = parseHold(raw)
        if (!hold) return 'unreadable'
        if (!p.dev && hold.version === p.version) return 'faulted'
      }
    } catch { return 'unreadable' }
  }
  if (addonClosedByAuthor(p, plugins)) return 'author-closed'
  // A pinned confirmation keeps the old setup stopped, but cannot hide a newer stop decision.
  const priority = !isForsionAddon(p) && originalOnlyBy(p, plugins) ? 'original-only'
    : addonHold(p) && !addonMergedInto(p, plugins) ? 'faulted' : null
  // 正在换上适配副本、换上前停着的那一代(按 setup 认):照旧按换上前的原因停着,等重载换成新的(见 beginAddonRebaseSwap)
  const stale = staleGens.get(p.id)
  if (stale && stale.setup === p.setup) return priority ?? stale.reason
  // Reconcile can arrive over IPC before the storage notification. Pin the last held setup while the barrier is up.
  const seen = typeof p.setup === 'function' ? heldAs.get(p.setup) : undefined
  if (seen && !stale && !absorbSnaps.has(p.id) && !host?.snapshot().activeIds.includes(p.id) && swapInProgress(p.id)) {
    staleGens.set(p.id, { setup: p.setup, reason: seen })
    return priority ?? seen
  }
  const reason = priority ?? liveHoldReason(p, plugins)
  // 这个窗口见过这一代停着(G-ui ⑪a):别的窗口的「在换上」晚到、那时共享记录已经改了,照这里见过的原因记下这一代(noteStale)
  // A setup first seen during the swap can already be the replacement. Never mark that setup as the old one.
  if (reason && typeof p.setup === 'function' && !swapInProgress(p.id)) heldAs.set(p.setup, reason)
  return reason
}

/** addonHoldReason 去掉「换上前那一代」之后的那一段:按此刻的记录判。 */
function liveHoldReason(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AddonHoldReason | null {
  const merged = addonMergedInto(p, plugins)
  if (merged) {
    if (host && !host.isMain() && host.snapshot().activeIds.includes(p.id) && restoredMatch(p, merged)) {
      staleGens.set(p.id, { setup: p.setup, reason: 'merged' })
    }
    return 'merged'
  }
  // The sample sandbox inspects ordinary hooks only. It never loads a patched entry or grants consent.
  if (p.deep && !(typeof window !== 'undefined' && window.tangu?.sandbox?.self?.samples)
      && !deepCheck(p, baseOfAddon(p, plugins)).confirmed) return 'confirm'
  if (!p.samples) return null // 快路(同 addonSampleHold):没带样例的不读样例那几把 key
  const sb = sampleBaseOf(p, plugins)
  return addonSampleHold(p, sb, sb ? sampleGrant(p, sb, plugins) : undefined)
}

/** 开着「只跑原版」的那个原插件(适配拓展:两边里先写在 extends 里的那个开着的);没有 = undefined。 */
export function originalOnlyBy(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AmadeusPlugin | undefined {
  if (isForsionAddon(p)) return originalOnly(FORSION_BASE_ID) ? plugins.find(b => b.id === FORSION_BASE_ID) : undefined
  const on = addonControlState().originalOnly
  return on.length ? basesOfAddon(p, plugins).find((b) => on.includes(b.id)) : undefined
}

/** 样例这件事里的「原插件」(samples.ts addonSampleBase):单原插件 = 它;适配拓展 = 两个合起来(少装一个 = undefined)。 */
export function sampleBaseOf(p: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AddonSampleBase | undefined {
  if (!isAdapterAddon(p)) return baseOfAddon(p, plugins)
  const r = resolveAddonBases(p, plugins)
  if (r.some((x) => !x.base)) return undefined
  return addonSampleBase(r.map((x) => ({ plugin: x.base!, packageId: x.ext.id })))
}

export function originalOnly(baseId: string): boolean {
  // A missing preference on an existing installation must not opt the user into UI changes.
  if (baseId === FORSION_BASE_ID) {
    try { return localOriginalOnly.has(baseId) || localStorage.getItem(BUILTIN_ADDONS_KEY) !== 'enabled' }
    catch { return true }
  }
  return addonControlState().originalOnly.includes(baseId)
}

// ── 用户在设置里做的 ───────────────────────────────────────────────────────────

/** Deep changes need a readable current preference, even before a different window's storage event arrives. */
export function deepPreferences(id: string, baseId: string): { only: boolean; held: boolean } | null {
  try {
    const raw = localStorage.getItem(ADDON_CONTROL_KEY)
    const prefs = raw === null ? emptyPrefs() : JSON.parse(raw)
    if (!Array.isArray(prefs?.originalOnly) || !prefs.originalOnly.every(isStr) || !prefs.order ||
        typeof prefs.order !== 'object' || Array.isArray(prefs.order) ||
        !Object.values(prefs.order).every(v => Array.isArray(v) && v.every(isStr))) return null
    const hold = localStorage.getItem(ADDON_HOLD_PREFIX + id)
    if (hold !== null && !parseHold(hold)) return null
    return { only: localOriginalOnly.has(baseId) || prefs.originalOnly.includes(baseId), held: hold !== null }
  } catch { return null }
}

/** The confirmed stop could not be saved. Keep it across storage events without writing a replacement preference. */
export function useOriginalInThisWindow(baseId: string): void {
  localOriginalOnly.add(baseId)
  changed()
  host?.reconcile()
}

/** 「只跑原版」:开 = 停住 `baseId` 上的全部拓展;关 = 各自回到原来的开关状态。 */
export function setOriginalOnly(baseId: string, on: boolean, shown?: DeepPair): boolean {
  if (baseId === FORSION_BASE_ID) {
    try {
      const prev = localStorage.getItem(BUILTIN_ADDONS_KEY)
      if (prev !== null && prev !== 'enabled' && prev !== 'disabled') {
        if (on) useOriginalInThisWindow(baseId)
        return false
      }
      localStorage.setItem(BUILTIN_ADDONS_KEY, on ? 'disabled' : 'enabled')
    } catch {
      if (on) useOriginalInThisWindow(baseId)
      return false
    }
    localOriginalOnly.delete(baseId)
    changed()
    host?.reconcile()
    return true
  }
  const plugins = host?.snapshot().plugins ?? []
  for (const a of addonsOf(baseId, plugins)) {
    if (!a.deep) continue
    if (!deepPreferences(a.id, baseId)) return false
    if (!installedTrial(a) || !host?.wanted(a)) continue
    const check = deepCheck(a, baseOfAddon(a, plugins))
    if (check.confirmed && (!shown || !check.pair || !sameDeepPair(check.pair, shown))) return false
  }
  const saved = updateJson(ADDON_CONTROL_KEY, parsePrefs, emptyPrefs, (s) => {
    s.originalOnly = s.originalOnly.filter((x) => x !== baseId)
    if (on) s.originalOnly.push(baseId)
  })
  if (saved) { localOriginalOnly.delete(baseId); changed(); host?.reconcile() }
  return saved
}

/** 只锁本机记录的比较和写回。商店下载、磁盘换包和重载在锁外。 */
export function withAddonRecordWrite<T>(id: string, write: () => T): T | Promise<T> {
  return navigator.locks ? navigator.locks.request('addon-record:' + id, write) : write()
}

export function editAddonRecords(id: string, write: () => void): void {
  const pending = withAddonRecordWrite(id, write)
  if (pending) void pending.catch((error) => console.warn('[amadeus] add-on record edit failed', error))
}

/** null 是确知没有显式启用，undefined 是没能读取。 */
export function addonEnableIntent(id: string): string | null | undefined {
  try { return localStorage.getItem(ADDON_ENABLE_INTENT_PREFIX + id) } catch { return undefined }
}

function clearAddonPause(id: string): boolean {
  if (!addonControlState().holds[id]) return false
  memHolds.delete(id)
  setHold(id, null)
  cache = null
  return true
}

function reconcileAddonEnable(addonId: string, changedHold: boolean, retry: boolean): void {
  if (!addonsEnabled()) return
  if (changedHold) changed()
  forgetFaults(addonId)
  // Keep the old setup pinned during the forced read, including on failure. Only a replacement setup can run.
  if (retry && !retryStaleGen(addonId)) host?.reconcile()
}

/** 即使当前没有暂停，显式启用也能挡住另一个窗口正在退回的旧暂停。 */
function enableAddonFromSettings(id: string, retry: boolean): void {
  if (host?.snapshot().plugins.find(p => p.id === id)?.deep) return
  const write = withAddonRecordWrite(id, () => {
    if (!addonsEnabled()) return null
    cache = null
    try { localStorage.setItem(ADDON_ENABLE_INTENT_PREFIX + id, crypto.randomUUID()) }
    catch (error) { console.warn('[amadeus] add-on enable intent not saved', error) }
    return clearAddonPause(id)
  })
  const finish = (cleared: boolean | null): void => { if (cleared !== null) reconcileAddonEnable(id, cleared, retry || cleared) }
  if (write !== null && typeof write !== 'boolean') void write.then(finish, (error) => console.warn('[amadeus] add-on enable failed', error))
  else finish(write)
}

// Clear only the pause the main window has just checked. Reconciliation belongs to the confirmed operation.
export function releaseDeepHold(a: AmadeusPlugin, pair: DeepPair): boolean {
  if (!host?.isMain() || !a.deep || swapInProgress(a.id)) return false
  const plugins = host.snapshot().plugins
  const current = deepCheck(a, baseOfAddon(a, plugins))
  if (!current.pair || !sameDeepPair(current.pair, pair)) return false
  try { localStorage.setItem(ADDON_ENABLE_INTENT_PREFIX + a.id, crypto.randomUUID()) } catch { return false }
  if (!setHold(a.id, null)) return false
  memHolds.delete(a.id)
  cache = null
  forgetFaults(a.id)
  changed()
  return true
}

export function reenableAddon(addonId: string): void {
  enableAddonFromSettings(addonId, true)
}

/** 用户亲手打开一个插件(插件卡、详情页、「拓展」一节的开关都走 flipPlugin):是被熔断停住的拓展就一并解开。
 *  开关关着 / 不是拓展:什么都不做(不读不写存储)。 */
export function addonUserEnabled(p: AmadeusPlugin): void {
  if (!addonsEnabled() || !p.extends?.length || p.deep) return
  if (p.dev) { forgetFaults(p.id); return } // 开发副本不替同 id 的安装版解开暂停
  enableAddonFromSettings(p.id, false)
}

/** 拖动排序之后:`ids` 是 `baseId` 上拓展的新先后。 */
export function setAddonOrder(baseId: string, ids: readonly string[]): void {
  updateJson(ADDON_CONTROL_KEY, parsePrefs, emptyPrefs, (s) => { s.order[baseId] = [...ids] })
  changed()
}

// ── 熔断 ──────────────────────────────────────────────────────────────────────

/** 错账按拓展的这一版数:换了版本、开发副本和安装版互换,都从头数。 */
const strikes = new Map<string, { tag: string; times: number[] }>()
const strikeTag = (p: AmadeusPlugin): string => `${p.version}${p.dev ? '+dev' : ''}`
let reconcileQueued = false

function forgetFaults(addonId: string): void {
  strikes.delete(addonId)
  clearAddonFaults(addonId)
}

/** 熔断后的对齐推到这一轮之后:错可能是在插件起停当中(比如 disposer 里)记下的,当场对齐会重入。 */
function reconcileSoon(): void {
  if (reconcileQueued) return
  reconcileQueued = true
  queueMicrotask(() => { reconcileQueued = false; host?.reconcile() })
}

function onFault(fault: AddonFault): void {
  if (!host) return
  const snap = host.snapshot()
  const p = snap.plugins.find((x) => x.id === fault.addonId)
  if (!p?.extends?.length || !snap.activeIds.includes(p.id)) return // 已经停了的迟到账不算
  const prev = strikes.get(p.id)
  const tag = strikeTag(p)
  const recent = (prev && prev.tag === tag ? prev.times : []).filter((t) => fault.at - t < ADDON_FAULT_WINDOW_MS)
  recent.push(fault.at)
  if (recent.length < ADDON_FAULT_LIMIT) { strikes.set(p.id, { tag, times: recent }); return }
  strikes.delete(p.id)
  if (p.dev) {
    console.warn(`[amadeus] add-on "${p.id}" failed ${ADDON_FAULT_LIMIT} times within a minute; development copies are not paused automatically`)
    return
  }
  const errors = addonFaults(p.id).slice(-ADDON_FAULT_LIMIT).map((f) => f.message)
  const hold: AddonHold = { reason: 'faulted', version: p.version, at: fault.at, errors }
  if (!setHold(p.id, hold)) memHolds.set(p.id, hold) // 存不下:这个窗口照样停住它
  changed()
  console.error(`[amadeus] add-on "${p.id}" failed ${ADDON_FAULT_LIMIT} times within a minute; paused`)
  reconcileSoon()
  const locale = currentLocale()
  const base = baseOfAddon(p, snap.plugins)
  // 适配拓展:两个原插件的名字都写上
  const baseName = resolveAddonBases(p, snap.plugins).map((x) => (x.base ? pluginDisplayName(x.base, locale) : x.ext.id)).join(translate('common.listSep')) || p.extends[0].id
  host.toast({
    title: translate('pluginhost.addonFaulted.title', { name: pluginDisplayName(p, locale) }),
    text: translate('pluginhost.addonFaulted', { count: ADDON_FAULT_LIMIT, base: baseName }),
    event: `plugin:${base?.id ?? p.id}`,
    dedupeKey: `addon-fault:${p.id}`,
  })
}

// ── 体检 ──────────────────────────────────────────────────────────────────────

type Checker = (hook: AddonHookRecord, env: AddonPresenceEnv) => AddonPresence
let checker: Checker = checkHookTarget
/** 这里设过的状态(只复原自己设的,别的步设的不碰)。 */
let mine = new WeakMap<AddonHookRecord, AddonHookStatus>()
let queued = false
/** 这个窗口这次运行里发过 / 正在发 / 发失败等补发的信(等补发的在 failedLetters 里,到点才删掉记号再核:不是每次对齐都去敲一遍不在的后端)。 */
const inboxTried = new Set<string>()

const claim = (h: AddonHookRecord, status: AddonHookStatus): void => { mine.set(h, status); addonHooks.setStatus(h.id, status) }
const release = (h: AddonHookRecord): void => { mine.delete(h); addonHooks.setStatus(h.id, 'ok') }

/** 挂接没对上的那几条,按必需 / 可有可无分开(同 `addonStatus().mismatched`,只看挂接表)。 */
export function addonMismatches(addonId: string): { required: AddonHookRecord[]; optional: AddonHookRecord[] } {
  return splitMismatches(addonHooks.byAddon(addonId))
}

// ── 整体状态(第 2 期第 1 步:设置页、提示、信、上次体检的记录都读这一处) ─────────────

/** 推导时交给 state.ts 的一条挂接:有效状态 + 挂接表里那一条(适配拓展再带上挂在哪一边)。 */
interface StatusHook { status: AddonHookStatus; optional?: boolean; side?: string; record: AddonHookRecord }

/** 一个拓展此刻的整体状态,连同推出它的事实。 */
export interface AddonStatus extends AddonStateResult<AddonHookRecord> {
  /** 宿主为什么停住它(addonHoldReason 的结论:只跑原版先于熔断,熔断先于样例)。不看用户的开关。 */
  holdReason: AddonHoldReason | null
  deep?: DeepCheck
  /** 熔断那条记录(看报错用)。 */
  hold?: AddonHold
  /** 加载失败的报错。 */
  setupError?: string
  /** 数据格式变了时:变了的那几处(dataCheck.ts;只在 state 是 'data-changed' 时有)。适配拓展两边都停着时只列第一边的(按 extends 的顺序),
   *  「仍然启用」也只放行这一边(dataBase);放行之后另一边的再露出来,用户看了再点。 */
  dataChanges?: AddonDataChange[]
  /** dataChanges 是哪个原插件的哪一版(适配拓展的设置页那一行据此写名字和版本)。 */
  dataBase?: { id: string; version: string }
  /** 自带的样例(第 2 期第 4 步,samples.ts):正在核对 / 过了 / 没过(带哪条、期望、得到)/ 没法自动检查(原因)。没带样例、没触发 = 不带这一项。 */
  sample?: Exclude<AddonSampleView, { kind: 'none' }>
  /** 等它装上(第 2 期第 5 步,适配拓展少装了一个原插件):没装的那个(extends 里写的包名,和作者写的名字)。 */
  waitingFor?: { id: string; name?: string }[]
  /** 「只跑原版」是哪个原插件开的(适配拓展在另一边的详情页上要说清)。 */
  originalOnlyBy?: AmadeusPlugin
  /** 只看一边时(`addonStatus(a, side)`)是哪个原插件。 */
  side?: string
  /** 已并入原版(第 3 期 C5,absorbs.ts):宿主停着它(merged)/ 用户点了「仍然启用」(waived)/ 本机改过、原版这一版有类似的功能(similar)。
   *  适配拓展写明是哪一个原插件(base)。没有这回事 = 不带。 */
  absorbed?: Exclude<AddonAbsorbedView, { kind: 'none' }>
}

function pointEnv(base: AmadeusPlugin, plugins: readonly AmadeusPlugin[]) {
  const previous = new Map<string, ReturnType<typeof priorPoints>>()
  return {
    points: addonPointsEnabled() ? base.extensionPoints : undefined,
    pointsUnreadable: addonPointsEnabled() && (!!base.manifestUnreadable || !!base.extensionPointProblems?.length),
    priorPoint(h: AddonHookRecord) {
      const a = plugins.find(p => p.id === h.addonId)
      if (!a || base.dev || (a.dev && a.shadowsInstalled)) return
      if (!previous.has(a.id)) previous.set(a.id, priorPoints(addonPairKey(a, base.id), base.id, a.version, a.addonDigest))
      return previous.get(a.id)?.find(p => p.name === h.target.name)
    },
  }
}

/** 挂接表里状态是 'ok' 的那几条再细分:命令这次还没登记(原插件还没落定)= 'waiting',样式 = 'unchecked'。
 *  只在这里推,不写进挂接表(signals / 体检 / view.ts 都按 status === 'ok' 判,写了就是行为变更)。 */
function effectiveStatus(h: AddonHookRecord, commands: readonly { pluginId: string; item: { id: string } }[]): AddonHookStatus {
  if (h.status !== 'ok') return h.status
  if (h.kind === 'style') return 'unchecked'
  if (h.kind === 'point' && host) {
    const { plugins } = host.snapshot()
    const base = plugins.find(p => p.id === h.baseId)
    if (base && checkPointTarget(h, { ...pointEnv(base, plugins), commands, settledBases: host.settled(base.id) ? [base.id] : [] }) === 'not-yet') {
      return h.target.pointKind === 'mount' || h.target.pointKind === 'menu' ? 'not-shown' : 'waiting'
    }
  }
  if ((h.kind.startsWith('command-') || h.kind === 'replace') && checkCommandTarget(h, commands, !!host?.settled(h.baseId)) === 'not-yet') return 'waiting'
  return 'ok'
}

/** 一个拓展此刻每条挂接的有效状态(同 addonStatus 推导时用的那一份;「让 Tangu 适配」在沙箱里核副本用,第 2 期第 6 步)。
 *  宿主还没接上 = 表里记的原样。 */
export function addonHookStates(addonId: string): { record: AddonHookRecord; status: AddonHookStatus }[] {
  const snap = host?.snapshot()
  return addonHooks.byAddon(addonId).map((h) => ({ record: h, status: snap ? effectiveStatus(h, snap.commands) : h.status }))
}

/** 一个拓展此刻的整体状态(state.ts 的优先级表)。宿主还没接上 = 读不到。
 *  适配拓展(第 2 期第 5 步):挂接带上挂在哪一边(`side`),一边必需的没对上、另一边照跑时整体是「少一处」;少装一个原插件 =
 *  「等它装上」('base-waiting');数据格式变了按两边各自的记录判。`side`(某个原插件的运行身份):只看挂在这一边的挂接、这一边的数据
 *  —— 原插件那一封信、汇总信里它在这个原插件下面的那一行、上次体检的记录都用这一面(闪卡升级只说它挂在闪卡上的那几条)。 */
export function addonStatus(a: AmadeusPlugin, side?: string): AddonStatus {
  if (!host) return { state: 'unreadable', hooks: [], mismatched: { required: [], optional: [] }, counts: {}, holdReason: null }
  const snap = host.snapshot()
  const adapter = isAdapterAddon(a)
  const resolved = resolveAddonBases(a, snap.plugins)
  const bases = resolved.flatMap((x) => (x.base ? [x.base] : []))
  const looked = side ? bases.filter((b) => b.id === side) : bases
  // 读 JSON 停着吗(主窗判过的「等你确认」、用户点没点「仍然启用」;第 2 期第 2 步)。按原插件分开记(适配拓展两份)
  const changes: AddonDataChange[] = []
  let dataPaused = false
  let dataBase: { id: string; version: string } | undefined
  for (const b of looked) {
    const d = addonDataPaused(addonPairKey(a, b.id), { id: b.id, version: b.version })
    if (d.paused) { dataPaused = true; if (!dataBase) { dataBase = { id: b.id, version: b.version }; changes.push(...d.changed) } }
  }
  const holdReason = addonHoldReason(a, snap.plugins)
  const hold = addonHold(a)
  const sb = a.samples ? sampleBaseOf(a, snap.plugins) : undefined
  const view = a.samples ? addonSampleView(a, sb, sb ? sampleGrant(a, sb, snap.plugins) : undefined) : { kind: 'none' as const }
  const sample = view.kind === 'checking' && sampleStalled(a) ? { kind: 'checking' as const, stalled: 'choices' as const } : view
  // 已并入原版(第 3 期 C5):只看一边时只看那一边的记录
  const absorbed: AddonAbsorbedView = side ? (() => { const b = looked[0]; return b ? addonAbsorbedViewOn(a, b, snap.plugins) : { kind: 'none' as const } })() : addonAbsorbedView(a, snap.plugins)
  const setupError = snap.lastSetupError[a.id] || undefined
  const unmet = host.unmet(a)
  const missing = resolved.filter((x) => !x.base)
  const waiting = adapter && missing.length > 0 && missing.length < resolved.length
  const hooks: StatusHook[] = addonHooks.byAddon(a.id)
    .filter((h) => !side || h.baseId === side)
    .map((h) => ({ status: effectiveStatus(h, snap.commands), optional: h.optional, ...(adapter && !side ? { side: h.baseId } : {}), record: h }))
  const r = deriveAddonState<StatusHook>({
    // 原插件列在表里、清单本身解析不了(开发副本那一路):它的声明是「不知道」,不是「没在跑」
    unreadable: (isForsionAddon(a) && holdReason === 'unreadable') || !!a.manifestUnreadable || !!a.deepProblem || looked.some(unreadableBase),
    confirm: holdReason === 'confirm',
    blocked: !!a.blocked,
    enabled: host.wanted(a),
    originalOnly: holdReason === 'original-only',
    authorClosed: holdReason === 'author-closed',
    merged: holdReason === 'merged',
    faulted: holdReason === 'faulted',
    setupFailed: !!setupError,
    active: snap.activeIds.includes(a.id),
    deps: unmet.some((u) => u.reason === 'version') ? 'too-old'
      : unmet.some((u) => u.reason === 'missing') ? (waiting ? 'waiting' : 'missing')
        : unmet.length ? 'off' : undefined,
    dataChanged: dataPaused,
    samples: holdReason === 'sample-failed' ? 'failed' : holdReason === 'sample-checking' ? 'checking' : undefined,
    hooks,
  })
  const rec = (list: StatusHook[]): AddonHookRecord[] => list.map((h) => h.record)
  const by = holdReason === 'original-only' ? originalOnlyBy(a, snap.plugins) : undefined
  return {
    state: r.state,
    hooks: rec(r.hooks),
    mismatched: { required: rec(r.mismatched.required), optional: rec(r.mismatched.optional) },
    counts: r.counts,
    holdReason,
    ...(a.deep || a.deepProblem ? { deep: deepCheck(a, bases[0]) } : {}),
    ...(hold ? { hold } : {}),
    ...(setupError ? { setupError } : {}),
    // 停着就带上(不只 data-changed):setup 里读数据被停、整个加载失败的拓展,设置页那一行照样给「仍然启用」
    ...(dataPaused ? { dataChanges: changes, ...(dataBase ? { dataBase } : {}) } : {}),
    ...(sample.kind !== 'none' ? { sample } : {}),
    ...(waiting ? { waitingFor: missing.map((x) => ({ id: x.ext.id, ...(x.ext.name ? { name: x.ext.name } : {}) })) } : {}),
    ...(by ? { originalOnlyBy: by } : {}),
    ...(side ? { side } : {}),
    ...(absorbed.kind !== 'none' ? { absorbed } : {}),
  }
}

/** 只看一边(`addonStatus(a, side)`):整体因为某一边并入停着 → 照实说那一边(停是整体的);否则只说这一边自己的(放行过 / 类似功能)。 */
function addonAbsorbedViewOn(a: AmadeusPlugin, b: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): AddonAbsorbedView {
  const whole = addonAbsorbedView(a, plugins)
  return whole.kind === 'merged' ? whole : a.dev ? { kind: 'none' } : addonAbsorbedOn(a, b)
}

// ── 「让 Tangu 适配」换上 / 换回时的本机记录(第 2 期第 6 步,rebase.ts) ─────────────────────────
// 熔断、样例结论、数据确认都按「拓展版本(@ 原插件版本)」记;换上的那份版本号不变,旧结论会原样套在新代码上。
// 换上前先拿原文(snapshot),换上后按新代码的事实更新(applyAddonRebaseSwap),换回时原样写回(restoreAddonRebaseRecords)。

/** 换上 / 换回会动到的本机记录(这个拓展的)。 */
export function addonRebaseRecordKeys(a: AmadeusPlugin): string[] {
  const pairs = basesOfAddon(a, host?.snapshot().plugins ?? []).map((b) => addonPairKey(a, b.id))
  return [`${ADDON_HOLD_PREFIX}${a.id}`, `${ADDON_SAMPLES_PREFIX}${a.id}`, `${ADDON_SAMPLES_OK_PREFIX}${a.id}`,
    ...[...new Set(pairs)].map(k => ADDON_DATA_OK_PREFIX + k),
    ...(addonPointsEnabled() || a.deep ? [...new Set(pairs)].map(k => ADDON_CHECKED_PREFIX + k) : []),
  ]
}

/** 原文(null = 没有这条)。存储用不了 → undefined(换上照做,换回时就写不回去:调用方据此在卡上如实说)。 */
export function snapshotAddonRebaseRecords(a: AmadeusPlugin): Record<string, string | null> | undefined {
  const out: Record<string, string | null> = {}
  for (const k of addonRebaseRecordKeys(a)) {
    try { out[k] = localStorage.getItem(k) } catch { return undefined }
  }
  return out
}

// ── 换上适配副本:换上前那一代照旧停着(C5 复核;F2 返修第二轮) ──────────────────────────────────────
// 顺序(rebase.ts 里「换上」那条路):beginAddonRebaseSwap(记下换上前那一代、告诉别的窗口)→ 主进程换文件夹 → 本窗口重载、广播 →
// applyAddonRebaseSwap 才改记录(解熔断、「已并入」失效、样例结果)→ 再体检;没过 / 重载失败就换回(restoreAddonRebaseRecords)、再重载。
// 换上前停着的那一代在每个窗口里按 setup 认(插件表只刷元数据时换了包装对象、setup 还是那一个,照样认得出),直到这个窗口重载换成别的
// setup:这期间记录怎么变(另一个窗口先改了记录、广播还没到;用户点了「重新启用」)都不会拿内存里的旧包先跑一次 setup。

/** 拓展 id → 换上前停着的那一代(setup)和它当时停着的原因。没停着的(在跑的)不记:旧代在跑、重载会换掉它,记录变了也不会多起一次。 */
const staleGens = new Map<string, { setup: AmadeusPlugin['setup']; reason: AddonHoldReason }>()
/** 这个窗口见过的每一代(setup)最近一次停着的原因(G-ui ⑪a):「在换上」晚到时共享记录可能已经被发起的窗口改了(并入结论失效、熔断解开),
 *  按收到那一刻重读会判成没停着、旧包先跑一次 —— 没在跑的那一代照这里见过的原因记下。按代认,不按共享结论的快照认。 */
let heldAs = new WeakMap<object, AddonHoldReason>()
/** 换上这一段里发起的窗口自己拍的「已并入」结论原文(主进程留的记录原文不含这几把 key):换回时按它写回,换回来的旧包照旧按换上前的结论判。 */
const absorbSnaps = new Map<string, Record<string, string | null>>()
/** 「这个拓展正在换上」:发起的窗口在主进程换文件夹之前写、结束时删;别的窗口收到写入就按此刻手上那一代记下(staleGens)。
 *  值 `{ v: 1, at, aborted? }`;aborted = 没换成(文件夹没动),别的窗口放开刚记下的那一代。 */
export const ADDON_SWAP_PREFIX = `${PREFIX}swapping.v1.`

function noteStale(cur: AmadeusPlugin, plugins: readonly AmadeusPlugin[], activeIds: readonly string[]): void {
  const seen = !activeIds.includes(cur.id) && typeof cur.setup === 'function' ? heldAs.get(cur.setup) ?? null : null
  const reason = addonHoldReason(cur, plugins) ?? seen
  if (reason) staleGens.set(cur.id, { setup: cur.setup, reason })
}
function swapInProgress(id: string): boolean {
  if (absorbSnaps.has(id)) return true
  try {
    const raw = localStorage.getItem(`${ADDON_SWAP_PREFIX}${id}`)
    if (raw === null) return false
    const mark = JSON.parse(raw)
    return mark?.restored !== true && mark?.aborted !== true
  } catch { return true }
}
function retryStaleGen(id: string): boolean {
  const stale = staleGens.get(id)
  if (!stale || !host || host.snapshot().plugins.find((p) => p.id === id)?.setup !== stale.setup || swapInProgress(id)) return false
  host.retry(id, stale.setup)
  return true
}

/** A restored pause can reach a window before the restored code. Remember exactly
 *  which setup saw the pause, including when the incoming runtime is the same version. */
function pinPausedCopy(id: string, hold: AddonHold | undefined): void {
  if (!hold || swapInProgress(id)) return
  const p = host?.snapshot().plugins.find((p) => p.id === id)
  if (!p?.extends?.length || p.dev || !p.setup || p.version !== hold.version) return
  staleGens.set(id, { setup: p.setup, reason: 'faulted' })
}
/** 这个窗口里已经换成别的 setup(重载过了)/ 卸掉了的不再记着。 */
function pruneStale(): void {
  if (!staleGens.size) return
  const ps = host?.snapshot().plugins ?? []
  for (const [id, s] of [...staleGens]) {
    const cur = ps.find((p) => p.id === id)
    if (!cur || cur.setup !== s.setup) staleGens.delete(id)
  }
}

/** 换上开始(主进程换文件夹之前):记下此刻那一代、拍「已并入」结论原文、告诉别的窗口。开关关着 / 不是拓展:什么都不做。 */
export function beginAddonRebaseSwap(a: AmadeusPlugin): void {
  if (!addonsEnabled() || !a.extends?.length) return
  const snap0 = host?.snapshot()
  const plugins = snap0?.plugins ?? []
  noteStale(plugins.find((p) => p.id === a.id) ?? a, plugins, snap0?.activeIds ?? [])
  const snap: Record<string, string | null> = {}
  for (const b of basesOfAddon(a, plugins)) {
    const k = `${ADDON_ABSORBED_PREFIX}${addonPairKey(a, b.id)}`
    try { snap[k] = localStorage.getItem(k) } catch { /* 读不了:换回时不写这一把(照旧让它失效、重新判) */ }
  }
  absorbSnaps.set(a.id, snap)
  try { localStorage.setItem(`${ADDON_SWAP_PREFIX}${a.id}`, JSON.stringify({ v: 1, at: Date.now() })) } catch { /* 写不进去:别的窗口只能等重载广播 */ }
}

/** 换上结束(换成了 / 换回了 / 没换成)。`aborted` = 文件夹没动(主进程没换):这一代不必再停,别的窗口也放开。
 *  换成了:这一代照旧记着,直到各窗口重载换成别的 setup(pruneStale)。
 *  `restored` = 换上后没过、已经换回去,本机记录也都写回了(G-ui ⑪b):盘上又是换上前那一份、记录也是那时的 —— 别的窗口手上还是换上前
 *  那一代的(重载广播复用了同一个 setup)放开钉子,按写回的记录判(「仍然启用」「重新启用」照常管用)。 */
export function endAddonRebaseSwap(addonId: string, aborted = false, restored = false): void {
  absorbSnaps.delete(addonId)
  if (aborted) staleGens.delete(addonId)
  const key = `${ADDON_SWAP_PREFIX}${addonId}`
  try {
    if (aborted) localStorage.setItem(key, JSON.stringify({ v: 1, at: Date.now(), aborted: true }))
    else if (restored) localStorage.setItem(key, JSON.stringify({ v: 1, at: Date.now(), restored: true }))
    localStorage.removeItem(key)
  } catch { /* 存储用不了:别的窗口等重载 */ }
  pruneStale()
  if (aborted) host?.reconcile()
}

/** 只给测试用:此刻还记着的换上前那一代(拓展 id)。 */
export function addonSwapStaleForTest(): string[] {
  pruneStale()
  return [...staleGens.keys()]
}

/** 换上之后(本窗口重载成功、广播之后):解开熔断(新代码重新给机会);样例按宿主刚在沙箱里拿这份跑出来的结果记;
 *  用户在「数据格式变了」那张卡上点了「换上」只确认这一版的数据。深改保留熔断，换上后另行核对和确认。 */
export function applyAddonRebaseSwap(a: AmadeusPlugin, o: { samples?: AddonSampleRun; confirmData: boolean }): void {
  checkingDeep.delete(a.setup)
  // The desktop reload has already checked the installed bytes. Never carry over a trial of the draft.
  if (!installedTrial(a) || !deepCheck(a, baseOfAddon(a, host?.snapshot().plugins ?? [])).pair) forgetDeepTrial(a)
  if (!a.deep && addonControlState().holds[a.id]) reconcileAddonEnable(a.id, clearAddonPause(a.id), true)
  const plugins = host?.snapshot().plugins ?? []
  // 同版本换了代码:「已并入」的旧结论立刻失效、在问的那一次不作数,下一轮按换上的这份重新判(第 3 期 C5;Codex 12-12)
  invalidateAddonAbsorbs(a.id, basesOfAddon(a, plugins).map((b) => addonPairKey(a, b.id)))
  const base = sampleBaseOf(a, plugins)
  if (o.samples && base?.version) recordAddonSampleResultForRebase(a, base, o.samples)
  if (o.confirmData) {
    for (const b of basesOfAddon(a, plugins)) {
      if (b.version && addonDataPaused(addonPairKey(a, b.id), { id: b.id, version: b.version }).paused) confirmAddonData(addonPairKey(a, b.id), { id: b.id, version: b.version })
    }
  }
  pruneStale()
  cache = null
  bumpViews()
  host?.reconcile()
  scheduleCheckup()
}

/** 换回之后:把换上前的原文写回去,丢掉这个窗口的内存结论,重新对齐、体检。
 *  换回(退回适配前、换上后没过 / 重载失败自动换回;不带 `reinstall`):整份写回。这一段里发起的窗口自己拍过「已并入」结论原文的
 *  (beginAddonRebaseSwap)也写回、不让它失效 —— 换回来的就是换上前那份文件夹,旧包照旧按换上前的结论判,不在重新判出来之前先起一次;
 *  没拍到的(以后才点的「退回适配前」)照旧让它失效、重新判。都写进去了:内存里那一代(重载失败时还是换上前那份)和盘上、记录又对上了,
 *  按写回的记录判,不再按换上前记下的原因钉着(用户点「重新启用」照常管用);有没写进去的照旧钉着,等重载换成别的 setup。
 *  商店同版本重装或手动退回重装前时，`since` 是操作开始时的快照。快照中值未变化的键才写回。
 *  `reinstall` 是换成商店包的路径，没拍到的键只补空值，并重新判断「已并入」。 */
export function restoreAddonRebaseRecords(a: AmadeusPlugin, snap: Record<string, string | null>, opts?: {
  reinstall?: boolean
  since?: Record<string, string | null>
  enableIntent?: string | null
  deferReconcile?: boolean
}): boolean {
  let ok = true
  // 只写回这个拓展的那几种 key(主进程交回来的也再筛一遍)
  const mine = new Set(addonRebaseRecordKeys(a))
  const pair = `${ADDON_DATA_OK_PREFIX}${a.id}~`
  const since = opts?.since
  const guardedUndo = !!since && !opts?.reinstall
  const sinceIntent = opts?.enableIntent
  const currentIntent = guardedUndo && sinceIntent !== undefined ? addonEnableIntent(a.id) : sinceIntent
  const enabledElsewhere = currentIntent !== undefined && currentIntent !== sinceIntent
  const holdKey = ADDON_HOLD_PREFIX + a.id
  let holdForPin: string | null | undefined
  let reconcileHold = false
  for (const [k, v] of Object.entries(snap)) {
    if (!mine.has(k) && !(k.startsWith(pair) && !/[.~/\\]/.test(k.slice(pair.length)))) continue
    if (opts?.reinstall || since) {
      let cur: string | null
      try { cur = localStorage.getItem(k) } catch { ok = false; continue }
      const observed = !!since && hasOwn(since, k)
      const snapshotValue = since?.[k]
      const changed = observed ? cur !== snapshotValue : guardedUndo || cur !== null
      const skipHold = guardedUndo && k === holdKey && currentIntent !== sinceIntent
      if (changed || skipHold) {
        if (guardedUndo && k === holdKey && cur === null && (enabledElsewhere || (observed && snapshotValue !== null))) reconcileHold = true
        console.info(`[amadeus] ${k} changed since the store operation began; the current value is kept`)
        continue
      }
    }
    if (!guardedUndo && k === holdKey) holdForPin = v
    try {
      if (v === null) localStorage.removeItem(k)
      else localStorage.setItem(k, v)
      if (guardedUndo && k === holdKey) { holdForPin = v; reconcileHold = true }
    } catch { ok = false }
  }
  if (!guardedUndo || reconcileHold) memHolds.delete(a.id)
  forgetAddonSampleMemory(a.id)
  const plugins = host?.snapshot().plugins ?? []
  const pairs = basesOfAddon(a, plugins).map((b) => addonPairKey(a, b.id))
  const absorbed = opts?.reinstall ? undefined : absorbSnaps.get(a.id)
  if (absorbed) {
    for (const [k, v] of Object.entries(absorbed)) {
      try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { ok = false }
    }
    forgetAddonAbsorbs(a.id) // 在问的那一次不作数、下一轮重新问;换回来的这一代装上时不当成「同版本换了代码」
  } else invalidateAddonAbsorbs(a.id, pairs)
  if (!opts?.reinstall) {
    const faultPin = staleGens.get(a.id)?.reason === 'faulted'
    if (guardedUndo && faultPin ? reconcileHold : ok) staleGens.delete(a.id)
    // A later write can fail after the pause was already restored.
    if (holdForPin) pinPausedCopy(a.id, parseHold(holdForPin) ?? undefined)
  }
  for (const k of pairs) { probedAt.delete(k); checkedSig.delete(k) }
  cache = null
  if (!opts?.deferReconcile) reconcileAddonRestore()
  return ok
}

export function reconcileAddonRestore(): void {
  bumpViews()
  host?.reconcile()
  scheduleCheckup()
}

/** 「仍然启用」(设置页「样例没过」那一行):记下用户放行这个拓展在「拓展版本 @ 原插件版本」这一对上(samples.ts waiveAddonSamples,
 *  任何窗口写),放开它。写不进去(另存不了坏的原文 / 存储满)回 false,照旧停着。 */
export function waiveAddonSampleFailure(a: AmadeusPlugin): boolean {
  const base = host ? sampleBaseOf(a, host.snapshot().plugins) : undefined
  if (!base?.version) return false
  const ok = waiveAddonSamples(a, base)
  if (ok) { bumpViews(); host?.reconcile(); scheduleCheckup() }
  return ok
}

/** 「仍然启用」(设置页「已并入原版」那一行,第 3 期 C5):记下用户放行这个拓展在「原插件这一版 + 声明的摘要」上(absorbs.ts,任何窗口写),
 *  放开它。写不进去回 false,照旧停着。 */
export function waiveAddonMerged(a: AmadeusPlugin): boolean {
  // 停着的(merged),或放行记录读不出来、要用户重新确认的(unsure,Codex 12-12:写之前照旧先另存读不出来的原文)
  const v = host ? addonAbsorbedView(a, host.snapshot().plugins) : { kind: 'none' as const }
  const base = v.kind === 'merged' || v.kind === 'unsure' ? v.base : undefined
  if (!base) return false
  const ok = waiveAddonAbsorbed(a, base)
  if (ok) {
    if (staleGens.get(a.id)?.reason === 'merged') retryStaleGen(a.id)
    bumpViews(); host?.reconcile(); scheduleCheckup()
  }
  return ok
}

/** 「仍然启用」(设置页那一行):记下用户放行这个拓展在原插件此刻这一版上读数据(dataCheck.ts confirmAddonData,任何窗口写);
 *  主窗收到后体检把基线推到这一版。写不进去(另存不了坏的原文 / 存储满)回 false,照旧停着。
 *  适配拓展:只放行那一行列出来的那一边(addonStatus 的 dataBase:按 extends 的顺序第一个停着的),不替用户放行没给他看过的另一边。 */
export function confirmAddonDataChange(a: AmadeusPlugin, shown?: { id: string; version: string }): boolean {
  const bases = host ? basesOfAddon(a, host.snapshot().plugins).filter((b) => !!b.version) : []
  if (!bases.length) return false
  const pausedNow = (b: AmadeusPlugin): boolean => addonDataPaused(addonPairKey(a, b.id), { id: b.id, version: b.version }).paused
  // 按钮带着它显示的那一边:那一边此刻不在等确认了(别的窗口先点了、原插件又换了版)→ 不放行任何一边
  if (shown) {
    const b = bases.find((x) => x.id === shown.id && x.version === shown.version)
    if (!b || !pausedNow(b)) return false
  }
  const target = (shown && bases.find((x) => x.id === shown.id)) || bases.find(pausedNow) || bases[0]
  const ok = confirmAddonData(addonPairKey(a, target.id), { id: target.id, version: target.version })
  if (ok) { bumpViews(); scheduleCheckup(); retryIfFailed(a.id) }
  return ok
}

const checkingDeep = new WeakMap<AmadeusPlugin['setup'], object>()
function refreshDeep(): void {
  bumpViews()
  host?.reconcile()
  scheduleCheckup()
}

/** Run a host check of the installed files. A stale or failed check cannot keep an earlier trial alive. */
export async function recheckAddonDeep(a: AmadeusPlugin, run: (base: AmadeusPlugin) => Promise<DeepCheckEvidence>): Promise<DeepCheck | undefined> {
  const current = host?.snapshot().plugins
  if (!a.deep || !current?.includes(a) || swapInProgress(a.id)) return
  const base = baseOfAddon(a, current)
  if (!base) return
  const token = {}
  checkingDeep.set(a.setup, token)
  forgetDeepTrial(a)
  refreshDeep()
  const live = () => {
    const plugins = host?.snapshot().plugins
    const now = plugins?.find(x => x.id === a.id)
    const b = now && plugins && baseOfAddon(now, plugins)
    return checkingDeep.get(a.setup) === token && now?.setup === a.setup && now.addonDigest === a.addonDigest
      && b?.setup === base.setup && b.version === base.version && b.entryHash === base.entryHash && !swapInProgress(a.id)
  }
  try {
    const result = await run(base)
    if (!live()) return
    const bind = await prepareDeepEvidence(a.deep, result)
    if (live()) bind(a, base)
  } catch { if (live()) forgetDeepTrial(a) }
  if (!live()) return
  refreshDeep()
  const plugins = host!.snapshot().plugins
  const now = plugins.find(x => x.id === a.id)!
  return deepCheck(now, baseOfAddon(now, plugins))
}

// A switch also has a disabled-list write. Leave reconciliation to the caller until both saves succeed.
export function saveDeepSwitch(a: AmadeusPlugin, shown: DeepPair, allow: boolean): boolean {
  if (!host?.isMain() || swapInProgress(a.id)) return false
  const plugins = host.snapshot().plugins
  return plugins.includes(a) && setDeepDecision(a, baseOfAddon(a, plugins), shown, allow)
}

function decideDeep(a: AmadeusPlugin, shown: DeepPair, allow: boolean, onSaved?: () => void): boolean {
  if (allow) {
    const status = addonStatus(a)
    if (status.state !== 'confirm' && !(status.deep?.failed && status.holdReason === 'confirm')) return false
  }
  if (!saveDeepSwitch(a, shown, allow)) return false
  onSaved?.()
  refreshDeep()
  return true
}

export function confirmAddonDeep(a: AmadeusPlugin, shown: DeepPair, onSaved?: () => void): boolean { return decideDeep(a, shown, true, onSaved) }
export function revokeAddonDeep(a: AmadeusPlugin, shown: DeepPair): boolean { return decideDeep(a, shown, false) }

/** setup 里读数据被停而加载失败的拓展:用户确认之后重跑一次 setup(各窗口各有各的插件实例:点的那个窗口在这里,别的窗口在 storage 事件里)。
 *  加载失败的原因不一定是数据被停 —— 用户刚对这个拓展点了「仍然启用」,重跑一次没有害处。 */
function retryIfFailed(addonId: string): void {
  if (!host?.snapshot().lastSetupError[addonId]) return
  const a = host.snapshot().plugins.find((p) => p.id === addonId)
  const bases = a ? basesOfAddon(a, host.snapshot().plugins) : []
  if (!a || (a.deep && !deepCheck(a, bases[0]).confirmed) || !bases.length || bases.some((b) => addonDataPaused(addonPairKey(a, b.id), { id: b.id, version: b.version }).paused)) return
  host.retry(addonId)
}

function scheduleCheckup(): void {
  if (queued) return
  queued = true
  queueMicrotask(() => {
    queued = false
    try { runAddonCheckup() } catch (e) { console.error('[amadeus] add-on checkup failed', e) }
  })
}

// ── 见过的活动名(点名的活动信号的判法要用,见文件头) ─────────────────────────────

/** 这个窗口这次运行里见原插件哪一版记成功过哪个名字(原插件 → 名字 → 版本)。本机记录写不进去时照样认。 */
const memLogged = new Map<string, Map<string, string>>()
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)
const declaredNames = (p: AmadeusPlugin): string[] => (p.events ?? []).map((e) => e?.name).filter(isStr)

/** 本机记录在内存里的一份,给探针现算「待证实」:起动时(只读)、每次体检并完声明后、storage 事件时刷新,记证据时跟着改。
 *  null = 没有记录可用(读不出来 / 存储用不了):什么都不待证实。 */
let seenCache: SeenEvents | null = null

/** 只读地读一遍本机记录:没有 = 空的;读不出来 / 存储用不了 = null。 */
function readSeenEvents(): SeenEvents | null {
  try {
    const raw = localStorage.getItem(ADDON_EVENTS_KEY)
    return raw == null ? {} : parseSeenEvents(raw)
  } catch {
    return null
  }
}

/** 体检核对前:把这几个原插件这一版声明的活动名并进本机记录(只增;满了不再加;集合长了才写)。
 *  回并好的那份;存储用不了 = null。读不出来的那份按空的并(写之前 updateJson 先另存原文,同一份原文只另存一次),
 *  结果和「不知道」一样:里面只有这一版声明的名字,没声明的一个都判不成没了;这时也什么都不待证实。 */
function noteDeclaredEvents(bases: readonly AmadeusPlugin[]): SeenEvents | null {
  let seen: SeenEvents | null = null
  let readable = true
  const parse = (raw: string): SeenEvents | null => { const v = parseSeenEvents(raw); readable = v !== null; return v }
  updateJson<SeenEvents>(ADDON_EVENTS_KEY, parse, () => ({}), (rec) => {
    seen = rec
    let grew = false
    for (const base of bases) {
      const entry = hasOwn(rec, base.id) ? rec[base.id] : { declared: [], logged: {} }
      let added = false
      for (const name of declaredNames(base)) {
        if (entry.declared.length >= ADDON_EVENTS_CAP) break
        if (!entry.declared.includes(name)) { entry.declared.push(name); added = true }
      }
      if (added) { rec[base.id] = entry; grew = true }
    }
    return grew
  }, { backupOnce: true })
  seenCache = readable ? seen : null
  return seen
}

/** 原插件这一版(`base.version`)记成功过的名字:本机记录里的 ∪ 这个窗口内存里的。 */
function loggedThisVersion(base: AmadeusPlugin, seen: SeenEvents | null): string[] {
  const out = new Set<string>()
  const stored = seen && hasOwn(seen, base.id) ? seen[base.id].logged : {}
  for (const [name, version] of Object.entries(stored)) if (version === base.version) out.add(name)
  for (const [name, version] of memLogged.get(base.id) ?? []) if (version === base.version) out.add(name)
  return [...out]
}

/** 探针(signals.ts AddonActivityProbe.pending):这个名字待证实吗 —— 记录里以前见它声明过、此刻装着的这一版没声明、
 *  这一版也还没见它记过。按此刻装着的版本现算(原插件换版后在 setup 里记的也对得上;不要求此刻有挂接)。 */
function pendingEvidence(baseId: string, name: string): boolean {
  const entry = seenCache && hasOwn(seenCache, baseId) ? seenCache[baseId] : undefined
  if (!entry || !entry.declared.includes(name) || !host) return false
  const base = host.snapshot().plugins.find((p) => p.id === baseId)
  if (!base || declaredNames(base).includes(name)) return false
  if (hasOwn(entry.logged, name) && entry.logged[name] === base.version) return false
  return memLogged.get(baseId)?.get(name) !== base.version
}

/** 探针(AddonActivityProbe.logged):原插件记成了一个待证实的名字 → 记下「这一版记过」(内存一份、本机记录一份,变了才写),
 *  排一次体检(微任务:被判没对上的挂接在发信的宏任务之前复原,这一次的事件也送得到)。别的名字一概不记。 */
function onActivityLogged(baseId: string, name: string): void {
  if (!pendingEvidence(baseId, name)) return
  const base = host!.snapshot().plugins.find((p) => p.id === baseId)!
  const mem = memLogged.get(baseId) ?? new Map<string, string>()
  mem.set(name, base.version)
  memLogged.set(baseId, mem)
  if (seenCache && hasOwn(seenCache, baseId)) seenCache[baseId].logged[name] = base.version
  updateJson<SeenEvents>(ADDON_EVENTS_KEY, parseSeenEvents, () => ({}), (rec) => {
    const entry = hasOwn(rec, baseId) ? rec[baseId] : { declared: [], logged: {} }
    if (hasOwn(entry.logged, name) && entry.logged[name] === base.version) return false
    entry.logged[name] = base.version
    rec[baseId] = entry
  }, { backupOnce: true })
  scheduleCheckup()
}

/** 逐条核对一遍(见文件头「最小体检」)。幂等:结果没变就什么都不改、不通知(见过的活动名也只在集合长了才写)。 */
export function runAddonCheckup(): void {
  if (!host) return
  pruneStale()
  const snap = host.snapshot()
  // 这次起来已经落定的原插件:第 2 步的命令核对据此把「没登记」从「还没出现」改判成「没了」(AddonPresenceEnv.settledBases)。
  const settledBases = snap.plugins.filter((p) => snap.activeIds.includes(p.id) && host!.settled(p.id)).map((p) => p.id)
  const seen = noteDeclaredEvents(snap.plugins.filter((p) => addonHooks.byBase(p.id).length))
  // 记录这一步出什么错(插件登记了坏条目之类)都不能拦下后面第 1 期的核对和发信
  // 第 5 期第 6 步:「拓展的工具和技能」开着时问原插件这一版的引擎工具名(问完再体检一次);关着什么都不问
  if (host.isMain()) { try { probeAddonBaseTools(baseToolWants(snap, settledBases), scheduleCheckup) } catch (e) { console.warn('[amadeus] add-on base tools check skipped', e) } }
  if (host.isMain()) { try { noteSurfaces(snap, settledBases, seen) } catch (e) { console.warn('[amadeus] add-on surface snapshot skipped', e) } }
  const perBase: [AmadeusPlugin, Map<string, AddonHookRecord[]>][] = []
  // 第 4 步:样例没过被扣着的拓展没起来、没有挂接 —— 它的原插件照样要走一遍发信(第 1 期那封按原插件的信)
  const sampleFailedBases = new Set<string>()
  if (host.isMain()) {
    for (const a of snap.plugins) {
      if (!a.samples || addonHoldReason(a, snap.plugins) !== 'sample-failed') continue
      for (const b of basesOfAddon(a, snap.plugins)) sampleFailedBases.add(b.id) // 适配拓展:两个原插件各走一遍
    }
  }
  for (const base of snap.plugins) {
    const hooks = addonHooks.byBase(base.id)
    if (!hooks.length && !sampleFailedBases.has(base.id)) continue
    const env: AddonPresenceEnv & { settledBases: readonly string[] } = {
      commands: snap.commands,
      events: base.events,
      ...pointEnv(base, snap.plugins),
      settledBases,
      declaredBefore: seen && hasOwn(seen, base.id) ? seen[base.id].declared : undefined,
      loggedThisVersion: loggedThisVersion(base, seen),
    }
    for (const h of hooks) {
      const presence = checker(h, env)
      if (presence === 'present') {
        if (mine.get(h) === 'mismatch' && h.status === 'mismatch') release(h)
      } else if (presence === 'absent') {
        if (h.status === 'ok' || (mine.has(h) && mine.get(h) === h.status)) claim(h, 'mismatch')
      } else if (presence === 'unknown' && h.kind === 'signal') {
        // 信号:没对上之后本机记录读不出来 / 被清掉,不再判得出「没了」→ 放开体检自己设的那条(照常送达)
        if (mine.get(h) === 'mismatch' && h.status === 'mismatch') release(h)
      }
      // 其余('not-yet' / 别的种类的 'unknown'):不知道,不动
    }
    const byAddon = new Map<string, AddonHookRecord[]>()
    for (const h of hooks) byAddon.set(h.addonId, [...(byAddon.get(h.addonId) ?? []), h])
    for (const list of byAddon.values()) {
      const broken = list.some((h) => h.status === 'mismatch' && !h.optional)
      for (const h of list) {
        if (broken && h.status === 'ok') claim(h, 'paused')
        else if (!broken && mine.get(h) === 'paused' && h.status === 'paused') release(h)
      }
    }
    perBase.push([base, byAddon])
  }
  if (!host.isMain()) return
  // 第 2 期第 4 步:原插件换了版、带样例的拓展 → 发起样例(排队在主进程);这一轮有样例要等时,汇总信的上限放长(summaryCap)
  try { startSamples(snap) } catch (e) { console.warn('[amadeus] add-on samples skipped', e) }
  if (summaryPhase === 'open' && samplesPending(snap)) summaryWaitsForSamples = true
  // 第 3 期 C5:原插件这一版声明已含哪些拓展(问主进程,按文件夹摘要);在问的那几对,汇总信和第 1 期那封都等它回来
  try { probeAbsorbs(snap) } catch (e) { console.warn('[amadeus] add-on absorbs check skipped', e) }
  // 第 2 期第 2 步:先记下这一轮的换版(汇总信要用)、起数据核对的探测,再决定第 1 期那封按原插件的信发不发(让位给汇总 / 等探测回来)
  try { noteCheckups(snap, settledBases) } catch (e) { console.warn('[amadeus] add-on checkup record skipped', e) }
  try { probeData(snap, settledBases) } catch (e) { console.warn('[amadeus] add-on data check skipped', e) }
  for (const [base, byAddon] of perBase) notifyCheckup(base, byAddon, snap)
  maybeScheduleSummary()
  // 第 2 期第 3 步:商店暂存了原插件的新版、还没换上 → 换版前先查一遍(preswap.ts;只读快照,写它自己那几把 key)
  try {
    const h = host
    runAddonPreswap({
      plugins: snap.plugins, activeIds: snap.activeIds,
      addonsOf: (baseId) => addonsOf(baseId, snap.plugins),
      wanted: (p) => h.wanted(p),
      settled: (id) => h.settled(id),
      hooksOf: (addonId, baseId) => addonHooks.byAddon(addonId).filter((x) => x.baseId === baseId),
      // 适配拓展(第 2 期第 5 步):它出现在两个原插件各自的检查里;另一边还有在跑的挂接时,这一边对不上只算「少一处」
      otherSideRunning: (addonId, baseId) => addonHooks.byAddon(addonId).some((x) => x.baseId !== baseId && (x.status === 'ok' || x.status === 'waiting' || x.status === 'not-shown')),
      minVersionOn: (a, baseId) => addonExtendsEntryFor(a, baseId, snap.plugins)?.minVersion,
      // 「换版前检查」那封信(G-ui 12):同第 1 期那封 / 汇总信一样带期限(挂住只记一笔、不补发),发不出去按退避补发(#1242)
      inbox: (sender, title, body, key) => sendInbox(sender, title, body, key).then((ok) => { if (ok) inboxSent(); return ok }),
      failed: () => inboxFailed(),
    })
  } catch (e) { console.warn('[amadeus] add-on pre-swap check skipped', e) }
}

// ── 按版本落盘的记录(第 2 期第 1 步,surface.ts) ────────────────────────────────

/** 主窗最近一次记成的那一版(原插件 → 版本):变了 = 主窗见它换版(含起动后第一次见),快照里把这一版挪到最新、
 *  这一次的名字算「落定时就有的」。只在记成(写了 / 没变)之后才更新:没记成的下次体检照样当换版再试。 */
const surfaceVersion = new Map<string, string>()
/** 主窗最近一次并进去的那份(原插件 → 签名):一样就不读不写。快照那把 key 被外面改了 / 整个存储被清 → 清掉,下次体检重新并。 */
const surfaceSig = new Map<string, string>()
/** 主窗最近一次记下的上次体检(拓展 → 签名)。 */
const checkedSig = new Map<string, string>()
// An outgoing setup can still receive store notifications while the restored package is being read.
const retiringCheckups = new WeakSet<AmadeusPlugin['setup']>()
export function retireAddonCheckup(a: AmadeusPlugin): void { retiringCheckups.add(a.setup) }

/** 第 5 期第 6 步:要问引擎工具名的原插件(装着拓展、在跑、落定了、不是开发副本),带上面拓展声明用到的工具名。
 *  开关关着 = 空(什么都不问)。 */
function baseToolWants(snap: ReturnType<AddonStoreHost['snapshot']>, settledBases: readonly string[], only?: ReadonlySet<string>): AddonBaseToolsWant[] {
  if (!addonBaseToolsOn()) return []
  const out: AddonBaseToolsWant[] = []
  for (const base of snap.plugins) {
    if (only && !only.has(base.id)) continue
    if (base.extends?.length || base.dev || !base.version || !settledBases.includes(base.id)) continue
    const addons = addonsOf(base.id, snap.plugins)
    if (!addons.length) continue
    out.push(baseToolWant(base, addons, snap.plugins))
  }
  return out
}
function baseToolWant(base: AmadeusPlugin, addons: readonly AmadeusPlugin[], plugins: readonly AmadeusPlugin[]): AddonBaseToolsWant {
  const declared = [...new Set(addons.flatMap((a) => addonExtendsEntryFor(a, base.id, plugins)?.uses?.tools ?? []))].sort()
  const enginePlugins = base.bundle ? [...base.bundle.enginePlugins].sort() : undefined
  return { baseId: base.id, sig: JSON.stringify([base.version, enginePlugins ?? null, declared]), enginePlugins, declared }
}

/** 这个插件登记的命令 / 视图的 id(去重、排序);没有字符串 id 的坏条目跳过(没名字可记,也不该拦下体检)。 */
function idsOf(list: readonly { pluginId: string; item: unknown }[], pluginId: string): string[] {
  const out = new Set<string>()
  for (const x of list) {
    if (x?.pluginId !== pluginId) continue
    const id = (x.item as { id?: unknown } | null | undefined)?.id
    if (isStr(id) && id) out.add(id)
  }
  return [...out].sort()
}

/** 主窗,体检核对前:装着拓展的原插件(在跑、这一版落定了、不是开发副本)把此刻的拓展面并进按版本的快照(只增不减,变了才写)。
 *  只主窗写(surface.ts 文件头:唯一的写者,不会跨窗口互相盖掉、来回淘汰)。 */
function noteSurfaces(snap: ReturnType<AddonStoreHost['snapshot']>, settledBases: readonly string[], seen: SeenEvents | null): void {
  const loggedUnknown = seenCache === null // 体检的证据(见过的活动名)这一刻读不出来:这一次的 logged 不全
  for (const base of snap.plugins) {
    if (base.extends?.length || base.dev || !base.version || !settledBases.includes(base.id)) continue
    if (!addonsOf(base.id, snap.plugins).length) continue
    const declared = declaredNames(base)
    const obs = {
      baseId: base.id,
      packageId: base.packageId ?? base.id,
      version: base.version,
      commands: idsOf(snap.commands, base.id),
      views: idsOf(snap.views, base.id),
      events: [...new Set(declared)].sort(),
      logged: loggedThisVersion(base, seen).filter((n) => !declared.includes(n)).sort(),
      loggedUnknown,
      ...(addonPointsEnabled() && {
        points: base.extensionPoints,
        pointsUnreadable: !!base.manifestUnreadable || !!base.extensionPointProblems?.length,
        runtimePoints: runtimePoints(base.id),
      }),
      ...engineSurfaceOf(base, snap.plugins),
    }
    const sig = JSON.stringify(obs)
    const transition = surfaceVersion.get(base.id) !== base.version
    if (!transition && surfaceSig.get(base.id) === sig) continue
    const r = noteAddonSurface(obs, { transition })
    if (r === 'wrote' || r === 'same') { surfaceVersion.set(base.id, base.version); surfaceSig.set(base.id, sig) }
    else surfaceSig.delete(base.id) // 读不出来 / 写不进去:下次体检再试(读不出来的那份不覆盖,只报一次)
  }
}

/** 第 5 期第 6 步:原插件这一版的引擎工具名(引擎答了、全的才给)和技能名(包清单里的 skills/,读得出来才给)。
 *  开关关着:都不给(快照和今天一样)。 */
function engineSurfaceOf(base: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): { tools?: string[]; skills?: string[] } {
  if (!addonBaseToolsOn()) return {}
  const got = addonBaseToolsFor(base.id, baseToolWant(base, addonsOf(base.id, plugins), plugins).sig)
  return {
    ...(got?.read.kind === 'ok' ? { tools: got.read.tools } : {}),
    ...(base.bundle ? { skills: [...base.bundle.skills].sort() } : {}),
  }
}

function requiredSnapshot(a: AmadeusPlugin, base: AmadeusPlugin, state: AddonState) {
  if (!a.deep || !ADDON_RUNNING_STATES.has(state) || !deepCheck(a, base).confirmed) return {}
  const hooks = addonHooks.byAddon(a.id).filter(h => !h.optional).map(h => ({
    base: base.packageId ?? base.id, kind: h.kind, target: h.target.name, optional: false,
    ...(h.label && { stableId: h.label }), ...(h.target.selector && { selector: h.target.selector }),
  }))
  if (!hooks.length) return {}
  const requiredHooks = requiredHookBaseline({ digest: a.addonDigest, count: hooks.length, hooks })
  return { requiredHooks: requiredHooks ?? undefined }
}

function usedPoints(a: AmadeusPlugin, base: AmadeusPlugin, key: string) {
  const old = priorPoints(key, base.id, a.version, a.addonDigest)
  if (!base.extensionPoints || base.extensionPoints.length > ADDON_SURFACE_NAME_CAP) return old
  const used = new Map(old?.map(p => [p.name, p]))
  for (const h of addonHooks.byAddon(a.id, 'point')) {
    if (h.baseId !== base.id) continue
    const declared = base.extensionPoints.find(p => p.name === h.target.name)
    if (!declared || declared.kind !== h.target.pointKind || used.has(declared.name) || used.size >= ADDON_SURFACE_NAME_CAP) continue
    const { name } = declared
    used.set(name, declared.kind === 'data' ? { name, kind: 'data', version: declared.version } : { name, kind: declared.kind })
  }
  return used.size ? [...used.values()] : undefined
}

/** 主窗,体检之后:在跑的拓展记下「上次体检时原插件是哪一版、当时的整体状态」(拓展和原插件都落定、原插件不是开发副本;
 *  结果变了才写)。拓展自己也要落定:async setup 还在等时记下「照常」,随后失败就没机会改了。
 *  只记在跑(含挂接没对上、整个拓展暂停的「没对上」)的状态:熔断立了记录、还没真拆掉的那一瞬(体检微任务排在拆卸前面),
 *  整体状态已是「出错被停」—— 这时不写,留着上一次真在跑时的那份(surface.ts 文件头)。
 *  开发副本的拓展遮住同一身份的安装版时不写,免得盖掉安装版那份;没遮住的(本机做的拓展,第 1 期唯一读得到原插件 JSON 的那类)
 *  照写 —— 第 2 期第 2 步起它也要进汇总信(以前一律不写)。
 *  第 2 期第 2 步:原插件版本和上次记下的不同(换了版)、这次启动的汇总信还没发 → 覆盖之前先把「从哪版到哪版」记进 upgrades,
 *  记不进去就不覆盖(上一份留着,下次体检再试:第 1 步留下的「写完之后旧的那份就没了」)。 */
function noteCheckups(snap: ReturnType<AddonStoreHost['snapshot']>, settledBases: readonly string[]): void {
  for (const a of snap.plugins) {
    if (retiringCheckups.has(a.setup)) continue
    if (!a.extends?.length || (a.dev && a.shadowsInstalled)) continue
    // 适配拓展(第 2 期第 5 步):两边各记各的(key 是 <拓展>~<原插件>),换版也按那一边记 —— 闪卡升级只记闪卡那一边
    const sampleBase = sampleBaseOf(a, snap.plugins)
    for (const base of basesOfAddon(a, snap.plugins)) {
      if (base.dev || !base.version || !settledBases.includes(base.id)) continue
      if (addonPointsEnabled() && (a.manifestUnreadable || base.manifestUnreadable || base.extensionPointProblems?.length)) continue
      const pk = addonPairKey(a, base.id)
      if (!settledBases.includes(a.id)) {
        // 第 4 步:样例扣着的拓展起不来、不会落定 —— 正在核对的、这次运行跑出「没过」的,也把换版记进这一轮(汇总信要说它);
        // 不写上次体检(扣着不算在跑,记录留在上一次真在跑时的那份:退回那一版时不触发、自动恢复)。
        // 上次启动就核出结论的不再记:那一轮的信已经说过,重启不再发。正在核对的只算轮得到它跑的(用户关着 / 前置不齐的
        // 永远跑不了,记进来每次启动都会说一遍「还在核对」,Codex 12-09)
        const held = addonHoldReason(a, snap.plugins)
        // 第 3 期 C5:已并入原版被停着的,同理 —— 信里还没说过的才记(说过 = 汇总信发成功时记下的 told,重启不再发);
        // 适配拓展只记并入的那一边(停是整体的,信里在那个原插件下面说一次)
        const last = addonLastCheckup(pk)
        // 用户自己关着的不记(Codex 12-12):汇总信不写关着的,told 永远记不上,每次启动都会为同一次换版再发一封
        const mergedHere = held === 'merged' && host!.wanted(a) && addonMergedInto(a, snap.plugins)?.id === base.id && !addonAbsorbedSettledBefore(a, base, last.kind === 'ok' ? last.value.at : undefined)
        if (held === 'confirm' && host!.wanted(a) && last.kind === 'ok' && last.value.base === base.id && last.value.baseVersion !== base.version) {
          if ((summaryPhase === 'done' && !hasUpgradeItem(pk)) || noteUpgrade(pk, base.id, last.value.baseVersion, base.version)) {
            noteAddonCheckup(pk, { base: base.id, baseVersion: base.version, addonVersion: a.version, state: 'confirm' })
            checkedSig.delete(pk)
          }
        }
        if (((held === 'sample-checking' && sampleRunnable(a, snap)) || (held === 'sample-failed' && !!sampleBase && addonSampleFailedHere(a, sampleBase)) || mergedHere) && (summaryPhase !== 'done' || hasUpgradeItem(pk))) {
          const prev = addonLastCheckup(pk)
          if (prev.kind === 'ok' && prev.value.base === base.id && prev.value.baseVersion !== base.version) noteUpgrade(pk, base.id, prev.value.baseVersion, base.version)
        }
        continue
      }
      const { state } = isAdapterAddon(a) ? addonStatus(a, base.id) : addonStatus(a)
      if (!ADDON_RUNNING_STATES.has(state) && state !== 'mismatch') continue
      const next = { base: base.id, baseVersion: base.version, addonVersion: a.version, state,
        ...requiredSnapshot(a, base, state),
        ...(addonPointsEnabled() && a.addonDigest !== null && { points: usedPoints(a, base, pk), pointDigest: a.addonDigest }),
      }
      const sig = JSON.stringify(next)
      if (checkedSig.get(pk) === sig) continue
      // 汇总还能发,或上次没发出去、这个拓展还有待写的(再换版要把 to 跟上,不然下次启动那条成了过期的被丢掉)
      if (summaryPhase !== 'done' || hasUpgradeItem(pk)) {
        const prev = addonLastCheckup(pk)
        // 这一对的样例结论是上次启动就有的(没过 → 用户这次才点「仍然启用」):那一轮的换版在上次启动的信里说过了,只补上次体检;
        // 还有没写进信的那条(上次没发出去)照样把 to 跟上,不然它成了过期的被丢掉(Codex 12-09)
        // 已并入原版同理(第 3 期 C5):上次启动判出「已并入」、信说过了,这次用户「仍然启用」/ 本机改过了它才跑起来(扣着时没写体检),
        // 只补上次体检,别为同一次换版再发一封(独立评审 12-11)
        if (prev.kind === 'ok' && prev.value.base === base.id && prev.value.baseVersion !== base.version && (!sampleBase || !addonSampleSettledBefore(a, sampleBase) || hasUpgradeItem(pk))
          && (!addonAbsorbedSettledBefore(a, base, prev.value.at) || hasUpgradeItem(pk))
          && !noteUpgrade(pk, base.id, prev.value.baseVersion, base.version)) continue
      }
      const { result } = noteAddonCheckup(pk, next)
      if (result === 'wrote' || result === 'same') checkedSig.set(pk, sig)
    }
  }
}

/** 第 1 期那封从什么时候开始让位给汇总(`原插件@版本` → 时刻)。 */
const deferSince = new Map<string, number>()

/** `key` = 拓展的运行身份(适配拓展是 `<拓展>~<原插件>`,addonPairKey)。 */
const hasUpgradeItem = (key: string): boolean => { const u = readUpgrades(); return !!u && hasOwn(u.items, key) }

/** 这个拓展在跑、上次体检记下的原插件版本和此刻不同、体检会把这次换版记进 upgrades(noteCheckups 的条件,不看落定):
 *  落定了还没记成(写不进去)、或还没落定,这一轮都还没完。 */
function upgradePending(a: AmadeusPlugin, snap: ReturnType<AddonStoreHost['snapshot']>, onlyBase?: string): boolean {
  if (!a.extends?.length || (a.dev && a.shadowsInstalled)) return false
  // 第 4 步:正在核对样例的(扣着、没在跑)这一轮也没完:跑完了才知道是起来照常还是没过
  const checking = !snap.activeIds.includes(a.id) && !!sampleRunnable(a, snap)
  if (!snap.activeIds.includes(a.id) && !checking) return false
  const sampleBase = sampleBaseOf(a, snap.plugins)
  // 适配拓展两边各看各的(只问一边时只看那一边)
  return basesOfAddon(a, snap.plugins).some((base) => {
    if (onlyBase && base.id !== onlyBase) return false
    const pk = addonPairKey(a, base.id)
    if (base.dev || !base.version || (!!sampleBase && addonSampleSettledBefore(a, sampleBase) && !hasUpgradeItem(pk))) return false
    const prev = addonLastCheckup(pk)
    if (prev.kind !== 'ok' || prev.value.base !== base.id || prev.value.baseVersion === base.version) return false
    if (addonAbsorbedSettledBefore(a, base, prev.value.at) && !hasUpgradeItem(pk)) return false // 已并入那一轮上次启动说过了(第 3 期 C5)
    if (checking) return true
    if (!host!.settled(a.id) || !host!.settled(base.id)) return true
    const { state } = isAdapterAddon(a) ? addonStatus(a, base.id) : addonStatus(a)
    return ADDON_RUNNING_STATES.has(state) || state === 'mismatch'
  })
}

/** scope 里只有换版项是八元组，其他行是信里的结论。核销部分换版项后，同一封信重算时也会少掉这些行。
 *  同一轮再换版只更新 to，保留原来的键，直到这一轮结束。 */
function pruneSummaryLetters(u: Upgrades): void {
  if (!u.letters) return
  u.letters = u.letters.filter((letter) => {
    let pending = false
    const parts = letter.scope.split('\n').filter((line) => {
      const part = parseJson(line)
      if (!Array.isArray(part) || part.length !== 8) return true
      const [key, , base, from, , at] = part
      const item = hasOwn(u.items, key) ? u.items[key] : undefined
      if (!item || item.base !== base || item.from !== from || item.at !== at) return false
      pending = true
      return true
    })
    // 旧签名没记下实际写的是哪个起始版本。先完整匹配一次，不能靠删行去猜。
    if (letter.sender !== undefined) letter.scope = parts.join('\n')
    return pending
  })
  if (!u.letters.length) delete u.letters
}

/** 这一轮还没写进汇总信的换版里记一条(拓展 → 原插件从哪版到哪版;同一个拓展再换版保留最早的 from,换回 from 就删掉)。
 *  只主窗写;读不出来的原文先另存(updateJson)。记成了 / 本来就是这样 → true;另存不了 / 写不进去 → false。 */
function noteUpgrade(addonId: string, base: string, from: string, to: string): boolean { // addonId = 记录 key(适配拓展 <拓展>~<原插件>)
  return updateJson<Upgrades>(ADDON_UPGRADES_KEY, parseUpgrades, emptyUpgrades, (u) => {
    const cur = hasOwn(u.items, addonId) ? u.items[addonId] : undefined
    const origin = cur && cur.base === base ? cur.from : from
    if (origin === to) {
      if (!cur) return false
      delete u.items[addonId]
      pruneSummaryLetters(u)
      return
    }
    if (cur && cur.base === base && cur.from === origin && cur.to === to) return false
    u.items[addonId] = { base, from: origin, to, at: cur?.at ?? Date.now() }
    if (cur && cur.base !== base) pruneSummaryLetters(u)
  })
}

/** 一个原插件上拓展此刻的核对结论(第 1 期那封信和汇总发成功后记「发过」共用):
 *  按挂接没对上的(必需 > 可有可无,同 state.ts 的 splitMismatches)和数据格式变了(dataCheck.ts)各一条。 */
function checkupResult(base: AmadeusPlugin, byAddon: Map<string, AddonHookRecord[]>, snap: ReturnType<AddonStoreHost['snapshot']>): { items: string[]; result: string } {
  const locale = currentLocale()
  const items: string[] = []
  const keys: string[] = []
  // 挂在它上面的(这一次核对的那几条)∪ 在跑的拓展(读数据的那一条第一次读才登记,可能还不在表里)
  const ids = [...byAddon.keys()]
  // ∪ 样例没过被扣着的(第 4 步:没在跑、没有挂接;用户自己关着的不算)
  const sampleFailed = (a: AmadeusPlugin): boolean => !!a.samples && !snap.activeIds.includes(a.id) && host!.wanted(a) && addonHoldReason(a, snap.plugins) === 'sample-failed'
  for (const a of addonsOf(base.id, snap.plugins)) if ((snap.activeIds.includes(a.id) || sampleFailed(a)) && !ids.includes(a.id)) ids.push(a.id)
  for (const addonId of ids) {
    const addon = snap.plugins.find((p) => p.id === addonId)
    const name = addon ? pluginDisplayName(addon, locale) : addonId
    const m = splitMismatches(byAddon.get(addonId) ?? [])
    const dataChanged = !!addon && snap.activeIds.includes(addonId) && addonDataPaused(addonPairKey(addon, base.id), { id: base.id, version: base.version }).paused
    const state = m.required.length ? 'mismatch' : dataChanged ? 'data-changed' : m.optional.length ? 'partial' : addon && sampleFailed(addon) ? 'sample-failed' : null
    if (state === 'mismatch') items.push(translate('settings.amadeusPlugins.addons.notice.itemMismatch', { name }))
    else if (state === 'data-changed') items.push(translate('settings.amadeusPlugins.addons.notice.itemDataChanged', { name }))
    else if (state === 'partial') items.push(translate('settings.amadeusPlugins.addons.notice.itemPartial', { name }))
    else if (state === 'sample-failed') items.push(translate('settings.amadeusPlugins.addons.notice.itemSampleFailed', { name }))
    if (state) keys.push(`${addonId}:${state}`)
  }
  return { items, result: keys.sort().join(',') }
}

/** 第 1 期那封按原插件的信这一刻先不发(见文件头):数据核对的探测在路上;或者汇总信还能发、这个原插件在换版这一轮里。 */
function deferToSummary(base: AmadeusPlugin, snap: ReturnType<AddonStoreHost['snapshot']>): boolean {
  const addons = addonsOf(base.id, snap.plugins)
  if (addons.some((a) => probing.has(addonPairKey(a, base.id)) || addonAbsorbsInFlight(addonPairKey(a, base.id)))) return true
  if (summaryPhase === 'done') return false
  // 汇总信在发、过了期限还没回(F2 返修第二轮):不补发它。它说到的原插件这一版(G-ui ⑭a)接着让位 —— 回包晚到时收件箱里已经有它,
  // 再放这一封就是两封说同一件事;回包到了算说过,失败了按退避补发汇总(重新合成)。代价:回包一直不回时这一次运行两封都不出,
  // 待发留着、下次启动再发。它没说到的照旧放开,不按上限等(上限可能比期限长得多)
  if (summaryPhase === 'sending' && summarySlow) return summaryCovers.has(`${base.id}@${base.version}`)
  // 汇总信在发 / 发失败等补发:换版这一轮的原插件一直让位,不按上限放行 —— 不然补发那一下(或等补发时)它先发出去,同一件事说两遍(12-11)。
  // 代价:汇总信的请求挂住不回时第 1 期那封也压着(待发留着,下次启动照发)。待发读不出来 = 不知道:照下面原来的判法
  if (summaryPhase !== 'open') {
    const pending = readUpgrades()
    if (pending && Object.values(pending.items).some((x) => x.base === base.id && x.to === base.version)) return true
  }
  // 让位最多 summaryCap()(有拓展的 async setup 一直不回、upgrades 一直写不进去,第 1 期那封也不能一直压着;
  // 这一轮有样例要等时和汇总信一起放长,不然它先发、汇总后到,同一件事说两遍)
  const key = `${base.id}@${base.version}`
  const since = deferSince.get(key) ?? Date.now()
  if (!deferSince.has(key)) deferSince.set(key, since)
  if (Date.now() - since >= summaryCap()) return false
  if (addons.some((a) => !!sampleRunnable(a, snap))) return true // 上面还有拓展在核对样例
  const u = readUpgrades()
  if (u && Object.values(u.items).some((x) => x.base === base.id && x.to === base.version)) return true
  // 还有上次体检记下的原插件版本和此刻不同的拓展(还没落定,或落定了 upgrades 没写成):这一轮还没完,完了会记进 upgrades
  // (适配拓展只看挂在这个原插件上的那一边)
  return addons.some((a) => upgradePending(a, snap, base.id))
}

/** 记下「这个原插件这一版、这个结果发过了」(第 1 期那封信、汇总信发成功后都走这里)。 */
function markNotified(base: AmadeusPlugin, result: string): void {
  if (!result) return
  inboxTried.add(`${base.id}@${base.version}|${result}`)
  failedLetters.delete(`${base.id}@${base.version}|${result}`) // 等补发的同一封已经说过了(汇总信说的):到点别删掉这个记号再发一遍
  const saved = updateJson<Notified>(NOTIFIED_KEY, parseNotified, () => ({}), (n) => {
    const cur = n[base.id]?.version === base.version ? n[base.id] : { version: base.version, sent: [] }
    if (cur.sent.includes(result) && n[base.id] === cur) return false
    if (!cur.sent.includes(result)) cur.sent = [...cur.sent, result].slice(-20)
    n[base.id] = cur
  })
  if (saved) removeRaw(`${CHECKUP_LETTER_PREFIX}${base.id}@${base.version}|${result}`)
}

/** 主窗:这个原插件上有拓展没对上 / 数据格式变了 → 收件箱一封信。同一原插件版本、同一结果只发一次;发成功了才记下。
 *  「没对上 / 少一处」按这一次核对的挂接判(state.ts 的 splitMismatches,和整体状态推「没对上 / 少一处」是同一个函数),
 *  文案和触发条件同第 1 期 —— 不让「已停住」之类的整体状态盖过去(熔断后到真拆掉之间那一瞬也照发)。
 *  第 2 期第 2 步:换版这一轮让位给汇总信、探测在路上先不发(deferToSummary);结论里多一种「数据格式变了」。 */
function notifyCheckup(base: AmadeusPlugin, byAddon: Map<string, AddonHookRecord[]>, snap: ReturnType<AddonStoreHost['snapshot']>): void {
  if (deferToSummary(base, snap)) return
  const { items, result } = checkupResult(base, byAddon, snap)
  if (!items.length) return
  const tag = `${base.id}@${base.version}|`
  const tried = `${tag}${result}`
  if (inboxTried.has(tried)) return
  // 这一版说过的每一条(第 1 期那封、汇总信)都已经说过 → 不再发(比如用户对其中一个点了「仍然启用」,剩下的那几条不是新结论)
  const said = new Set<string>()
  for (const t of inboxTried) if (t.startsWith(tag)) for (const k of t.slice(tag.length).split(',')) said.add(k)
  const mark = readNotifiedLenient()[base.id]
  if (mark?.version === base.version) for (const r of mark.sent) for (const k of r.split(',')) said.add(k)
  if (result.split(',').every((k) => said.has(k))) return
  inboxTried.add(tried)
  // 逐插件信按原插件、版本和排序后的拓展结论认领一轮。先落盘再发，读写失败也走原退避。
  const slot = CHECKUP_LETTER_PREFIX + tried
  const pending = getRaw(slot)
  const key = pending ?? `addon.checkup.${nanoid()}`
  if (pending === undefined || !/^addon\.checkup\.[A-Za-z0-9_-]{21}$/.test(key) || (pending === null && !setRaw(slot, key))) {
    inboxFailed(tried)
    return
  }
  const locale = currentLocale()
  const baseName = pluginDisplayName(base, locale)
  const list = items.join(translate('common.listSep'))
  void sendInbox(base.id,
    translate('pluginhost.addonCheckup.title', { base: baseName }),
    translate('pluginhost.addonCheckup.body', { base: baseName, version: base.version, list }), key)
    .then((ok) => { if (ok) { inboxSent(); markNotified(base, result) } else inboxFailed(tried) }, () => inboxFailed(tried))
}

// ── 补发(12-11 走查:启动那一下引擎还没起来,信发失败后这次运行不再试、下次启动又一样,汇总信永远不来) ─────────────

let inboxTimeoutMs = ADDON_INBOX_TIMEOUT_MS

/** 发一封收件箱信,回的就是原请求的结果(成功 = true;失败 / 抛错 = false),不和计时赛跑。
 *  带期限(R3 P1-6):请求连上了、回包一直读不完时,过了期限只调 `onSlow`(汇总信用它放开第 1 期那封的排队)—— 不算这一次失败、不补发:
 *  旧引擎忽略幂等键，原请求最后失败了才由调用方进补发。 */
function sendInbox(sender: string | null, title: string, body: string, idempotencyKey: string, onSlow?: () => void): Promise<boolean> {
  let sent: Promise<boolean>
  try { sent = host ? host.inbox(sender, title, body, idempotencyKey) : Promise.resolve(false) } catch { sent = Promise.resolve(false) }
  const timer = setTimeout(() => {
    console.warn(`[amadeus] add-on inbox letter got no answer within ${inboxTimeoutMs / 1000} s; still waiting for it (not sent again)`)
    onSlow?.()
  }, inboxTimeoutMs)
  return Promise.resolve(sent).then((ok) => ok === true, () => false).finally(() => clearTimeout(timer))
}

/** 发失败、等补发的第 1 期那封(inboxTried 里的记号;到点时删掉记号再核一遍,核出来的是那一刻的结论)。 */
const failedLetters = new Set<string>()
let inboxRetryMs = ADDON_INBOX_RETRY_MS
/** 连着失败了几次(退避按它翻倍;发成功一封就归零)。 */
let retryFails = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null
let readyOff: (() => void) | null = null

/** 一封信发失败(汇总信 / 第 1 期那封):排一次补发,已经排着就不动;第一次失败时顺手订阅引擎就绪边沿(连上那一刻不等退避)。 */
function inboxFailed(letter?: string): void {
  if (letter) failedLetters.add(letter)
  if (!readyOff) {
    const off = readTangu()?.subscribeReady?.(() => { if (retryTimer) retryInbox() })
    if (off) { readyOff = off; offs.push(off) }
  }
  if (retryTimer) return
  retryFails += 1
  retryTimer = setTimeout(retryInbox, Math.min(inboxRetryMs * 2 ** (retryFails - 1), ADDON_INBOX_RETRY_MAX_MS))
}

function inboxSent(): void {
  retryFails = 0
}

/** 到点(或引擎连上了):等补发的第 1 期那封删掉记号、再核一遍;汇总信照此刻的状态重新合成再发(用户这期间可能已经点了适配)。 */
function retryInbox(): void {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  for (const t of failedLetters) inboxTried.delete(t)
  failedLetters.clear()
  retryAddonPreswapLetters()
  if (summaryPhase === 'retry') {
    // 待发读不出来 = 不知道:不当成没有(不发、不清),接着等下一次
    if (!readUpgrades()) inboxFailed()
    else {
      summaryPhase = 'open'
      try { sendSummary() } catch (e) { console.warn('[amadeus] add-on summary skipped', e) }
    }
  }
  scheduleCheckup()
}

// ── 数据核对的探测(第 2 期第 2 步,dataCheck.ts) ────────────────────────────────────

/** 正在读原插件 JSON 做核对的拓展。 */
const probing = new Set<string>()
/** 这次运行里已经探过的(拓展 → `原插件@版本`):探出「不知道」(文件没有、读不了、太大、比不了)时不会改记录,
 *  不记这一笔下一次体检就又去读,体检、汇总的计时就一直停不下来(Codex 评审 12-08)。换了版、数据核对的记录被别的窗口改了才再探。 */
const probedAt = new Map<string, string>()

/** 主窗:在跑的拓展有数据基线、原插件此刻的版本不是放行过的那一版、还没判过 → 读一遍原插件磁盘上那份 JSON 比一比
 *  (和 data.read 同一条「磁盘快照」路:不触发同步、不走原插件的读取路径;封存的原插件、不是本机做的拓展不读 = 不知道)。
 *  判过了在等用户的:看用户点没点「仍然启用」(不用读 JSON)。结果落进基线那份,别的窗口经 storage 事件跟上。 */
function probeData(snap: ReturnType<AddonStoreHost['snapshot']>, settledBases: readonly string[]): void {
  for (const a of snap.plugins) {
    if (!a.extends?.length || !snap.activeIds.includes(a.id)) continue
    // 适配拓展:两边各探各的(记录 key <拓展>~<原插件>;读哪一边的数据由那一边的闸判)
    for (const base of basesOfAddon(a, snap.plugins)) {
      const pk = addonPairKey(a, base.id)
      if (probing.has(pk) || !base.version || !settledBases.includes(base.id)) continue
      if (probedAt.has(pk) && probedAt.get(pk) !== `${base.id}@${base.version}`) probedAt.delete(pk) // 换了版:再换回来时重新探
      const rec = addonDataBaseline(pk)
      if (rec.kind !== 'ok' || rec.value.base !== base.id || rec.value.allowed === base.version) continue
      const at = { id: base.id, version: base.version }
      const fieldsAt = (v: string) => addonDataFieldsAt(pk, v)
      if (rec.value.pending?.to === base.version) { judgeAddonData({ addonId: pk, base: at, fieldsAt, write: true }); continue }
      if (probedAt.get(pk) === `${base.id}@${base.version}`) continue
      if (choicesPending(a)) continue // 用户的读数据选择还没读到:这一轮不探(读到后体检再探)
      if (baseSealed(base) || !addonBaseDataAllowed(a, snap.plugins, addonExtendsEntryFor(a, base.id, snap.plugins)?.id ?? base.packageId ?? base.id)) continue
      const bridge = dataFor(amadeus)?.peekPluginData
      if (!bridge) continue
      probedAt.set(pk, `${base.id}@${base.version}`)
      probing.add(pk)
      void readLocalPluginData(base.id, () => bridge.call(amadeus, base.id, a.id)) // 代哪个拓展读:主进程的闸按它判(C3)
        .then((raw) => {
          const now = host?.snapshot().plugins.find((p) => p.id === base.id)
          if (raw == null || now?.version !== base.version) return // 没存过 = 不知道;读的当中又换了版:下一轮再比
          judgeAddonData({ addonId: pk, base: at, json: JSON.parse(raw), fieldsAt, write: true })
        })
        .catch(() => { /* 读不了 / 解析不了 = 不知道 */ })
        .finally(() => { probing.delete(pk); scheduleCheckup() })
    }
  }
}

// ── 已并入原版(第 3 期 C5,absorbs.ts) ───────────────────────────────────────────────

/** 主窗:每个拓展 × 它叠着的每个原插件,这次运行里还没判过(或插件表重载换了对象)→ 问主进程一次。挡下的不问(本来就不跑)。
 *  判出来变了:设置页重画、对齐(停 / 放开);问完:再体检一次(汇总信、第 1 期那封在等它)。 */
function probeAbsorbs(snap: ReturnType<AddonStoreHost['snapshot']>): void {
  for (const a of snap.plugins) {
    if (!a.extends?.length || a.blocked) continue
    const bases = basesOfAddon(a, snap.plugins)
    // 同一版的代码换了(普通的同版本重装 / 换上换回):旧结论立刻失效、放开,下面按此刻的文件重新问(C5 复核 P1-3 余下)
    if (noteAddonLoad(a, bases.map((b) => addonPairKey(a, b.id)))) { bumpViews(); reconcileSoon() }
    for (const base of bases) {
      probeAddonAbsorbs(a, base, {
        now: () => { const ps = host?.snapshot().plugins ?? []; return { a: ps.find((p) => p.id === a.id), base: ps.find((p) => p.id === base.id) } },
        changed: () => { bumpViews(); host?.reconcile() },
        done: () => scheduleCheckup(),
      })
    }
  }
}

// ── 汇总信(第 2 期第 2 步,见文件头) ──────────────────────────────────────────────

/** 这次启动的那封汇总信:open 还能发 / sending 在发 / retry 发失败、等补发(待写的留着,退出了就下次启动再发)/ done 发过了。 */
let summaryPhase: 'open' | 'sending' | 'retry' | 'done' = 'open'
/** 汇总信这一次请求过了期限还没回(sending 时才有意义):它没说到的原插件,第 1 期那封不再让位(deferToSummary)。 */
let summarySlow = false
/** 记进「发过」里的那一项:这一版的汇总说过这个拓展样例核对不了(`<拓展运行身份>:sample-stalled`,G-ui ⑭b)。 */
const STALLED_TOLD = 'sample-stalled'
/** 在发的那封汇总信说到的原插件这一版(`原插件@版本`;G-ui ⑭a):回包挂住过了期限,这几个的第 1 期那封照旧让位。 */
let summaryCovers = new Set<string>()
let summaryTimer: ReturnType<typeof setTimeout> | null = null
/** 这一轮第一次有待写的换版的时刻(等落定最多等 ADDON_SUMMARY_MAX_WAIT_MS)。 */
let summaryArmedAt = 0
let summarySettleMs = ADDON_SUMMARY_SETTLE_MS
/** 这一轮有过样例要等(第 4 步):一旦有,这一轮的上限就一直按 ADDON_SUMMARY_SAMPLE_WAIT_MS 算(样例跑完那一刻不缩回去,
 *  免得第 1 期那封抢在汇总之前发)。 */
let summaryWaitsForSamples = false
/** 汇总信、第 1 期那封让位、合成计时共用的上限。 */
const summaryCap = (): number => (summaryWaitsForSamples ? ADDON_SUMMARY_SAMPLE_WAIT_MS : ADDON_SUMMARY_MAX_WAIT_MS)

// ── 样例(第 2 期第 4 步,samples.ts) ─────────────────────────────────────────────────

/** 这个拓展此刻在「正在核对样例」、而且轮得到它跑(用户开着、没被挡下、前置齐了)→ 它叠着的原插件(适配拓展:两个合起来的那份);否则 null。 */
function sampleWanted(a: AmadeusPlugin, snap: ReturnType<AddonStoreHost['snapshot']>): AddonSampleBase | null {
  if (!a.samples || a.blocked || !host?.wanted(a) || host.unmet(a).length) return null
  if (addonHoldReason(a, snap.plugins) !== 'sample-checking') return null
  return sampleBaseOf(a, snap.plugins) ?? null
}
/** 同 sampleWanted,只是「核对不了」的(商店拓展、选择读了上限那么多次还读不出来)不算:汇总信不等它、信里算「没在跑」。 */
function sampleRunnable(a: AmadeusPlugin, snap: ReturnType<AddonStoreHost['snapshot']>): AddonSampleBase | null {
  return sampleStalled(a) ? null : sampleWanted(a, snap)
}

/** 商店拓展(market-<条目 id>)读原插件数据要看用户的选择(C3);那份还在读、或读不出来(R2 P1-5)= 现在判不了,
 *  别拿「没表态」去发样例 / 探数据(按「不给」跑出来的结果会被记下、一直套在这一对上)。读不出来的隔一阵再读(retryChoicesSoon)。 */
const choicesPending = (a: AmadeusPlugin): boolean => MARKET_ITEM_ID.test(a.id) && addonDataChoicesState().status !== 'ok'

/** 此刻读原插件数据的闸给不给(data.ts addonBaseDataAllowed;选择不知道时商店拓展 = 不给):单原插件一个布尔,适配拓展按原插件包名一张表。 */
function sampleGate(a: AmadeusPlugin, base: AddonSampleBase, plugins: readonly AmadeusPlugin[]): AddonSampleGrant {
  return base.parts
    ? Object.fromEntries(base.parts.map((x) => [x.packageId, addonBaseDataAllowed(a, plugins, x.packageId)]))
    : addonBaseDataAllowed(a, plugins, addonExtendsEntryFor(a, base.id, plugins)?.id)
}

/** 样例沙箱该照哪一档读原插件的数据(同 startSamples 发出去的那份)。商店拓展的选择此刻不知道 = undefined
 *  (addonSampleView 那边就不拿存着的结果比这一档)。 */
function sampleGrant(a: AmadeusPlugin, base: AddonSampleBase, plugins: readonly AmadeusPlugin[]): AddonSampleGrant | undefined {
  return choicesPending(a) ? undefined : sampleGate(a, base, plugins)
}

/** 选择一直读不出来时,读了这么多次就算「核对不了」(F2 返修第二轮):不跑(不拿「不给」凑一次 —— 那个结果会放行、推进上次体检,
 *  读到选择后也不再重跑)、照旧扣着,设置页写「核对不了」,汇总信不等它、算「没在跑」;之后放慢接着读(封顶 ADDON_INBOX_RETRY_MAX_MS),
 *  读得出来(或主进程广播)就接着核对。不设这个上限的话,授权文件坏了的那台上带样例的商店拓展会一直「正在核对样例」,汇总信每次等满上限。 */
export const ADDON_CHOICES_RETRY_LIMIT = 4
/** 选择读不出来时隔多久再读一次(之后翻倍,封顶 ADDON_INBOX_RETRY_MAX_MS;读到了归零)。 */
export const ADDON_CHOICES_RETRY_MS = 5_000
let choicesRetryMs = ADDON_CHOICES_RETRY_MS
let choicesRetryFails = 0
let choicesRetryTimer: ReturnType<typeof setTimeout> | null = null
/** 有商店拓展的样例在等这台设备的读数据选择、那份读不出来(主进程回 ok:false / 抛错)→ 隔一阵再读一次;读到后体检接上(R2 P1-5)。
 *  读满上限以后照样读,只是越隔越久(封顶 ADDON_INBOX_RETRY_MAX_MS):读得出来就接着核对,不靠重启。 */
function retryChoicesSoon(): void {
  if (choicesRetryTimer || addonDataChoicesState().status !== 'unknown') return
  const ms = Math.min(choicesRetryMs * 2 ** Math.min(choicesRetryFails, 30), ADDON_INBOX_RETRY_MAX_MS)
  choicesRetryTimer = setTimeout(() => {
    void loadAddonDataChoices().then(() => {
      choicesRetryTimer = null
      if (addonDataChoicesState().status === 'ok') choicesRetryFails = 0
      else choicesRetryFails += 1
      scheduleCheckup()
    })
  }, ms)
}

/** 选择读了上限那么多次还是读不出来(这个拓展是商店拓展):核对不了。 */
const sampleStalled = (a: AmadeusPlugin): boolean =>
  MARKET_ITEM_ID.test(a.id) && addonDataChoicesState().status === 'unknown' && choicesRetryFails >= ADDON_CHOICES_RETRY_LIMIT

/** 这一轮还有样例没跑完(在跑的,或该跑还没发起的)。 */
function samplesPending(snap: ReturnType<AddonStoreHost['snapshot']>): boolean {
  return addonSamplesInFlight() > 0 || snap.plugins.some((a) => !!sampleRunnable(a, snap))
}

/** 主窗:发起该跑的样例(同一对正在跑的不再发)。跑完:设置页重画、对齐(放开或接着扣着)、再体检一次(汇总信接着走)。 */
function startSamples(snap: ReturnType<AddonStoreHost['snapshot']>): void {
  for (const a of snap.plugins) {
    const base = sampleWanted(a, snap)
    if (!base) continue
    // 带上这个拓展在这一份里读原插件数据的真实结论:样例沙箱照它放行 / 拒绝(不按开发副本给「本机做的」)。
    // 适配拓展按原插件各给一项(两边各判各的,第 3 期安装卡上的两行勾选接在这里)
    const allowed = sampleGrant(a, base, snap.plugins)
    if (allowed === undefined) {
      // 商店拓展:用户的读数据选择还没读到 / 读不出来,这一轮不发(读到后体检再发;读不出来的隔一阵再读,R2 P1-5)。
      // 读满上限还读不出来 = 核对不了:照样不发(不拿「不给」凑一次,F2 返修第二轮),放慢接着读
      retryChoicesSoon()
      continue
    }
    startAddonSampleRun(a, base, () => { bumpViews(); host?.reconcile(); scheduleCheckup() }, allowed)
  }
}

/** 体检之后(主窗):有待写的换版就(重新)排一次合成;每次体检都把计时往后推,这一轮没有新动静了才写。 */
function maybeScheduleSummary(): void {
  if (summaryPhase !== 'open' || !host?.isMain()) return
  const u = readUpgrades()
  if (!u || !Object.keys(u.items).length) { summaryArmedAt = 0; return }
  if (!summaryArmedAt) summaryArmedAt = Date.now()
  armSummary(summarySettleMs)
}

/** (重新)排一次合成;不晚于「最多等多久」那一刻(一直有新动静也照这一刻写)。 */
function armSummary(delay: number): void {
  if (summaryTimer) clearTimeout(summaryTimer)
  const left = Math.max(0, summaryArmedAt + summaryCap() - Date.now())
  summaryTimer = setTimeout(() => { summaryTimer = null; try { sendSummary() } catch (e) { console.warn('[amadeus] add-on summary skipped', e) } }, Math.min(delay, left))
}

/** 合成并发出这一轮的汇总信(主窗)。这一轮没完(换了版的原插件、它上面在跑的拓展没落定,探测没回来,还有拓展的换版没记进 upgrades,
 *  待写的里原插件已经不在那一版了还没跟上)就等:下一次体检会再排,没有新动静也在「最多等多久」那一刻写(照此刻能写的写)。
 *  待写的里拓展已经卸了的丢掉;原插件这会儿不在清单里、或不在那一版的留着(不写进这封,也不丢)。
 *  发成功后只核销写进这封的那几条(原样没变的;发的当中又换了版的留给下一次),只把写信那一刻的核对结果记成「发过」。 */
function sendSummary(): void {
  if (summaryPhase !== 'open' || !host?.isMain()) return
  const snap = host.snapshot()
  const u = readUpgrades()
  if (!u) return
  const byBase = new Map<string, { base: AmadeusPlugin; froms: string[]; items: [string, PendingUpgrade][] }>()
  const scopeParts: string[] = []
  const gone: string[] = []
  let behind = false
  /** 样例核对不了、这一版的汇总已经说过它「没在跑」的(G-ui ⑭b):不为它再发同一封,这一条直接核销。 */
  const quiet: [string, PendingUpgrade][] = []
  /** 这一封里说它核对不了的(发成功后记下「说过」)。 */
  const stalledTold: [AmadeusPlugin, string][] = []
  const said = readNotifiedLenient()
  for (const [key, it] of Object.entries(u.items)) {
    // key = 拓展的运行身份;适配拓展是 <拓展>~<原插件>(两边各一条)
    const addon = snap.plugins.find((p) => p.id === addonIdOfPairKey(key))
    if (!addon) { gone.push(key); continue }
    const base = snap.plugins.find((p) => p.id === it.base)
    if (!base || base.version !== it.to) { behind = true; continue }
    // 选择一直读不出来、样例核对不了(G-ui ⑭b):上次体检不推进,每次启动都会再记一次这个换版 —— 这一版说过它「没在跑」就不再说
    const stalled = addonHoldReason(addon, snap.plugins) === 'sample-checking' && sampleStalled(addon)
    if (stalled && said[base.id]?.version === base.version && said[base.id].sent.includes(`${key}:${STALLED_TOLD}`)) { quiet.push([key, it]); continue }
    if (stalled) stalledTold.push([base, `${key}:${STALLED_TOLD}`])
    const g = byBase.get(base.id) ?? { base, froms: [], items: [] }
    g.froms.push(it.from)
    // 等到上限还在核对样例的(第 4 步):信里说它「还在核对」,这一条不核销,留给下次启动的那封说结论;
    // 轮不到它跑的(用户关着 / 前置不齐)照常核销,免得每次启动都发同一封(Codex 12-09)
    const checking = addonHoldReason(addon, snap.plugins) === 'sample-checking' && !!sampleRunnable(addon, snap)
    if (!checking) g.items.push([key, it])
    scopeParts.push(JSON.stringify([key, addon.version, it.base, it.from, it.to, it.at, checking, stalled]))
    byBase.set(base.id, g)
  }
  const waited = Date.now() - summaryArmedAt >= summaryCap()
  // 「已并入」还在问主进程(第 3 期 C5):判出来之前别写成「照常」,到了上限也接着等 —— 问的那一头最多等 ADDON_ABSORBS_TIMEOUT_MS
  // (超时按不知道记),回来时再体检一次、接着合成
  if (addonAbsorbsInFlight()) { if (!waited) armSummary(Math.max(0, summaryArmedAt + summaryCap() - Date.now())); return }
  const settled = !behind && !probing.size
    && [...byBase.values()].every(({ base }) => host!.settled(base.id)
      && addonsOf(base.id, snap.plugins).every((a) => !snap.activeIds.includes(a.id) || host!.settled(a.id)))
    && !snap.plugins.some((a) => upgradePending(a, snap)) // 别的原插件上还有没落定 / 没记成的换版:这一轮还没完
    && !samplesPending(snap) // 样例还没跑完(第 4 步)
    // 第 5 期第 6 步:换了版的原插件的引擎工具名还没问出结论(开关关着 = 不等);到上限还不知道就照「不知道」写(不说受影响)
    && !addonBaseToolsPending([...byBase.values()].filter(({ base }) => toolsDeclaredOn(base, snap.plugins)).map(({ base }) => baseToolWant(base, addonsOf(base.id, snap.plugins), snap.plugins)))
  if (!settled && !waited) { armSummary(Math.max(0, summaryArmedAt + summaryCap() - Date.now())); return }
  const locale = currentLocale()
  const groups: AddonSummaryBase[] = []
  const visibleFrom = new Map<string, string>()
  const covered: [string, PendingUpgrade][] = []
  /** 信里说了「已做进这一版」的那几对(拓展 × 并入的原插件):发成功后记 told(第 3 期 C5)。 */
  const told: [AmadeusPlugin, AmadeusPlugin][] = []
  const results: [AmadeusPlugin, string][] = []
  // 适配拓展(第 2 期第 5 步)不重复数:两个原插件这一轮都换了版时,只在先写的那一段里出现一次(按整体状态);
  // 只有一边换了版时就在那一段里,按挂在那一边的挂接说(闪卡升级只说它挂在闪卡上的那几条)
  const listed = new Set<string>()
  const upgradedBases = new Set(byBase.keys())
  for (const { base, froms, items } of byBase.values()) {
    const from = mostCommon(froms)
    groups.push({
      name: pluginDisplayName(base, locale), from, to: base.version,
      addons: addonsOf(base.id, snap.plugins).flatMap<AddonSummaryAddon>((a) => {
        const alreadyListed = listed.has(a.id)
        if (said[base.id]?.version === base.version && said[base.id].sent.includes(`${addonPairKey(a, base.id)}:${STALLED_TOLD}`)
          && addonHoldReason(a, snap.plugins) === 'sample-checking' && sampleStalled(a)) return []
        const both = isAdapterAddon(a) && basesOfAddon(a, snap.plugins).filter((b) => upgradedBases.has(b.id)).length > 1
        const st = isAdapterAddon(a) && !both ? addonStatus(a, base.id) : addonStatus(a)
        // 适配拓展的「已并入」只算在并入它的那个原插件下(Codex 12-12):那个原插件这一轮也换了版 → 留给那一段说;
        // 没换 → 在这一段里算「没在跑」(设置页那一行写着为什么),不说「已做进这一版」,也不替那个原插件记 told
        const into = st.state === 'merged' && st.absorbed?.kind === 'merged' ? st.absorbed.base : null
        if (into && into.id !== base.id && upgradedBases.has(into.id)) return []
        listed.add(a.id)
        if (into && into.id === base.id) told.push([a, into])
        const env = pointEnv(base, snap.plugins)
        const mismatches = [...st.mismatched.required, ...st.mismatched.optional]
        const removedPoints = !env.points || env.pointsUnreadable ? [] : [...new Set(mismatches.flatMap(h => {
          if (h.kind !== 'point' || h.baseId !== base.id || h.status !== 'mismatch') return []
          const old = env.priorPoint(h)
          return old && pointChange(old, env.points!.find(p => p.name === old.name)) === 'point-gone' ? [old.name] : []
        }))].sort()
        if (removedPoints.length) {
          scopeParts.push(JSON.stringify([base.id, a.id, 'removedPoints', removedPoints]))
          visibleFrom.set(base.id, from)
        }
        // One adapter counts once, but each upgraded base owns its own removal notices.
        if (alreadyListed) return removedPoints.length
          ? [{ name: '', state: st.state, notShown: 0, removedPoints, countedElsewhere: true }]
          : []
        const row: AddonSummaryAddon = {
          ...(st.state === 'confirm' && st.deep?.reason === 'unreviewed' && { deepUnreviewed: true }),
          removedPoints,
          name: pluginDisplayName(a, locale), state: st.state, notShown: ADDON_RUNNING_STATES.has(st.state) ? st.counts['not-shown'] ?? 0 : 0,
          ...(into && into.id !== base.id ? { mergedElsewhere: true } : {}),
          // 第 3 期 C5:这个原插件这一版说已含它、本机这份改过 → 照常跑,信里另说一句「原版这一版已经有类似的功能」
          ...(ADDON_RUNNING_STATES.has(st.state) && st.absorbed?.kind === 'similar' && st.absorbed.base.id === base.id ? { similar: true } : {}),
          // 样例核对不了(选择读不出来,F2 返修第二轮):算「没在跑」,不写「还在核对」
          ...(st.state === 'sample-checking' && st.sample?.kind === 'checking' && st.sample.stalled ? { sampleStalled: true } : {}),
          // 第 5 期第 6 步:声明用到的原插件工具这一版没了(只报,不停;不知道 / 没声明 / 开关关着 = 不写)
          ...toolsMissingOn(a, base, snap.plugins),
        }
        const bucket = addonSummaryBucket(row)
        if (bucket || row.notShown) visibleFrom.set(base.id, from)
        // 「用到的工具没了」只在这一类有字的拓展上说;进补发的签名(新结论不被旧回包核销,同一结论补发不另起一封)
        const toldTools = (bucket || st.state === 'not-shown') && row.toolsMissing?.length ? [[...row.toolsMissing].sort()] : []
        if (row.deepUnreviewed) scopeParts.push(JSON.stringify([base.id, a.id, 'deepUnreviewed']))
        if (bucket || row.notShown || row.similar || toldTools.length) scopeParts.push(JSON.stringify([base.id, a.id, a.version, bucket, row.notShown, !!row.similar, ...toldTools]))
        if (toldTools.length) visibleFrom.set(base.id, from)
        return [row]
      }),
    })
    covered.push(...items)
    // 写信这一刻的核对结论(发成功后记「发过」;发的当中才判出来的新结论不算在内,照第 1 期另发)
    const byAddon = new Map<string, AddonHookRecord[]>()
    for (const h of addonHooks.byBase(base.id)) byAddon.set(h.addonId, [...(byAddon.get(h.addonId) ?? []), h])
    results.push([base, checkupResult(base, byAddon, snap).result])
  }
  /** 核销:只删此刻还原样是写进信那一条的(拓展卸了的直接删)。 */
  const forget = (done: readonly [string, PendingUpgrade][], drop: readonly string[], sent?: string): void => {
    if (!done.length && !drop.length && !sent) return
    updateJson<Upgrades>(ADDON_UPGRADES_KEY, parseUpgrades, emptyUpgrades, (x) => {
      let n = 0
      // 核销后两份签名可能变得一样。把已确认的信排在前面，重启时优先取它的发件人和键。
      if (sent && x.letters) {
        const index = x.letters.findIndex((l) => l.idempotencyKey === sent)
        if (index > 0) { x.letters.unshift(...x.letters.splice(index, 1)); n++ }
      }
      for (const id of drop) if (hasOwn(x.items, id)) { delete x.items[id]; n++ }
      for (const [id, it] of done) {
        const cur = hasOwn(x.items, id) ? x.items[id] : undefined
        if (cur && cur.base === it.base && cur.from === it.from && cur.to === it.to && cur.at === it.at) { delete x.items[id]; n++ }
      }
      if (!n) return false
      pruneSummaryLetters(x)
    })
  }
  covered.push(...quiet)
  const letter = composeAddonSummary(groups)
  if (!letter) { // 一个拓展都没得说(都是用户关着的 / 只有卸了的 / 核对不了的说过了):不发,这一轮算完
    forget(covered, gone)
    summaryArmedAt = 0
    return
  }
  summaryPhase = 'sending'
  summarySlow = false
  summaryCovers = new Set([...byBase.values()].map(({ base }) => `${base.id}@${base.version}`))
  // 发不出去(引擎还没起来 / 断了):待写的留着,这一轮的原插件接着让位,按退避补发(重新合成);退出了就下次启动再发
  const failed = (): void => { summarySlow = false; summaryPhase = 'retry'; inboxFailed() }
  // 过了期限还没回:不补发这一封,只放开第 1 期那封的排队(deferToSummary),体检一次让它发
  const slow = (): void => { if (summaryPhase !== 'sending') return; summarySlow = true; scheduleCheckup() }
  // 按换版和要记为「说过」的结论分组。语言、遍历顺序不影响重试；新结论不能被原回包核销。
  for (const [addon, base] of told) scopeParts.push(JSON.stringify([addon.id, base.id, 'merged']))
  const legacyScope = [...scopeParts, ...results.map(([base, result]) => JSON.stringify([base.id, result]))].sort().join('\n')
  // 部分核销后 froms 可能变短。保留实际写进信的段落和版本，没写进信的原插件核销后不应改变结论。
  for (const [base, result] of results) {
    if (visibleFrom.has(base.id)) scopeParts.push(JSON.stringify([base.id, visibleFrom.get(base.id), base.version, result]))
  }
  const scope = scopeParts.sort().join('\n')
  const pending = u.letters?.find((l) => l.scope === (l.sender === undefined ? legacyScope : scope))
  // 收件箱按发件人隔离键。跨插件的信即使只剩一项待核销，补发仍用原来的发件人。
  const sender = pending?.sender !== undefined ? pending.sender : byBase.size === 1 ? [...byBase.keys()][0] : null
  const idempotencyKey = pending?.idempotencyKey ?? `addon.summary.${nanoid()}`
  if (pending?.sender === undefined) {
    u.letters ??= []
    if (pending) Object.assign(pending, { scope, sender })
    else u.letters.push({ scope, idempotencyKey, sender })
    if (!setRaw(ADDON_UPGRADES_KEY, JSON.stringify(u))) { failed(); return }
  }
  void sendInbox(sender, letter.title, letter.body, idempotencyKey, slow).then((ok) => {
    if (!ok) { failed(); return }
    summarySlow = false
    summaryPhase = 'done'
    inboxSent()
    forget(covered, gone, idempotencyKey)
    // 汇总里已经说过的,第 1 期那封按原插件的信不再单发同一个结果
    for (const [base, result] of results) markNotified(base, result)
    for (const [base, mark] of stalledTold) markNotified(base, mark)
    for (const [a, b] of told) markAddonAbsorbedTold(a, b)
    scheduleCheckup()
  }, failed)
}

/** 第 5 期第 6 步:有拓展声明了用到这个原插件的哪几个工具(开关关着 = 没有)。 */
function toolsDeclaredOn(base: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): boolean {
  // 用户关着的拓展汇总信不写,也不为它等
  return addonBaseToolsOn() && addonsOf(base.id, plugins).some((a) => host!.wanted(a) && !!addonExtendsEntryFor(a, base.id, plugins)?.uses?.tools?.length)
}

/** 第 5 期第 6 步:这个拓展声明用到的原插件工具,这一版没了的那几个(作者写的原名)。不知道 / 没声明 / 开关关着 = 不给。 */
function toolsMissingOn(a: AmadeusPlugin, base: AmadeusPlugin, plugins: readonly AmadeusPlugin[]): { toolsMissing?: string[] } {
  if (!addonBaseToolsOn()) return {}
  const declared = addonExtendsEntryFor(a, base.id, plugins)?.uses?.tools
  if (!declared?.length) return {}
  const got = addonBaseToolsFor(base.id, baseToolWant(base, addonsOf(base.id, plugins), plugins).sig)
  const r = addonToolUses(declared, got?.read, got?.candidates)
  return r.kind === 'missing' ? { toolsMissing: r.tools } : {}
}

/** 出现次数最多的那个(一样多取先出现的)。 */
function mostCommon(list: readonly string[]): string {
  const n = new Map<string, number>()
  for (const x of list) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
}

// ── 接上 / 起动 ────────────────────────────────────────────────────────────────

let host: AddonStoreHost | null = null
let started = false
let offs: (() => void)[] = []

function onStorage(e: StorageEvent): void {
  if (e.key !== null && !e.key.startsWith(PREFIX)) return
  // 别的窗口在换上适配副本(换文件夹之前写):此刻手上那一代停着的照旧停着,等这个窗口重载换成新的;没换成(aborted)= 放开(F2 返修第二轮)
  if (e.key?.startsWith(ADDON_SWAP_PREFIX)) {
    const id = e.key.slice(ADDON_SWAP_PREFIX.length)
    let aborted = false
    let restored = false
    try {
      const v = e.newValue ? JSON.parse(e.newValue) as { aborted?: unknown; restored?: unknown } : null
      aborted = v?.aborted === true
      restored = v?.restored === true
    } catch { /* 读不出来 = 当在换 */ }
    if (aborted) { staleGens.delete(id); host?.reconcile() }
    else if (restored) {
      // 换回去了、记录写回了(G-ui ⑪b):手上还是换上前那一代(和盘上那份是同一份)就放开,按写回的记录判
      const s = staleGens.get(id)
      if (s && host?.snapshot().plugins.find((p) => p.id === id)?.setup === s.setup) staleGens.delete(id)
      pruneStale(); cache = null; bumpViews(); host?.reconcile()
    }
    else if (e.newValue && host) { const snap = host.snapshot(); const cur = snap.plugins.find((p) => p.id === id); if (cur) noteStale(cur, snap.plugins, snap.activeIds) }
    else pruneStale()
    return
  }
  if (e.key === NOTIFIED_KEY || e.key?.startsWith(CHECKUP_LETTER_PREFIX)) return
  // 见过的活动名:别的窗口记下了声明 / 「这一版记过」→ 重新体检一次(体检只在集合长了才写,不会两个窗口来回写)
  if (e.key === ADDON_EVENTS_KEY) { seenCache = readSeenEvents(); scheduleCheckup(); return }
  if (e.key?.startsWith(`${ADDON_EVENTS_KEY}.`)) return // 另存的原文:什么都不触发
  // 拓展面快照:只主窗写;被外面改了(开发者工具、旧版本的主窗)→ 重新体检时再并一次(内容没长就不写)
  if (e.key?.startsWith(ADDON_SURFACE_PREFIX)) { // 非主窗不记快照:什么都不触发(不多跑一次体检)
    if (host?.isMain()) { surfaceSig.delete(e.key.slice(ADDON_SURFACE_PREFIX.length)); scheduleCheckup() }
    return
  }
  if (e.key?.startsWith(ADDON_CHECKED_PREFIX)) { checkedSig.delete(e.key.slice(ADDON_CHECKED_PREFIX.length)); return } // 上次体检:只主窗写;被外面改了下次重新核一遍
  // 数据核对的基线 / 用户点「仍然启用」(第 2 期第 2 步):设置页重画;主窗再体检一次(收到确认就把基线推过去)。另存的原文什么都不触发
  if (e.key?.startsWith(ADDON_DATA_PREFIX) || e.key?.startsWith(ADDON_DATA_OK_PREFIX)) {
    if (e.key.includes('.unreadable.')) return
    // 记录 key:拓展的运行身份,适配拓展是 <拓展>~<原插件>(adapter.ts)
    const recordKey = e.key.slice((e.key.startsWith(ADDON_DATA_OK_PREFIX) ? ADDON_DATA_OK_PREFIX : ADDON_DATA_PREFIX).length)
    probedAt.delete(recordKey) // 记录被别的窗口改了:这一版再探一次
    bumpViews()
    scheduleCheckup()
    if (e.key.startsWith(ADDON_DATA_OK_PREFIX)) retryIfFailed(addonIdOfPairKey(recordKey)) // 别的窗口点了「仍然启用」:这个窗口里 setup 因此失败的也重跑
    return
  }
  // 样例的结果 / 用户点「仍然启用」(第 2 期第 4 步):设置页重画、对齐(放开或扣着)、主窗再体检一次。另存的原文什么都不触发
  if (e.key?.startsWith(ADDON_SAMPLES_PREFIX) || e.key?.startsWith(ADDON_SAMPLES_OK_PREFIX)) {
    if (e.key.includes('.unreadable.')) return
    bumpViews()
    host?.reconcile()
    scheduleCheckup()
    return
  }
  // 已并入原版的结论(只主窗写)/ 用户点「仍然启用」(第 3 期 C5):设置页重画、对齐(停或放开)、主窗再体检一次。另存的原文什么都不触发
  if (e.key?.startsWith(ADDON_ABSORBED_PREFIX) || e.key?.startsWith(ADDON_ABSORBED_OK_PREFIX)) {
    if (e.key.includes('.unreadable.')) return
    // The main window can confirm a restored package before its reload IPC
    // arrives. A waiver must not reactivate the replaced setup in this window.
    const prefix = e.key.startsWith(ADDON_ABSORBED_PREFIX) ? ADDON_ABSORBED_PREFIX : ADDON_ABSORBED_OK_PREFIX
    const id = addonIdOfPairKey(e.key.slice(prefix.length))
    const snap = host?.snapshot()
    const cur = snap?.plugins.find((p) => p.id === id)
    if (cur && snap && !swapInProgress(id)) {
      const base = addonMergedInto(cur, snap.plugins)
      if (base) {
        if (restoredMatch(cur, base)) staleGens.set(id, { setup: cur.setup, reason: 'merged' })
      } else if (staleGens.get(id)?.reason === 'merged') retryStaleGen(id)
    }
    bumpViews()
    host?.reconcile()
    scheduleCheckup()
    return
  }
  if (e.key?.startsWith(ADDON_DEEP_OK_PREFIX) && host) {
    const id = e.key.slice(ADDON_DEEP_OK_PREFIX.length)
    const { plugins } = host.snapshot()
    const a = plugins.find(p => p.id === id)
    const b = a && baseOfAddon(a, plugins)
    if (a && b) {
      const old = record(parseJson(e.oldValue ?? '')).failed
      const check = deepCheck(a, b)
      if (old && check.confirmed && check.pair && sameDeepPair(check.pair, old as DeepPair)) {
        host.clearDeepFailure?.(b.id)
        host.clearDeepFailure?.(a.id)
      }
    }
  }
  if (e.key?.startsWith(ADDON_ENABLE_INTENT_PREFIX)) return // 此键只供写回时比较，界面仍按暂停记录重画
  if (e.key === ADDON_UPGRADES_KEY || e.key?.startsWith(`${ADDON_UPGRADES_KEY}.`)) return // 汇总信待写的:只主窗写、只主窗读
  if (e.key?.startsWith(ADDON_PRESWAP_PREFIX)) return // 换版前的结论:只主窗写;设置页自己订阅(preswap.ts subscribeAddonPreswap)
  const prev = addonControlState()
  changed()
  const next = addonControlState()
  // Any storage event can be the first to observe a restored pause, or its
  // removal. A third window can already have cleared it by the time its own
  // event arrives. Compare the snapshots, not just the event key.
  const changedHold = e.key?.startsWith(ADDON_HOLD_PREFIX) ? e.key.slice(ADDON_HOLD_PREFIX.length) : undefined
  for (const [id, hold] of Object.entries(next.holds)) {
    if (!prev.holds[id] || id === changedHold) pinPausedCopy(id, hold)
  }
  for (const id of Object.keys(prev.holds)) {
    if (next.holds[id]) continue
    forgetFaults(id)
    if (staleGens.get(id)?.reason === 'faulted') retryStaleGen(id)
  }
  host?.reconcile()
  if (e.key === null) { // 整个存储被清了:见过的活动名、拓展面快照、上次体检也在里面
    seenCache = readSeenEvents()
    surfaceSig.clear()
    checkedSig.clear()
    scheduleCheckup()
  }
}

/** pluginStore 创建时交来那一面。只存引用,不订阅、不读写存储。 */
export function attachAddonStoreHost(h: AddonStoreHost): void {
  host = h
}

/** 开关开着时第一次走到入口:挂上熔断、体检、跨窗口同步、挂接表的排序。重复调用无事。 */
export function startAddonControl(): void {
  if (started || !host) return
  started = true
  // 用户的读数据选择(C3)尽早读一次:体检 / 样例请求同步看闸。读到之前商店拓展的样例不发、数据不探(choicesPending),
  // 读到后再体检一次接上。走到这里时这个窗口已问过开关
  void loadAddonDataChoices().then(() => scheduleCheckup())
  addonHooks.setOrder((baseId) => addonControlState().order[baseId])
  offs = [
    onAddonFault(onFault),
    subscribeBuiltinUiStatus(bumpViews),
    subscribePointRuntime(scheduleCheckup),
    addonHooks.subscribe(() => scheduleCheckup()),
    host.subscribe(() => scheduleCheckup()),
    host.onSettled(() => scheduleCheckup()),
    () => addonHooks.setOrder(null),
    () => setActivityProbe(null),
    onAddonDataJudged((id) => { probedAt.delete(id); bumpViews(); scheduleCheckup() }), // 记录在这个窗口变了:这一版该探的再探
    startPointSuggestions(host),
    startAddonPreswap(() => { scheduleCheckup(); refreshPointSuggestions() }), // 商店更新器的状态变了(暂存了新版 / 开关 / 挡住的)→ 再核一遍换版前的结论
    // 读数据的选择变了(读到了 / 用户改了 / 别的窗口改了):设置页重画、再体检(在等的样例发出去;照另一档跑出来的样例结果不再作数,R2 P1-5)
    subscribeAddonDataChoices(() => { if (addonDataChoicesState().status === 'ok') choicesRetryFails = 0; bumpViews(); scheduleCheckup() }),
  ]
  // 待证实的名字:在原插件 setup 之前就要问得到(desiredIds 先于起插件走到这里),所以这里先只读地读一遍记录
  seenCache = readSeenEvents()
  setActivityProbe({ pending: pendingEvidence, logged: onActivityLogged })
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
    offs.push(() => window.removeEventListener('storage', onStorage))
  }
  // 挂上监听之前读到的那份可能已经旧了(设置页的卡片先读过,别的窗口随后熔断):挂上之后重读,再回答 desiredIds
  cache = null
  scheduleCheckup()
  // 「让 Tangu 适配」(第 2 期第 6 步,rebase.ts):每个窗口镜像作业列表,主窗接上编排和收件箱卡。只有桌面壳有这座桥(测试 / 网页 / 手机不加载)
  if (typeof window !== 'undefined' && window.tangu?.addonsRebase) {
    void import('./rebase').then((m) => m.startAddonRebase()).catch((e) => console.error('[amadeus] add-on rebase failed to start', e))
  }
}

/** 只给测试用:撤掉订阅、清空缓存和计数;`check` 换掉核对函数(四种结果都能喂);`summary: 'done'` = 这次启动的汇总信已经发过
 *  (换版走第 1 期按原插件那封);`summarySettleMs` 换掉合成前等的那一段;`inboxRetryMs` 换掉发信失败后补发的退避起点。 */
export function resetAddonControlForTest(opts?: { check?: Checker; summary?: 'open' | 'done'; summarySettleMs?: number; inboxRetryMs?: number; inboxTimeoutMs?: number; choicesRetryMs?: number; absorbsTimeoutMs?: number; absorbsRetryMs?: number; absorbsReaskMs?: number }): void {
  for (const off of offs) off()
  offs = []
  started = false
  cache = null
  strikes.clear()
  memHolds.clear()
  localOriginalOnly.clear()
  staleGens.clear()
  absorbSnaps.clear()
  heldAs = new WeakMap()
  memLogged.clear()
  seenCache = null
  backedUp.clear()
  inboxTried.clear()
  failedLetters.clear()
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = null
  retryFails = 0
  readyOff = null // 退订在上面的 offs 里
  inboxRetryMs = opts?.inboxRetryMs ?? ADDON_INBOX_RETRY_MS
  inboxTimeoutMs = opts?.inboxTimeoutMs ?? ADDON_INBOX_TIMEOUT_MS
  if (choicesRetryTimer) clearTimeout(choicesRetryTimer)
  choicesRetryTimer = null
  choicesRetryFails = 0
  choicesRetryMs = opts?.choicesRetryMs ?? ADDON_CHOICES_RETRY_MS
  resetAddonSurfaceForTest()
  resetDeepTrialsForTest()
  surfaceVersion.clear()
  surfaceSig.clear()
  checkedSig.clear()
  mine = new WeakMap()
  queued = false
  reconcileQueued = false
  checker = opts?.check ?? checkHookTarget
  probing.clear()
  probedAt.clear()
  deferSince.clear()
  if (summaryTimer) clearTimeout(summaryTimer)
  summaryTimer = null
  summaryPhase = opts?.summary ?? 'open'
  summarySlow = false
  summaryCovers = new Set()
  summaryArmedAt = 0
  summarySettleMs = opts?.summarySettleMs ?? ADDON_SUMMARY_SETTLE_MS
  summaryWaitsForSamples = false
  resetAddonPreswapForTest()
  resetAddonSamplesForTest()
  resetAddonAbsorbsForTest(opts?.absorbsTimeoutMs, opts?.absorbsRetryMs, opts?.absorbsReaskMs)
}

/** 只给测试用:此刻有没有挂上订阅。 */
export function addonControlStartedForTest(): boolean {
  return started
}

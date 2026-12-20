/**
 * 一个拓展整体此刻是什么状态(插件拓展第 2 期第 1 步「地基」,2026-12-08)。纯函数,不碰 store、不碰存储:
 * 宿主那一面(control.ts 的 `addonStatus`)把开关、停住、前置、挂接表的事实收齐交进来,这里按一张优先级表推出一个状态。
 * 设置页那一行的标签、详情页顶部的提示、体检的信、上次体检的记录都读这一处(以前设置页自己从挂接表拼标签)。
 *
 * 优先级(`ADDON_STATE_RULES`,从上往下第一条成立的就是它;state.test.ts 用表驱动的单测逐对钉住):
 *
 *   读不到 > 门禁挡下 > 用户关了 > 作者关闭拓展 > 只跑原版 > 已并入原版 > 出错被停 > 加载失败 > 原插件版本太低 > 原插件没装 > 等〈另一个〉装上 > 原插件没在跑
 *   > 已暂停 · 样例没过 > 正在核对样例
 *   > 已暂停 · 没对上 > 数据格式变了 · 等你确认 > 少一处 > 等它登记 > 还没出现 > 没法自动检查 > 照常
 *
 * 为什么这样排:
 *  · 读不到最先:判断要用的东西都读不出来,后面每一条都无从谈起(当「不知道」:不启用、不改记录)。
 *  · 门禁、用户的开关、只跑原版、熔断、加载失败、前置没齐都是「拓展没在跑」的原因,先说为什么没在跑;它们之间沿用设置页原来的先后
 *    (门禁挡下时别的都无从谈起;用户自己关的先于宿主替他停的 —— 用户把它打开时熔断就解开了,所以关着时不提熔断;
 *    只跑原版是用户在原插件上的选择,先于熔断;版本太低先于没装 / 没在跑,与设置页原来只认「版本」那一条一致)。
 *  · 样例(第 2 期第 4 步,samples.ts):原插件换了版、拓展带样例 → 跑完之前宿主先扣着它(正在核对样例),没过就一直扣着
 *    (已暂停 · 样例没过,要用户点「仍然启用」)。两种都是「拓展没在跑」的原因,所以和上面那几种排在一起、在挂接那几种前面;
 *    排在只跑原版 / 熔断 / 加载失败之后(用户的选择、更重的问题先说;宿主扣着的先后也是这样:addonHoldReason 只跑原版 > 熔断 > 样例);
 *    排在前置没齐的三种之后(前置没齐,拓展本来就起不来,先说前置;样例也要前置齐了才跑)。所以「原插件没在跑」那一条
 *    第 4 步起不再是「没在跑」的兜底:前置没在跑才是它;前置齐了、宿主为样例扣着它时让给样例那两格(没在跑、又说不出原因的,照旧算它)。
 *    没过排在正在核对前面(两者不会同时成立;要你做事的那个先说)。跑不起来(没法自动检查)不改整体状态:照常启用,
 *    设置页那一行另写一行小字。
 *  · 拓展在跑时才看挂接:必需的没对上(整个拓展停了)> 数据格式变了(第 2 期第 2 步:只停它读原插件 JSON 的那几条,别的照跑,
 *    要用户点「仍然启用」—— 比「整个停了」轻,比「少一处」重:少一处不用用户做什么,它要)> 可有可无的没对上(少一处)
 *    > 三种「不算错」的(等它登记、还没出现、没法自动检查;今天都不出标签)> 照常。不算错的三种里,命令运行中才登记那种排最前:
 *    这次启动结束还没出现就会改判没对上。
 *
 *  · 等〈另一个〉装上(第 2 期第 5 步,适配拓展:叠的两个插件少装了一个、另一个装着):排在「原插件没装」之后(两个都没装才是它)、
 *    「原插件没在跑」之前(那一条的 when 会吞掉一切没在跑、没有样例原因的拓展,放在它后面就永远轮不到)。它和「没装」一样是前置没齐,
 *    但不算出错:不进出错计数、不发通知、汇总信不写它(summary.ts 不给它归类),装上就照常起来。版本太低先于它(另一个装着却太旧,先说那个)。
 *  · 适配拓展的挂接带 `side`(挂在哪个原插件上):必需的没对上只停那一边的挂接(control.ts 的体检按原插件判),
 *    另一边还有在跑的挂接时整体不算「已暂停 · 没对上」,落到「少一处」(那几条必需的也挑进 hooks / mismatched.required,设置页写明哪一边);
 *    一条都不剩才是「没对上」。单原插件的拓展挂接不带 side,和以前完全一样。
 *
 *  · 已并入原版(第 3 期 C5,absorbs.ts):原插件这一版声明已含它、本机这份没改过 → 宿主停着它。排在「只跑原版」之后(用户在原插件上的
 *    选择先说)、熔断之前(并入了就不再为这一版说出错:那一版的代码已经不用了);也必须排在「原插件没在跑」之前 —— 那一条的 when 吞掉一切
 *    没在跑、没有样例原因的拓展,放在它后面就永远轮不到。原插件没装 / 太旧时不会有并入的记录(记录按此刻装着的原插件版本认)。
 *
 * 留位不计算(类型里有,这一步没有规则):不稳定改法等确认(第 4 期)。
 * 单条挂接被硬闸标 'faulted'(界面锚点选择器写错 / 跟原插件打起来,view.ts):那一条这次装载里不再挂,不改整体状态
 * (第 1 期的设置页就不给它标签),只算进 `counts`。
 */
import type { AddonHookStatus, AddonState } from './types'

/** 推导用到的那一面挂接:状态 + 是否可有可无。`status` 是调用方给的「有效状态」:挂接表里 'ok' 的那些,
 *  命令还没登记的给 'waiting'、样式给 'unchecked'(见 control.ts `addonStatus`;挂接表本身不写这两种)。 */
export interface AddonStateHook {
  status: AddonHookStatus
  optional?: boolean
  /** 挂在哪个原插件上(只有适配拓展的挂接带;第 2 期第 5 步)。 */
  side?: string
}

/** 一个拓展此刻的事实(宿主收齐)。 */
export interface AddonStateInput<H extends AddonStateHook = AddonStateHook> {
  /** 拓展或原插件的声明读不出来(第 2 期第 2 步接上:原插件列在插件表里、清单本身解析不了 —— 开发副本那一路;
   *  宿主还没接上)。判断要用的记录读不出来**不进这里**:那只跳过那一项判断(第 1 期「记录读不出来 = 不知道,不停」)。 */
  unreadable?: boolean
  /** 门禁挡下(不兼容 / 清单有问题:extends 写错、带引擎那一半、入口读不了)。 */
  blocked?: boolean
  /** 用户的开关开着。 */
  enabled: boolean
  authorClosed?: boolean
  /** 原插件开着「只跑原版」。 */
  originalOnly?: boolean
  /** 已并入原版(第 3 期 C5):原插件这一版声明已含它、本机这份没改过、用户没点「仍然启用」,宿主停着它。 */
  merged?: boolean
  /** 被熔断停住(这一版;开发副本不熔断)。 */
  faulted?: boolean
  /** 这次装载 setup 出错。 */
  setupFailed?: boolean
  /** 拓展此刻在跑。 */
  active: boolean
  /** 没在跑时前置为什么没齐:原插件(或别的前置)版本太低 / 没装 / 适配拓展少装了一个原插件(另一个装着)/ 没在跑。齐了 = undefined。 */
  deps?: 'too-old' | 'missing' | 'waiting' | 'off'
  /** 读原插件 JSON 的那几条因「数据格式变了」停着、等用户确认(dataCheck.ts addonDataPaused;第 2 期第 2 步)。 */
  dataChanged?: boolean
  /** 宿主为样例扣着它(第 2 期第 4 步,samples.ts):'checking' 正在核对 / 'failed' 没过、用户没点「仍然启用」。 */
  samples?: 'checking' | 'failed'
  /** 它登记的挂接(没在跑时挂接表里没有它的条目)。 */
  hooks: readonly H[]
}

export interface AddonStateResult<H extends AddonStateHook = AddonStateHook> {
  state: AddonState
  /** 让它落到这个状态的那几条:mismatch = 必需的没对上那几条;partial = 可有可无的没对上那几条;
   *  waiting / not-shown / unchecked = 那几条;别的状态(含数据格式变了:判在记录上,不在挂接上)= 空。 */
  hooks: H[]
  /** 没对上的挂接,按必需 / 可有可无分开(设置页那一行写明哪几处、信里说「没对上 / 少一处」)。 */
  mismatched: { required: H[]; optional: H[] }
  /** 各有效状态的挂接条数(第 2 步的汇总通知用)。 */
  counts: Partial<Record<AddonHookStatus, number>>
}

/** 一条规则:`when` 成立 → 状态就是 `state`;`pick` 挑出让它成立的那几条挂接。 */
export interface AddonStateRule {
  state: AddonState
  when(input: AddonStateInput): boolean
  pick?(hooks: readonly AddonStateHook[]): AddonStateHook[]
}

const withStatus = (status: AddonHookStatus) => (hooks: readonly AddonStateHook[]): AddonStateHook[] => hooks.filter((h) => h.status === status)
const requiredMismatch = (hooks: readonly AddonStateHook[]): AddonStateHook[] => hooks.filter((h) => h.status === 'mismatch' && !h.optional)
const optionalMismatch = (hooks: readonly AddonStateHook[]): AddonStateHook[] => hooks.filter((h) => h.status === 'mismatch' && !!h.optional)
const anyMismatch = (hooks: readonly AddonStateHook[]): AddonStateHook[] => hooks.filter((h) => h.status === 'mismatch')
const any = (pick: (hooks: readonly AddonStateHook[]) => AddonStateHook[]) => (i: AddonStateInput): boolean => i.active && pick(i.hooks).length > 0
/** 这几种状态的挂接没在跑(体检停的、宿主熔断的、没对上的)。 */
const STOPPED: ReadonlySet<AddonHookStatus> = new Set<AddonHookStatus>(['mismatch', 'paused', 'faulted'])
/** 适配拓展:必需的没对上之外,另一边还有在跑的挂接(单原插件的挂接不带 side:恒为 false,和以前一样)。 */
function runningElsewhere(hooks: readonly AddonStateHook[]): boolean {
  const broken = new Set(requiredMismatch(hooks).map((h) => h.side))
  return hooks.some((h) => h.side !== undefined && !broken.has(h.side) && !STOPPED.has(h.status))
}

/** 优先级表:从上往下第一条成立的就是这个拓展的状态。改顺序 = 改产品口径,state.test.ts 会红。 */
export const ADDON_STATE_RULES: readonly AddonStateRule[] = [
  { state: 'unreadable', when: (i) => !!i.unreadable },
  { state: 'blocked', when: (i) => !!i.blocked },
  { state: 'off', when: (i) => !i.enabled },
  { state: 'author-closed', when: (i) => !!i.authorClosed },
  { state: 'original-only', when: (i) => !!i.originalOnly },
  { state: 'merged', when: (i) => !!i.merged },
  { state: 'faulted', when: (i) => !!i.faulted },
  { state: 'failed', when: (i) => !!i.setupFailed },
  { state: 'base-too-old', when: (i) => !i.active && i.deps === 'too-old' },
  { state: 'base-missing', when: (i) => !i.active && i.deps === 'missing' },
  { state: 'base-waiting', when: (i) => !i.active && i.deps === 'waiting' },
  { state: 'base-off', when: (i) => !i.active && (i.deps === 'off' || !i.samples) },
  { state: 'sample-failed', when: (i) => !i.active && i.samples === 'failed' },
  { state: 'sample-checking', when: (i) => !i.active && i.samples === 'checking' },
  { state: 'mismatch', when: (i) => any(requiredMismatch)(i) && !runningElsewhere(i.hooks), pick: requiredMismatch },
  { state: 'data-changed', when: (i) => i.active && !!i.dataChanged },
  // 单原插件:走到这里时必需的都对上了,挑出来的就是可有可无的那几条;适配拓展一边必需的没对上、另一边照跑,也落在这里
  { state: 'partial', when: any(anyMismatch), pick: anyMismatch },
  { state: 'waiting', when: any(withStatus('waiting')), pick: withStatus('waiting') },
  { state: 'not-shown', when: any(withStatus('not-shown')), pick: withStatus('not-shown') },
  { state: 'unchecked', when: any(withStatus('unchecked')), pick: withStatus('unchecked') },
  { state: 'running', when: () => true },
]

/** 全部状态(含留位的那一种):读记录时认得出来的取值。 */
export const ADDON_STATES: readonly AddonState[] = [...new Set<AddonState>([
  ...ADDON_STATE_RULES.map((r) => r.state),
  'data-changed', 'confirm', 'merged',
])]

/** 这几种状态里拓展在跑(挂接在挂着;数据格式变了只停读 JSON 那几条,别的照跑)。 */
export const ADDON_RUNNING_STATES: ReadonlySet<AddonState> = new Set<AddonState>(['data-changed', 'partial', 'waiting', 'not-shown', 'unchecked', 'running'])

/** 没对上的挂接,按必需 / 可有可无分开(只看挂接表里的状态,不看拓展在不在跑)。 */
export function splitMismatches<H extends AddonStateHook>(hooks: readonly H[]): { required: H[]; optional: H[] } {
  return { required: requiredMismatch(hooks) as H[], optional: optionalMismatch(hooks) as H[] }
}

/** 推出一个拓展的整体状态。 */
export function deriveAddonState<H extends AddonStateHook>(input: AddonStateInput<H>): AddonStateResult<H> {
  const counts: Partial<Record<AddonHookStatus, number>> = {}
  for (const h of input.hooks) counts[h.status] = (counts[h.status] ?? 0) + 1
  const rule = ADDON_STATE_RULES.find((r) => r.when(input as AddonStateInput))!
  return {
    state: rule.state,
    hooks: (rule.pick ? rule.pick(input.hooks) : []) as H[],
    mismatched: input.active ? splitMismatches(input.hooks) : { required: [], optional: [] },
    counts,
  }
}

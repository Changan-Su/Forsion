/**
 * 原插件换版后的那封汇总信怎么写(插件拓展第 2 期第 2 步,2026-12-08;方案 4.5 时间线最后一格「汇总一条通知」)。纯函数:
 * 什么时候发、发给谁、去重在 control.ts(`maybeSendSummary`),这里只把「这一轮换了版的原插件 × 上面每个拓展此刻的整体状态」写成一封信。
 *
 * 一个原插件一段:「闪卡 从 1.4.2 换到 1.5.0：2 个照常（「A」、「B」）；1 个少一处（「C」）；1 个没对上，已暂停（「D」）。
 * 挂在界面上的 2 处，打开看了才知道（「E」）。」几个原插件就几段,同一封信。每一类带拓展的名字,超过 3 个截成「等 N 个」。
 *
 * 整体状态 → 哪一类:
 *   照常       running / unchecked(样式:没法自动检查,但在跑)/ waiting(运行中才登记的命令还没出现,不算错)
 *   少一处     partial
 *   没对上     mismatch
 *   数据格式变了 data-changed
 *   样例没过,已暂停 sample-failed(第 2 期第 4 步)
 *   还在核对样例 sample-checking(信最多等 10 分钟样例;等到上限还没跑完的写这一类,结论留给下次启动的那封);
 *              核对不了的(sampleStalled:选择读不出来)算「没在跑」
 *   挂在界面上 not-shown(锚点指的地方这次还没画出来):不写成照常,单独一句,数的是「还没出现」的那几处挂接
 *   已做进这一版 merged(第 3 期 C5:原插件这一版声明已含它、本机这份没改过,已停用,可以移除)
 *   没在跑     faulted / failed / base-too-old / base-missing / base-off / blocked / unreadable(换版后起不来的,设置里写着原因)
 *   不写       off / original-only(用户自己的选择,和这次换版无关)
 * 在别的类里、但也有界面挂接还没出现的拓展,照样算进「挂在界面上」那一句的处数和名字里。
 * 这一版声明已含、但本机那份改过的(在跑,similar):照常算在它的类里,另起一句「原版这一版已经有类似的功能」(第 3 期 C5)。
 * 声明了用到原插件哪几个工具(extends[].uses.tools)、这一版里没了的(第 5 期第 6 步,只在「拓展的工具和技能」开着时有):
 *   照常算在它的类里(只报,不停),每个拓展另起一句点名缺哪几个工具。不知道 / 没声明的不写。
 */
import { translate } from '../../../i18n'
import type { AddonState } from './types'
import './messages'

export interface AddonSummaryAddon {
  name: string
  state: AddonState
  /** 这个拓展挂在原插件界面上、这次还没出现的那几处(有效状态 'not-shown' 的挂接条数)。 */
  notShown: number
  /** 原插件这一版声明已含它,本机这份改过、照常在跑(第 3 期 C5)。 */
  similar?: boolean
  /** 适配拓展因为另一个原插件那一版并入了它而停着(这一段的原插件没并入它):算「没在跑」,不说「已做进这一版」(Codex 12-12)。 */
  mergedElsewhere?: boolean
  /** 样例核对不了(商店拓展,这台设备的读数据选择读不出来;F2 返修第二轮):照旧停着,算「没在跑」,不写「还在核对」。 */
  sampleStalled?: boolean
  /** 声明用到的原插件工具,这一版里没了的那几个(作者写的原名;第 5 期第 6 步)。 */
  toolsMissing?: string[]
  removedPoints?: string[]
  deepUnreviewed?: boolean
  countedElsewhere?: boolean
}

export interface AddonSummaryBase {
  name: string
  from: string
  to: string
  addons: AddonSummaryAddon[]
}

type Bucket = 'confirm' | 'ok' | 'partial' | 'mismatch' | 'dataChanged' | 'sampleFailed' | 'sampleChecking' | 'merged' | 'stopped'

const BUCKET_OF: Partial<Record<AddonState, Bucket>> = {
  running: 'ok', unchecked: 'ok', waiting: 'ok',
  partial: 'partial', confirm: 'confirm',
  mismatch: 'mismatch',
  'data-changed': 'dataChanged',
  'sample-failed': 'sampleFailed',
  'sample-checking': 'sampleChecking',
  merged: 'merged',
  faulted: 'stopped', failed: 'stopped', 'base-too-old': 'stopped', 'base-missing': 'stopped', 'base-off': 'stopped', 'author-closed': 'stopped', blocked: 'stopped', unreadable: 'stopped',
}
// 补发时使用和正文相同的分类，避免等价状态或切换语言产生第二封。
export function addonSummaryBucket(a: AddonSummaryAddon): Bucket | undefined {
  return (a.state === 'merged' && a.mergedElsewhere) || (a.state === 'sample-checking' && a.sampleStalled) ? 'stopped' : BUCKET_OF[a.state]
}

/** 一段里各类的先后:先好消息(方案里那句「2 个照常，1 个少一处，1 个没对上已暂停」的顺序),再要你做事的,最后没在跑的。 */
const ORDER: readonly Bucket[] = ['ok', 'partial', 'mismatch', 'confirm', 'dataChanged', 'sampleFailed', 'sampleChecking', 'merged', 'stopped']
/** 每类最多点几个名字。 */
export const ADDON_SUMMARY_NAMES = 3

/** 「「A」、「B」、「C」等 5 个」。 */
function names(list: readonly string[]): string {
  const shown = list.slice(0, ADDON_SUMMARY_NAMES).map((name) => translate('pluginhost.addonSummary.name', { name })).join(translate('common.listSep'))
  return list.length > ADDON_SUMMARY_NAMES ? translate('pluginhost.addonSummary.more', { names: shown, n: list.length }) : shown
}

/** 一个原插件那一段;这一段一个拓展都没得说(都是用户关着的)→ null。 */
function paragraph(b: AddonSummaryBase): string | null {
  const groups = new Map<Bucket, string[]>()
  const ui: string[] = []
  const similar: string[] = []
  const tools: string[] = []
  const removed = new Map<string, number>()
  let uiCount = 0
  for (const a of b.addons) {
    if (a.notShown > 0) { ui.push(a.name); uiCount += a.notShown }
    if (a.similar) similar.push(a.name)
    const bucket = addonSummaryBucket(a)
    if (bucket || a.state === 'not-shown') for (const name of new Set(a.removedPoints)) removed.set(name, (removed.get(name) ?? 0) + 1)
    if (a.countedElsewhere) continue
    // 用到的工具没了:有字的这几类和「还没出现」(也在跑)都说
    if ((bucket || a.state === 'not-shown') && a.toolsMissing?.length) tools.push(translate('pluginhost.addonSummary.toolsMissing', { name: a.name, tools: toolNames(a.toolsMissing) }))
    if (a.state === 'not-shown') continue // 不写成照常:只在「挂在界面上」那一句
    if (bucket) groups.set(bucket, [...(groups.get(bucket) ?? []), a.name])
  }
  const parts = ORDER.filter((k) => groups.has(k)).map((k) => translate(`pluginhost.addonSummary.${k}`, { n: groups.get(k)!.length, names: names(groups.get(k)!) }))
  if (!parts.length && !uiCount && !tools.length && !removed.size) return null
  const head = parts.length
    ? translate('pluginhost.addonSummary.base', { base: b.name, from: b.from, to: b.to, list: parts.join(translate('pluginhost.addonSummary.sep')) })
    : translate('pluginhost.addonSummary.baseOnlyUi', { base: b.name, from: b.from, to: b.to })
  const withUi = uiCount ? `${head}${translate('pluginhost.addonSummary.ui', { n: uiCount, names: names(ui) })}` : head
  const withSimilar = similar.length ? `${withUi}${translate('pluginhost.addonSummary.similar', { n: similar.length, names: names(similar) })}` : withUi
  const points = [...removed].map(([point, n]) => translate(n === 1 ? 'pluginhost.addonSummary.pointGoneOne' : 'pluginhost.addonSummary.pointGone', { point, n }))
  const deep = b.addons.some(a => a.deepUnreviewed) ? translate('pluginhost.addonSummary.deepUnreviewed') : ''
  return [withSimilar, ...points, ...tools, deep].join('')
}

/** 工具名全列(作者要知道换哪几个;清单里最多 32 个)。 */
function toolNames(list: readonly string[]): string {
  return list.map((tool) => translate('pluginhost.addonSummary.tool', { tool })).join(translate('common.listSep'))
}

/** 这一轮的汇总信;没有一段可写 → null(不发)。 */
export function composeAddonSummary(bases: readonly AddonSummaryBase[]): { title: string; body: string } | null {
  const paras = bases.map((b) => [b, paragraph(b)] as const).filter((x): x is readonly [AddonSummaryBase, string] => x[1] !== null)
  if (!paras.length) return null
  const title = paras.length === 1
    ? translate('pluginhost.addonSummary.title', { base: paras[0][0].name, version: paras[0][0].to })
    : translate('pluginhost.addonSummary.titleMany', { n: paras.length })
  return { title, body: [...paras.map((x) => x[1]), translate('pluginhost.addonSummary.footer')].join('\n\n') }
}

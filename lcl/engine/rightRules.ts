/**
 * 右栏的「主视图规则」(2026-10-20 用户定,方案页 docs/ToBeImproved/右栏主视图规则方案_2026-10-20 的 B)。
 * 纯函数,无 DOM / 无 store —— 桌面 Dockview store 与单列 store 共用。
 *
 * 右栏 = 本 Space 的 pinned ∪ 规则组 ∪ 用户自带:
 *  · 规则组 = 主区前台视图声明的 `rightCompanions`;没声明 → 本 Space 的右栏缺省(sidebarDefaults.right)。
 *  · 规则管的面板 = 规则开出来的(参数带 `__by: 'rule'`)+ 类型在本 Space 右栏缺省里的(缺省是 Space 规则放的,
 *    老布局里它们没有标记,按类型认 —— 不认的话用过这个 Space 的人永远看不到变化)。其余都是用户自带,规则永远不关。
 *  · 组变了才重算(对话 → 笔记);同组换文件不动。组变了 → 新组第一项顶到前台;没变 → 只在前台那个被关掉时补一个。
 *  · 过渡页(启动器 / 空白占位)不算:右栏停在上一组。
 * 左栏、底部面板不受这套规则管(左栏是 Space 驱动)。Extend View 跟随它的主人,也不在这里。
 */
import type { PersistedPanel } from './layoutPersist'

/** 规则开出来的面板在参数里带的来源标记(随布局存档,重启后也认得)。视图拿到的 params 里没有它。 */
export const RULE_PARAM = '__by'
export const RULE_TAG = 'rule'

/** 组的上限:右栏标签只有图标,4 个在 1512 宽下就已溢出。超出截断(开发时在控制台说一声)。 */
export const MAX_COMPANIONS = 4

/** 不触发重算的主视图:引擎自己的占位(新建标签页 / 空白主区 / 空侧栏)。 */
const TRANSIENT_MAIN = new Set(['launcher', 'home', 'sidebar-empty'])

/** 右栏现有的一项(活面板或收起时暂存着的)。 */
export interface RightRef {
  id: string
  type: string
  params?: Record<string, unknown>
  /** 参数里带 RULE_PARAM = RULE_TAG。 */
  tagged: boolean
  active: boolean
}

/** 主区前台视图 `mainType` 该带哪一组。返回 null = 过渡页 / 主区没东西,右栏不动。
 *  `declared` 是该视图注册时声明的 rightCompanions;没声明、声明了空组、声明的都用不了,都落 Space 缺省。
 *  ponytail: 不支持「这个视图右栏什么都不要」—— 收着时暂存空 = 展开按缺省填,空组记不住(Codex 10-20)。真要再给暂存加「对过账」标记。
 *  `usable(type)`:视图已注册、且不是主区实体(编辑器、PDF、主区对话不进右栏)。 */
export function rightGroupFor(
  mainType: string | null | undefined,
  declared: readonly PersistedPanel[] | undefined,
  spaceDefaults: readonly PersistedPanel[],
  usable: (type: string) => boolean,
  extras: readonly PersistedPanel[] = [],
): { key: string; base: string; group: PersistedPanel[] } | null {
  if (!mainType || TRANSIENT_MAIN.has(mainType)) return null
  const pick = (src: readonly PersistedPanel[]): PersistedPanel[] => {
    const seen = new Set<string>()
    return src.filter((p) => {
      if (seen.has(p.type) || !usable(p.type)) return false
      seen.add(p.type)
      return true
    })
  }
  const own = pick(declared ?? []).slice(0, MAX_COMPANIONS)
  const group = own.length ? own : pick(spaceDefaults) // Space 缺省是宿主 / 配方自己定的,不截
  const base = group.map((p) => p.type).join('|')
  // 主视图按参数补的尾项(ViewDef.rightExtras):排在组后面,组里已有的类型不重复,总数不过上限。
  // 组已满:补项(至多一项)顶掉组里最后一项(它让位,命令面板仍能打开);base 仍按完整的组算 —— 补项来去不算换组,不抢前台。
  const tail = pick(extras).filter((p) => !group.some((g) => g.type === p.type)).slice(0, Math.max(1, MAX_COMPANIONS - group.length))
  if (!tail.length) return { key: base, base, group }
  const overflow = Math.max(0, group.length + tail.length - Math.max(MAX_COMPANIONS, group.length))
  const head = group.slice(0, group.length - overflow)
  return { key: `${base}${EXTRA_SEP}${tail.map((p) => p.type).join('|')}`, base, group: [...head, ...tail] }
}

/** 存档里的组键 `prevKey` 跟新算的基本组 `base` 比,算不算「换组」(换组 = 新组第一项顶到前台)。
 *  prevKey 为 null = 换了一整份布局、还没对过账,不算。升级迁移(组首多了一项)另见 upgradeHead,由调用方先判。 */
export function groupChanged(prevKey: string | null, base: string): boolean {
  return prevKey !== null && baseKeyOf(prevKey) !== base
}

/** 升级迁移:**还原布局后的第一次对账**里,存档的旧组只比新组少了组首那一项(视图声明升级时在组首加了新标签,
 *  比如对话组加了「概览」)→ 返回那一项的类型,否则 null。这一次不算换组、只开这一项(upgradePlan):
 *  用户在老布局里关掉的缺省标签不补回来,前台不换。运行中同样的组变化是真换组,调用方别拿它判。 */
export function upgradeHead(prevKey: string | null, base: string): string | null {
  if (prevKey === null) return null
  const prev = baseKeyOf(prevKey)
  const i = base.indexOf('|')
  return i > 0 && base.slice(i + 1) === prev ? base.slice(0, i) : null
}

/** 升级迁移那一次对账:只开新多出来的那一项,别的缺项不补(见 upgradeHead)。 */
export function upgradePlan(plan: RightPlan, head: string): RightPlan {
  return { ...plan, open: plan.open.filter((o) => o.type === head) }
}

/** 组键里基本组和补项之间的分隔(视图类型里没有空格)。存进布局的 rule 键 = 基本组 + 补项。 */
export const EXTRA_SEP = ' + '
/** 组键的基本组那段:只有它变了才算「换组」(新组第一项顶到前台);补项变了只开 / 关那一项。 */
export const baseKeyOf = (key: string): string => key.split(EXTRA_SEP)[0]

/** 调主视图的 rightExtras(两个 store 共用):给它的是去掉引擎私有键(__ 开头)的参数;不是数组的项、抛错 = 不补。 */
export function rightExtrasFrom(fn: ((params: Record<string, unknown>) => PersistedPanel[]) | undefined, params: unknown): PersistedPanel[] {
  if (!fn) return []
  try {
    const user = Object.fromEntries(Object.entries((params ?? {}) as Record<string, unknown>).filter(([k]) => !k.startsWith('__')))
    const out = fn(user)
    return Array.isArray(out) ? out.filter((p) => !!p && typeof p.type === 'string' && !!p.type) : []
  } catch (e) { console.error('[lcl] rightExtras', e); return [] }
}

export interface RightPlan {
  /** 要开的,按目标顺序;`after` = 排在哪一项后面(null = 排最前)。 */
  open: Array<PersistedPanel & { after: string | null }>
  /** 要关的 id。 */
  close: string[]
  /** 该顶到前台的类型(null = 不动)。 */
  activate: string | null
  /** 对账后的完整顺序(类型),收起时直接拿它重写暂存。 */
  order: string[]
}

/** 对账:给定规则组、pinned、右栏现状,算出要开、要关、前台。`changed` = 组真的变了(不是还原布局后的第一次对账)。
 *  `elsewhere` = 已经开在别的区(主区 / 左栏 / 底部)的**单例**类型:用户把它挪过去了,不在右栏再开一份。
 *  非单例(工作区:左栏会话、右栏文件是同一个类型)不该进这个集合,由调用方滤。 */
export function planRight(args: {
  group: readonly PersistedPanel[]
  pinned: readonly PersistedPanel[]
  spaceDefaults: readonly PersistedPanel[]
  current: readonly RightRef[]
  changed: boolean
  elsewhere?: ReadonlySet<string>
}): RightPlan {
  const { group, current, changed } = args
  const want = new Set(group.map((p) => p.type))
  const pinned = new Set(args.pinned.map((p) => p.type))
  const fromSpace = new Set(args.spaceDefaults.map((p) => p.type))
  const ruled = (r: RightRef): boolean => r.tagged || fromSpace.has(r.type)
  const close = current.filter((r) => ruled(r) && !want.has(r.type) && !pinned.has(r.type))
  const closing = new Set(close.map((r) => r.id))
  const kept = current.filter((r) => !closing.has(r.id))
  const has = new Set(kept.map((r) => r.type))
  const open: RightPlan['open'] = []
  // 目标顺序:规则组在前(按组的顺序),留下来的其余项(pinned、用户自带)按原来的相对顺序跟在后面。
  const order: string[] = []
  let prev: string | null = null
  for (const p of group) {
    if (!has.has(p.type)) {
      if (args.elsewhere?.has(p.type)) continue
      open.push({ ...p, after: prev })
    }
    order.push(p.type)
    prev = p.type
  }
  for (const r of kept) if (!want.has(r.type)) order.push(r.type)
  const front = current.find((r) => r.active)
  let activate: string | null = null
  if (changed && order.length && group.length && order.includes(group[0].type)) activate = group[0].type
  else if (front && closing.has(front.id)) activate = order[0] ?? null
  if (activate && front && front.type === activate && !closing.has(front.id)) activate = null // 已在前台
  return { open, close: close.map((r) => r.id), activate, order }
}

/** 默认组末尾的面板改为手动打开。只收掉完整、未改过的旧默认组，保留用户已关闭的项和所选标签。 */
export function retireRightDefaults(args: Parameters<typeof planRight>[0], formerTail: readonly PersistedPanel[], beforeHead: boolean): RightPlan {
  const previous = [...args.spaceDefaults, ...formerTail]
  const untouched = !beforeHead && args.current.length === previous.length && args.current.every((r, i) => {
    const item = previous[i]
    const params = Object.entries(r.params ?? {}).filter(([key]) => !key.startsWith('__'))
    return r.type === item.type && (!r.active || i === 0)
      && params.length === Object.keys(item.params).length && params.every(([k, v]) => item.params[k] === v)
  })
  const defaults = new Set(args.spaceDefaults.map(p => p.type))
  const optional = new Set(formerTail.map(p => p.type))
  const current = untouched ? args.current : args.current.map(r => optional.has(r.type) ? { ...r, tagged: false } : r)
  const group = args.group.filter(p => beforeHead || !defaults.has(p.type) || current.some(r => r.type === p.type))
  return planRight({ ...args, group, current, spaceDefaults: untouched ? previous : args.spaceDefaults })
}

/** 按对账结果排出新的一列(两个 store 共用):组里的(留下的那份,或 `opened` 新开的)在前,其余留下的按原顺序跟在后面。
 *  按项排、不按类型排:同类型的两份(两个用户自带的工作区)都留。 */
export function arrangeRight<T extends { type: string }>(group: readonly PersistedPanel[], kept: readonly T[], opened: (type: string) => T | undefined): T[] {
  const head = group.map((p) => kept.find((r) => r.type === p.type) ?? opened(p.type)).filter((r): r is T => !!r)
  return [...head, ...kept.filter((r) => !head.includes(r))]
}

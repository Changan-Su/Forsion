import { FORSION_BASE_ID, isForsionAddon } from '../../../../shared/builtinAddon'
import { pluginDependencyIndex } from '../../../../shared/pluginAliases'
/**
 * 插件之间的前置依赖(manifest `requiresPlugins`,2026-10-02;对标 Cordis 的「空间维」:依赖靠声明,不靠装载顺序)。
 * 纯函数,不碰 store / React:宿主 pluginStore 用它决定「能不能跑」,设置页用它画原因与操作入口。
 *
 * 口径:一个前置算「齐了」⇔ 已安装、没被门禁挡、版本够、**正在运行**。装了但关着不算 —— 依赖方要的是它跑起来之后
 * 注册的视图 / 命令 / 文件类型。前置没齐的插件装着但不激活(用户偏好不动);前置后来齐了自动激活,前置没了自动暂停。
 * 互相依赖成环 = 环上的插件永远不激活(与 Cordis 同口径),原因单独标 'cycle',别让用户以为是没装。
 */
import { cmpVersion, type PluginDependency, type PluginExtendsBase } from '@amadeus-shared/ipc'

/** missing 没装 · blocked 被门禁挡(apiVersion / 应用版本)· version 版本太低 · cycle 互相依赖 ·
 *  off 用户关着 · waiting 开着但没在跑(它自己的前置没齐,或加载失败)。 */
export type UnmetReason = 'missing' | 'blocked' | 'version' | 'cycle' | 'off' | 'waiting'

export interface UnmetDependency {
  dep: PluginDependency
  reason: UnmetReason
  /** 已装上的那个版本(version / blocked 时给)。 */
  have?: string
}

export interface DepNode {
  id: string
  packageId?: string
  version: string
  blocked?: unknown
  requiresPlugins?: PluginDependency[]
  extends?: unknown
}

/** 从 from 顺着声明的前置一路走,能不能走回 target(target 自己是否在环上由调用方传 p.id 判)。 */
function reaches(from: string, target: string, byId: Map<string, DepNode>): boolean {
  const seen = new Set<string>()
  const stack = [from]
  while (stack.length) {
    const raw = stack.pop()!
    const id = byId.get(raw)?.id || raw
    if (id === target) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const d of byId.get(id)?.requiresPlugins ?? []) stack.push(d.id)
  }
  return false
}

/** p 还差哪些前置(空数组 = 齐了)。isActive / wants 由宿主给:正在运行 / 用户想开(偏好)。 */
export function unmetDependencies(
  p: DepNode,
  all: readonly DepNode[],
  isActive: (id: string) => boolean,
  wants: (id: string) => boolean,
): UnmetDependency[] {
  const deps = p.requiresPlugins ?? []
  if (!deps.length) return []
  const byId = pluginDependencyIndex(all)
  const out: UnmetDependency[] = []
  for (const dep of deps) {
    // The virtual app is only a base for UI add-ons, never an installed prerequisite of ordinary plugins.
    const d = dep.id === FORSION_BASE_ID && !isForsionAddon(p) ? undefined : byId.get(dep.id)
    if (!d) out.push({ dep, reason: 'missing' })
    else if (d.blocked) out.push({ dep, reason: 'blocked', have: d.version })
    else if (dep.minVersion && cmpVersion(d.version, dep.minVersion) < 0) out.push({ dep, reason: 'version', have: d.version })
    else if (reaches(d.id, p.id, byId)) out.push({ dep, reason: 'cycle' })
    else if (!isActive(d.id)) out.push({ dep, reason: wants(d.id) ? 'waiting' : 'off' })
  }
  return out
}

/** 前置在前、依赖方在后的顺序;除此之外**保持传入顺序**(来源顺序决定注册顺序 → 功能区 / 命令的排列,不许因为
 *  引入依赖就整体洗牌)。环上的按原顺序排到最后。启动按它,停按它倒过来。 */
export function topoOrder<T extends DepNode>(all: readonly T[]): T[] {
  const byId = pluginDependencyIndex(all)
  const out: T[] = []
  // 'stuck' = 在环上或走得到环:这次排不进,以后也排不进 —— 记死,别从每条路径重新展开(否则成环的分层图是指数级,Codex 10-02)。
  const state = new Map<string, 'visiting' | 'done' | 'stuck'>()
  const visit = (n: T): boolean => {
    const st = state.get(n.id)
    if (st === 'done') return true
    if (st === 'visiting' || st === 'stuck') return false // 环:交给末尾兜底
    state.set(n.id, 'visiting')
    let ok = true
    for (const d of n.requiresPlugins ?? []) {
      const dn = byId.get(d.id)
      if (dn && !visit(dn)) ok = false
    }
    if (!ok) { state.set(n.id, 'stuck'); return false }
    state.set(n.id, 'done')
    out.push(n)
    return true
  }
  for (const n of all) visit(n)
  for (const n of all) if (state.get(n.id) !== 'done') out.push(n)
  return out
}

/** 直接或间接声明了要 id 的那些插件(不含 id 自己)。 */
export function dependentsOf<T extends DepNode>(id: string, all: readonly T[]): T[] {
  const byId = pluginDependencyIndex(all)
  return all.filter((x) => x.id !== id && (x.requiresPlugins ?? []).some((d) => reaches(d.id, id, byId)))
}

/** p 还差的前置,连同这些前置自己还差的(一路往下):A 等 B、B 等 C 时,让 A 跑起来要的是 C。每个 id 只出现一次,环不会绕回来;
 *  同一前置被多方声明时留最高的 minVersion(留低的会把版本不够的商店条目当成能装)。 */
export function unmetClosure<T extends DepNode>(p: T, all: readonly T[], unmetOf: (x: T) => UnmetDependency[]): UnmetDependency[] {
  const byId = pluginDependencyIndex(all)
  const at = new Map<string, number>()
  const out: UnmetDependency[] = []
  const walk = (node: T): void => {
    for (const u of unmetOf(node)) {
      const next = byId.get(u.dep.id)
      const id = next?.id ?? u.dep.id
      if (id === p.id) continue
      const i = at.get(id)
      if (i !== undefined) {
        const had = out[i].dep.minVersion
        if (u.dep.minVersion && (!had || cmpVersion(u.dep.minVersion, had) > 0)) out[i] = u
        continue
      }
      at.set(id, out.length)
      out.push(u)
      if (next) walk(next)
    }
  }
  walk(p)
  return out
}

/** 插件拓展(manifest `extends`,2026-12-05+)算作前置:原插件在前,声明里另写了同一个前置的取较高的 minVersion。
 *  这样装载顺序、连带停(stopWithDependents)、对齐(reconcile)、设置页「缺什么」、商店一键补装都直接复用 requiresPlugins 那一套。
 *  没有 extends → 原样返回同一个数组(不是拓展的插件零变化)。 */
export function withExtendsDeps(requires: PluginDependency[] | undefined, bases: readonly PluginExtendsBase[] | undefined): PluginDependency[] | undefined {
  if (!bases?.length) return requires
  const out: PluginDependency[] = bases.map((b) => {
    const also = requires?.find((r) => r.id === b.id)
    const minVersion = [b.minVersion, also?.minVersion].filter((v): v is string => !!v).sort((x, y) => cmpVersion(y, x))[0]
    return { id: b.id, ...(b.market ?? also?.market ? { market: b.market ?? also?.market } : {}), ...(minVersion ? { minVersion } : {}), ...(b.name ?? also?.name ? { name: b.name ?? also?.name } : {}) }
  })
  for (const r of requires ?? []) if (!bases.some((b) => b.id === r.id)) out.push(r)
  return out
}

/** 拓展的拓展不做(方案第八节):extends 指到的插件自己也带 extends → 这个拓展拒载(blocked 'invalid' + 原因,代码不发)。
 *  按别名表认(商店装的原插件运行身份是 market-<UUID>)。只看没被挡的拓展;一个都没改 → 原样返回同一个数组。 */
export function markAddonChains<T extends { id: string; packageId?: string; extends?: readonly PluginExtendsBase[]; blocked?: string; blockedReason?: string; code: string }>(sources: T[]): T[] {
  if (!sources.some((s) => s.extends?.length && !s.blocked)) return sources
  const byId = pluginDependencyIndex(sources)
  let changed = false
  const out = sources.map((s) => {
    if (s.blocked || !s.extends?.length) return s
    const chained = s.extends.find((b) => { const d = byId.get(b.id); return !!d && d.id !== s.id && !!d.extends?.length })
    if (chained) {
      changed = true
      return { ...s, blocked: 'invalid', blockedReason: `"${chained.id}" is an add-on itself: an add-on can only extend a plugin that is not an add-on`, code: '' } as T
    }
    // 适配拓展(第 2 期第 5 步):两项对到同一个装着的插件(一项写包名、一项写那份安装的 market-<UUID>)→ 拒载,它要两个不同的插件
    const [a, b] = s.extends.length > 1 ? s.extends.map((x) => byId.get(x.id)?.id) : []
    if (a && a === b) {
      changed = true
      return { ...s, blocked: 'invalid', blockedReason: `"${s.extends[0].id}" and "${s.extends[1].id}" are the same installed plugin: an add-on on two plugins needs two different ones`, code: '' } as T
    }
    return s
  })
  return changed ? out : sources
}

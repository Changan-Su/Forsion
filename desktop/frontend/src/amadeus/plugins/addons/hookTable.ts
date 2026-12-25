/**
 * 挂接表(方案 4.2 / 4.3):拓展对原插件做的每一件事落成一条记录。用的那一刻宿主查它合成,
 * 设置页「它碰了什么」、升级体检、命令表的改标题 / 隐藏都读它。
 *
 * 撤销走插件那本账(effectScope.ts):登记时把「怎么撤」交给拓展这一次装载的 scope,拓展停用 / 重载 / 出错时宿主关账,
 * 它的条目一并撤掉 —— 别的拓展和原插件不动。关账之后再来的登记当场撤销(scope.own 的语义),过期续体塞不回幽灵挂接。
 *
 * 只记登记过的事:拓展绕开 ctx.base 直接动界面或文件,表里看不到(4.4「挂接表只能列登记过的事」)。
 */
import type { EffectScope } from '../effectScope'
import type { AddonHookChange, AddonHookInput, AddonHookKind, AddonHookRecord, AddonHookStatus } from './types'

export interface AddonHookTable {
  /** 登记一条,返回撤销函数(幂等)。同时记进 `scope`:那次装载关账时自动撤。 */
  register(input: AddonHookInput, scope: EffectScope): { hook: AddonHookRecord; revoke(): void }
  /** 挂在某个原插件上的(可按种类筛),按登记先后。 */
  byBase(baseId: string, kind?: AddonHookKind): readonly AddonHookRecord[]
  /** 某个拓展登记的(可按种类筛),按登记先后。 */
  byAddon(addonId: string, kind?: AddonHookKind): readonly AddonHookRecord[]
  get(id: string): AddonHookRecord | undefined
  /** 改一条的状态(体检、锚点对上 / 没对上、熔断)。没变不通知。 */
  setStatus(id: string, status: AddonHookStatus): void
  /** 订阅变化;返回退订。订阅者抛错不连累别人。 */
  subscribe(listener: (change: AddonHookChange) => void): () => void
  /** 每次变化加一:订阅者用它做记忆化(没变就复用上一次算出来的东西)。 */
  revision(): number
  /** 同一原插件上几个拓展的先后(第 5 步,设置页拖动排序):给了以后 byBase 按它排(没排过的跟在后面,保持登记先后)。
   *  null = 撤掉,回到登记先后。派发、听事都读 byBase,所以改了顺序不用重起谁。 */
  setOrder(order: ((baseId: string) => readonly string[] | undefined) | null): void
  /** 先后变了:只加 revision(记忆化的订阅者下次重算),不发变化通知(变化通知只说「某一条」)。 */
  orderChanged(): void
}

export function createAddonHookTable(): AddonHookTable {
  const hooks = new Map<string, AddonHookRecord>()
  const listeners = new Set<(change: AddonHookChange) => void>()
  let seq = 0
  let rev = 0
  let order: ((baseId: string) => readonly string[] | undefined) | null = null
  const emit = (change: AddonHookChange): void => {
    rev++
    for (const l of [...listeners]) {
      try { l(change) } catch (e) { console.error('[amadeus] add-on hook listener failed', e) }
    }
  }
  const list = (pred: (h: AddonHookRecord) => boolean): AddonHookRecord[] => [...hooks.values()].filter(pred)
  return {
    register(input, scope) {
      const hook: AddonHookRecord = {
        ...input,
        target: { ...input.target },
        id: `${input.addonId}#${++seq}`,
        generation: scope.generation,
        status: 'ok',
      }
      if (!scope.alive()) return { hook, revoke: () => {} } // 关账之后的登记:不进表
      hooks.set(hook.id, hook)
      let done = false
      const drop = (): void => {
        if (done) return
        done = true
        if (hooks.get(hook.id) === hook) {
          hooks.delete(hook.id)
          emit({ type: 'remove', hook })
        }
      }
      const handle = scope.own('addon-hook', drop, `${hook.kind}:${hook.target.name}`)
      emit({ type: 'add', hook })
      return { hook, revoke: () => handle() }
    },
    byBase(baseId, kind) {
      const out = list((h) => h.baseId === baseId && (!kind || h.kind === kind))
      const ids = order?.(baseId)
      if (!ids?.length || out.length < 2) return out
      const at = (h: AddonHookRecord): number => { const i = ids.indexOf(h.addonId); return i < 0 ? ids.length : i }
      return out.map((h, i) => [h, i] as const).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([h]) => h)
    },
    byAddon: (addonId, kind) => list((h) => h.addonId === addonId && (!kind || h.kind === kind)),
    get: (id) => hooks.get(id),
    setStatus(id, status) {
      const hook = hooks.get(id)
      if (!hook || hook.status === status) return
      hook.status = status
      emit({ type: 'status', hook })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    revision: () => rev,
    setOrder(fn) { order = fn; rev++ },
    orderChanged() { rev++ },
  }
}

/** 宿主里唯一的那张表(每个窗口一张:挂接跟着各窗口自己的插件实例走)。 */
export const addonHooks: AddonHookTable = createAddonHookTable()

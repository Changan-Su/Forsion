import { useSyncExternalStore } from 'react'

/** 按 id 记在组件外的一小份状态:换会话、放大、卸掉再挂回来都还在,同时挂着两处也是同一份。只在这次运行里记。 */
export interface Kept<T> { get(id: string): T | undefined; set(id: string, value: T | undefined): void; use(id: string): T | undefined; /** 从里面算一个值(要是原始类型):变了才重画。 */ pick<R extends string | number | boolean | null>(from: () => R): R; clear(): void }
export function kept<T>(): Kept<T> {
  const all = new Map<string, T>(), subs = new Set<() => void>()
  const on = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f) } }
  return {
    get: (id) => all.get(id),
    set(id, value) { if (value === undefined) { if (!all.delete(id)) return } else all.set(id, value); for (const f of [...subs]) f() },
    use: (id) => useSyncExternalStore(on, () => all.get(id)),
    pick: (from) => useSyncExternalStore(on, from),
    clear: () => all.clear(),
  }
}

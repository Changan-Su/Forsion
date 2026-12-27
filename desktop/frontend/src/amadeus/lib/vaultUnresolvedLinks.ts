// 全库「还没建的笔记」的双链名(`[[` 补全的「未创建」候选,Obsidian 同款:`[[Forsion]]` 写在哪儿都行,没有 Forsion.md
// 也照样能被再次选中)。真源是主进程索引(amadeus.unresolvedLinks,可选接口:缺位端恒空表)。取法同 vaultAliases:
// 面板挂载时取、模块级缓存(下一次挂载先显示缓存再重取),链接关系变了的保存让 noteLinksVersion 一跳也重取。
import { useEffect, useState } from 'react'
import { amadeus } from '../api'
import { usePageStore } from '../store/pageStore'
import type { UnresolvedLink } from '@amadeus-shared/linkIndex'

type Snapshot = { key: string; list: UnresolvedLink[] }
const empty: UnresolvedLink[] = []
let cache: Snapshot | null = null

export function useVaultUnresolvedLinks(enabled = true): UnresolvedLink[] {
  const root = usePageStore((s) => s.vaultRoot)
  const version = usePageStore((s) => s.noteLinksVersion)
  const key = `${root ?? ''}\u0000${version}`
  const [snapshot, setSnapshot] = useState(cache)
  const supported = enabled && !!amadeus?.unresolvedLinks
  // 新版本还没取回来时先用上一份(同库):候选不因为刚存了一次盘就整排闪掉。换库则不沿用。
  const sameRoot = (s: Snapshot | null): boolean => !!s && s.key.split('\u0000')[0] === (root ?? '')
  const source = snapshot?.key === key ? snapshot : cache?.key === key ? cache : sameRoot(cache) ? cache : null
  useEffect(() => {
    if (!supported) return
    // 命中缓存也照样重取一次(先显示缓存):外部编辑器改了没打开的笔记,索引变了,本窗的 noteLinksVersion 却不跳
    // (Codex 评审)。面板只在敲 `[[` 时挂载,一次 IPC 的代价可以接受。
    if (cache?.key === key) setSnapshot(cache)
    let live = true
    void amadeus.unresolvedLinks!().then((list) => {
      if (!live) return
      cache = { key, list: Array.isArray(list) ? list : empty }
      setSnapshot(cache)
    }).catch(() => { if (live) setSnapshot({ key, list: empty }) })
    return () => { live = false }
  }, [key, supported])
  return supported ? source?.list ?? empty : empty
}

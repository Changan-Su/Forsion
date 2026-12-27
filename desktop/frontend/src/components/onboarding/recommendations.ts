import { marketplaceCompatibility } from '../../../../shared/marketplace'
import { isSourceCardId } from '../../../../shared/storeSources'
import type { MarketCard } from '../../types'
import type { Work } from './aboutMe'

export const goals = ['study', 'work', 'create', 'life', 'explorePlugins'] as const
export type Goal = typeof goals[number]
const byWork: Record<Work, Goal> = { study: 'study', research: 'study', writing: 'create', design: 'create', code: 'work', lead: 'work' }
export function initialGoals(works: Work[]): Goal[] {
  return Array.from(new Set(works.map(w => byWork[w])))
}

const topics: Record<Goal, RegExp[]> = {
  study: [/读文献|文献工作台|papers?|zotero/i, /间隔重复|闪卡|flashcards?/i, /公式速录|学习|jupyter|study/i],
  work: [/转写|纪要|transcri|meeting/i, /项目看板|读文献|project|kanban/i, /工作日志|本机活动日志|截图|扫描件|ocr/i],
  create: [/闪念速记|文字速记|memo/i, /视频编辑|video edit/i, /公众号|宣传图|写作|writing|design/i],
  life: [/日记|睡眠|diary|sleep/i, /收藏视频|bookmark/i, /闪念速记|每日回顾|journal/i],
  explorePlugins: [/3D 形象|avatar/i, /参数化建模|jupyter|modeling/i, /中秋|视频编辑器|animation/i],
}
export function recommendable(p: MarketCard, version: string, platform: string): boolean {
  if (p.type !== 'amadeus-plugin' || !p.id || !p.installSlug || isSourceCardId(p.id) || p.origin ||
      p.tags?.some(tag => tag.startsWith('entitlement:')) || p.prereqs?.length || !p.latestVersion) return false
  const status = marketplaceCompatibility(p, version, platform)
  return status === 'compatible' || status === 'unknown'
}

// Interleave purposes, newest first. Match the current catalog, never a pinned list of package IDs.
export function suggestions(items: MarketCard[], choices: Goal[]): MarketCard[] {
  const pool = items.map(item => ({ item, text: [item.name, ...(item.tags ?? []), item.summary?.split(' | ')[0]].join(' ') }))
    .sort((a, b) => b.item.downloads - a.item.downloads)
  const picked = new Set<MarketCard>()
  const limit = Math.max(3, choices.length)
  const groups = [...choices].reverse().map(goal =>
    topics[goal].flatMap(re => pool.filter(p => re.test(p.text)).map(p => p.item)))
  if (!choices.length) for (const p of pool) if (/读文献|收藏视频|闪念速记|日记|pdf|memo/i.test(p.text)) picked.add(p.item)
  for (let i = 0; picked.size < limit && groups.some(group => group[i]); i++) {
    for (const group of groups) if (group[i]) picked.add(group[i])
  }
  for (const p of pool) if (picked.size < limit) picked.add(p.item)
  return [...picked].slice(0, limit)
}

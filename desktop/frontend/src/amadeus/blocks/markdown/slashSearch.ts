import { fuzzyScore } from '../../lib/fuzzy'
import { makePinyinScorer, type PinyinReadings } from '../../lib/nameSearch'
import type { SlashItem } from './MarkdownBlock'

type Command = Pick<SlashItem, 'label' | 'hint' | 'kw'>

const enum Match { Fuzzy, KeywordPinyin, LabelPinyin, KeywordPrefix, VisiblePrefix, ExactKeyword, ExactLabel }

/** Visible prefixes such as Excalidraw outrank shorter hidden keywords such as excel.
 * The best match determines the command's position. Ties retain registration order. */
export function rankSlashItems<T extends Command>(items: T[], query: string, lookup?: PinyinReadings): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return items
  const phonetic = makePinyinScorer(q, lookup)
  const ranked: { item: T; rank: Match; score: number }[] = []
  for (const item of items) {
    const hint = item.hint.toLowerCase()
    let rank = Match.Fuzzy
    let score = -Infinity
    const consider = (kind: Match, value: number) => {
      if (kind > rank || (kind === rank && value > score)) {
        rank = kind
        score = value
      }
    }
    for (const text of [item.label, ...item.kw.split(/\s+/)]) {
      if (!text) continue
      const key = text.toLowerCase()
      const label = text === item.label
      if (key === q) consider(label ? Match.ExactLabel : Match.ExactKeyword, 0)
      else if (key.startsWith(q)) consider(label || key === hint ? Match.VisiblePrefix : Match.KeywordPrefix, -key.length)
      else {
        const hit = phonetic?.(text)
        if (hit != null) consider(label ? Match.LabelPinyin : Match.KeywordPinyin, hit)
        else {
          const fuzzy = fuzzyScore(q, text)
          if (fuzzy !== null) consider(Match.Fuzzy, fuzzy)
        }
      }
    }
    if (score !== -Infinity) ranked.push({ item, rank, score })
  }
  return ranked.sort((a, b) => b.rank - a.rank || b.score - a.score).map(({ item }) => item)
}

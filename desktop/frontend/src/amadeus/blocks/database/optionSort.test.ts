import { describe, expect, it } from 'vitest'
import type { DbRow } from '@amadeus-shared/db/schema'
import { optionRanks } from './optionSort'

describe('单选列排序', () => {
  it('按选项先后,不在选项里的排后面,空的最后', () => {
    const rows = ['乙', '野一', undefined, '甲', '阿野'].map((v, i) => ({ id: String(i), cells: v ? { s: v } : {} })) as DbRow[]
    const rank = optionRanks(rows, { id: 's', options: ['甲', '乙'] }, (v) => String(v ?? ''))
    expect(rows.map(rank).every(Number.isFinite)).toBe(true)
    expect([...rows].sort((a, b) => rank(a) - rank(b)).map((r) => r.cells.s)).toEqual(['甲', '乙', '阿野', '野一', undefined])
  })
})

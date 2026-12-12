/** 白板选区引用的卡片标题:从 boardSelectionQuote 的原文认出白板名与元素数(原文本身不动,模型读的是它)。 */
import { describe, expect, it } from 'vitest'
import { boardSelectionQuote, BOARD_QUOTE_ITEMS } from '../../amadeus/blocks/excalidraw/boardSendToTangu'
import { translate, translateFor } from '../../i18n'
import { boardQuoteSummary } from './quotes'
import { quoteHead } from './QuoteTile'

const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars)
const bounds = { x: 0, y: 0, width: 100, height: 40 }

describe('board quote title', () => {
  it('round-trips boardSelectionQuote: board name and element count', () => {
    const q = boardSelectionQuote('Plans/Release flow.excalidraw.md', { elements: [{ id: 'a', type: 'diamond', text: 'CI 检查' }, { id: 'b', type: 'arrow' }], bounds })
    expect(boardQuoteSummary(q)).toEqual({ path: 'Plans/Release flow.excalidraw.md', name: 'Release flow', count: 2 })
    expect(quoteHead(q, t)).toEqual({ head: 'Release flow · 2 个元素', kind: '白板选区' })
  })

  it('counts the ids past the listed items, and says "1 element" in English', () => {
    const many = Array.from({ length: BOARD_QUOTE_ITEMS + 5 }, (_, i) => ({ id: `e${i}`, type: 'rectangle' }))
    expect(boardQuoteSummary(boardSelectionQuote('Board.excalidraw', { elements: many, bounds }))?.count).toBe(BOARD_QUOTE_ITEMS + 5)
    const one = boardSelectionQuote('Board.excalidraw.md', { elements: [{ id: 'x', type: 'text', text: 'hi' }], bounds })
    const en = (key: string, vars?: Record<string, string | number>) => translateFor("en", key, vars)
    expect(quoteHead(one, en)).toEqual({ head: 'Board · 1 element', kind: 'Board selection' })
  })

  it('anything else keeps the excerpt', () => {
    expect(boardQuoteSummary('[[Notes/Plan.md]]\nregion {"x":0}')).toBeNull()
    expect(boardQuoteSummary('[[Board.excalidraw.md]] and some prose')).toBeNull()
    expect(quoteHead('  some\nquoted   text ', t)).toEqual({ head: 'some quoted text' })
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ current: null as null | { askInChat?: (text: string) => unknown } }))
vi.mock('../../plugins/tanguSeam', () => ({ readTangu: () => probe.current }))

import { BOARD_QUOTE_ITEMS, boardSelectionQuote, sendToTanguProps, type BoardSelectionRef } from './boardSendToTangu'

const ref = (elements: BoardSelectionRef['elements']): BoardSelectionRef => ({ elements, bounds: { x: -10, y: 20, width: 300, height: 140 } })

describe('boardSelectionQuote', () => {
  it('anchors the board, lists type / id / text per element, ends with the region', () => {
    const q = boardSelectionQuote('Plans/Release flow.excalidraw.md', ref([
      { id: 'r1', type: 'rectangle', text: '登录页面' },
      { id: 'a_2', type: 'arrow', text: 'yes\n  no' },
      { id: 'd-3', type: 'freedraw' },
    ]))
    expect(q).toBe([
      '[[Plans/Release flow.excalidraw.md]]',
      '- rectangle r1: 登录页面',
      '- arrow a_2: yes no',
      '- freedraw d-3',
      'region {"x":-10,"y":20,"width":300,"height":140}',
    ].join('\n'))
  })

  it('truncates long text to one short line and caps the element list', () => {
    const many = Array.from({ length: BOARD_QUOTE_ITEMS + 5 }, (_, i) => ({ id: `e${i}`, type: 'text', text: 'x'.repeat(500) }))
    const lines = boardSelectionQuote('B.excalidraw.md', ref(many)).split('\n')
    expect(lines).toHaveLength(1 + BOARD_QUOTE_ITEMS + 2)
    expect(lines[1]).toBe(`- text e0: ${'x'.repeat(79)}…`)
    expect(lines.at(-2)).toBe('… +5')
    expect(lines.at(-1)).toMatch(/^region /)
  })

  it('nothing to quote without a path or elements', () => {
    expect(boardSelectionQuote('', ref([{ id: 'a', type: 'text', text: 't' }]))).toBe('')
    expect(boardSelectionQuote('B.excalidraw.md', ref([]))).toBe('')
  })
})

describe('sendToTanguProps', () => {
  afterEach(() => { probe.current = null })

  it('no prop when the host has no side chat, the board is read-only or has no path', () => {
    expect(sendToTanguProps('B.excalidraw.md', false)).toEqual({})
    probe.current = { askInChat: vi.fn() }
    expect(sendToTanguProps('B.excalidraw.md', true)).toEqual({})
    expect(sendToTanguProps('', false)).toEqual({})
  })

  it('hands the quote to the side chat', () => {
    const askInChat = vi.fn()
    probe.current = { askInChat }
    const { onSendToAgent } = sendToTanguProps('Plans/B.excalidraw.md', false)
    onSendToAgent!(ref([{ id: 'r1', type: 'rectangle', text: 'Login' }]))
    expect(askInChat).toHaveBeenCalledWith('[[Plans/B.excalidraw.md]]\n- rectangle r1: Login\nregion {"x":-10,"y":20,"width":300,"height":140}')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ current: null as null | { askInChat?: (text: string) => unknown } }))
vi.mock('../../plugins/tanguSeam', () => ({ readTangu: () => probe.current }))

import { BOARD_QUOTE_ITEMS, boardSelectionQuote, sendToTanguProps, type BoardSelectionRef } from './boardSendToTangu'

const ref = (elements: BoardSelectionRef['elements']): BoardSelectionRef => ({ elements, bounds: { x: -10, y: 20, width: 300, height: 140 } })

describe('boardSelectionQuote', () => {
  it('anchors the board, then the region, then type / id / text per element', () => {
    const q = boardSelectionQuote('Plans/Release flow.excalidraw.md', ref([
      { id: 'r1', type: 'rectangle', text: '登录页面' },
      { id: 'a_2', type: 'arrow', text: 'yes\n  no' },
      { id: 'd-3', type: 'freedraw' },
    ]))
    expect(q).toBe([
      '[[Plans/Release flow.excalidraw.md]]',
      'region {"x":-10,"y":20,"width":300,"height":140}',
      '- rectangle r1: 登录页面',
      '- arrow a_2: yes no',
      '- freedraw d-3',
    ].join('\n'))
  })

  it('a flat selection still gets a region board_read accepts (width / height at least 1)', () => {
    const q = boardSelectionQuote('B.excalidraw.md', { elements: [{ id: 'h', type: 'line' }], bounds: { x: 0, y: 5, width: 100, height: 0 } })
    expect(q.split('\n')[1]).toBe('region {"x":0,"y":5,"width":100,"height":1}')
  })

  it('truncates long text to one short line; past the list cap the rest are ids only', () => {
    const many = Array.from({ length: BOARD_QUOTE_ITEMS + 5 }, (_, i) => ({ id: `e${i}`, type: 'text', text: 'x'.repeat(500) }))
    const lines = boardSelectionQuote('B.excalidraw.md', ref(many)).split('\n')
    expect(lines).toHaveLength(2 + BOARD_QUOTE_ITEMS + 1)
    expect(lines[2]).toBe(`- text e0: ${'x'.repeat(79)}…`)
    expect(lines.at(-1)).toBe(`ids ${JSON.stringify(['e60', 'e61', 'e62', 'e63', 'e64'])}`)
  })

  it('stays under the cap without cutting an id in half', () => {
    const huge = Array.from({ length: 3000 }, (_, i) => ({ id: `element-id-${String(i).padStart(8, '0')}`, type: 'freedraw' }))
    const q = boardSelectionQuote('B.excalidraw.md', ref(huge))
    expect(q.length).toBeLessThanOrEqual(20_000)
    const ids = JSON.parse(q.split('\n').at(-1)!.slice('ids '.length)) as string[]
    expect(ids[0]).toBe('element-id-00000060')
    expect(ids.every((id) => /^element-id-\d{8}$/.test(id))).toBe(true)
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
    expect(askInChat).toHaveBeenCalledWith('[[Plans/B.excalidraw.md]]\nregion {"x":-10,"y":20,"width":300,"height":140}\n- rectangle r1: Login')
  })
})

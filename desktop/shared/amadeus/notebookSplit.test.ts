import { expect, it } from 'vitest'
import { DEFAULT_BOARD, PAPERS, pageRect, readBoard, writeBoard, type BoardSettings } from './excalidraw/board'
import { blankDrawing, parseDrawing } from './excalidraw/format'
import { splitBoard } from './notebookSplit'

const el = (id: string, x: number, y: number, more: Record<string, unknown> = {}) => ({ id, type: 'rectangle', x, y, width: 40, height: 30, angle: 0, isDeleted: false, groupIds: [], frameId: null, ...more })
const stroke = (id: string, x: number, y: number, points: number[][]) => el(id, x, y, { type: 'freedraw', points })
const board = (elements: unknown[], s: Partial<BoardSettings> = {}, more: Record<string, unknown> = {}): string =>
  writeBoard(blankDrawing(JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: { viewBackgroundColor: '#fffbe6' }, files: {}, ...more })), { ...DEFAULT_BOARD, ...PAPERS.lined, paper: 'A4', ...s })
const scenes = (source: string) => splitBoard(source)!.map((text) => JSON.parse(parseDrawing(text)!.sceneJson))
const ids = (source: string): string[] => scenes(source).map((s) => s.elements.map((e: { id: string }) => e.id).join('+'))
const S = { ...DEFAULT_BOARD, paper: 'A4' } as BoardSettings
const step = pageRect(S, 1)!.y
const height = pageRect(S, 0)!.h

it('puts every element on its page at the same place on the paper', () => {
  const source = board([el('a', 50, 60), el('b', 70, step + 80), el('c', 90, -step + 100)])
  expect(ids(source)).toEqual(['c', 'a', 'b'])
  expect(scenes(source).map((s) => s.elements[0]).map(({ x, y }) => [x, Math.round(y)])).toEqual([[90, 100], [50, 60], [70, 80]])
})

it('keeps the paper, the background and the order of the elements, one page to a file', () => {
  const pages = splitBoard(board([el('a', 50, 60), el('b', 10, 20)], { landscape: true, pageLast: 1, gridOpacity: 60 }))!
  expect(pages).toHaveLength(2)
  for (const p of pages) expect(readBoard(p)).toMatchObject({ paper: 'A4', landscape: true, gridH: 32, gridOpacity: 60, flow: 'v', pageFirst: 0, pageLast: 0 })
  const [one] = scenes(board([el('a', 50, 60), el('b', 10, 20)]))
  expect(one.appState.viewBackgroundColor).toBe('#fffbe6')
  expect(one.elements.map((e: { id: string }) => e.id)).toEqual(['a', 'b'])
})

it('keeps blank pages, before, between and after', () => {
  expect(ids(board([el('a', 50, 2 * step + 60)], { pageFirst: -1, pageLast: 3 }))).toEqual(['', '', '', 'a', ''])
  expect(ids(board([]))).toEqual([''])
})

it('cuts pages laid out side by side too', () => {
  const side = pageRect({ ...S, flow: 'h' }, 1)!.x
  const [, two] = scenes(board([el('a', 5, 5), el('b', side + 12, 34)], { flow: 'h' }))
  expect(two.elements[0]).toMatchObject({ id: 'b', y: 34 })
  expect(two.elements[0].x).toBeCloseTo(12)
})

it('gives a stroke over the gap to the page it was started on, uncut', () => {
  const down = stroke('down', 100, height - 20, [[0, 0], [5, 120]])
  const up = stroke('up', 200, step + 20, [[0, 0], [5, -140]])
  const [one, two] = scenes(board([down, up]))
  expect(one.elements.map((e: { id: string }) => e.id)).toEqual(['down'])
  expect(two.elements.map((e: { id: string }) => e.id)).toEqual(['up'])
  expect(one.elements[0].points).toEqual([[0, 0], [5, 120]])
})

it('never splits a group, a frame with its content, or a box with its text', () => {
  const page = (els: unknown[]): string[] => ids(board(els))
  expect(page([el('g1', 10, height - 40, { groupIds: ['g'] }), el('g2', 10, step + 40, { groupIds: ['g'] })])).toEqual(['g1+g2', ''])
  expect(page([el('in', 10, step + 40, { frameId: 'f' }), el('f', 5, height - 60, { type: 'frame', height: 400 })])).toEqual(['in+f', ''])
  expect(page([el('box', 10, height - 20, { height: 120 }), el('text', 12, step + 5, { type: 'text', containerId: 'box' })])).toEqual(['box+text', ''])
})

it('takes each picture only to the page that shows it', () => {
  const files = { f1: { id: 'f1', dataURL: 'data:1' }, f2: { id: 'f2', dataURL: 'data:2' } }
  const pages = scenes(board([el('i1', 5, 5, { type: 'image', fileId: 'f1' }), el('i2', 5, step + 5, { type: 'image', fileId: 'f2' })], {}, { files }))
  expect(pages.map((s) => Object.keys(s.files))).toEqual([['f1'], ['f2']])
})

it("carries Obsidian's list of picture files, only the rows a page uses", () => {
  const source = board([el('i1', 5, 5, { type: 'image', fileId: 'aa' }), el('i2', 5, step + 5, { type: 'image', fileId: 'bb' })])
    .replace('\n## Drawing\n', '\n# Excalidraw Data\n\n## Embedded Files\naa: [[cat.png]]\n\nbb: [[dog.png]]\n\n%%\n## Drawing\n')
  const [one, two] = splitBoard(source)!
  expect(one).toContain('aa: [[cat.png]]')
  expect(one).not.toContain('dog.png')
  expect(two).toContain('bb: [[dog.png]]')
  for (const p of [one, two]) expect(parseDrawing(p)).not.toBeNull()
})

it('unhooks an arrow from what went to another page, and keeps it from what did not', () => {
  const arrow = { ...stroke('arrow', 60, 40, [[0, 0], [10, step]]), type: 'arrow', startBinding: { elementId: 'a' }, endBinding: { elementId: 'b' } }
  const [one, two] = scenes(board([el('a', 50, 10, { boundElements: [{ id: 'arrow', type: 'arrow' }] }), el('b', 50, step + 60, { boundElements: [{ id: 'arrow', type: 'arrow' }] }), arrow]))
  expect(one.elements.find((e: { id: string }) => e.id === 'arrow')).toMatchObject({ startBinding: { elementId: 'a' }, endBinding: null })
  expect(two.elements[0].boundElements).toEqual([])
})

it('leaves out what was deleted', () => {
  expect(ids(board([el('a', 5, 5), el('gone', 5, 4 * step, { isDeleted: true })]))).toEqual(['a'])
})

it('says no to an infinite canvas and to a file it cannot read', () => {
  expect(splitBoard(board([el('a', 5, 5)], { paper: null }))).toBeNull()
  expect(splitBoard('# just a note')).toBeNull()
  expect(splitBoard(writeBoard(blankDrawing('{ broken }'), { ...DEFAULT_BOARD, paper: 'A4' }))).toBeNull()
})

it('sends an arrow with a label, and a turned stroke, to the page they start on', () => {
  const arrow = el('arrow', 200, step + 20, { type: 'arrow', points: [[0, 0], [5, -140]], boundElements: [{ id: 'label', type: 'text' }] })
  const label = el('label', 200, height - 30, { type: 'text', containerId: 'arrow' })
  expect(ids(board([arrow, label]))).toEqual(['', 'arrow+label'])
  // Turned by half a circle, the first point is at the bottom
  expect(ids(board([stroke('turned', 200, height - 20, [[0, 0], [5, 120]]) , { ...stroke('half', 100, height - 20, [[0, 0], [5, 120]]), angle: Math.PI }]))).toEqual(['turned', 'half'])
})

it('keeps text with the container that names it, and drops references to what is gone', () => {
  const [one] = scenes(board([el('boxed', 50, height - 20, { boundElements: [{ id: 'words', type: 'text' }] }), el('words', 55, step + 5, { type: 'text' }), el('stray', 10, 10, { frameId: 'gone', containerId: 'gone' })]))
  expect(one.elements.map((e: { id: string }) => e.id)).toEqual(['boxed', 'words', 'stray'])
  expect(one.elements[2]).toMatchObject({ frameId: null, containerId: null })
})

it('refuses a scene it cannot make sense of', () => {
  const text = (scene: unknown): string => writeBoard(blankDrawing(JSON.stringify(scene)), { ...S, ...PAPERS.lined })
  expect(splitBoard(text({}))).toBeNull()
  expect(splitBoard(board([null]))).toBeNull()
  expect(splitBoard(board([el('a', 1, 1), el('a', 2, 2)]))).toBeNull()
  expect(splitBoard(board([el('a', 1, null as unknown as number)]))).toBeNull()
  expect(splitBoard(board([el('a', 1, 1), el('far', 1, 1e15)]))).toBeNull()
})

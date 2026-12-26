import { expect, it } from 'vitest'
import { DEFAULT_BOARD, PAPERS } from '@forsion/xuan/geometry'
import { colorOf, matrixOf, moved, paperOps, pathOps, turnOf } from './pagePdf'

const res = { state: (f: number, s: number, m = false) => `S${f}-${s}${m ? 'm' : ''}` }

it('writes a pen stroke as curves, not points', () => {
  expect(pathOps('M 0,0 Q 3,3 6,0 9,-3 12,0 Z')).toBe(['0 0 m', '2 2 4 2 6 0 c', '8 -2 10 -2 12 0 c', 'h'].join('\n'))
})

it('reads relative, repeated and shorthand commands', () => {
  expect(pathOps('m1 1 2 0h3v4l-1-1')).toBe(['1 1 m', '3 1 l', '6 1 l', '6 5 l', '5 4 l'].join('\n'))
  expect(pathOps('M0 0C0 1 1 2 2 2S4 1 4 0')).toBe(['0 0 m', '0 1 1 2 2 2 c', '3 2 4 1 4 0 c'].join('\n'))
  expect(pathOps('M0 0L.5.5-1e1 2')).toBe(['0 0 m', '0.5 0.5 l', '-10 2 l'].join('\n'))
})

it('refuses what it cannot draw instead of drawing something else', () => {
  expect(() => pathOps('M0 0A1 1 0 0 1 2 2')).toThrow('not supported')
  expect(() => pathOps('M0 0L1')).toThrow('Unreadable')
  expect(() => matrixOf('skewX(3)')).toThrow('not supported')
  expect(() => colorOf('url(#gradient)')).toThrow('not supported')
})

it('turns around the point the engine names', () => {
  const [a, b, c, d, e, f] = matrixOf('translate(10 20) rotate(90 5 5)')
  const at = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f].map((n) => Math.round(n * 1000) / 1000)
  expect(at(5, 5)).toEqual([15, 25])
  expect(at(10, 5)).toEqual([15, 30])
})

it('moves a clip without changing the coordinate system in the middle of a path', () => {
  expect(moved('1 2 m\n3 4 5 6 7 8 c\nh', matrixOf('translate(10 0) scale(2)'))).toBe('12 4 m\n16 8 20 12 24 16 c\nh')
})

it('reads the colours the engine writes', () => {
  expect(colorOf('#fff')).toEqual({ r: 1, g: 1, b: 1, a: 1 })
  expect(colorOf('#00000080')!.a).toBeCloseTo(0.5, 1)
  expect(colorOf('rgba(255, 0, 0, 0.5)')).toEqual({ r: 1, g: 0, b: 0, a: 0.5 })
  expect(colorOf('transparent')).toBeNull()
})

it('draws each paper: lines, squares, dots, Cornell, and nothing on a blank one', () => {
  const of = (kind: keyof typeof PAPERS, more = {}) => paperOps({ ...DEFAULT_BOARD, ...PAPERS[kind], paper: 'A4', ...more }, res)
  const count = (text: string, what: RegExp) => text.match(what)?.length ?? 0
  expect(count(of('lined'), / re f/g)).toBe(Math.floor(1122.5 / 32))
  expect(count(of('grid'), / re f/g)).toBe(Math.floor(1122.5 / 20) + Math.floor(793.7 / 20))
  expect(count(of('dots'), / m /g)).toBe(Math.floor(1122.5 / 24) * Math.floor(793.7 / 24))
  expect(of('cornell')).toContain('0.72549 0.72549 0.768627 rg')
  expect(of('blank')).toBe('')
  expect(of('lined', { gridOpacity: 40 })).toContain('/S0.4-0.4m gs')
})

it('reads percentages in colours', () => {
  expect(colorOf('rgba(100%, 0%, 50%, 25%)')).toEqual({ r: 1, g: 0, b: 0.5, a: 0.25 })
})

it('reads which way up a photo was taken', () => {
  const exif = (le: boolean, value: number): Uint8Array => {
    const two = (n: number): number[] => (le ? [n & 255, n >> 8] : [n >> 8, n & 255])
    const four = (n: number): number[] => (le ? [...two(n), 0, 0] : [0, 0, ...two(n)])
    const body = [...[0x45, 0x78, 0x69, 0x66, 0, 0], ...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...two(42), ...four(8), ...two(1), ...two(0x0112), ...two(3), ...four(1), ...two(value), 0, 0]
    return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xe1, 0, body.length + 2, ...body, 0xff, 0xda])
  }
  expect([turnOf(exif(true, 6)), turnOf(exif(false, 8))]).toEqual([6, 8])
  expect(turnOf(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1)
  expect(turnOf(Uint8Array.from([0xff, 0xd8]))).toBe(1)
})

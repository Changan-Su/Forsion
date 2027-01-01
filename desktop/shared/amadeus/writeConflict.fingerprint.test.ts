import { describe, expect, it, vi } from 'vitest'
import { textFingerprint, warmFingerprint } from './writeConflict'

/** 对照实现:指纹跨进程、跨版本比对,结果必须和它逐字相同。 */
function reference(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${text.length.toString(36)}-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`
}
const big = (seed: string, n: number): string => Array.from({ length: n }, (_, i) => `${seed}${i}画`).join('')

describe('textFingerprint', () => {
  it('小文本、大文本、分段算、重复算都是同一个值', async () => {
    for (const text of ['', 'a', '画板🖊', big('x', 1000), big('y', 90_000)]) {
      expect(textFingerprint(text)).toBe(reference(text))
      expect(textFingerprint(text)).toBe(reference(text))
    }
    const sliced = big('z', 90_000)
    const pause = vi.fn(async () => {})
    await warmFingerprint(sliced, pause)
    expect(pause).toHaveBeenCalled()
    expect(textFingerprint(sliced)).toBe(reference(sliced))
  })
  it('同样长、只差一个字的大文本不会拿错', () => {
    const a = big('q', 20_000), b = `${a.slice(0, -1)}!`
    textFingerprint(a)
    expect(textFingerprint(b)).toBe(reference(b))
    expect(textFingerprint(b)).not.toBe(textFingerprint(a))
  })
})

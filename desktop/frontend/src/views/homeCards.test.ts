import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadHomeCards } from './homeCards'

describe('loadHomeCards', () => {
  const KEY = 'forsion_home_cards_v1'
  function storage(raw: string | null): { writes: string[]; get(): string | null } {
    const store = new Map<string, string>(raw === null ? [] : [[KEY, raw]])
    const writes: string[] = []
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { writes.push(k); store.set(k, v) },
      removeItem: (k: string) => { writes.push(k); store.delete(k) },
    })
    return { writes, get: () => store.get(KEY) ?? null }
  }
  afterEach(() => vi.unstubAllGlobals())

  it('reads what was chosen and writes nothing', () => {
    const st = storage('["space:tangu","rb-market"]')
    expect(loadHomeCards()).toEqual(['space:tangu', 'rb-market'])
    expect(st.writes).toEqual([])
  })
  it('never chosen: null', () => {
    const st = storage(null)
    expect(loadHomeCards()).toBeNull()
    expect(st.writes).toEqual([])
  })
  it('a stored value that does not parse, or is not a list, reads as never chosen and stays on disk as it is', () => {
    for (const raw of ['{not json', '{"cards":["space:tangu"]}', '"space:tangu"']) {
      const st = storage(raw)
      expect(loadHomeCards()).toBeNull()
      expect(st.writes).toEqual([])
      expect(st.get()).toBe(raw)
    }
  })
})

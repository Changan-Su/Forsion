import { expect, it, vi } from 'vitest'
import { localOverrides, readLayout, writeLayout, type LocalLayout } from './combinedLocal'

it('keeps single-pane presets per placement without overwriting unknown data', () => {
  const map = new Map()
  vi.stubGlobal('localStorage', { getItem: (k: string) => map.get(k) ?? null, setItem: map.set.bind(map), removeItem: map.delete.bind(map) })
  try {
    const layout: LocalLayout = { version: 1, layout: { sources: ['self'], left: 'week', linked: false }, summary: true, source: '' }
    expect(writeLayout('card', null, layout)).toBe(true)
    expect(readLayout('card')?.data).toEqual(layout)
    const shared = { right: 'list', mappings: [{ source: 'self', done: 'new' }] }
    expect({ ...shared, ...localOverrides(readLayout('card')!.data) }).toMatchObject({ right: undefined, mappings: undefined })
    expect(readLayout('note')?.data).toBeNull()
    expect(writeLayout('card', null, null)).toBe(false)
    expect(writeLayout('card', readLayout('card')!.raw, null)).toBe(true)
    map.set('forsion.db.layout.card', '{')
    expect(readLayout('card')).toBeNull()
    expect(writeLayout('card', null, layout)).toBe(false)
    expect(map.get('forsion.db.layout.card')).toBe('{')
  } finally { vi.unstubAllGlobals() }
})

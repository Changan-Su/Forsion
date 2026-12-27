import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ renderer: null as { pages?: { version: 1; vertical?: 1 } } | null, opens: 0, fail: false }))

vi.mock('./xuanSource', () => ({
  packagedXuanSource: () => ({ version: '1', base: 'https://test/excalidraw/' }),
  resolveXuanSource: async () => ({ version: '1', base: 'https://test/excalidraw/' }),
}))
vi.mock('./xuanAssets', () => ({ loadXuanAsset: async () => {} }))

beforeEach(() => {
  vi.resetModules()
  h.renderer = { pages: { version: 1, vertical: 1 } }
  h.opens = 0
  h.fail = false
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('document', { querySelectorAll: () => [], addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('ForsionXuanRenderer', {
    version: '1',
    open: async () => { h.opens++; if (h.fail) throw new Error('unavailable'); return h.renderer },
  })
})

describe('xuan notebook scroll capability', () => {
  it('retries after a failed first load and sees vertical support on the second load', async () => {
    const { xuanCanScroll } = await import('./xuanRuntime')
    h.fail = true
    expect(await xuanCanScroll()).toBe(false)
    h.fail = false
    h.renderer = { pages: { version: 1, vertical: 1 } }
    expect(await xuanCanScroll()).toBe(true)
    expect(h.opens).toBe(2)
  }, 15000)

  it('reports false for old or unavailable renderers without throwing', async () => {
    h.renderer = { pages: { version: 1 } }
    const runtime = await import('./xuanRuntime')
    expect(await runtime.xuanCanScroll()).toBe(false)

    vi.resetModules()
    vi.stubGlobal('ForsionXuanRenderer', { version: '1', open: async () => { throw new Error('unavailable') } })
    const failed = await import('./xuanRuntime')
    await expect(failed.xuanCanScroll()).resolves.toBe(false)
  })
})

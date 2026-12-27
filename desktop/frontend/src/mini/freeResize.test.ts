import { afterEach, expect, it, vi } from 'vitest'
import type { MiniFreeResizeLayout } from '../../../shared/miniFreeResize'
import { installMiniFreeResize } from './freeResize'

afterEach(() => vi.unstubAllGlobals())

it('waits for two paint frames after the compact viewport is observable', () => {
  const ack = vi.fn()
  const frames: FrameRequestCallback[] = []
  let receive!: (layout: MiniFreeResizeLayout) => void
  vi.stubGlobal('window', {
    tangu: {
      onMiniFreeResizeLayout: (fn: typeof receive) => { receive = fn },
      miniFreeResizePainted: ack,
    },
  })
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('innerWidth', 540)
  vi.stubGlobal('innerHeight', 440)
  const paint = () => { frames.shift()!(0) }
  const off = installMiniFreeResize()

  receive({ id: 11, rect: null, viewport: { width: 460, height: 400 } })
  paint()
  vi.stubGlobal('innerWidth', 460)
  vi.stubGlobal('innerHeight', 400)
  paint()
  paint()
  expect(ack).not.toHaveBeenCalled()
  paint()
  expect(ack).toHaveBeenCalledExactlyOnceWith(11)
  off()
})

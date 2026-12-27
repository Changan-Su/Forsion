import { describe, expect, it, vi } from 'vitest'
import { createForeground } from './foregroundWin'
import type { Library } from './nativeFiles'

const ME = 42
const user32 = (front: number) => (): Library => ({
  func: (signature) => (...args) => {
    if (signature.includes('GetForegroundWindow')) return front
    ;(args[1] as number[])[0] = args[0] === 7 ? ME : 1
    return 1
  },
})

describe('foreground', () => {
  it('前台窗口是别的进程的,就不算在前台', () => {
    expect(createForeground({ platform: 'win32', pid: ME, load: user32(9) }).owned()).toBe(false)
    expect(createForeground({ platform: 'win32', pid: ME, load: user32(7) }).owned()).toBe(true)
  })

  it('别的平台不碰原生库;原生库起不来时照旧当在前台,而且只试一次', () => {
    const load = vi.fn((): Library => { throw new Error('missing') })
    expect(createForeground({ platform: 'darwin', pid: ME, load }).owned()).toBe(true)
    expect(load).not.toHaveBeenCalled()
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = createForeground({ platform: 'win32', pid: ME, load })
    expect(f.owned()).toBe(true); expect(f.owned()).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)
    quiet.mockRestore()
  })
})

import { expect, it, vi } from 'vitest'
import { installLocalUnitTaskbarIcon, resetLocalUnitsForTest } from './localUnits'

const renderIcon = vi.hoisted(() => vi.fn(async () => 'image'))
vi.mock('../spaceShortcut', () => ({ renderAppIconPng: renderIcon }))

it('retries a refused icon on focus and renders the folder glyph after a marker edit', async () => {
  let glyph = '🚀'
  let changed = () => {}
  let focused = () => {}
  let finishFirstAttempt: (success: boolean) => void = () => {}
  const setTaskbarIcon = vi.fn(async () => true).mockImplementationOnce(
    () => new Promise<boolean>((resolve) => { finishFirstAttempt = resolve }),
  )
  const list = async () => ({
    self: { kind: 'folder', id: 'fixture', name: 'Unit', icon: glyph },
    units: [], registry: 'ok', defaultParent: '', defaultParentDisplay: '',
  })
  vi.stubGlobal('window', { tangu: {
    localUnits: { list, setTaskbarIcon, onChanged: (cb: () => void) => { changed = cb; return () => {} } },
    onWindowFocused: (cb: () => void) => { focused = cb; return () => {} },
  } })
  try {
    installLocalUnitTaskbarIcon()
    await vi.waitFor(() => expect(setTaskbarIcon).toHaveBeenCalledTimes(1))
    focused()
    finishFirstAttempt(false)
    await vi.waitFor(() => expect(setTaskbarIcon).toHaveBeenCalledTimes(2))
    expect(setTaskbarIcon).toHaveBeenLastCalledWith('🚀', 'image')

    glyph = ''
    changed()
    await vi.waitFor(() => expect(setTaskbarIcon).toHaveBeenCalledTimes(3))
    expect(setTaskbarIcon).toHaveBeenLastCalledWith('', 'image')
    expect(renderIcon).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'component' }))
  } finally {
    resetLocalUnitsForTest()
    vi.unstubAllGlobals()
  }
})

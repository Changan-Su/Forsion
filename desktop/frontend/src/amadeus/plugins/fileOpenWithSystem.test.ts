import { describe, expect, it, vi } from 'vitest'
import { fileOpenWithSystem } from './fileOpenWithSystem'

describe('file.openWithSystem', () => {
  it('vault files go through openVaultFile with the mounted path only', async () => {
    const bridge = { openVaultFile: vi.fn(async () => {}), openExternalWithSystem: vi.fn(async () => true) }
    const h = fileOpenWithSystem('Docs/Report.docx', false, bridge)
    expect(h.open!.length).toBe(0) // takes no path: always the mounted file
    expect(await h.open!()).toBe(true)
    expect(bridge.openVaultFile).toHaveBeenCalledWith('Docs/Report.docx')
    expect(bridge.openExternalWithSystem).not.toHaveBeenCalled()
  })

  it('external files go through the main-process bridge; a refusal or rejection is false', async () => {
    const bridge = { openVaultFile: vi.fn(async () => {}), openExternalWithSystem: vi.fn(async () => true) }
    const h = fileOpenWithSystem('/tmp/Deck.pptx', true, bridge)
    expect(await h.open!()).toBe(true)
    expect(bridge.openExternalWithSystem).toHaveBeenCalledWith('/tmp/Deck.pptx')
    expect(bridge.openVaultFile).not.toHaveBeenCalled()
    bridge.openExternalWithSystem.mockResolvedValueOnce(false)
    expect(await h.open!()).toBe(false)
    bridge.openExternalWithSystem.mockRejectedValueOnce(new Error('Expected a regular Office file'))
    expect(await h.open!()).toBe(false)
  })

  it('absent without a host bridge; dead after the view closes', async () => {
    expect(fileOpenWithSystem('/tmp/a.docx', true, { openVaultFile: vi.fn() }).open).toBeUndefined()
    expect(fileOpenWithSystem('a.docx', false, {}).open).toBeUndefined()
    const bridge = { openVaultFile: vi.fn(async () => {}) }
    const h = fileOpenWithSystem('a.docx', false, bridge)
    h.dispose()
    expect(await h.open!()).toBe(false)
    expect(bridge.openVaultFile).not.toHaveBeenCalled()
  })
})

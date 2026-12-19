import { describe, expect, it, vi } from 'vitest'
import { fileOpenWithSystem, systemOpener } from './fileOpenWithSystem'

const mkBridge = () => ({ openVaultFile: vi.fn(async () => {}), openVaultFileWithSystem: vi.fn(async () => true), openExternalWithSystem: vi.fn(async () => true) })

describe('file.openWithSystem', () => {
  it('vault files go through the main-process vault bridge with the mounted path only (not openVaultFile)', async () => {
    const bridge = mkBridge()
    const h = fileOpenWithSystem('Docs/Report.docx', false, bridge, true)
    expect(h.open!.length).toBe(0) // takes no path: always the mounted file
    expect(await h.open!()).toBe(true)
    expect(bridge.openVaultFileWithSystem).toHaveBeenCalledWith('Docs/Report.docx')
    expect(bridge.openVaultFile).not.toHaveBeenCalled()
    expect(bridge.openExternalWithSystem).not.toHaveBeenCalled()
  })

  it('external files go through the main-process bridge; a refusal, rejection or non-true result is false', async () => {
    const bridge = mkBridge()
    const h = fileOpenWithSystem('/tmp/Deck.pptx', true, bridge, true)
    expect(await h.open!()).toBe(true)
    expect(bridge.openExternalWithSystem).toHaveBeenCalledWith('/tmp/Deck.pptx')
    expect(bridge.openVaultFileWithSystem).not.toHaveBeenCalled()
    bridge.openExternalWithSystem.mockResolvedValueOnce(false)
    expect(await h.open!()).toBe(false)
    bridge.openExternalWithSystem.mockRejectedValueOnce(new Error('Expected a regular Office file'))
    expect(await h.open!()).toBe(false)
    bridge.openExternalWithSystem.mockResolvedValueOnce(undefined as unknown as boolean)
    expect(await h.open!()).toBe(false)
  })

  it('only a desktop local vault offers it: web / mobile bridges (openVaultFile only) and online vaults get none', () => {
    // web / mobile: openVaultFile exists (browser tab / no-op) but is not a native open, so no button
    expect(systemOpener('a.docx', false, { openVaultFile: vi.fn() } as never, true)).toBeUndefined()
    expect(systemOpener('/tmp/a.docx', true, {}, true)).toBeUndefined()
    // desktop online vault: the bridge methods may be present, the vault is not local
    expect(systemOpener('a.docx', false, mkBridge(), false)).toBeUndefined()
    expect(systemOpener('/tmp/a.docx', true, mkBridge(), false)).toBeUndefined()
    expect(fileOpenWithSystem('a.docx', false, mkBridge(), false).open).toBeUndefined()
  })

  it('dead after the view closes', async () => {
    const bridge = mkBridge()
    const h = fileOpenWithSystem('a.docx', false, bridge, true)
    h.dispose()
    expect(await h.open!()).toBe(false)
    expect(bridge.openVaultFileWithSystem).not.toHaveBeenCalled()
  })
})

// ctx.app.commitBytes / readVersioned / documentId / listVersions / readVersion (2026-12-19): thin pass-through to the desktop
// doc:* channels. Pinned: (1) absent when the bridge has no docCommit (web / mobile / old desktop) — never a blind writeBytes
// stand-in; (2) a disabled plugin's commit rejects instead of resolving like writeBytes does; (3) the vault root goes along.
// Negative control (run): mount commitBytes whenever saveVaultBytes exists → (1) red.
import { describe, expect, it, beforeEach, vi } from 'vitest'

const bridge: { current: Record<string, unknown> | undefined } = { current: undefined }
vi.mock('../api', () => ({
  get amadeus() {
    return bridge.current
  },
}))

const { usePluginStore } = await import('./pluginStore')
const { usePageStore } = await import('../store/pageStore')
type Ctx = import('./types').PluginContext

function ctxOf(id: string): Ctx {
  let ref: Ctx | null = null
  usePluginStore.setState({ initialized: false, plugins: [], activeIds: [], disabledIds: [], disposers: {} })
  usePluginStore.getState().init([{ id, name: id, version: '0', setup: (c) => { ref = c } }])
  return ref!
}

describe('ctx.app conditional document write', () => {
  beforeEach(() => {
    bridge.current = undefined
    usePageStore.setState({ vaultRoot: '/vault-doc' })
  })

  it('absent without the desktop doc channels, even when writeBytes exists', () => {
    bridge.current = { saveVaultBytes: vi.fn(), readVaultBytes: vi.fn(), listFiles: vi.fn().mockResolvedValue([]) }
    const ctx = ctxOf('doc-absent')
    expect(ctx.app.writeBytes).toBeTypeOf('function')
    expect(ctx.app.commitBytes).toBeUndefined()
    expect(ctx.app.readVersioned).toBeUndefined()
    expect(ctx.app.documentId).toBeUndefined()
    expect(ctx.app.listVersions).toBeUndefined()
  })

  it('passes bytes, expected version and vault root through; results come back unchanged', async () => {
    const docCommit = vi.fn().mockResolvedValue({ ok: false, reason: 'version-mismatch', current: 'b'.repeat(64) })
    const docRead = vi.fn().mockResolvedValue({ ok: false, reason: 'unreadable', error: 'EACCES' })
    bridge.current = { docCommit, docRead, docId: vi.fn().mockResolvedValue('d-x'), listFiles: vi.fn().mockResolvedValue([]) }
    const ctx = ctxOf('doc-pass')
    const sub = new Uint8Array([9, 1, 2, 3]).subarray(1)
    const r = await ctx.app.commitBytes!('a.docx', sub, { expected: 'a'.repeat(64) })
    expect(r).toEqual({ ok: false, reason: 'version-mismatch', current: 'b'.repeat(64) })
    const [p, sent, opts] = docCommit.mock.calls[0]
    expect(p).toBe('a.docx')
    expect(Array.from(sent as Uint8Array)).toEqual([1, 2, 3])
    expect((sent as Uint8Array).buffer.byteLength).toBe(3)
    expect(opts).toEqual({ expected: 'a'.repeat(64), root: '/vault-doc' })
    expect(await ctx.app.readVersioned!('a.docx')).toEqual({ ok: false, reason: 'unreadable', error: 'EACCES' })
    expect(await ctx.app.documentId!('a.docx')).toBe('d-x')
  })

  it('a missing expected is refused before reaching the host', async () => {
    const docCommit = vi.fn()
    bridge.current = { docCommit }
    const ctx = ctxOf('doc-noexpected')
    await expect(ctx.app.commitBytes!('a.docx', new Uint8Array([1]), {} as never)).rejects.toThrow(/expected/)
    expect(docCommit).not.toHaveBeenCalled()
  })

  it('after the plugin is disabled, commit rejects (no silent success)', async () => {
    const docCommit = vi.fn().mockResolvedValue({ ok: true, version: 'c'.repeat(64), docId: 'd-y' })
    bridge.current = { docCommit }
    const ctx = ctxOf('doc-disabled')
    usePluginStore.getState().disable('doc-disabled', { quiet: true })
    await expect(ctx.app.commitBytes!('a.docx', new Uint8Array([1]), { expected: null })).rejects.toThrow(/disabled/)
    expect(docCommit).not.toHaveBeenCalled()
  })

  it('an online vault (cloud://) never reaches the local vault through these methods', async () => {
    const docCommit = vi.fn(), docRead = vi.fn(), docId = vi.fn()
    bridge.current = { docCommit, docRead, docId }
    const ctx = ctxOf('doc-online')
    usePageStore.setState({ vaultRoot: 'cloud://acct/vault' })
    await expect(ctx.app.commitBytes!('a.docx', new Uint8Array([1]), { expected: null })).rejects.toThrow(/online/)
    expect(await ctx.app.readVersioned!('a.docx')).toEqual({ ok: false, reason: 'unsupported' })
    await expect(ctx.app.documentId!('a.docx')).rejects.toThrow(/online/)
    expect(docCommit).not.toHaveBeenCalled(); expect(docRead).not.toHaveBeenCalled(); expect(docId).not.toHaveBeenCalled()
  })

  it('every document method is revoked on disable, and a bridge that throws synchronously becomes a rejection', async () => {
    const docId = vi.fn().mockResolvedValue('d-z'), docRead = vi.fn(() => { throw new Error('vault-scope-changed') })
    bridge.current = { docId, docRead, docVersions: vi.fn().mockResolvedValue([]) }
    const ctx = ctxOf('doc-revoke')
    await expect(ctx.app.readVersioned!('a.docx')).rejects.toThrow('vault-scope-changed')
    usePluginStore.getState().disable('doc-revoke', { quiet: true })
    await expect(ctx.app.documentId!('a.docx')).rejects.toThrow(/disabled/)
    await expect(ctx.app.listVersions!('a.docx')).rejects.toThrow(/disabled/)
    expect(docId).not.toHaveBeenCalled()
  })
})

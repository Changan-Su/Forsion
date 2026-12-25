import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClipboardEvent } from '../../shared/pluginClipboard'
import type { PasteLastResult } from '../dictation/macDriver'
import { createClipboardService, GRANTS_FILE, type ClipboardServiceDeps } from './service'
import type { RawChange } from './watcher'

const text = (t: string, app = 'com.apple.TextEdit'): RawChange => ({ type: 'text', text: t, title: '', app: { id: app, name: 'TextEdit' } })
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-svc-')) })

const setup = (over: Partial<ClipboardServiceDeps> = {}) => {
  const got: Array<[number, string, ClipboardEvent]> = []
  let change!: (c: RawChange) => void
  const watcher = { start: vi.fn(), stop: vi.fn(), running: () => true }
  const paste = vi.fn(async (): Promise<PasteLastResult> => ({ outcome: 'pasted', app: 'Notes' }))
  const d: ClipboardServiceDeps = {
    platform: 'darwin', userDataDir: dir, enabled: true, now: () => 1000,
    installed: async (id) => (id === 'pocket' ? { name: 'Pocket', capabilities: ['clipboard', 'pasteToApp'] } : id === 'watch-only' ? { name: 'W', capabilities: ['clipboard'] } : id === 'plain' ? { name: 'P', capabilities: [] } : null),
    confirm: vi.fn(async () => true), isMainWindow: (id) => id === 1,
    deliver: (id, plugin, e) => got.push([id, plugin, e]),
    createWatcher: (cb) => { change = cb; return watcher },
    writeText: vi.fn(), writeImage: () => ({ width: 4, height: 3 }), writeFiles: vi.fn(async () => true),
    canPaste: () => true, requestPaste: vi.fn(), pasteLast: paste, pasteIntoOwn: async () => true, ...over,
  }
  return { s: createClipboardService(d), d, got, watcher, paste, change: (c: RawChange) => change(c) }
}
const grants = (): string => path.join(dir, GRANTS_FILE)

describe('who may listen', () => {
  it('needs the manifest on disk to declare it', async () => {
    const { s, d, watcher } = setup()
    for (const id of ['plain', 'nobody', '', 7]) expect(await s.watch(1, id, { ask: true })).toEqual({ ok: false, reason: 'undeclared' })
    expect(d.confirm).not.toHaveBeenCalled()
    expect(watcher.start).not.toHaveBeenCalled()
  })
  it('asks only when the plugin says the user asked, and remembers yes but not no', async () => {
    const { s, d, watcher } = setup({ confirm: vi.fn(async () => false) })
    expect(await s.watch(1, 'pocket')).toEqual({ ok: false, reason: 'needs-permission' })
    expect(d.confirm).not.toHaveBeenCalled()
    expect(await s.watch(1, 'pocket', { ask: true })).toEqual({ ok: false, reason: 'denied' })
    expect(watcher.start).not.toHaveBeenCalled()
    expect(fs.existsSync(grants())).toBe(false)
    const yes = setup()
    expect(await yes.s.watch(1, 'pocket', { ask: true })).toEqual({ ok: true })
    expect(await setup().s.watch(2, 'pocket')).toEqual({ ok: true }) // next run, no question
  })
  it('a grants file it cannot read is not a yes, and is left as it is', async () => {
    fs.writeFileSync(grants(), '{"version":1,"gra')
    const { s } = setup()
    expect(await s.watch(1, 'pocket')).toEqual({ ok: false, reason: 'needs-permission' })
    expect(await s.watch(1, 'pocket', { ask: true })).toEqual({ ok: true }) // this run only
    expect(s.revoke('pocket')).toBe(false)
    expect(fs.readFileSync(grants(), 'utf8')).toBe('{"version":1,"gra')
  })
  it('is off in a plugin sandbox and on Linux', async () => {
    expect(await setup({ enabled: false }).s.watch(1, 'pocket', { ask: true })).toEqual({ ok: false, reason: 'unsupported' })
    expect(await setup({ platform: 'linux' }).s.watch(1, 'pocket', { ask: true })).toEqual({ ok: false, reason: 'unsupported' })
  })
  it('taking the permission back stops it at once', async () => {
    const { s, watcher, change, got } = setup()
    await s.watch(1, 'pocket', { ask: true })
    expect(s.revoke('pocket')).toBe(true)
    expect(watcher.stop).toHaveBeenCalled()
    change(text('a'))
    expect(got).toEqual([])
    expect(s.status('pocket')).toMatchObject({ granted: false })
  })
})

describe('delivery', () => {
  it('each copy goes to one window per plugin: the main one, else the first; a closed window hands over', async () => {
    const { s, got, change, watcher } = setup()
    await s.watch(5, 'pocket', { ask: true }); await s.watch(6, 'pocket'); change(text('a'))
    await s.watch(1, 'pocket'); change(text('b'))
    s.release(1); s.release(5); change(text('c'))
    expect(got.map(([id, , e]) => [id, e.type === 'text' && e.text])).toEqual([[5, 'a'], [1, 'b'], [6, 'c']])
    s.release(6)
    expect(watcher.stop).toHaveBeenCalled()
  })
  it('contents of excluded apps never reach the renderer; a broken list is refused, not read as empty', async () => {
    const { s, got, change } = setup()
    expect(await s.watch(1, 'pocket', { ask: true, exclude: 'com.bank' })).toMatchObject({ ok: false })
    await s.watch(1, 'pocket', { ask: true, exclude: ['COM.Bank.app'] }); await s.watch(2, 'pocket')
    change(text('secret', 'com.bank.App'))
    expect(JSON.stringify(got)).not.toContain('secret')
    expect(got[0][2]).toMatchObject({ type: 'skipped', reason: 'excluded' })
    expect(s.setExclude(2, 'pocket', [1])).toBe(false)
    change(text('still', 'com.bank.App'))
    expect(JSON.stringify(got)).not.toContain('still')
    expect(s.setExclude(3, 'pocket', [])).toBe(false) // not listening: may not loosen it for those who are
    change(text('again', 'com.bank.App'))
    expect(JSON.stringify(got)).not.toContain('again')
    expect(s.setExclude(2, 'pocket', [])).toBe(true) // any window may change it, for all of them
    change(text('ok', 'com.bank.App'))
    expect(got.at(-1)![2]).toMatchObject({ type: 'text', text: 'ok' })
  })
  it('says a private copy was skipped, says nothing about temporary ones', async () => {
    const { s, got, change } = setup()
    await s.watch(1, 'pocket', { ask: true })
    change({ type: 'skipped', reason: 'concealed' }); change({ type: 'skipped', reason: 'transient' }); change({ type: 'skipped', reason: 'generated' })
    expect(got.map(([, , e]) => e)).toEqual([{ type: 'skipped', reason: 'concealed', at: 1000 }])
  })
  it('does not report its own writes, once', async () => {
    const { s, got, change } = setup()
    await s.watch(1, 'pocket', { ask: true })
    await s.write('pocket', { text: 'mine\nx' }); change(text('mine\r\nx')); change(text('mine\nx'))
    expect(got).toHaveLength(1)
    await s.write('pocket', { files: ['/a', '/b'] }); change({ type: 'files', paths: ['/a', '/b'], app: null })
    await s.write('pocket', { image: new Uint8Array([1]) }); change({ type: 'image', png: new Uint8Array([9]), width: 4, height: 3, app: null })
    expect(got).toHaveLength(1)
  })
})

describe('writing and pasting', () => {
  it('refuses what is not an item', async () => {
    const { s, d } = setup()
    for (const bad of [null, {}, { text: '' }, { files: [] }, { files: ['rel'] }, { files: ['/a', 3] }, { image: 'x' }]) expect(await s.write('pocket', bad)).toBe(false)
    expect(await s.write('plain', { text: 'a' })).toBe(false)
    expect(d.writeText).not.toHaveBeenCalled()
  })
  it('a system error while writing is a "no", and the next copy still counts', async () => {
    const boom = (): never => { throw new Error('clipboard busy') }
    const { s, got, change } = setup({ writeText: boom, writeImage: boom, writeFiles: async () => boom() })
    await s.watch(1, 'pocket', { ask: true })
    for (const item of [{ text: 'a' }, { image: new Uint8Array([1]) }, { files: ['/a'] }]) expect(await s.write('pocket', item)).toBe(false)
    expect(await s.paste(1, 'pocket', { text: 'a' })).toEqual({ ok: false, reason: 'failed', copied: false })
    change(text('a'))
    expect(got).toHaveLength(1)
  })
  it('needs its own capability, and always leaves the item on the clipboard when it cannot paste', async () => {
    const { s, d, paste } = setup()
    expect(await s.paste(1, 'watch-only', { text: 'a' })).toEqual({ ok: false, reason: 'undeclared', copied: false })
    expect(d.writeText).not.toHaveBeenCalled()
    expect(await s.paste(1, 'pocket', { text: 'a' })).toEqual({ ok: true, app: 'Notes' })
    for (const [outcome, reason] of [['no-target', 'no-target'], ['target-changed', 'target-changed'], ['paste-failed', 'failed']] as const) {
      paste.mockResolvedValueOnce({ outcome })
      expect(await s.paste(1, 'pocket', { text: 'a' })).toEqual({ ok: false, reason, copied: true })
    }
    const noAx = setup({ canPaste: () => false })
    expect(await noAx.s.paste(1, 'pocket', { text: 'a' })).toEqual({ ok: false, reason: 'no-permission', copied: true })
    expect(noAx.paste).not.toHaveBeenCalled()
  })
  it('a Forsion window underneath gets the paste itself, never the app behind it', async () => {
    const own = vi.fn(async () => false)
    const { s, paste } = setup({ pasteIntoOwn: own })
    paste.mockResolvedValue({ outcome: 'self', window: 42 })
    expect(await s.paste(3, 'pocket', { text: 'a' })).toEqual({ ok: false, reason: 'no-field', copied: true })
    expect(own).toHaveBeenCalledWith(42)
  })
})

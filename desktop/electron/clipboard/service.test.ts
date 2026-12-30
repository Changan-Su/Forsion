import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClipboardEvent } from '../../shared/pluginClipboard'
import type { PasteLastResult } from '../dictation/macDriver'
import { createClipboardService, GRANTS_FILE, type ClipboardServiceDeps } from './service'
import type { RawChange } from './watcher'

type From = RawChange extends infer C ? C extends { from: infer F } ? F : never : never
const named = (id: string): { id: string; name: string } => ({ id, name: 'TextEdit' })
const text = (t: string, ...ids: Array<string | null>): RawChange => {
  const from: From = (ids.length ? ids : ['com.apple.TextEdit']).map((id) => (id ? named(id) : null))
  return { type: 'text', text: t, title: '', app: from[0], from }
}
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-svc-')) })

const setup = (over: Partial<ClipboardServiceDeps> = {}) => {
  const got: Array<[number, string, ClipboardEvent]> = []
  let change!: (c: RawChange, noticed?: number) => void
  const watcher = { start: vi.fn(), stop: vi.fn(), running: () => true, lastFront: vi.fn((): { pid: number; window?: number } | null => null) }
  const paste = vi.fn(async (_id: number, _last: { pid: number; window?: number } | null): Promise<PasteLastResult> => ({ outcome: 'pasted', app: 'Notes' }))
  const d: ClipboardServiceDeps = {
    platform: 'darwin', userDataDir: dir, enabled: true, now: () => 1000,
    installed: async (id) => (id === 'pocket' ? { name: 'Pocket', capabilities: ['clipboard', 'pasteToApp'] } : id === 'watch-only' ? { name: 'W', capabilities: ['clipboard'] } : id === 'plain' ? { name: 'P', capabilities: [] } : null),
    confirm: vi.fn(async () => true), isMainWindow: (id) => id === 1,
    deliver: (id, plugin, e) => got.push([id, plugin, e]),
    createWatcher: (cb) => { change = cb; return watcher },
    writeText: vi.fn(), writeImage: () => ({ width: 4, height: 3 }), writeFiles: vi.fn(async () => true),
    canPaste: () => true, requestPaste: vi.fn(), pasteLast: paste, pasteIntoOwn: async () => true, ...over,
  }
  return { s: createClipboardService(d), d, got, watcher, paste, change: (c: RawChange, noticed?: number) => change(c, noticed) }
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

describe('the question on screen', () => {
  const asked = () => {
    const answers: Array<(v: boolean | null) => void> = [], from: number[] = []
    const x = setup({ confirm: (id) => new Promise((r) => { from.push(id); answers.push(r) }) })
    return { ...x, answers, from, shown: (n: number) => vi.waitFor(() => expect(answers).toHaveLength(n)) }
  }
  const no = { ok: false, reason: 'needs-permission' }
  it('"Allow" to a question from before the permission was taken back does nothing; a new one is asked', async () => {
    const x = asked(), old = x.s.watch(1, 'pocket', { ask: true })
    await x.shown(1)
    x.s.revoke('pocket')
    const next = x.s.watch(1, 'pocket', { ask: true })
    await x.shown(2)
    x.answers[0](true)
    expect(await old).toEqual(no)
    expect(x.s.status('pocket')).toMatchObject({ granted: false })
    expect(x.watcher.start).not.toHaveBeenCalled()
    x.answers[1](true)
    expect(await next).toEqual({ ok: true })
  })
  it('shared by two windows, it still counts for the one that stays', async () => {
    const x = asked(), a = x.s.watch(1, 'pocket', { ask: true }), b = x.s.watch(2, 'pocket', { ask: true })
    await x.shown(1)
    x.s.release(1); x.answers[0](true)
    expect([await a, await b]).toEqual([no, { ok: true }])
    expect(x.s._leases).toEqual([{ senderId: 2, pluginId: 'pocket' }])
  })
  it('closed with its window and not answered, it is asked again over the window that stays', async () => {
    const x = asked(), a = x.s.watch(1, 'pocket', { ask: true }), b = x.s.watch(2, 'pocket', { ask: true })
    await x.shown(1)
    x.s.release(1); x.answers[0](null)
    await x.shown(2)
    expect(x.from).toEqual([1, 2])
    x.answers[1](true)
    expect([await a, await b]).toEqual([no, { ok: true }])
  })
  it('"Allow" with nobody left waiting is not remembered', async () => {
    const x = asked(), a = x.s.watch(1, 'pocket', { ask: true })
    await x.shown(1)
    x.s.release(1); x.answers[0](true)
    expect(await a).toEqual(no)
    expect(fs.existsSync(grants())).toBe(false)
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
    for (const bad of [[1], undefined, null, 'com.bank']) expect(s.setExclude(2, 'pocket', bad)).toBe(false)
    change(text('still', 'com.bank.App'))
    expect(JSON.stringify(got)).not.toContain('still')
    expect(s.setExclude(3, 'pocket', [])).toBe(false) // not listening: may not loosen it for those who are
    change(text('again', 'com.bank.App'))
    expect(JSON.stringify(got)).not.toContain('again')
    expect(s.setExclude(2, 'pocket', [])).toBe(true) // any window may change it, for all of them
    change(text('ok', 'com.bank.App'))
    expect(got.at(-1)![2]).toMatchObject({ type: 'text', text: 'ok' })
  })
  it('a copy that may have come from an excluded app is dropped, whichever of the apps in front it was', async () => {
    const { s, got, change } = setup()
    await s.watch(1, 'pocket', { ask: true, exclude: ['com.bank.app'] })
    change(text('secret 1', 'com.bank.app', 'com.notes')); change(text('secret 2', 'com.notes', 'com.bank.app')); change(text('secret 3', 'com.a', 'com.b', 'com.bank.app'))
    change(text('fine', 'com.a', 'com.b'))
    expect(got.map(([, , e]) => (e.type === 'skipped' ? e.reason : e))).toEqual(['excluded', 'excluded', 'excluded', { type: 'text', text: 'fine', app: named('com.a'), at: 1000 }])
  })
  it('an unknown app counts as excluded while the list has anything on it; another device is not unknown', async () => {
    const { s, got, change } = setup()
    const phone: RawChange = { type: 'text', text: 'from the phone', title: '', app: null, from: [] }
    await s.watch(1, 'pocket', { ask: true, exclude: ['com.bank.app'] })
    change(text('secret 1', null)); change(text('secret 2', 'com.a', null)); change(phone)
    s.setExclude(1, 'pocket', [])
    change(text('no list', null))
    expect(got.map(([, , e]) => (e.type === 'text' ? [e.text, e.app] : e.type === 'skipped' && e.reason))).toEqual(['excluded', 'excluded', ['from the phone', null], ['no list', null]])
  })
  describe('the newest list wins', () => {
    const bank = ['com.bank.app']
    /** What a copy made in the excluded app turns into. */
    const leaks = (x: ReturnType<typeof setup>): boolean => { x.change(text('secret', 'com.bank.app')); return x.got.at(-1)![2].type === 'text' }
    const slow = () => { const answers: Array<(v: boolean) => void> = []; return { answers, confirm: () => new Promise<boolean>((r) => { answers.push(r) }) } }
    /** Holds the next look at the manifest; `then` = what it finds instead. */
    const gate = (x: ReturnType<typeof setup>, then?: null) => {
      let open!: () => void
      const held = new Promise<void>((r) => { open = r }), installed = x.d.installed
      let calls = 0
      x.d.installed = async (id) => { if (calls++) return installed(id); await held; return then === null ? null : installed(id) }
      return { open }
    }
    it('a list set while watch is still waiting for the user is kept', async () => {
      const q = slow(), x = setup({ confirm: q.confirm })
      const w = x.s.watch(1, 'pocket', { ask: true, exclude: [] })
      expect(x.s.setExclude(1, 'pocket', bank)).toBe(true)
      expect(x.s.setExclude(2, 'pocket', [])).toBe(false) // that window is not waiting
      expect(x.s.setExclude(1, 'watch-only', [])).toBe(false)
      expect(x.s.setExclude(1, 'pocket', [1])).toBe(false)
      await vi.waitFor(() => expect(q.answers).toHaveLength(1)); q.answers[0](true)
      expect(await w).toEqual({ ok: true })
      expect(leaks(x)).toBe(false)
    })
    it('a watch that finishes late does not bring its older list back, in either window', async () => {
      const x = setup()
      await x.s.watch(1, 'pocket', { ask: true, exclude: [] })
      const again = x.s.watch(1, 'pocket', { exclude: [] })
      expect(x.s.setExclude(1, 'pocket', bank)).toBe(true)
      await again
      expect(leaks(x)).toBe(false)
      let first!: () => void
      const y = setup()
      const wait = new Promise<void>((r) => { first = r }), installed = y.d.installed
      let calls = 0
      y.d.installed = async (id) => { if (!calls++) await wait; return installed(id) }
      const old = y.s.watch(1, 'pocket', { exclude: [] })
      await y.s.watch(2, 'pocket', { exclude: bank })
      first(); await old
      expect(leaks(y)).toBe(false)
    })
    it('a window that watches with a newer list changes it for every window; one without a list changes nothing', async () => {
      const x = setup()
      await x.s.watch(1, 'pocket', { ask: true, exclude: [] })
      await x.s.watch(2, 'pocket', { exclude: bank })
      expect(leaks(x)).toBe(false)
      await x.s.watch(3, 'pocket')
      expect(leaks(x)).toBe(false)
      await x.s.watch(3, 'pocket', { exclude: [] })
      expect(leaks(x)).toBe(true)
    })
    it('a list set by a window that is only waiting counts once that window is let in, not before', async () => {
      const x = setup()
      await x.s.watch(1, 'pocket', { ask: true, exclude: bank })
      const wait = gate(x)
      const w = x.s.watch(2, 'pocket')
      expect(x.s.setExclude(2, 'pocket', [])).toBe(true)
      expect(leaks(x)).toBe(false)
      wait.open(); await w
      expect(leaks(x)).toBe(true)
      const y = setup()
      await y.s.watch(1, 'pocket', { ask: true, exclude: bank })
      const never = gate(y, null), no = y.s.watch(2, 'pocket')
      expect(y.s.setExclude(2, 'pocket', [])).toBe(true)
      never.open()
      expect(await no).toEqual({ ok: false, reason: 'undeclared' })
      expect(leaks(y)).toBe(false)
    })
    it('a window that closed, reloaded or stopped while waiting changes nothing and does not listen', async () => {
      for (const leave of ['release', 'unwatch'] as const) {
        const x = setup()
        await x.s.watch(1, 'pocket', { ask: true, exclude: bank })
        const wait = gate(x), w = x.s.watch(2, 'pocket', { exclude: [] })
        if (leave === 'release') x.s.release(2); else x.s.unwatch(2, 'pocket')
        expect(x.s.setExclude(2, 'pocket', [])).toBe(false)
        wait.open()
        expect(await w).toEqual({ ok: false, reason: 'needs-permission' })
        expect(leaks(x)).toBe(false)
        expect(x.s._leases).toHaveLength(1)
      }
    })
    it('the request of a page that is gone leaves the new page listening', async () => {
      const x = setup()
      await x.s.watch(9, 'pocket', { ask: true }); x.s.release(9)
      const wait = gate(x), old = x.s.watch(2, 'pocket', { exclude: [] })
      x.s.release(2)
      expect(await x.s.watch(2, 'pocket', { exclude: bank })).toEqual({ ok: true })
      wait.open()
      expect(await old).toEqual({ ok: false, reason: 'needs-permission' })
      expect(x.s._leases).toEqual([{ senderId: 2, pluginId: 'pocket' }])
      expect(leaks(x)).toBe(false)
    })
    it('after dispose, a waiting request does not start the watcher', async () => {
      const x = setup()
      await x.s.watch(1, 'pocket', { ask: true }); x.s.release(1); x.watcher.start.mockClear()
      const wait = gate(x), w = x.s.watch(1, 'pocket')
      x.s.dispose(); wait.open()
      expect(await w).toEqual({ ok: false, reason: 'needs-permission' })
      expect(x.watcher.start).not.toHaveBeenCalled()
    })
    it('ends with the last window, or with a watch that was refused', async () => {
      const x = setup()
      await x.s.watch(1, 'pocket', { ask: true, exclude: bank })
      x.s.unwatch(1, 'pocket')
      expect(x.s.setExclude(1, 'pocket', bank)).toBe(false)
      await x.s.watch(1, 'pocket')
      expect(leaks(x)).toBe(true)
      fs.rmSync(grants())
      const q = slow(), y = setup({ confirm: q.confirm })
      const no = y.s.watch(1, 'pocket', { ask: true })
      y.s.setExclude(1, 'pocket', bank)
      await vi.waitFor(() => expect(q.answers).toHaveLength(1)); q.answers[0](false)
      expect(await no).toEqual({ ok: false, reason: 'denied' })
      const yes = y.s.watch(1, 'pocket', { ask: true })
      await vi.waitFor(() => expect(q.answers).toHaveLength(2)); q.answers[1](true); await yes
      expect(leaks(y)).toBe(true)
    })
  })
  it('says a private copy was skipped, says nothing about temporary ones', async () => {
    const { s, got, change } = setup()
    await s.watch(1, 'pocket', { ask: true })
    change({ type: 'skipped', reason: 'concealed' }); change({ type: 'skipped', reason: 'transient' }); change({ type: 'skipped', reason: 'generated' })
    expect(got.map(([, , e]) => e)).toEqual([{ type: 'skipped', reason: 'concealed', at: 1000 }])
  })
  it('says nothing about what Forsion does to the clipboard while it borrows it, and a little after', async () => {
    let at = 1000
    const { s, got, change } = setup({ now: () => at })
    await s.watch(1, 'pocket', { ask: true })
    let done!: () => void
    const run = s.borrow(() => new Promise<string>((r) => { done = () => r('x') }))
    change(text('dictated')); change({ type: 'skipped', reason: 'concealed' })
    at = 60_000; change(text('still running'))
    done()
    expect(await run).toBe('x')
    at += 1400; change(text('put back'))
    const seen = at
    at += 5000; change({ type: 'image', png: new Uint8Array([1]), width: 1, height: 1, app: null, from: [null] }, seen) // slow to read
    expect(got).toEqual([])
    at += 200; change(text('a'))
    await expect(s.borrow(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    change(text('put back')); at += 1600; change(text('b'))
    expect(got.map(([, , e]) => e.type === 'text' && e.text)).toEqual(['a', 'b'])
  })
  it('a list of nothing but blanks is not an empty list', async () => {
    const { s, got, change } = setup()
    expect(await s.watch(1, 'pocket', { ask: true, exclude: ['', '  '] })).toMatchObject({ ok: false })
    await s.watch(1, 'pocket', { ask: true, exclude: ['com.bank.app', ' '] })
    expect(s.setExclude(1, 'pocket', [' '])).toBe(false)
    change(text('secret', 'com.bank.app'))
    expect(got.map(([, , e]) => e.type)).toEqual(['skipped'])
  })
  it('does not report its own writes, once', async () => {
    const { s, got, change } = setup()
    await s.watch(1, 'pocket', { ask: true })
    await s.write('pocket', { text: 'mine\nx' }); change(text('mine\r\nx')); change(text('mine\nx'))
    expect(got).toHaveLength(1)
    await s.write('pocket', { files: ['/a', '/b'] }); change({ type: 'files', paths: ['/a', '/b'], app: null, from: [null] })
    await s.write('pocket', { image: new Uint8Array([1]) }); change({ type: 'image', png: new Uint8Array([9]), width: 4, height: 3, app: null, from: [null] })
    expect(got).toHaveLength(1)
  })
  it('counts the echo window from the end of a slow Windows file copy', async () => {
    let at = 1000
    const { s, got, change } = setup({ platform: 'win32', now: () => at, writeFiles: async () => { at += 6000; return true } })
    const copied: RawChange = { type: 'files', paths: ['/a', '/b'], app: null, from: [null] }
    await s.watch(1, 'pocket', { ask: true })
    expect(await s.write('pocket', { files: copied.paths })).toBe(true)
    at += 400
    change(copied)
    expect(got).toEqual([])
    change(copied)
    expect(got).toHaveLength(1)
    await s.write('pocket', { files: copied.paths })
    at += 5001
    change(copied)
    expect(got).toHaveLength(2)
  })
  it('uses the time the watcher noticed an image, even if reading it takes seconds', async () => {
    let at = 500
    const { s, got, change } = setup({ platform: 'win32', now: () => at })
    const image: RawChange = { type: 'image', png: new Uint8Array([9]), width: 4, height: 3, app: null, from: [null] }
    await s.watch(1, 'pocket', { ask: true })
    at = 1000
    expect(await s.write('pocket', { image: image.png })).toBe(true)
    change(image, 900)
    expect(got).toHaveLength(1)
    at = 8000
    change(image, 1400)
    expect(got).toHaveLength(1)
    change(image)
    expect(got).toHaveLength(2)
  })
})

describe('writing and pasting', () => {
  const pause = () => {
    let enter!: () => void, resume!: () => void
    const started = new Promise<void>((r) => { enter = r })
    const done = new Promise<void>((r) => { resume = r })
    return { started, resume, wait: () => { enter(); return done } }
  }
  const busy = { ok: false, reason: 'failed', copied: false }
  it('consumes a file echo only once when the Windows helper replies after the watcher', async () => {
    let at = 1000
    const gate = pause()
    const { s, got, change } = setup({ platform: 'win32', now: () => at, writeFiles: async () => { await gate.wait(); return true } })
    const copied: RawChange = { type: 'files', paths: ['/a'], app: null, from: [null] }
    await s.watch(1, 'pocket', { ask: true })
    const writing = s.write('pocket', { files: copied.paths })
    await gate.started
    at += 6000
    change(copied)
    gate.resume()
    expect(await writing).toBe(true)
    expect(got).toEqual([])
    change(copied)
    expect(got).toHaveLength(1)
  })
  it('keeps the main window item until paste finishes and lets Mini retry afterwards', async () => {
    const gate = pause()
    let board = ''
    const pasted: string[] = []
    const { s, paste, watcher } = setup({ platform: 'win32', writeText: (t) => { board = t } })
    paste.mockImplementation(async (senderId) => {
      if (senderId === 1) await gate.wait()
      pasted.push(board)
      return { outcome: 'pasted', app: 'Notepad' }
    })
    watcher.lastFront.mockReturnValue({ pid: 77, window: 100 })
    const first = s.paste(1, 'pocket', { text: 'main' })
    await gate.started
    watcher.lastFront.mockReturnValue({ pid: 88, window: 101 })
    expect(await s.paste(2, 'pocket', { text: 'mini' })).toEqual(busy)
    expect(await s.write('watch-only', { text: 'another copy' })).toBe(false)
    gate.resume()
    expect(await first).toEqual({ ok: true, app: 'Notepad' })
    expect(await s.paste(2, 'pocket', { text: 'mini' })).toEqual({ ok: true, app: 'Notepad' })
    expect(pasted).toEqual(['main', 'mini'])
    expect(paste.mock.calls).toEqual([[1, { pid: 77, window: 100 }], [2, { pid: 88, window: 101 }]])
  })
  it('keeps the item while a Forsion field gets focus and releases it on failure', async () => {
    const gate = pause()
    const { s, paste, d } = setup({ platform: 'win32', pasteIntoOwn: async () => { await gate.wait(); throw new Error('closed') } })
    paste.mockResolvedValueOnce({ outcome: 'self', window: 42 })
    const first = s.paste(2, 'pocket', { text: 'mini' })
    await gate.started
    expect(await s.paste(1, 'pocket', { text: 'main' })).toEqual(busy)
    expect(await s.write('pocket', { text: 'another copy' })).toBe(false)
    expect(d.writeText).toHaveBeenCalledTimes(1)
    gate.resume()
    expect(await first).toEqual({ ok: false, reason: 'no-field', copied: true })
    expect(await s.write('pocket', { text: 'retry' })).toBe(true)
  })
  it('refuses writes and pastes during a file copy and releases it after a write error', async () => {
    const gate = pause()
    const { s, d, paste } = setup({ platform: 'win32', writeFiles: async () => { await gate.wait(); throw new Error('busy') } })
    const first = s.write('pocket', { files: ['/a'] })
    await gate.started
    expect(await s.write('pocket', { text: 'second' })).toBe(false)
    expect(await s.paste(2, 'pocket', { text: 'mini' })).toEqual(busy)
    expect(d.writeText).not.toHaveBeenCalled()
    expect(paste).not.toHaveBeenCalled()
    gate.resume()
    expect(await first).toBe(false)
    expect(await s.paste(2, 'pocket', { text: 'retry' })).toEqual({ ok: true, app: 'Notes' })
  })
  it('reserves the clipboard and the original target before awaiting the manifest', async () => {
    const gate = pause()
    const { s, d, watcher, paste } = setup({ platform: 'win32' })
    vi.spyOn(d, 'installed').mockImplementationOnce(async () => { await gate.wait(); return { name: 'Pocket', capabilities: ['pasteToApp'] } })
    watcher.lastFront.mockReturnValue({ pid: 77, window: 100 })
    const first = s.paste(1, 'pocket', { text: 'first' })
    await gate.started
    watcher.lastFront.mockReturnValue({ pid: 88, window: 101 })
    expect(await s.paste(2, 'pocket', { text: 'second' })).toEqual(busy)
    expect(d.writeText).not.toHaveBeenCalled()
    gate.resume()
    expect(await first).toEqual({ ok: true, app: 'Notes' })
    expect(paste.mock.calls).toEqual([[1, { pid: 77, window: 100 }]])
  })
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
  it('hands on which app was in front last, or that nobody knows', async () => {
    const { s, paste, watcher } = setup()
    await s.paste(1, 'pocket', { text: 'a' })
    watcher.lastFront.mockReturnValue({ pid: 77, window: 5 })
    await s.paste(1, 'pocket', { text: 'a' })
    expect(paste.mock.calls).toEqual([[1, null], [1, { pid: 77, window: 5 }]])
  })
  it('the app it pastes into is the last one at the click, not after a slow write', async () => {
    const { s, paste, watcher } = setup({ writeFiles: async () => { watcher.lastFront.mockReturnValue({ pid: 88 }); return true } })
    watcher.lastFront.mockReturnValue({ pid: 77 })
    await s.paste(1, 'pocket', { files: ['/a'] })
    expect(paste.mock.calls).toEqual([[1, { pid: 77 }]])
  })
  it('a Forsion window underneath gets the paste itself, never the app behind it', async () => {
    const own = vi.fn(async () => false)
    const { s, paste } = setup({ pasteIntoOwn: own })
    paste.mockResolvedValue({ outcome: 'self', window: 42 })
    expect(await s.paste(3, 'pocket', { text: 'a' })).toEqual({ ok: false, reason: 'no-field', copied: true })
    expect(own).toHaveBeenCalledWith(42)
  })
})

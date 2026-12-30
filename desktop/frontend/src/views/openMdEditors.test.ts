// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Bridge = {
  reportOpenEditors: ReturnType<typeof vi.fn>
  onQuitSave: (cb: () => Promise<boolean | void>) => () => void
  reloadWindow: ReturnType<typeof vi.fn>
  quitSave?: () => Promise<boolean | void>
}

let bridge: Bridge
const load = async () => {
  vi.resetModules()
  return import('./openMdEditors')
}

beforeEach(() => {
  bridge = {
    reportOpenEditors: vi.fn(),
    onQuitSave: (cb) => { bridge.quitSave = cb; return () => {} },
    reloadWindow: vi.fn(() => Promise.resolve()),
  }
  ;(window as unknown as { tangu?: object }).tangu = bridge
})
afterEach(() => { delete (window as { tangu?: unknown }).tangu })

const editor = (order: string[], name: string, save = () => Promise.resolve()) => ({
  save: vi.fn(() => { order.push(`${name}.save`); return save() }),
  saveSync: vi.fn(() => { order.push(`${name}.saveSync`) }),
})

describe('quit-save participants', () => {
  it('reports one combined count only on transitions, including the last tab closing', async () => {
    const m = await load()
    let a = false, b = false
    const saveA = vi.fn(async () => {})
    const saveB = vi.fn(async () => { b = false; changedB() })
    const changedA = m.registerQuitSave({ unsaved: () => a, save: saveA })
    const changedB = m.registerQuitSave({ unsaved: () => b, save: saveB })
    changedA()
    expect(bridge.reportOpenEditors).not.toHaveBeenCalled()
    expect(m.saveOpenMdEditors()).toBeNull()
    const close = m.registerOpenMdEditor(editor([], 'tab'))
    a = true
    for (let i = 0; i < 50; i++) changedA()
    b = true
    changedB()
    a = false
    changedA()
    close()
    await bridge.quitSave!()
    expect(saveA).not.toHaveBeenCalled()
    expect(saveB).toHaveBeenCalledOnce()
    changedB()
    expect(bridge.reportOpenEditors.mock.calls).toEqual([[1], [2], [3], [2], [1], [0]])
    expect(m.saveOpenMdEditors()).toBeNull()
  })

  it.each([
    { initial: false, scenario: 'starts clean' },
    { initial: true, scenario: 'has already saved' },
  ])('saves an edit made while another store is saving when the edited store $scenario', async ({ initial }) => {
    const m = await load()
    const order: string[] = []
    let slow = true, edited = initial
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const changedA = m.registerQuitSave({
      unsaved: () => slow,
      save: async () => { await gate; slow = false; changedA(); order.push('A') },
    })
    const changedB = m.registerQuitSave({
      unsaved: () => edited,
      save: async () => { edited = false; changedB(); order.push('B') },
    })
    const ack = bridge.quitSave!().then(() => order.push('ack'))
    await Promise.resolve()
    expect(order).toEqual(initial ? ['B'] : [])
    edited = true
    changedB()
    finish()
    await ack
    expect(order).toEqual(initial ? ['B', 'A', 'B', 'ack'] : ['A', 'B', 'ack'])
    expect(m.saveOpenMdEditors()).toBeNull()
  })

  it('limits two persistently dirty stores to three rounds and saves tabs once', async () => {
    const m = await load()
    const tab = editor([], 'tab')
    m.registerOpenMdEditor(tab)
    const saves = [vi.fn(async () => {}), vi.fn(async () => {})]
    for (const save of saves) m.registerQuitSave({ unsaved: () => true, save })
    await bridge.quitSave!()
    for (const save of saves) expect(save).toHaveBeenCalledTimes(3)
    expect(tab.save).toHaveBeenCalledOnce()
  })

  it('rechecks each store after saving and caps each one at three attempts', async () => {
    const m = await load()
    let remaining = 2
    const save = vi.fn(async () => { remaining--; changed() })
    const changed = m.registerQuitSave({ unsaved: () => remaining > 0, save })
    const busy = vi.fn(async () => {})
    m.registerQuitSave({ unsaved: () => true, save: busy })
    await m.saveOpenMdEditors()
    expect(save).toHaveBeenCalledTimes(2)
    expect(busy).toHaveBeenCalledTimes(3)
    expect(bridge.reportOpenEditors.mock.calls).toEqual([[1], [2], [1]])
  })

  it('answers quit after other saves even if a participant throws or rejects', async () => {
    const m = await load()
    const tab = editor([], 'tab')
    m.registerOpenMdEditor(tab)
    m.registerQuitSave({ unsaved: () => true, save: () => { throw new Error('closed') } })
    m.registerQuitSave({ unsaved: () => true, save: async () => { throw new Error('disk full') } })
    let pending = true
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    const order: string[] = []
    const changed = m.registerQuitSave({
      unsaved: () => pending,
      save: async () => { await gate; order.push('saved'); pending = false; changed() },
    })
    const ack = bridge.quitSave!().then(() => order.push('ack'))
    finish()
    await ack
    expect(tab.save).toHaveBeenCalledOnce()
    expect(order).toEqual(['saved', 'ack'])
  })

  it('reloadWindow waits for a store even with no workspace tabs', async () => {
    const m = await load()
    const { reloadWindow } = await import('../reloadWindow')
    let pending = true
    let finish!: () => void
    const gate = new Promise<void>((resolve) => { finish = resolve })
    const changed = m.registerQuitSave({
      unsaved: () => pending,
      save: async () => { await gate; pending = false; changed() },
    })
    reloadWindow()
    expect(bridge.reloadWindow).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(bridge.reloadWindow).toHaveBeenCalledOnce())
    expect(m.saveOpenMdEditors()).toBeNull()
  })
})

describe('open workspace .md editors', () => {
  it('defers installation until the last text is saved to the file or a sidecar, even if the tab closes', async () => {
    const m = await load()
    let pending = true
    const tab = { ...editor([], 'file'), unsaved: () => pending }
    const close = m.registerOpenMdEditor(tab)
    expect(await bridge.quitSave!()).toBe(false)
    pending = false
    expect(await bridge.quitSave!()).toBe(true)
    const next = bridge.quitSave!()
    pending = true
    close()
    expect(await next).toBe(false)
    expect(m.saveOpenMdEditors()).toBeNull()
  })

  it('reports the open count to the host as editors come and go', async () => {
    const m = await load()
    const order: string[] = []
    const offA = m.registerOpenMdEditor(editor(order, 'a'))
    const offB = m.registerOpenMdEditor(editor(order, 'b'))
    offA(); offA()
    offB()
    expect(bridge.reportOpenEditors.mock.calls.map((c) => c[0])).toEqual([1, 2, 1, 0])
  })

  it('pagehide / beforeunload save every open editor synchronously, and never ask to stay on the page', async () => {
    const m = await load()
    const order: string[] = []
    m.registerOpenMdEditor(editor(order, 'a'))
    m.registerOpenMdEditor({ save: () => Promise.resolve(), saveSync: () => { order.push('broken'); throw new Error('x') } })
    m.registerOpenMdEditor(editor(order, 'c'))
    const ev = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    window.dispatchEvent(new Event('pagehide'))
    expect(order).toEqual(['a.saveSync', 'broken', 'c.saveSync', 'a.saveSync', 'broken', 'c.saveSync'])
  })

  it('the quit ask saves every editor and waits for writes still in flight', async () => {
    const m = await load()
    const order: string[] = []
    let release!: () => void
    m.registerOpenMdEditor(editor(order, 'a'))
    m.registerOpenMdEditor(editor(order, 'b', () => Promise.reject(new Error('disk full'))))
    m.pendingWrites.set('/p/closed.md', new Promise<void>((r) => { release = r }))
    let done = false
    void bridge.quitSave!().then(() => { done = true })
    await Promise.resolve(); await Promise.resolve()
    expect(order).toEqual(['a.save', 'b.save'])
    expect(done).toBe(false)
    release()
    await vi.waitFor(() => expect(done).toBe(true))
  })

  it('nothing open and nothing in flight → null (callers go ahead synchronously)', async () => {
    const m = await load()
    expect(m.saveOpenMdEditors()).toBeNull()
    const off = m.registerOpenMdEditor(editor([], 'a'))
    expect(m.saveOpenMdEditors()).not.toBeNull()
    off()
    expect(m.saveOpenMdEditors()).toBeNull()
  })

  it('reloadWindow() saves the open editors before asking the host to reload', async () => {
    const m = await load()
    const { reloadWindow } = await import('../reloadWindow')
    const order: string[] = []
    let release!: () => void
    m.registerOpenMdEditor(editor(order, 'a', () => new Promise<void>((r) => { release = r })))
    bridge.reloadWindow.mockImplementation(() => { order.push('reload'); return Promise.resolve() })
    reloadWindow()
    await Promise.resolve()
    expect(order).toEqual(['a.save'])
    release()
    await vi.waitFor(() => expect(order).toEqual(['a.save', 'reload']))
  })

  it('readers wait for every write outstanding on a path, not only the latest one', async () => {
    const m = await load()
    let a!: () => void; let b!: () => void
    m.trackWrite('/p/x.md', new Promise<void>((r) => { a = r }))
    m.trackWrite('/p/x.md', new Promise<void>((_r, rej) => { b = () => rej(new Error('conflict')) }))
    let done = false
    void m.pendingWrites.get('/p/x.md')!.then(() => { done = true })
    b()
    await new Promise((r) => setTimeout(r, 0))
    expect(done).toBe(false)
    expect(m.pendingWrites.has('/p/x.md')).toBe(true)
    a()
    await vi.waitFor(() => expect(done).toBe(true))
    await vi.waitFor(() => expect(m.pendingWrites.has('/p/x.md')).toBe(false))
  })
})


// @vitest-environment happy-dom
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { transform } from 'sucrase'
import { afterEach, describe, expect, it, vi } from 'vitest'

// 只执行预加载脚本的退出监听和登记函数，直接观察发给主进程的回执。
const preload = readFileSync(join(__dirname, '../../../../electron/preload.ts'), 'utf8')
const listener = preload.slice(preload.indexOf('const quitSaves ='), preload.indexOf('const dragOut ='))
const api = preload.slice(preload.indexOf('  reportOpenEditors:'), preload.indexOf('  renameHostPath:'))
const { code } = transform(`${listener}\n;({${api}})`, { transforms: ['typescript'] })

async function setup() {
  vi.resetModules()
  const send = vi.fn()
  const ipcRenderer = Object.assign(new EventEmitter(), { send })
  const bridge = runInNewContext(code, { ipcRenderer })
  const onQuitSave = vi.spyOn(bridge, 'onQuitSave')
  ;(window as { tangu?: unknown }).tangu = bridge
  const ask = () => ipcRenderer.emit('wsfile:quit-save', {}, { requestId: 'request' })
  const editors = await import('../../views/openMdEditors')
  const lifecycle = await import('./lifecycle')
  return { ...lifecycle, editors, registerOpenMdEditor: editors.registerOpenMdEditor, ask, send, onQuitSave }
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as { tangu?: unknown }).tangu
})

const handle = (flush: () => Promise<void>) => ({
  path: 'Notes/One.md',
  flush,
  retire: () => {},
})

describe('unified quit-save participation', () => {
  it('combines note and workspace editor counts through one host report', async () => {
    const { registerUnifiedPipe, registerOpenMdEditor, send, onQuitSave } = await setup()
    const offNote = registerUnifiedPipe(handle(async () => {}))
    const offWorkspace = registerOpenMdEditor({ save: async () => {}, saveSync: () => {} })
    offWorkspace()
    offNote()
    expect(onQuitSave).toHaveBeenCalledTimes(1)
    expect(send.mock.calls).toEqual([1, 2, 1, 0].map(n => ['wsfile:open-editors', n]))
  })

  it('flushes every note once and acknowledges only after the flush settles', async () => {
    const { registerUnifiedPipe, registerOpenMdEditor, ask, send } = await setup()
    let release!: () => void
    const flushA = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    const flushB = vi.fn(async () => {})
    const save = vi.fn(async () => { throw new Error('write failed') })
    registerOpenMdEditor({ save, saveSync: () => {} })
    registerUnifiedPipe(handle(flushA))
    registerUnifiedPipe(handle(flushB))
    expect(send).toHaveBeenLastCalledWith('wsfile:open-editors', 3)
    send.mockClear()
    ask()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(save).toHaveBeenCalledTimes(1)
    expect(flushA).toHaveBeenCalledTimes(1)
    expect(flushB).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    release()
    await vi.waitFor(() => expect(send.mock.calls).toEqual([['wsfile:quit-saved', 'request']]))
  })

  it('calls the registered flushUnifiedScopes exactly once per request', async () => {
    const { editors, registerUnifiedPipe, flushUnifiedScopes, ask, send } = await setup()
    const register = editors.registerQuitSaveParticipant
    const flush = vi.fn(flushUnifiedScopes)
    const registration = vi.spyOn(editors, 'registerQuitSaveParticipant').mockImplementation((_save, count) => register(flush, count))
    registerUnifiedPipe(handle(async () => {}))
    registerUnifiedPipe(handle(async () => {}))
    expect(registration.mock.calls).toEqual([[flushUnifiedScopes, 1], [flushUnifiedScopes, 2]])
    send.mockClear()
    ask()
    await vi.waitFor(() => expect(send.mock.calls).toEqual([['wsfile:quit-saved', 'request']]))
    expect(flush).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledWith('quit')
  })

  it('a synchronous failure neither skips a later editor nor releases a pending write', async () => {
    const { registerUnifiedPipe, ask, send } = await setup()
    let finish!: () => void
    const first = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const broken = vi.fn(() => { throw new Error('Cannot serialize') })
    const last = vi.fn(async () => {})
    for (const save of [first, broken, last]) registerUnifiedPipe(handle(save))
    send.mockClear()
    ask()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(first).toHaveBeenCalledTimes(1)
    expect(broken).toHaveBeenCalledTimes(1)
    expect(last).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(send.mock.calls).toEqual([['wsfile:quit-saved', 'request']]))
  })

  it.each(['Work/One.md', null])('waits for a move to settle before acknowledging (%s)', async (to) => {
    const { registerUnifiedPipe, holdUnifiedPath, ask, send } = await setup()
    let finish!: () => void
    const handOver = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const save = vi.fn(async () => {})
    const other = vi.fn(async () => {})
    registerUnifiedPipe({ ...handle(save), hold: async () => {}, release: handOver })
    registerUnifiedPipe({ ...handle(other), path: 'Notes/Other.md' })
    const release = await holdUnifiedPath('Notes/One.md')
    send.mockClear()
    ask()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(other).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    const moving = release(to)
    await vi.waitFor(() => expect(handOver).toHaveBeenCalledTimes(1))
    expect(send).not.toHaveBeenCalled()
    finish()
    await moving
    await vi.waitFor(() => expect(send.mock.calls).toEqual([['wsfile:quit-saved', 'request']]))
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('acknowledges a failed flush and an empty participant set', async () => {
    const { registerUnifiedPipe, ask, send } = await setup()
    const failed = vi.fn(async () => { throw new Error('disk full') })
    const off = registerUnifiedPipe(handle(failed))
    ask()
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith('wsfile:quit-saved', 'request'))
    expect(failed).toHaveBeenCalledTimes(1)
    off()
    send.mockClear()
    ask()
    await vi.waitFor(() => expect(send.mock.calls).toEqual([['wsfile:quit-saved', 'request']]))
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('acknowledges an ask before any editor has registered', async () => {
    const { ask, send, onQuitSave } = await setup()
    expect(onQuitSave).not.toHaveBeenCalled()
    ask()
    await vi.waitFor(() => expect(send.mock.calls).toEqual([['wsfile:quit-saved', 'request']]))
  })

  it('keeps note registration and explicit flushing available without the desktop bridge', async () => {
    vi.resetModules()
    const { registerUnifiedPipe, flushUnifiedScopes } = await import('./lifecycle')
    const flush = vi.fn(async () => {})
    const off = registerUnifiedPipe(handle(flush))
    await flushUnifiedScopes()
    off()
    expect(flush).toHaveBeenCalledTimes(1)
  })
})

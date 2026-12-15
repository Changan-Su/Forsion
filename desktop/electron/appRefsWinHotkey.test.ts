import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWinHotkeyActivation } from './appRefsWinHotkey'

const source = { windowId: 200, pid: 61 }
const target = 100
const ownPid = 42
const clock = 1_000_000

class Child extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  requests: string[] = []
  kill = vi.fn(() => true)

  constructor() {
    super()
    this.stdin.on('data', data => this.requests.push(String(data)))
  }
}

function setup() {
  type Spawn = NonNullable<Parameters<typeof createWinHotkeyActivation>[0]['spawn']>
  const children: Child[] = []
  const spawn = vi.fn<Spawn>(() => {
    const child = new Child()
    children.push(child)
    return child as unknown as ReturnType<Spawn>
  })
  const controller = createWinHotkeyActivation({ ownPid, spawn })
  return { controller, children, spawn }
}

describe('Windows hotkey foreground worker', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(clock) })
  afterEach(() => vi.useRealTimers())

  it('starts only when enabled, waits for ready, and reuses the worker with the original deadline', async () => {
    const { controller, children, spawn } = setup()
    expect(await controller.focus(target, source, clock)).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
    controller.setEnabled(true)
    controller.setEnabled(true)
    expect(spawn).toHaveBeenCalledOnce()
    expect(spawn.mock.calls[0][2]).toMatchObject({
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { FSN_APPREF_HOTKEY_PARENT: String(process.pid), FSN_APPREF_HOTKEY_OWNER: String(ownPid) },
    })
    const [child] = children
    const pending = controller.focus(target, source, clock - 100)
    child.stdout.write('re')
    expect(child.requests).toEqual([])
    child.stdout.write('ady\r\n')
    expect(child.requests).toEqual([`${target}\t${source.windowId}\t${source.pid}\t${clock + 1400}\n`])
    child.stdout.write('1\tdirect\r\n')
    expect(await pending).toBe(true)
    const denied = controller.focus(target, source, clock)
    child.stdout.write('0\tsource-changed\r\n')
    expect(await denied).toBe(false)
    expect(spawn).toHaveBeenCalledOnce()
    controller.setEnabled(false)
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('drops an event that expires while the worker is starting', async () => {
    const { controller, children } = setup()
    controller.setEnabled(true)
    const [child] = children
    const pending = controller.focus(target, source, clock - 1000)
    await vi.advanceTimersByTimeAsync(500)
    expect(await pending).toBe(false)
    child.stdout.write('ready\n')
    expect(child.requests).toEqual([])
    expect(child.kill).not.toHaveBeenCalled()
    controller.setEnabled(false)
  })

  it('forwards a near-future event using the deadline fixed at receipt', async () => {
    const { controller, children } = setup()
    controller.setEnabled(true)
    const [child] = children
    expect(await controller.focus(target, source, clock + 17)).toBe(false)
    const pending = controller.focus(target, source, clock + 10)
    await vi.advanceTimersByTimeAsync(1400)
    child.stdout.write('ready\n')
    expect(child.requests).toEqual([`${target}\t${source.windowId}\t${source.pid}\t${clock + 1500}\n`])
    await vi.advanceTimersByTimeAsync(100)
    expect(await pending).toBe(false)
    expect(child.kill).toHaveBeenCalledOnce()
    controller.setEnabled(false)
  })

  it('retains only the latest waiting event and matches each response to its sent request', async () => {
    const { controller, children } = setup()
    controller.setEnabled(true)
    const [child] = children
    child.stdout.write('ready\n')
    const first = controller.focus(target, source, clock - 200)
    const superseded = controller.focus(target, source, clock - 100)
    const latest = controller.focus(target + 1, source, clock)
    expect(await superseded).toBe(false)
    expect(await controller.focus(target, source, clock - 50)).toBe(false)
    expect(child.requests).toEqual([`${target}\t200\t61\t${clock + 1300}\n`])
    child.stdout.write('0\tsource-changed\n')
    expect(await first).toBe(false)
    expect(child.requests).toEqual([`${target}\t200\t61\t${clock + 1300}\n`, `${target + 1}\t200\t61\t${clock + 1500}\n`])
    child.stdout.write('1\tdirect\n')
    expect(await latest).toBe(true)
    controller.setEnabled(false)
  })

  it('closes a timed-out transport before sending a still-valid waiting event to a new worker', async () => {
    const { controller, children, spawn } = setup()
    controller.setEnabled(true)
    const [child] = children
    child.stdout.write('ready\n')
    const pending = controller.focus(target, source, clock)
    await vi.advanceTimersByTimeAsync(500)
    const next = controller.focus(target + 1, source, clock + 500)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await pending).toBe(false)
    expect(child.kill).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledOnce()
    child.stdout.write('1\tdirect\n')
    child.emit('close')
    children[1].stdout.write('ready\n')
    expect(children[1].requests).toEqual([`${target + 1}\t200\t61\t${clock + 2000}\n`])
    children[1].stdout.write('1\tdirect\n')
    expect(await next).toBe(true)
    expect(spawn).toHaveBeenCalledTimes(2)
    controller.setEnabled(false)
  })

  it('bounds frames and shuts down on malformed replies', async () => {
    const { controller, children } = setup()
    controller.setEnabled(true)
    const [child] = children
    child.stdout.write('ready\n')
    const pending = controller.focus(target, source, clock)
    child.stdout.write('1'.repeat(65))
    expect(await pending).toBe(false)
    expect(child.kill).toHaveBeenCalledOnce()
    controller.setEnabled(false)
  })

  it('cancels a pending startup on disable and waits for closure before re-enabling', async () => {
    const { controller, children, spawn } = setup()
    controller.setEnabled(true)
    const [child] = children
    const pending = controller.focus(target, source, clock)
    controller.setEnabled(false)
    controller.setEnabled(true)
    expect(await pending).toBe(false)
    expect(child.kill).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledOnce()
    child.emit('close')
    expect(spawn).toHaveBeenCalledTimes(2)
    controller.setEnabled(false)
    expect(children[1].kill).toHaveBeenCalledOnce()
  })

  it('settles a waiting event without restarting when launch fails before ready', async () => {
    const { controller, children, spawn } = setup()
    controller.setEnabled(true)
    const pending = controller.focus(target, source, clock)
    const [child] = children
    queueMicrotask(() => {
      child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))
      child.emit('close')
    })
    expect(await pending).toBe(false)
    expect(spawn).toHaveBeenCalledOnce()
    controller.setEnabled(false)
  })

  it('clears a waiting event on disable even if an earlier request was sent', async () => {
    const { controller, children } = setup()
    controller.setEnabled(true)
    const [child] = children
    child.stdout.write('ready\n')
    const sent = controller.focus(target, source, clock - 100)
    const next = controller.focus(target + 1, source, clock)
    controller.setEnabled(false)
    child.stdout.write('1\tdirect\n')
    expect(await sent).toBe(false)
    expect(await next).toBe(false)
    expect(child.requests).toHaveLength(1)
  })
})

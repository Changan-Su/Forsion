import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createContentFlush } from './contentSyncFlush'
import { createOrgLockExit, unitSecondInstance, type OrgLockExitDeps } from './orgLockExit'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function setup(over: Partial<OrgLockExitDeps> = {}) {
  const steps: string[] = []
  const onExit: Array<() => void> = []
  let locked = false
  const step = (name: string) => () => { steps.push(name) }
  const later = (name: string) => () => { steps.push(name); return Promise.resolve() }
  const exit = createOrgLockExit({
    look: () => { if (locked) exit.lock('removed') },
    visible: () => false,
    close: [step('terminals'), step('mcp')],
    stopEngine: later('engine'), hide: later('hide'), save: later('save'),
    quit: step('quit'), kill: step('kill'), openLockWindow: step('lock window'),
    onExit: (fn) => { onExit.push(fn) }, log: () => {}, ...over,
  })
  exit.start()
  return { exit, steps, leave: () => onExit.forEach((fn) => fn()), setLocked: () => { locked = true } }
}

describe('locking a running organization Unit', () => {
  it('stops taking new work at once, before anything is saved, then quits', async () => {
    const { exit, steps } = setup()
    exit.lock('removed')
    expect(steps.slice(0, 3)).toEqual(['terminals', 'mcp', 'engine'])
    await vi.advanceTimersByTimeAsync(0)
    expect(steps).toEqual(['terminals', 'mcp', 'engine', 'hide', 'save', 'quit'])
    exit.lock('removed')
    await vi.advanceTimersByTimeAsync(0)
    expect(steps.filter((s) => s === 'quit')).toHaveLength(1)
  })

  it('a step that throws or never answers does not hold up the rest', async () => {
    const { exit, steps } = setup({
      close: [() => { throw new Error('gone') }, () => { steps.push('mcp') }],
      stopEngine: () => Promise.reject(new Error('gone')), hide: () => new Promise(() => {}), save: () => { throw new Error('gone') },
    })
    exit.lock('removed')
    expect(steps).toEqual(['mcp'])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(steps).toEqual(['mcp', 'quit'])
  })

  it('ends the process at the time limit when quitting hangs, with the lock window still opened once', async () => {
    const { exit, steps, leave } = setup({ visible: () => true })
    exit.lock('removed')
    await vi.advanceTimersByTimeAsync(19_000)
    expect(steps).not.toContain('kill')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(steps.slice(-2)).toEqual(['lock window', 'kill'])
    leave()
    expect(steps.filter((s) => s === 'lock window')).toHaveLength(1)
  })

  it('only opens the lock window when someone was looking at it', async () => {
    const hidden = setup()
    hidden.exit.lock('removed'); hidden.leave()
    expect(hidden.steps).not.toContain('lock window')
    const open = setup({ visible: () => true })
    open.exit.lock('removed'); open.leave()
    expect(open.steps).toContain('lock window')
  })

  it('does nothing before the launch check let it open', () => {
    const steps: string[] = []
    const exit = createOrgLockExit({
      look: () => {}, visible: () => true, close: [() => { steps.push('close') }], stopEngine: async () => {}, hide: async () => {}, save: async () => {},
      quit: () => {}, kill: () => {}, openLockWindow: () => {}, onExit: () => {}, log: () => {},
    })
    exit.lock('removed')
    expect(steps).toEqual([])
    expect(exit.blocked()).toBe(false)
  })

  it('never calls the cloud push, not even when hiding the windows takes focus away', async () => {
    const calls: string[] = []
    const flush = createContentFlush({ focused: () => false })
    flush.add((r) => { calls.push(r); return Promise.resolve() })
    const { exit } = setup({ close: [() => flush.seal()], hide: async () => { flush.blur() }, quit: () => { expect(flush.quit()).toBeNull() } })
    flush.blur() // 锁之前刚失焦、还没到一秒
    exit.lock('removed')
    await vi.advanceTimersByTimeAsync(5_000)
    flush.suspend()
    flush.reset()
    flush.add((r) => { calls.push(r) })
    expect(flush.quit()).toBeNull()
    expect(calls).toEqual([])
  })
})

describe('started again while it is running', () => {
  const run = (argv: string[], s: ReturnType<typeof setup>) => {
    const seen: string[] = []
    unitSecondInstance(argv, {
      quitArg: '--quit', backgroundArg: '--background', switchArg: '--switch', quit: () => { seen.push('quit') }, blocked: s.exit.blocked,
      forward: () => { seen.push('forward') }, receive: () => { seen.push('receive'); return false }, showMain: () => { seen.push('show') },
    })
    return seen
  }

  it('already locked: the usual window never comes up; the lock window opens even though this copy was hidden', () => {
    const s = setup()
    s.setLocked()
    expect(run([], s)).toEqual([])
    s.leave()
    expect(s.steps).toContain('lock window')
  })

  it('while it is on its way out: not shown either, and the lock window follows', () => {
    const s = setup()
    s.exit.lock('removed')
    expect(run([], s)).toEqual([])
    s.leave()
    expect(s.steps).toContain('lock window')
  })

  it('not locked: shown as usual; quit and background requests are unchanged', () => {
    const s = setup()
    expect(run([], s)).toEqual(['forward', 'receive', 'show'])
    expect(run(['--quit'], s)).toEqual(['quit'])
    expect(run(['--background'], s)).toEqual([])
    // Started to take over a window, but the request is gone (taken already, or withdrawn): no window of its own.
    expect(run(['--switch'], s)).toEqual(['forward', 'receive'])
    s.setLocked()
    expect(run(['--quit'], s)).toEqual(['quit'])
    expect(run(['--background'], s)).toEqual([])
    expect(s.exit.leaving()).toBe(false)
  })
})

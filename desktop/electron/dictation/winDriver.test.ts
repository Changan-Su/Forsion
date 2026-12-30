import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWinDriver } from './winDriver'

function worker() {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  })
}

function setup() {
  const children: ReturnType<typeof worker>[] = []
  const driver = createWinDriver(() => {
    const child = worker()
    children.push(child)
    return child as unknown as ChildProcessWithoutNullStreams
  })
  return { driver, children }
}

describe('Windows dictation worker', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('bounds startup even with a lease and ignores a late ready from the previous process', async () => {
    const { driver, children } = setup()
    driver.keepWarm(true)
    const first = expect(driver.front()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(children[0].kill).toHaveBeenCalledOnce()
    await first

    const next = driver.front()
    children[0].stdout.write('{"ready":true}\n')
    children[0].emit('exit', 1)
    children[1].stdout.write('\uFEFF{"ready":true}\r\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(children[0].stdin.read()).toBeNull()
    const request = JSON.parse(children[1].stdin.read().toString())
    expect(request.op).toBe('front')
    children[1].stdout.write(JSON.stringify({ id: request.id, front: { pid: 41, window: 12 } }) + '\n')
    await expect(next).resolves.toEqual({ pid: 41, window: 12 })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(children[1].kill).not.toHaveBeenCalled()
    driver.keepWarm(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(children[1].kill).toHaveBeenCalledOnce()
  })

  it('does not send transcription text when startup consumed the paste deadline', async () => {
    const { driver, children } = setup()
    const inserting = driver.insert({ target: { pid: 41 }, text: 'late' })
    await vi.advanceTimersByTimeAsync(12_000)
    children[0].stdout.write('{"ready":true}\n')
    await expect(inserting).rejects.toThrow('timed out')
    expect(children[0].stdin.read()).toBeNull()
    driver.dispose()
  })

  it('counts startup against the response timeout', async () => {
    const { driver, children } = setup()
    const front = expect(driver.front()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(14_000)
    children[0].stdout.write('{"ready":true}\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(children[0].stdin.read()).not.toBeNull()
    await front
    driver.dispose()
  })

  it('settles pending calls on a broken input pipe and stops the failed process', async () => {
    const { driver, children } = setup()
    const front = driver.front()
    children[0].stdout.write('{"ready":true}\n')
    await vi.advanceTimersByTimeAsync(0)
    children[0].stdin.emit('error', new Error('EPIPE'))
    await expect(front).rejects.toThrow('EPIPE')
    expect(children[0].kill).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects pending startup on disposal even before an exit event', async () => {
    const { driver } = setup()
    const front = driver.front()
    driver.dispose()
    await expect(front).rejects.toThrow('exited')
    expect(vi.getTimerCount()).toBe(0)
  })
})

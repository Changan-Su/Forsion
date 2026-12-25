import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFrameReader, type WatchFrame } from './frames'
import { MAC_WATCH_SCRIPT } from './macWatch'
import { createClipboardWatcher, frameToChange, READY_MS, RECYCLE_IMAGES, type RawChange } from './watcher'
import { WIN_PASTE_SCRIPT } from './winPaste'
import { WIN_WATCH_SCRIPT, winWatchCommand } from './winWatch'
import { WIN_DRIVER_SCRIPT } from '../dictation/winDriver'

const collect = (max = 1000) => {
  const got: Array<[WatchFrame, number[] | null]> = [], broken: string[] = []
  return { got, broken, feed: createFrameReader(max, (f, d) => got.push([f, d ? [...d] : null]), (w) => broken.push(w)) }
}

describe('watcher output framing', () => {
  it('reads frames whatever the chunk boundaries, with raw bytes that contain newlines', () => {
    const stream = Buffer.concat([
      Buffer.from('{"t":"ready","count":1}\n{"t":"image","bytes":5}\n'), Buffer.from([10, 0, 255, 10, 123]),
      Buffer.from('{"t":"text","text":"漢字"}\n'),
    ])
    for (const step of [1, 2, 3, 7, stream.length]) {
      const c = collect()
      for (let i = 0; i < stream.length; i += step) c.feed(stream.subarray(i, i + step))
      expect(c.got).toEqual([[{ t: 'ready', count: 1 }, null], [{ t: 'image', bytes: 5 }, [10, 0, 255, 10, 123]], [{ t: 'text', text: '漢字' }, null]])
      expect(c.broken).toEqual([])
    }
  })
  it('a line that is not a frame, or a size over the cap, ends the stream once', () => {
    for (const bad of ['oops\n', '{"x":1}\n', '{"t":"image","bytes":1001}\n', '{"t":"image","bytes":-1}\n']) {
      const c = collect()
      c.feed(Buffer.from(bad)); c.feed(Buffer.from('{"t":"text","text":"a"}\n'))
      expect(c.broken).toHaveLength(1)
      expect(c.got).toEqual([])
    }
  })
  it('turns frames into changes and drops what it does not know', () => {
    expect(frameToChange({ t: 'text', text: 'a', app: { id: 'com.x', name: '' } }, null)).toEqual({ type: 'text', text: 'a', title: '', app: { id: 'com.x', name: 'com.x' } })
    expect(frameToChange({ t: 'skip', reason: 'concealed' }, null)).toEqual({ type: 'skipped', reason: 'concealed' })
    expect(frameToChange({ t: 'image' }, null)).toBeNull()
    expect(frameToChange({ t: 'none' }, null)).toBeNull()
  })
})

describe('the watcher process', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const setup = () => {
    const kids: Array<EventEmitter & { stdout: EventEmitter; kill: ReturnType<typeof vi.fn>; since: number }> = []
    const changes: RawChange[] = []
    const w = createClipboardWatcher({
      platform: 'darwin', onChange: (c) => changes.push(c),
      spawnWatch: (_cmd, args) => {
        const kid = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: vi.fn(), since: JSON.parse(args.at(-1)!).since as number })
        kids.push(kid)
        return kid as unknown as ChildProcess
      },
    })
    const say = (i: number, o: object, data?: Buffer): void => { kids[i].stdout.emit('data', Buffer.concat([Buffer.from(JSON.stringify(o) + '\n'), data ?? Buffer.alloc(0)])) }
    return { w, kids, changes, say }
  }
  it('restarts after a crash from the last counter it saw, and not after stop()', () => {
    const { w, kids, say, changes } = setup()
    w.start()
    expect(kids[0].since).toBe(-1)
    say(0, { t: 'ready', count: 7 }); say(0, { t: 'text', text: 'a', count: 9 })
    kids[0].emit('exit', 1)
    vi.advanceTimersByTime(600)
    expect(kids[1].since).toBe(9)
    say(0, { t: 'text', text: 'late', count: 10 }) // the old process has nothing to say any more
    expect(changes.map((c) => c.type === 'text' && c.text)).toEqual(['a'])
    w.stop()
    expect(kids[1].kill).toHaveBeenCalled()
    kids[1].emit('exit', null)
    vi.advanceTimersByTime(120_000)
    expect(kids).toHaveLength(2)
  })
  it('is replaced when it hangs before saying it is ready, and left alone once it has', () => {
    const { w, kids, say } = setup()
    w.start()
    vi.advanceTimersByTime(READY_MS + 600)
    expect(kids[0].kill).toHaveBeenCalled()
    expect(kids).toHaveLength(2)
    say(1, { t: 'ready', count: 7 })
    vi.advanceTimersByTime(READY_MS * 2)
    expect(kids[1].kill).not.toHaveBeenCalled()
  })
  it('starting again later does not report what was copied while nobody listened', () => {
    const { w, kids, say } = setup()
    w.start(); say(0, { t: 'ready', count: 7 }); w.stop(); w.start()
    expect(kids[1].since).toBe(-1)
  })
  it('is replaced after a number of images, keeping the counter', () => {
    const { w, kids, say, changes } = setup()
    w.start()
    for (let i = 0; i < RECYCLE_IMAGES; i++) say(0, { t: 'image', bytes: 2, count: 100 + i }, Buffer.from([1, 2]))
    expect(changes).toHaveLength(RECYCLE_IMAGES)
    expect(kids[0].kill).toHaveBeenCalled()
    expect(kids[1].since).toBe(99 + RECYCLE_IMAGES)
  })
})

describe('scripts', () => {
  it('check the private markers before reading any contents', () => {
    const mac = MAC_WATCH_SCRIPT.slice(MAC_WATCH_SCRIPT.indexOf('function read(pb'))
    expect(mac.indexOf('MARKERS[m]')).toBeGreaterThan(0)
    expect(mac.indexOf('MARKERS[m]')).toBeLessThan(mac.indexOf('str(pb,'))
    expect(mac.indexOf('MARKERS[m]')).toBeLessThan(mac.indexOf('dataForType'))
    for (const m of ['ConcealedType', 'TransientType', 'AutoGeneratedType']) expect(MAC_WATCH_SCRIPT).toContain(`org.nspasteboard.${m}`)
    const win = WIN_WATCH_SCRIPT.slice(WIN_WATCH_SCRIPT.indexOf('function Read-Clip'))
    expect(win.indexOf('Test-Marked')).toBeLessThan(win.indexOf('UnicodeText'))
    for (const m of ['ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory']) expect(WIN_WATCH_SCRIPT).toContain(m)
  })
  // PowerShell gets its script as -EncodedCommand; CreateProcess refuses command lines of 32768 characters or more.
  it('fit on a Windows command line', () => {
    const encoded = (s: string): number => Buffer.from(s, 'utf16le').toString('base64').length
    expect(encoded(WIN_DRIVER_SCRIPT)).toBeLessThan(32_000)
    expect(encoded(WIN_PASTE_SCRIPT)).toBeLessThan(32_000)
    const [, args] = winWatchCommand({ since: -1, maxImageBytes: 1, maxTextChars: 1, intervalMs: 400 })
    expect(args.join(' ').length).toBeLessThan(32_000)
    expect(Buffer.from(args.at(-1)!, 'base64').toString('utf16le').split('\n')[0]).toMatch(/^\$watch = '\{"since":-1,.*"parent":\d+\}'$/)
  })
})

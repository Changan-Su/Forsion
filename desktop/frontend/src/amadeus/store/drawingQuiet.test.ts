/** 计时存盘避开正在画的一笔:等停笔再解析和写,写下去的是等完那一刻的整块板;有人等结果的冲刷不等。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blankDrawing, parseDrawing } from '@amadeus-shared/excalidraw/format'
import type { TextWriteResult } from '@amadeus-shared/ipc'

vi.mock('./pageStore', () => ({
  onNotePathGone: vi.fn(),
  usePageStore: { getState: () => ({ vaultRoot: '/v' }), subscribe: () => () => {} },
}))

const REF = 'b.excalidraw.md'
const board = (...ids: string[]): string => JSON.stringify({ type: 'excalidraw', version: 2, source: 't', elements: ids.map((id) => ({ id, type: 'freedraw', version: 1, versionNonce: 1 })), appState: {}, files: {} })
const ids = (source: string): string[] => (JSON.parse(parseDrawing(source)!.sceneJson).elements as { id: string }[]).map((e) => e.id)

let disk: string
let external: (p: string) => void
const pointer: Record<string, ((e: object) => void)[]> = {}
const fire = (type: string, over: object = {}): void => { for (const fn of pointer[type] ?? []) fn({ pointerId: 1, pointerType: 'pen', isPrimary: true, buttons: 1, ...over }) }
const read = vi.fn(async () => ({ status: 'ok', path: REF, source: disk }))
const write = vi.fn(async (_p: string, source: string): Promise<TextWriteResult> => { disk = source; return { ok: true } })
let store: typeof import('./drawingStore')

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  read.mockClear()
  write.mockClear()
  for (const key of Object.keys(pointer)) delete pointer[key]
  disk = blankDrawing(board('a'))
  vi.stubGlobal('document', { visibilityState: 'visible' })
  vi.stubGlobal('window', {
    amadeus: { readDrawing: read, writeDrawing: write, onExternalChange: (fn: (p: string) => void) => { external = fn; return () => {} } },
    addEventListener: (type: string, fn: (e: object) => void) => { (pointer[type] ??= []).push(fn) },
  })
  store = await import('./drawingStore')
  await store.useDrawStore.getState().load(REF, REF)
  read.mockClear()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const s = (): ReturnType<typeof store.useDrawStore.getState> => store.useDrawStore.getState()

describe('计时存盘避开笔画', () => {
  it('读盘回来时又落笔:抬起并静下来才写,写的是最新的整块板', async () => {
    let answer!: () => void
    read.mockImplementationOnce(() => new Promise((done) => { answer = () => done({ status: 'ok', path: REF, source: disk }) }))
    let live = board('a', 'b')
    const reader = vi.fn(() => live)
    fire('pointerdown'); s().save(REF, reader); fire('pointerup')
    await vi.advanceTimersByTimeAsync(800)
    expect(read).toHaveBeenCalledTimes(1)
    fire('pointerdown')
    const reads = reader.mock.calls.length
    answer()
    live = board('a', 'b', 'c')
    s().save(REF, reader)
    await vi.advanceTimersByTimeAsync(3000)
    expect(write).not.toHaveBeenCalled()
    expect(reader.mock.calls.length, '画着的时候不整板序列化').toBe(reads)
    fire('pointerup')
    await vi.advanceTimersByTimeAsync(1500)
    expect(write).toHaveBeenCalledTimes(1)
    expect(ids(disk)).toEqual(['a', 'b', 'c'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('一直不抬笔也会在上限之内写下去', async () => {
    fire('pointerdown')
    s().save(REF, () => board('a', 'b'))
    await vi.advanceTimersByTimeAsync(19_000)
    expect(write).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(3000)
    expect(ids(disk)).toEqual(['a', 'b'])
  })

  it('抬起事件丢了:没有按键的移动或下一次按下都算抬起', async () => {
    fire('pointerdown')
    s().save(REF, () => board('a', 'b'))
    fire('pointermove', { buttons: 0 })
    await vi.advanceTimersByTimeAsync(1200)
    expect(ids(disk)).toEqual(['a', 'b'])
  })

  it('关画布的冲刷和退出前的冲刷叫醒正在等的那一次,当场写完', async () => {
    for (const leave of [() => s().flush(REF), () => s().flushAll(true)]) {
      disk = blankDrawing(board('a'))
      await s().reload(REF, REF)
      write.mockClear()
      fire('pointerdown')
      s().save(REF, () => board('a', 'z'))
      await vi.advanceTimersByTimeAsync(2000)
      expect(write).not.toHaveBeenCalled()
      const done = leave()
      await vi.advanceTimersByTimeAsync(200)
      await done
      expect(ids(disk)).toEqual(['a', 'z'])
      fire('pointerup')
    }
  })

  it('切到后台当场写', async () => {
    fire('pointerdown')
    s().save(REF, () => board('a', 'b'))
    Object.assign(document, { visibilityState: 'hidden' })
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(disk)).toEqual(['a', 'b'])
  })

  it('切到后台时已经在等停笔的那一次也当场写,不等计时器', async () => {
    fire('pointerdown')
    s().save(REF, () => board('a', 'b'))
    await vi.advanceTimersByTimeAsync(1000)
    Object.assign(document, { visibilityState: 'hidden' })
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(0)
    expect(ids(disk)).toEqual(['a', 'b'])
  })

  it('两笔之间从不停够:计时不会一直往后推', async () => {
    const drawn = ['a']
    for (let n = 0; n < 70; n++) {
      fire('pointerdown')
      await vi.advanceTimersByTimeAsync(400)
      drawn.push(`n${n}`)
      const now = board(...drawn)
      fire('pointerup')
      s().save(REF, () => now)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(write).toHaveBeenCalled()
  })

  it('用笔写字时手掌一直搭着:到了耐心的上限就不再管手掌', async () => {
    fire('pointerdown', { pointerId: 7, pointerType: 'touch' })
    fire('pointerdown'); fire('pointerup')
    s().save(REF, () => board('a', 'b'))
    await vi.advanceTimersByTimeAsync(11_500)
    expect(ids(disk)).toEqual(['a', 'b'])
  })

  it('两处开着同一块板,一处画完就关:那一笔交给还开着的那处,它再画不会盖掉', async () => {
    const [first, second] = [{}, {}]
    const seen: string[][] = []
    const letGo = store.holdDrawing(REF)
    const off = store.registerDrawingApplier(REF, () => {}, first)
    store.holdDrawing(REF)
    store.registerDrawingApplier(REF, (remote) => { seen.push((remote.elements ?? []).map((e) => e.id)) }, second)
    s().save(REF, () => board('a', 'mine'), first)
    letGo(); off()
    await s().flush(REF)
    expect(ids(disk)).toEqual(['a', 'mine'])
    expect(seen).toEqual([['a', 'mine']])
  })

  it('等停笔期间换了别的内容上盘:照样合并,不盲盖', async () => {
    fire('pointerdown')
    s().save(REF, () => board('a', 'mine'))
    await vi.advanceTimersByTimeAsync(1000)
    disk = blankDrawing(board('a', 'theirs'))
    fire('pointerup')
    await vi.advanceTimersByTimeAsync(1500)
    expect(ids(disk).sort()).toEqual(['a', 'mine', 'theirs'])
  })

  it('外部改动在画着的时候到:抬笔后才交给画布,两边都在', async () => {
    const apply = vi.fn()
    store.registerDrawingApplier(REF, apply)
    fire('pointerdown')
    s().save(REF, () => board('a', 'mine'))
    disk = blankDrawing(board('a', 'theirs'))
    external(REF)
    await vi.advanceTimersByTimeAsync(700)
    expect(apply).not.toHaveBeenCalled()
    fire('pointerup')
    await vi.advanceTimersByTimeAsync(3000)
    expect(apply).toHaveBeenCalled()
    expect(ids(disk).sort()).toEqual(['a', 'mine', 'theirs'])
  })

  it('只有一块画布、盘上没有别人的改动:写完不回灌,写的同时画的一笔留到下次', async () => {
    const [apply, owner] = [vi.fn(), {}]
    store.registerDrawingApplier(REF, apply, owner)
    s().save(REF, () => board('a', 'b'), owner)
    write.mockImplementationOnce(async (_p, source) => { s().save(REF, () => board('a', 'b', 'c'), owner); disk = source; return { ok: true } })
    await vi.advanceTimersByTimeAsync(800)
    expect(apply).not.toHaveBeenCalled()
    expect(ids(disk)).toEqual(['a', 'b'])
    await vi.advanceTimersByTimeAsync(800)
    expect(ids(disk)).toEqual(['a', 'b', 'c'])
  })

  it('只改工具设置:场景对象和没变的设置都不换', async () => {
    const before = s().entries[REF]
    await s().setSettings(REF, { tools: {} as never })
    await vi.advanceTimersByTimeAsync(2000)
    expect(s().entries[REF].scene).toBe(before.scene)
    const { settings } = s().entries[REF]
    s().save(REF, () => board('a', 'b'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(s().entries[REF].settings).toBe(settings)
  })
})
